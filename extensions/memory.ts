/**
 * Memory extension — local project memory alongside vault recall and handoffs.
 *
 * User notes live outside the repo in llh-memory.sqlite under the agent dir,
 * scoped to the canonical cwd. `/memory` lists, adds, pins, finds and
 * forgets them; `/memory off|on` toggles auto-recall for this session.
 *
 * Auto-recall is local-models-only and project-trust-gated. It is computed
 * for the latest user prompt — at `before_agent_start`, and again at a user
 * `message_start` so steering/queued follow-ups get their own recall (the
 * result is cached by prompt text, so the common case costs no second DB or
 * file read). The `context` handler splices it into each request
 * ephemerally, just before the last user message: never persisted in the
 * session, never sent to a remote model, stable across follow-up tool calls
 * and compaction, and reset on session/tree changes.
 *
 * Config (harness.json key "memory"): { "autoRecall": true, "budget": 1200, "suggestLessons": false }
 */

import { getAgentDir, type ExtensionAPI, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { section } from "../lib/config.ts";
import { isLocalModel } from "../lib/local.ts";
import {
	applyLessonProof,
	clearLessonCandidate,
	createLessonTracker,
	lessonNotice,
	lessonNote,
	recordLessonToolResult,
	type LessonTracker,
} from "../lib/lessons.ts";
import { TASK_PROOF_EVENT } from "../lib/task-proof.ts";
import {
	addNote,
	buildRecall,
	canonicalProjectPath,
	clampBudget,
	findNotes,
	forgetNote,
	formatNote,
	injectRecall,
	isRecallMessage,
	listNotes,
	looksSecret,
	memoryDbPath,
	readProjectDocs,
	type MemoryNote,
} from "../lib/memory.ts";

const STATUS_KEY = "memory";
const USAGE = "Usage: /memory [list] | add <note> | pin <note> | find <words> | forget <id> | lesson <text> | on | off";

interface MemoryConfig {
	autoRecall: boolean;
	budget: number;
	suggestLessons: boolean;
}

function loadConfig(cwd: string): MemoryConfig {
	const merged = section<{ autoRecall?: boolean; budget?: number; suggestLessons?: boolean }>(cwd, "memory");
	return {
		autoRecall: typeof merged.autoRecall === "boolean" ? merged.autoRecall : true,
		budget: clampBudget(typeof merged.budget === "number" ? merged.budget : undefined),
		suggestLessons: merged.suggestLessons === true,
	};
}

function trusted(ctx: ExtensionContext): boolean {
	try {
		return ctx.isProjectTrusted();
	} catch {
		return false;
	}
}

function eligibleModel(ctx: ExtensionContext): boolean {
	try {
		return !!ctx.model && trusted(ctx) && isLocalModel(ctx.cwd, ctx.model);
	} catch {
		return false;
	}
}

function setStatus(ctx: ExtensionContext, text: string | undefined): void {
	try {
		if (ctx.hasUI) ctx.ui.setStatus(STATUS_KEY, text);
	} catch {
		// Status is decoration; never let it break a turn.
	}
}

function notify(ctx: ExtensionContext, text: string, kind: "info" | "warning" | "error" = "info"): void {
	try {
		ctx.ui.notify(text, kind);
	} catch {
		// Headless or odd UI: commands still did their work.
	}
}

/** Text of a user message (string content or text blocks), else undefined. */
function userMessageText(message: unknown): string | undefined {
	if (typeof message !== "object" || message === null) return undefined;
	const m = message as { role?: unknown; content?: unknown };
	if (m.role !== "user") return undefined;
	if (typeof m.content === "string") return m.content;
	if (!Array.isArray(m.content)) return undefined;
	const parts: string[] = [];
	for (const block of m.content) {
		if (typeof block === "object" && block !== null) {
			const b = block as { type?: unknown; text?: unknown };
			if (b.type === "text" && typeof b.text === "string") parts.push(b.text);
		}
	}
	return parts.length ? parts.join("\n") : undefined;
}

export default function (pi: ExtensionAPI) {
	let sessionEnabled: boolean | undefined;
	let pending: { text: string; count: number; project: string } | undefined;
	let cached: { prompt: string; project: string; text?: string; count: number } | undefined;
	let lastCtx: ExtensionContext | undefined;
	let lessonsEnabled = false;
	let lessons = createLessonTracker();
	let lessonScope = "";

	const dbPath = () => memoryDbPath(getAgentDir());
	const effectiveEnabled = (cwd: string) => sessionEnabled ?? loadConfig(cwd).autoRecall;

	function scopeKey(ctx: ExtensionContext): string {
		let session = "";
		try {
			const sm = ctx.sessionManager as unknown as { getSessionId?: () => string; getSessionFile?: () => string | undefined };
			session = sm.getSessionId?.() ?? sm.getSessionFile?.() ?? "";
		} catch {
			session = "";
		}
		return `${canonicalProjectPath(ctx.cwd)}\0${session}`;
	}

	function syncLessons(ctx: ExtensionContext): LessonTracker {
		lastCtx = ctx;
		const key = scopeKey(ctx);
		if (key !== lessonScope || lessons.project !== canonicalProjectPath(ctx.cwd)) {
			lessons = createLessonTracker(canonicalProjectPath(ctx.cwd));
			lessonScope = key;
		}
		return lessons;
	}

	function resetLessons(ctx: ExtensionContext): void {
		lessons = createLessonTracker(canonicalProjectPath(ctx.cwd));
		lessonScope = scopeKey(ctx);
	}

	function lessonsEligible(ctx: ExtensionContext): boolean {
		try {
			if (!trusted(ctx) || !eligibleModel(ctx) || sessionEnabled === false) return false;
			const cfg = loadConfig(ctx.cwd);
			return cfg.autoRecall && cfg.suggestLessons;
		} catch {
			return false;
		}
	}

	function updateLessonsEnabled(ctx: ExtensionContext): void {
		lastCtx = ctx;
		if (!lessonsEligible(ctx)) {
			lessonsEnabled = false;
			resetLessons(ctx);
			return;
		}
		lessonsEnabled = true;
		syncLessons(ctx);
	}

	function handleProof(raw: unknown): void {
		const ctx = lastCtx;
		if (!ctx || !lessonsEnabled) return;
		const tracker = syncLessons(ctx);
		const candidate = applyLessonProof(tracker, raw);
		if (!candidate) return;
		if (!lessonsEligible(ctx)) {
			clearLessonCandidate(tracker);
			return;
		}
		notify(ctx, lessonNotice(candidate));
	}

	function refreshStatus(ctx: ExtensionContext): void {
		// No DB work here: startup and empty states must stay free.
		if (sessionEnabled === false) setStatus(ctx, "memory off");
		else if (pending) setStatus(ctx, `memory · ${pending.count}`);
		else setStatus(ctx, undefined);
	}

	function clearRecall(): void {
		pending = undefined;
		cached = undefined;
	}

	/** Compute (or reuse) the recall for one user prompt. */
	function compute(ctx: ExtensionContext, prompt: string): void {
		const project = canonicalProjectPath(ctx.cwd);
		pending = undefined;
		if (!eligibleModel(ctx) || !effectiveEnabled(ctx.cwd)) {
			cached = undefined;
			if (sessionEnabled === false) setStatus(ctx, "memory off");
			return;
		}
		if (cached?.prompt === prompt && cached.project === project) {
			if (cached.text) {
				pending = { text: cached.text, count: cached.count, project };
				setStatus(ctx, `memory · ${cached.count}`);
			} else {
				setStatus(ctx, undefined);
			}
			return;
		}
		try {
			let notes: MemoryNote[] = [];
			try {
				notes = listNotes(dbPath(), ctx.cwd, 500);
			} catch {
				notes = []; // DB unavailable: handoff docs below still recall.
			}
			const built = buildRecall(prompt, notes, readProjectDocs(ctx.cwd), loadConfig(ctx.cwd).budget);
			cached = { prompt, project, text: built?.text, count: built?.count ?? 0 };
			pending = built ? { text: built.text, count: built.count, project } : undefined;
			setStatus(ctx, built ? `memory · ${built.count}` : undefined);
		} catch {
			pending = undefined;
			cached = undefined;
		}
	}

	pi.events?.on(TASK_PROOF_EVENT, (payload: unknown) => {
		handleProof(payload);
	});

	pi.on("session_start", (_event, ctx) => {
		clearRecall();
		sessionEnabled = undefined;
		resetLessons(ctx);
		updateLessonsEnabled(ctx);
		setStatus(ctx, undefined);
	});

	pi.on("session_shutdown", (_event, ctx) => {
		clearRecall();
		resetLessons(ctx);
		lessonsEnabled = false;
		lastCtx = undefined;
		lessonScope = "";
		sessionEnabled = undefined;
		setStatus(ctx, undefined);
	});

	pi.on("session_tree", (_event, ctx) => {
		clearRecall();
		resetLessons(ctx);
		updateLessonsEnabled(ctx);
		refreshStatus(ctx);
	});

	pi.on("tool_result", (event, ctx) => {
		if (!lessonsEnabled) return;
		const tracker = syncLessons(ctx);
		recordLessonToolResult(tracker, typeof event.toolName === "string" ? event.toolName : "", event.isError === true);
	});

	pi.on("before_agent_start", (event, ctx) => {
		updateLessonsEnabled(ctx);
		if (event.messageType !== "user") return;
		compute(ctx, event.prompt);
	});

	// Steering and queued follow-ups arrive as user messages mid-run, after
	// before_agent_start: recompute for the actual latest prompt here. The
	// prompt-keyed cache makes the ordinary prompt cost nothing extra.
	pi.on("message_start", (event, ctx) => {
		const text = userMessageText(event.message);
		if (text !== undefined) compute(ctx, text);
	});

	pi.on("context", (event, ctx) => {
		try {
			const active = !!pending
				&& pending.project === canonicalProjectPath(ctx.cwd)
				&& eligibleModel(ctx)
				&& sessionEnabled !== false;
			const messages = injectRecall(event.messages, active && pending ? pending.text : undefined);
			return messages.length === event.messages.length && messages.every((m, i) => m === event.messages[i])
				? undefined
				: { messages };
		} catch {
			const stripped = event.messages.filter((m) => !isRecallMessage(m));
			return stripped.length < event.messages.length ? { messages: stripped } : undefined;
		}
	});

	pi.registerCommand("memory", {
		description: "Local project memory: list, add, pin, find, forget, lesson, on|off",
		handler: async (args, ctx) => {
			const trimmed = args.trim();
			const [word] = trimmed.split(/\s+/);
			const tail = trimmed.slice(word.length).trim();
			try {
				syncLessons(ctx);
				if (!trimmed || word === "list") {
					const notes = listNotes(dbPath(), ctx.cwd);
					notify(ctx, notes.length ? notes.map(formatNote).join("\n") : "No memory notes for this project.");
					return;
				}
				if (word === "add" || word === "pin") {
					if (!tail) {
						notify(ctx, `Usage: /memory ${word} <note>`, "warning");
						return;
					}
					const pinned = word === "pin";
					const result = addNote(dbPath(), ctx.cwd, tail, pinned);
					if (result.kind === "rejected") {
						notify(ctx, `Memory not stored: ${result.reason}`, "warning");
						return;
					}
					if (result.kind === "duplicate") {
						notify(ctx, pinned && result.note.pinned
							? `Memory pinned #${result.note.id} · ${result.note.text}`
							: `Already remembered #${result.note.id} · ${result.note.text}`);
					} else {
						notify(ctx, `Memory saved #${result.note.id} · ${formatNote(result.note)}`);
					}
					clearRecall();
					refreshStatus(ctx);
					return;
				}
				if (word === "lesson") {
					if (!tail) {
						notify(ctx, "Usage: /memory lesson <what worked>", "warning");
						return;
					}
					const candidate = lessons.candidate;
					if (!candidate || candidate.project !== canonicalProjectPath(ctx.cwd) || !lessonsEligible(ctx)) {
						notify(ctx, "No active verified recovery to save a lesson for.", "warning");
						return;
					}
					if (looksSecret(tail)) {
						notify(ctx, "Lesson not stored: looks like a secret.", "warning");
						return;
					}
					const result = addNote(dbPath(), ctx.cwd, lessonNote(candidate, tail));
					if (result.kind === "rejected") {
						notify(ctx, `Memory not stored: ${result.reason}`, "warning");
						return;
					}
					clearLessonCandidate(lessons);
					clearRecall();
					refreshStatus(ctx);
					if (result.kind === "duplicate") {
						notify(ctx, `Already remembered #${result.note.id} · ${result.note.text}`);
					} else {
						notify(ctx, `Memory saved #${result.note.id} · ${formatNote(result.note)}`);
					}
					return;
				}
				if (word === "find") {
					if (!tail) {
						notify(ctx, USAGE, "warning");
						return;
					}
					const notes = findNotes(dbPath(), ctx.cwd, tail);
					notify(ctx, notes.length ? notes.map(formatNote).join("\n") : "No memory notes match.");
					return;
				}
				if (word === "forget") {
					// Exact positive id only (`#12` allowed); "12abc" must not delete 12.
					if (!/^#?\d+$/.test(tail)) {
						notify(ctx, "Usage: /memory forget <id>", "warning");
						return;
					}
					const id = Number(tail.replace(/^#/, ""));
					if (!Number.isSafeInteger(id) || id <= 0) {
						notify(ctx, "Usage: /memory forget <id>", "warning");
						return;
					}
					if (forgetNote(dbPath(), ctx.cwd, id)) {
						notify(ctx, `Memory #${id} forgotten.`);
						clearRecall();
						refreshStatus(ctx);
					} else {
						notify(ctx, `No memory note #${id} in this project.`, "warning");
					}
					return;
				}
				if (word === "off" || word === "on") {
					sessionEnabled = word === "on";
					clearRecall();
					updateLessonsEnabled(ctx);
					notify(ctx, sessionEnabled ? "Memory auto-recall on for this session." : "Memory auto-recall off for this session.");
					refreshStatus(ctx);
					return;
				}
				if (word === "status") {
					const notes = listNotes(dbPath(), ctx.cwd, 500);
					notify(ctx, `Memory ${effectiveEnabled(ctx.cwd) ? "on" : "off"} · ${notes.length} note${notes.length === 1 ? "" : "s"} in this project.`);
					return;
				}
				notify(ctx, USAGE, "warning");
			} catch (err) {
				notify(ctx, `Memory unavailable: ${err instanceof Error ? err.message : String(err)}`, "error");
			}
		},
	});
}
