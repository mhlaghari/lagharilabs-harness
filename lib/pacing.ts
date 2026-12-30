/**
 * Bounded loop pacing and ephemeral pre-context helpers for small local models.
 * Pure state, config clamping, sanitization, context estimation, guidance
 * rendering and branch snapshot persistence live here; extensions/pacing.ts
 * wires Pi events and /pace.
 */

import { looksSecret, sanitizeNoteText, stripPrivateKeyBlocks } from "./memory.ts";
import { readTodos, type Task } from "./tasks.ts";
import { readVerifyRecord, VERIFY_ENTRY } from "./verify-digest.ts";

export const PACING_ENTRY = "llh-pacing";
export const PACING_CUSTOM_TYPE = "llh-pacing-guidance";
export const MAX_CONTEXT_CHARS = 850;
export const MAX_GOAL_CHARS = 160;
export const MAX_PATH_CHARS = 72;
export const MAX_PATHS = 6;
export const MAX_REASON_CHARS = 180;
export const CHARS_PER_TOKEN_ESTIMATE = 3;

export const EXPLORATION_TOOLS = new Set(["read", "find", "grep", "ls", "repo_map"]);

export interface PacingConfig {
	enabled: boolean;
	maxTurns: number;
	maxErrors: number;
	maxReads: number;
	softPercent: number;
	stopPercent: number;
}

export const DEFAULT_PACING_CONFIG: PacingConfig = {
	enabled: false,
	maxTurns: 18,
	maxErrors: 4,
	maxReads: 9,
	softPercent: 60,
	stopPercent: 80,
};

export interface LastToolState {
	name: string;
	ok: boolean;
}

export interface PacingState {
	goal?: string;
	readPaths: string[];
	editPaths: string[];
	lastTool?: LastToolState;
	consecutiveErrors: number;
	consecutiveReads: number;
	turns: number;
	pauseReason?: string;
}

export interface HistoricalVerify {
	ok: boolean;
	digest: string | null;
}

export interface ContextUsageLike {
	tokens: number | null;
	contextWindow: number;
	percent: number | null;
}

export interface ContextEstimate {
	percent: number;
	source: "usage" | "estimate";
}

export interface SoftSignals {
	nearContext: boolean;
	nearTurns: boolean;
	nearErrors: boolean;
	nearReads: boolean;
	reasons: string[];
}

export interface HardPause {
	kind: "turns" | "errors" | "reads" | "context";
	reason: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function clampInt(value: unknown, fallback: number, min: number, max: number): number {
	if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
	return Math.min(max, Math.max(min, Math.floor(value)));
}

/** Merge the harness.json pacing section with defaults (disabled unless enabled === true) and clamp. */
export function pacingConfig(raw?: Partial<Record<keyof PacingConfig, unknown>>): PacingConfig {
	const stopPercent = clampInt(raw?.stopPercent, DEFAULT_PACING_CONFIG.stopPercent, 10, 99);
	const maxSoft = Math.max(5, stopPercent - 1);
	const softPercent = clampInt(raw?.softPercent, Math.min(DEFAULT_PACING_CONFIG.softPercent, maxSoft), 5, maxSoft);
	return {
		enabled: raw?.enabled === true,
		maxTurns: clampInt(raw?.maxTurns, DEFAULT_PACING_CONFIG.maxTurns, 1, 200),
		maxErrors: clampInt(raw?.maxErrors, DEFAULT_PACING_CONFIG.maxErrors, 1, 50),
		maxReads: clampInt(raw?.maxReads, DEFAULT_PACING_CONFIG.maxReads, 1, 100),
		softPercent,
		stopPercent,
	};
}

export function emptyPacingState(): PacingState {
	return {
		readPaths: [],
		editPaths: [],
		consecutiveErrors: 0,
		consecutiveReads: 0,
		turns: 0,
	};
}

function capChars(text: string, max: number): string {
	if (text.length <= max) return text;
	return text.slice(0, max - 1).replace(/[\uD800-\uDBFF]$/, "").trimEnd() + "…";
}

function shortenPath(text: string, max: number): string {
	if (text.length <= max) return text;
	return "…" + text.slice(1 - max).replace(/^[\uDC00-\uDFFF]/, "");
}

/** Sanitize short plain text and drop anything that looks like a credential or key. */
export function sanitizeBoundedText(raw: unknown, maxChars: number): string | undefined {
	if (typeof raw !== "string") return undefined;
	if (raw.length > 16384 || looksSecret(raw)) return undefined;
	const cleaned = sanitizeNoteText(stripPrivateKeyBlocks(raw));
	if (!cleaned || looksSecret(cleaned) || /(?:\btoken\s*["']?\s*[:=]|--(?:password|token|secret|api-key)\s+)\s*\S/i.test(cleaned)) return undefined;
	return capChars(cleaned, maxChars);
}

/** Sanitize a file path, rejecting secrets and collapsing control characters. */
export function sanitizeFilePath(raw: unknown): string | undefined {
	if (typeof raw !== "string") return undefined;
	if (raw.length > 16384 || looksSecret(raw)) return undefined;
	const cleaned = sanitizeNoteText(stripPrivateKeyBlocks(raw));
	if (!cleaned || looksSecret(cleaned)) return undefined;
	return shortenPath(cleaned, MAX_PATH_CHARS);
}

export function extractToolPath(input: unknown): string | undefined {
	if (!isRecord(input)) return undefined;
	for (const key of ["path", "file_path", "filePath"]) {
		const path = sanitizeFilePath(input[key]);
		if (path) return path;
	}
	return undefined;
}

function pushUniquePath(list: readonly string[], path: string): string[] {
	const out = list.filter((p) => p !== path);
	out.push(path);
	return out.slice(-MAX_PATHS);
}

const RESUME_PROMPT_RE =
	/^(?:please\s+)?(?:resume|continue|proceed|keep\s+going|go\s+on|carry\s+on|pick\s+up(?:\s+where\s+(?:we|you|i)\s+left\s+off)?)(?:\s+(?:please|now|from\s+here|working|the\s+task|the\s+work))?$/i;

/** Whether a user prompt is a short resume/continue instruction rather than a new task goal. */
export function isPacingResumePrompt(prompt: string): boolean {
	const cleaned = sanitizeNoteText(prompt).replace(/[.!?]+$/g, "").trim();
	return cleaned.length > 0 && RESUME_PROMPT_RE.test(cleaned);
}

/** Reset counters while keeping the goal and observed read/edit paths. */
export function resumePacingState(state: PacingState): PacingState {
	return {
		goal: state.goal,
		readPaths: [...state.readPaths],
		editPaths: [...state.editPaths],
		lastTool: state.lastTool,
		consecutiveErrors: 0,
		consecutiveReads: 0,
		turns: 0,
	};
}

/** Apply a new user prompt from before_agent_start. Resume keeps direction/paths and resets counters; a new goal resets state. */
export function applyUserPrompt(state: PacingState, prompt: string): PacingState {
	if (isPacingResumePrompt(prompt)) return resumePacingState(state);
	const next = emptyPacingState();
	const goal = sanitizeBoundedText(prompt, MAX_GOAL_CHARS);
	if (goal) next.goal = goal;
	return next;
}

/** Update work state from one completed tool call (without storing outputs or commands). */
export function recordToolOutcome(
	state: PacingState,
	toolName: string,
	input: unknown,
	isError: boolean,
): PacingState {
	const safeName = sanitizeBoundedText(toolName, 40) ?? "tool";
	let readPaths = state.readPaths;
	let editPaths = state.editPaths;
	if (!isError) {
		const path = extractToolPath(input);
		if (path) {
			if (safeName === "read") readPaths = pushUniquePath(readPaths, path);
			else if (safeName === "edit" || safeName === "write") editPaths = pushUniquePath(editPaths, path);
		}
	}

	let consecutiveReads = state.consecutiveReads;
	if (EXPLORATION_TOOLS.has(safeName)) {
		consecutiveReads += 1;
	} else if (safeName !== "todowrite") {
		consecutiveReads = 0;
	}

	let consecutiveErrors = state.consecutiveErrors;
	if (isError) {
		consecutiveErrors += 1;
	} else if (safeName !== "todowrite") {
		consecutiveErrors = 0;
	}

	return {
		...state,
		readPaths,
		editPaths,
		lastTool: { name: safeName, ok: !isError },
		consecutiveErrors,
		consecutiveReads,
	};
}

/** Build a small sanitized JSON snapshot suitable for pi.appendEntry(PACING_ENTRY, ...). */
export function serializePacingState(state: PacingState): PacingState {
	return parsePacingSnapshot(state) ?? emptyPacingState();
}

/** Parse and sanitize one persisted pacing entry; undefined when invalid. */
export function parsePacingSnapshot(data: unknown): PacingState | undefined {
	if (!isRecord(data)) return undefined;
	if (!Array.isArray(data.readPaths) || !Array.isArray(data.editPaths)) return undefined;
	const readPaths: string[] = [];
	for (const item of data.readPaths.slice(-MAX_PATHS)) {
		const path = sanitizeFilePath(item);
		if (path) readPaths.push(path);
	}
	const editPaths: string[] = [];
	for (const item of data.editPaths.slice(-MAX_PATHS)) {
		const path = sanitizeFilePath(item);
		if (path) editPaths.push(path);
	}
	let lastTool: LastToolState | undefined;
	if (isRecord(data.lastTool)) {
		const name = sanitizeBoundedText(data.lastTool.name, 40);
		if (name && typeof data.lastTool.ok === "boolean") lastTool = { name, ok: data.lastTool.ok };
	}
	const out: PacingState = {
		readPaths: readPaths.slice(-MAX_PATHS),
		editPaths: editPaths.slice(-MAX_PATHS),
		consecutiveErrors: clampInt(data.consecutiveErrors, 0, 0, 1000),
		consecutiveReads: clampInt(data.consecutiveReads, 0, 0, 1000),
		turns: clampInt(data.turns, 0, 0, 10000),
	};
	const goal = sanitizeBoundedText(data.goal, MAX_GOAL_CHARS);
	if (goal) out.goal = goal;
	if (lastTool) out.lastTool = lastTool;
	const pauseReason = sanitizeBoundedText(data.pauseReason, MAX_REASON_CHARS);
	if (pauseReason) out.pauseReason = pauseReason;
	return out;
}

/** Restore the latest pacing state on the current session branch, or a fresh state if none exists. */
export function restorePacingState(branch: readonly unknown[]): PacingState {
	for (let i = branch.length - 1; i >= 0; i--) {
		const entry = branch[i];
		if (!isRecord(entry) || entry.type !== "custom" || entry.customType !== PACING_ENTRY) continue;
		const parsed = parsePacingSnapshot(entry.data);
		if (parsed) return parsed;
	}
	return emptyPacingState();
}

/** Latest recorded verify outcome on the current branch (historical only; no commands). */
export function latestVerifyOutcome(branch: readonly unknown[]): HistoricalVerify | undefined {
	for (let i = branch.length - 1; i >= 0; i--) {
		const entry = branch[i];
		if (!isRecord(entry) || entry.type !== "custom" || entry.customType !== VERIFY_ENTRY) continue;
		const record = readVerifyRecord(entry.data);
		if (record) return { ok: record.ok, digest: record.digest };
	}
	return undefined;
}

function safeJsonLength(value: unknown): number {
	if (typeof value === "string") return value.length;
	if (value === null || value === undefined) return 0;
	try {
		return JSON.stringify(value).length;
	} catch {
		return 64;
	}
}

/** Conservative character count across outgoing messages for fallback context estimation. */
export function estimateMessagesChars(messages: readonly unknown[], extraSystemChars = 0): number {
	let total = Math.max(0, Math.floor(extraSystemChars));
	for (const message of messages) {
		if (!isRecord(message)) continue;
		total += 24;
		// Pi restores these declarations between context and context_with_system.
		if (message.role === "system") {
			total += safeJsonLength(message.sections) + safeJsonLength(message.toolsAdded);
		}
		const content = message.content;
		if (typeof content === "string") {
			total += content.length;
		} else if (Array.isArray(content)) {
			for (const block of content) {
				if (!isRecord(block)) continue;
				if (block.type === "text" && typeof block.text === "string") total += block.text.length;
				else if (block.type === "thinking" && typeof block.thinking === "string") total += block.thinking.length;
				else if (block.type === "image") total += 3000;
				else if (block.type === "toolCall") {
					total += (typeof block.name === "string" ? block.name.length : 8) + safeJsonLength(block.arguments);
				}
			}
		}
		if (typeof message.summary === "string") total += message.summary.length;
	}
	return total;
}

/** Compare Pi's usage with a conservative estimate of what's about to be sent. */
export function estimateContextPercent(
	usage: ContextUsageLike | undefined,
	modelContextWindow: number | undefined,
	messages: readonly unknown[],
	extraSystemChars = 0,
): ContextEstimate | undefined {
	// Last-provider usage alone misses a large, newly added prompt or tool result.
	const window = usage?.contextWindow || modelContextWindow;
	const chars = estimateMessagesChars(messages, extraSystemChars);
	const estimate = window && window > 0 ? 100 * Math.ceil(chars / CHARS_PER_TOKEN_ESTIMATE) / window : undefined;
	const reported = usage?.percent ?? (usage?.tokens != null && window ? 100 * usage.tokens / window : undefined);
	if (reported !== undefined && Number.isFinite(reported) && reported >= (estimate ?? 0)) {
		return { percent: reported, source: "usage" };
	}
	return estimate === undefined ? undefined : { percent: estimate, source: "estimate" };
}

/** Check soft warning thresholds for course correction before hard caps hit. */
export function evaluateSoftSignals(
	state: PacingState,
	config: PacingConfig,
	contextPercent?: number,
): SoftSignals {
	const nearContext = typeof contextPercent === "number" && Number.isFinite(contextPercent) && contextPercent >= config.softPercent;
	const softTurns = Math.max(1, Math.floor(config.maxTurns * 0.75));
	const nearTurns = state.turns >= softTurns;
	const softErrors = Math.min(2, config.maxErrors);
	const nearErrors = state.consecutiveErrors >= softErrors;
	const softReads = Math.max(1, config.maxReads - 2);
	const nearReads = state.consecutiveReads >= softReads;

	const reasons: string[] = [];
	if (nearContext && contextPercent !== undefined) reasons.push(`context ~${Math.round(contextPercent)}% (>=${config.softPercent}%)`);
	if (nearErrors) reasons.push(`${state.consecutiveErrors} consecutive failures`);
	if (nearReads) reasons.push(`exploration ${state.consecutiveReads}/${config.maxReads}`);
	if (nearTurns) reasons.push(`turn ${state.turns}/${config.maxTurns}`);

	return { nearContext, nearTurns, nearErrors, nearReads, reasons };
}

/** Evaluate hard pause limits for an ongoing tool loop at turn_end. */
export function evaluateHardTurnPause(
	state: PacingState,
	config: PacingConfig,
	contextPercent?: number,
): HardPause | undefined {
	if (typeof contextPercent === "number" && Number.isFinite(contextPercent) && contextPercent >= config.stopPercent) {
		return {
			kind: "context",
			reason: `Pacing paused: context at ${Math.round(contextPercent)}% (stop ${config.stopPercent}%). Run /compact-now then /pace resume.`,
		};
	}
	if (state.consecutiveErrors >= config.maxErrors) {
		return {
			kind: "errors",
			reason: `Pacing paused: ${state.consecutiveErrors}/${config.maxErrors} consecutive tool failures. Review the issue, then run /pace resume.`,
		};
	}
	if (state.consecutiveReads >= config.maxReads) {
		return {
			kind: "reads",
			reason: `Pacing paused: ${state.consecutiveReads}/${config.maxReads} consecutive exploration calls without a change. Redirect or run /pace resume.`,
		};
	}
	if (state.turns >= config.maxTurns) {
		return {
			kind: "turns",
			reason: `Pacing paused: reached ${state.turns}/${config.maxTurns} turns. Inspect progress or run /pace resume.`,
		};
	}
	return undefined;
}

/** Evaluate hard context preflight before an outgoing provider request. */
export function evaluateHardContextPause(
	config: PacingConfig,
	contextEstimate: ContextEstimate | undefined,
): HardPause | undefined {
	if (!contextEstimate || contextEstimate.percent < config.stopPercent) return undefined;
	const approx = contextEstimate.source === "estimate" ? "~" : "";
	return {
		kind: "context",
		reason: `Pacing paused: context ${approx}${Math.round(contextEstimate.percent)}% reached stop limit (${config.stopPercent}%). Run /compact-now then /pace resume.`,
	};
}

function taskSummary(todos: readonly Task[]): string | undefined {
	if (!todos.length) return undefined;
	const done = todos.filter((t) => t.status === "completed").length;
	const active = todos.find((t) => t.status === "in_progress");
	const next = todos.find((t) => t.status === "pending");
	const parts: string[] = [];
	const activeText = active ? sanitizeBoundedText(active.content, 90) : undefined;
	const nextText = next ? sanitizeBoundedText(next.content, 90) : undefined;
	if (activeText) parts.push(`active: ${activeText}`);
	if (nextText) parts.push(`next: ${nextText}`);
	if (!parts.length) return `${done}/${todos.length} done`;
	return `${parts.join(" | ")} (${done}/${todos.length} done)`;
}

function verifySummary(verify: HistoricalVerify | undefined): string | undefined {
	if (!verify) return undefined;
	const digest = verify.digest ? verify.digest.slice(0, 7) : "no-digest";
	return `last recorded verify ${verify.ok ? "passed" : "failed"} (${digest}; historical, may be stale)`;
}

function guidanceLine(soft: SoftSignals): string {
	if (soft.reasons.length > 0) {
		const extra = soft.nearContext ? " Wrap up or suggest /compact-now." : "";
		return `Guidance [soft: ${soft.reasons.join(", ")}]: Stop repeating steps. Check the evidence, change approach or report the blocker.${extra}`;
	}
	return "Inspect the minimum needed. For requested changes, edit one thing, then verify. Report only observed results and say what remains unchecked.";
}

export interface BuildContextOptions {
	state: PacingState;
	config: PacingConfig;
	branch: readonly unknown[];
	contextPercent?: number;
	budget?: number;
}

/**
 * Build one bounded ephemeral background message (<= 850 chars) for local trusted models.
 * Includes goal, active/next task, observed read/edit progress and failures, historical
 * verify status, and concise action guidance.
 */
export function buildPacingContext(options: BuildContextOptions): string {
	const limit = Math.max(120, Math.min(MAX_CONTEXT_CHARS, options.budget ?? MAX_CONTEXT_CHARS));
	const { state, config, branch, contextPercent } = options;
	const todos = readTodos(branch);
	const verify = latestVerifyOutcome(branch);
	const soft = evaluateSoftSignals(state, config, contextPercent);

	const header = "Work so far (background only)";
	const progressParts = [
		`turn ${state.turns}/${config.maxTurns}`,
		`explore ${state.consecutiveReads}/${config.maxReads}`,
		`errors ${state.consecutiveErrors}/${config.maxErrors}`,
	];
	if (state.lastTool) progressParts.push(`last ${state.lastTool.name} ${state.lastTool.ok ? "ok" : "error"}`);
	if (typeof contextPercent === "number" && Number.isFinite(contextPercent)) {
		progressParts.push(`ctx ${Math.round(contextPercent)}%`);
	}
	const progressLine = `Progress: ${progressParts.join(" · ")}`;
	const guide = guidanceLine(soft);

	const stepText = taskSummary(todos);
	const checkText = verifySummary(verify);

	const render = (goalCap: number, maxRead: number, maxEdit: number, includeChecks: boolean, includeStep: boolean): string => {
		const lines: string[] = [header];
		if (state.goal && goalCap > 0) lines.push(`Goal: ${capChars(state.goal, goalCap)}`);
		if (includeStep && stepText) lines.push(`Step: ${stepText}`);
		lines.push(progressLine);
		if (maxRead > 0 && state.readPaths.length > 0) {
			lines.push(`Read: ${state.readPaths.slice(-maxRead).join(", ")}`);
		}
		if (maxEdit > 0 && state.editPaths.length > 0) {
			lines.push(`Edited: ${state.editPaths.slice(-maxEdit).join(", ")}`);
		}
		if (includeChecks && checkText) lines.push(`Checks: ${checkText}`);
		lines.push(guide);
		return lines.join("\n");
	};

	let goalCap = MAX_GOAL_CHARS;
	let maxRead = state.readPaths.length;
	let maxEdit = state.editPaths.length;
	let includeChecks = Boolean(checkText);
	let includeStep = Boolean(stepText);

	let text = render(goalCap, maxRead, maxEdit, includeChecks, includeStep);
	while (text.length > limit && (maxRead > 0 || maxEdit > 0)) {
		if (maxRead >= maxEdit && maxRead > 0) maxRead--;
		else if (maxEdit > 0) maxEdit--;
		text = render(goalCap, maxRead, maxEdit, includeChecks, includeStep);
	}
	if (text.length > limit && goalCap > 80) {
		goalCap = 80;
		text = render(goalCap, maxRead, maxEdit, includeChecks, includeStep);
	}
	if (text.length > limit && includeChecks) {
		includeChecks = false;
		text = render(goalCap, maxRead, maxEdit, includeChecks, includeStep);
	}
	if (text.length > limit && includeStep) {
		includeStep = false;
		text = render(goalCap, maxRead, maxEdit, includeChecks, includeStep);
	}
	if (text.length > limit) {
		text = capChars(text, limit);
	}
	return text;
}

export function isPacingMessage(message: unknown): boolean {
	return isRecord(message) && message.role === "custom" && message.customType === PACING_CUSTOM_TYPE;
}

/**
 * Splice one ephemeral pacing message before the last user message (or right after
 * the latest compactionSummary, else at index 0), stripping any earlier pacing message.
 */
export function injectPacingContext<T>(messages: readonly T[], text: string | undefined): T[] {
	const stripped = messages.filter((m) => !isPacingMessage(m));
	if (!text) return stripped.length === messages.length ? (messages as T[]) : stripped;

	let at = -1;
	for (let i = stripped.length - 1; i >= 0; i--) {
		const m = stripped[i];
		if (isRecord(m) && m.role === "user") {
			at = i;
			break;
		}
	}
	if (at < 0) {
		for (let i = stripped.length - 1; i >= 0; i--) {
			const m = stripped[i];
			if (isRecord(m) && m.role === "compactionSummary") {
				at = i + 1;
				break;
			}
		}
	}
	if (at < 0) at = 0;

	const ref = stripped[at] ?? stripped[at - 1];
	const timestamp = isRecord(ref) && typeof ref.timestamp === "number" ? ref.timestamp : Date.now();
	const custom = {
		role: "custom",
		customType: PACING_CUSTOM_TYPE,
		content: text,
		display: false,
		details: {},
		timestamp,
	} as unknown as T;

	return [...stripped.slice(0, at), custom, ...stripped.slice(at)];
}

/** Format human-readable /pace status output. */
export function formatPacingStatus(
	state: PacingState,
	config: PacingConfig,
	branch: readonly unknown[],
	contextEstimate?: ContextEstimate,
): string {
	const lines: string[] = [];
	lines.push(`Pacing: ${config.enabled ? "enabled" : "disabled"}`);
	if (state.goal) lines.push(`Goal: ${state.goal}`);
	lines.push(
		`Progress: turns ${state.turns}/${config.maxTurns} · errors ${state.consecutiveErrors}/${config.maxErrors} · explore ${state.consecutiveReads}/${config.maxReads}`,
	);
	if (state.lastTool) lines.push(`Last tool: ${state.lastTool.name} (${state.lastTool.ok ? "ok" : "error"})`);
	if (state.readPaths.length) lines.push(`Read: ${state.readPaths.join(", ")}`);
	if (state.editPaths.length) lines.push(`Edited: ${state.editPaths.join(", ")}`);
	const step = taskSummary(readTodos(branch));
	if (step) lines.push(`Tasks: ${step}`);
	const verify = verifySummary(latestVerifyOutcome(branch));
	if (verify) lines.push(`Checks: ${verify}`);
	if (contextEstimate) {
		const approx = contextEstimate.source === "estimate" ? "~" : "";
		lines.push(`Context: ${approx}${Math.round(contextEstimate.percent)}% (soft ${config.softPercent}% / stop ${config.stopPercent}%)`);
	} else {
		lines.push(`Context: unavailable (soft ${config.softPercent}% / stop ${config.stopPercent}%)`);
	}
	const pressure = Boolean(
		(state.pauseReason && /context|compact/i.test(state.pauseReason)) ||
			(contextEstimate && contextEstimate.percent >= config.softPercent),
	);
	if (state.pauseReason) lines.push(`Paused: ${state.pauseReason}`);
	if (pressure) {
		lines.push("Next: run /compact-now then /pace resume.");
	} else if (state.pauseReason) {
		lines.push("Next: run /pace resume (when idle) or /pace reset.");
	}
	return lines.join("\n");
}
