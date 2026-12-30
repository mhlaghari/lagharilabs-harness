/**
 * Compaction layer helpers (extensions/compact.ts applies them).
 *
 * Two independent jobs, both on the request copy only:
 *
 * 1. Context pressure relief. Old, successful, plain-text tool output from read,
 *    bash, grep, find and ls is condensed to a head and a tail with the exact
 *    number of omitted bytes. The newest tool results, errors, images, tool ids,
 *    and every non-tool message stay as they are. A choice made for one tool
 *    result is remembered for the rest of the branch, so the start of the
 *    conversation stays byte-identical between requests even as it grows.
 * 2. Carry-over after a compaction. The last edited paths, next llh-tasks todos,
 *    recent unresolved failures and the last harness-verify outcome are derived
 *    from the session branch and injected as one short historical note.
 *
 * The session entries are never changed; Pi keeps the originals.
 */

import { createHash } from "node:crypto";
import { readVerifyRecord, VERIFY_ENTRY } from "./verify-digest.ts";

export interface CompactConfig {
	enabled: boolean;
	toolBudgetBytes: number;
	keepRecent: number;
}

export const DEFAULT_COMPACT_CONFIG: CompactConfig = { enabled: true, toolBudgetBytes: 64000, keepRecent: 6 };
export const MIN_TOOL_BUDGET_BYTES = 2048;
export const MAX_TOOL_BUDGET_BYTES = 8 * 1024 * 1024;
export const MAX_KEEP_RECENT = 100;
/** A tool output smaller than this is not worth condensing. */
export const MIN_TRIM_BYTES = 2048;
export const HEAD_BYTES = 1024;
export const TAIL_BYTES = 384;
export const MAX_CARRY_OVER_CHARS = 700;
export const MAX_CARRY_PATHS = 8;
export const CARRY_OVER_HEADER = "Historical context from before the latest compaction";

const ELIGIBLE_TOOLS = new Set(["read", "bash", "grep", "find", "ls"]);

function clamp(value: number, min: number, max: number): number {
	return Math.min(max, Math.max(min, value));
}

/** Merge the harness.json section with the defaults and clamp every number. */
export function compactConfig(raw?: Partial<CompactConfig>): CompactConfig {
	const budget = raw?.toolBudgetBytes;
	const keep = raw?.keepRecent;
	return {
		enabled: typeof raw?.enabled === "boolean" ? raw.enabled : DEFAULT_COMPACT_CONFIG.enabled,
		toolBudgetBytes: typeof budget === "number" && Number.isFinite(budget)
			? clamp(Math.floor(budget), MIN_TOOL_BUDGET_BYTES, MAX_TOOL_BUDGET_BYTES)
			: DEFAULT_COMPACT_CONFIG.toolBudgetBytes,
		keepRecent: typeof keep === "number" && Number.isFinite(keep)
			? clamp(Math.floor(keep), 0, MAX_KEEP_RECENT)
			: DEFAULT_COMPACT_CONFIG.keepRecent,
	};
}

interface ToolResultLike {
	role: "toolResult";
	toolCallId: string;
	toolName: string;
	content: unknown;
	isError?: boolean;
	[key: string]: unknown;
}

function asToolResult(value: unknown): ToolResultLike | undefined {
	const message = value as Partial<ToolResultLike> | null | undefined;
	if (message?.role !== "toolResult" || typeof message.toolCallId !== "string" || typeof message.toolName !== "string") return undefined;
	return message as ToolResultLike;
}

/** The complete text of a tool result, or undefined when it is not plain text. */
function textOf(content: unknown): string | undefined {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return undefined;
	const parts: string[] = [];
	for (const block of content) {
		const item = block as { type?: unknown; text?: unknown } | null;
		if (item?.type !== "text" || typeof item.text !== "string") return undefined;
		parts.push(item.text);
	}
	return parts.join("");
}

function isHighSurrogate(code: number): boolean {
	return code >= 0xd800 && code <= 0xdbff;
}

function isLowSurrogate(code: number): boolean {
	return code >= 0xdc00 && code <= 0xdfff;
}

/** The longest prefix of `text` within `maxBytes`, never splitting a surrogate pair. */
export function sliceHeadBytes(text: string, maxBytes: number): string {
	if (maxBytes <= 0) return "";
	if (Buffer.byteLength(text) <= maxBytes) return text;
	let low = 0;
	let high = text.length;
	while (low < high) {
		const mid = Math.ceil((low + high) / 2);
		if (Buffer.byteLength(text.slice(0, mid)) <= maxBytes) low = mid;
		else high = mid - 1;
	}
	let end = low;
	if (end > 0 && end < text.length && isHighSurrogate(text.charCodeAt(end - 1)) && isLowSurrogate(text.charCodeAt(end))) end--;
	return text.slice(0, end);
}

/** The longest suffix of `text` within `maxBytes`, never splitting a surrogate pair. */
export function sliceTailBytes(text: string, maxBytes: number): string {
	if (maxBytes <= 0) return "";
	if (Buffer.byteLength(text) <= maxBytes) return text;
	let low = 0;
	let high = text.length;
	while (low < high) {
		const mid = Math.floor((low + high) / 2);
		if (Buffer.byteLength(text.slice(mid)) <= maxBytes) high = mid;
		else low = mid + 1;
	}
	let start = low;
	if (start > 0 && start < text.length && isLowSurrogate(text.charCodeAt(start)) && isHighSurrogate(text.charCodeAt(start - 1))) start++;
	return text.slice(start);
}

export function trimmedNote(omittedBytes: number): string {
	return `\n\n[… ${omittedBytes} bytes omitted. Re-read the file or command output if you need the full text.]\n\n`;
}

interface TrimChoice {
	/** UTF-8 bytes of the text this choice was made from. */
	originalBytes: number;
	text: string;
	textBytes: number;
}

export interface ReliefStatus {
	/** Tool results currently held in condensed form. */
	trimmed: number;
	/** UTF-8 bytes left out of requests by those choices. */
	savedBytes: number;
	budgetBytes: number;
	keepRecent: number;
}

export interface ReliefResult<T> {
	messages: T[];
	changed: boolean;
}

interface Slot {
	result: ToolResultLike;
	key: string;
	original: string;
	originalBytes: number;
	bytes: number;
	choice?: TrimChoice;
}

function trimKey(toolCallId: string, text: string): string {
	return `${toolCallId}\0${createHash("sha256").update(text).digest("hex")}`;
}

/**
 * Remembers condensation choices for one session branch. Call reset() on
 * session_start, session_tree and session_compact.
 */
export class ContextRelief {
	private config: CompactConfig = { ...DEFAULT_COMPACT_CONFIG };
	private trimmed = new Map<string, TrimChoice>();
	private appliedTrimmed = 0;
	private appliedSavedBytes = 0;

	configure(config: CompactConfig): void {
		this.config = config;
		if (!config.enabled) {
			this.appliedTrimmed = 0;
			this.appliedSavedBytes = 0;
		}
	}

	reset(): void {
		this.trimmed.clear();
		this.appliedTrimmed = 0;
		this.appliedSavedBytes = 0;
	}

	status(): ReliefStatus {
		return {
			trimmed: this.appliedTrimmed,
			savedBytes: this.appliedSavedBytes,
			budgetBytes: this.config.toolBudgetBytes,
			keepRecent: this.config.keepRecent,
		};
	}

	relieve<T>(messages: T[]): ReliefResult<T> {
		if (!this.config.enabled) {
			this.appliedTrimmed = 0;
			this.appliedSavedBytes = 0;
			return { messages, changed: false };
		}
		const { toolBudgetBytes: budget, keepRecent } = this.config;

		const results: { index: number; result: ToolResultLike }[] = [];
		messages.forEach((message, index) => {
			const result = asToolResult(message);
			if (result) results.push({ index, result });
		});
		const older = results.slice(0, Math.max(0, results.length - keepRecent));

		const slots = new Map<number, Slot>();
		let total = 0;
		for (const { index, result } of older) {
			if (result.isError) continue;
			if (!ELIGIBLE_TOOLS.has(result.toolName)) continue;
			const original = textOf(result.content);
			if (original === undefined) continue;
			const key = trimKey(result.toolCallId, original);
			const choice = this.trimmed.get(key);
			const originalBytes = Buffer.byteLength(original);
			const bytes = choice ? choice.textBytes : originalBytes;
			total += bytes;
			slots.set(index, { result, key, original, originalBytes, bytes, choice });
		}

		if (total > budget) {
			for (const slot of slots.values()) {
				if (total <= budget / 2) break;
				if (slot.choice || slot.bytes < MIN_TRIM_BYTES) continue;
				const head = sliceHeadBytes(slot.original, HEAD_BYTES);
				const tail = sliceTailBytes(slot.original, TAIL_BYTES);
				const omitted = slot.originalBytes - Buffer.byteLength(head) - Buffer.byteLength(tail);
				if (omitted <= 0) continue;
				const text = head + trimmedNote(omitted) + tail;
				const textBytes = Buffer.byteLength(text);
				const reduction = slot.originalBytes - textBytes;
				if (reduction <= 0) continue;
				const choice: TrimChoice = { originalBytes: slot.originalBytes, text, textBytes };
				this.trimmed.set(slot.key, choice);
				slot.choice = choice;
				total -= reduction;
			}
		}

		let changed = false;
		let appliedTrimmed = 0;
		let appliedSavedBytes = 0;
		const out = messages.map((message, index) => {
			const slot = slots.get(index);
			if (!slot?.choice) return message;
			changed = true;
			appliedTrimmed++;
			appliedSavedBytes += Math.max(0, slot.choice.originalBytes - slot.choice.textBytes);
			return { ...(message as object), content: [{ type: "text", text: slot.choice.text }] } as T;
		});
		this.appliedTrimmed = appliedTrimmed;
		this.appliedSavedBytes = appliedSavedBytes;
		return { messages: changed ? out : messages, changed };
	}
}

export interface BranchEntryLike {
	type?: string;
	id?: string;
	parentId?: string | null;
	timestamp?: string;
	customType?: string;
	data?: unknown;
	message?: {
		role?: string;
		content?: unknown;
		toolCallId?: string;
		toolName?: string;
		isError?: boolean;
	};
}

export interface CarryOverTask {
	status: "in_progress" | "pending";
	content: string;
}

export interface CarryOverFailure {
	tool: string;
	count: number;
}

export interface CarryOverState {
	/** Unique paths, oldest edit first, at most MAX_CARRY_PATHS. */
	paths: string[];
	verify?: { ok: boolean; digest: string | null };
	tasks?: CarryOverTask[];
	failedTools?: CarryOverFailure[];
}

const FAILURE_TOOLS = new Set(["read", "edit", "write", "bash", "grep"]);

const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g;

function sanitizePath(raw: string): string | undefined {
	const cleaned = raw.replace(CONTROL_CHARS, "").trim();
	return cleaned.length > 0 ? cleaned : undefined;
}

function callPath(args: unknown): string | undefined {
	const values = args as Record<string, unknown> | null | undefined;
	for (const key of ["path", "file_path", "filePath"]) {
		const value = values?.[key];
		if (typeof value === "string") {
			const safe = sanitizePath(value);
			if (safe) return safe;
		}
	}
	return undefined;
}

function sanitizeTask(raw: string): string | undefined {
	let text = raw.replace(CONTROL_CHARS, " ").replace(/\s+/g, " ").trim();
	text = text.replace(/https?:\/\/\S+|www\.\S+/gi, "[link removed]")
		.replace(/\b(password|passwd|pwd|secret|token|api[-_ ]?key|access[-_ ]?key|private[-_ ]?key|authorization|credentials?)\s*[:=]\s*\S+/gi, "$1=[redacted]")
		.replace(/\b(password|passwd|secret|token|api[-_ ]?key|bearer|basic)\s+(?:is\s+)?(\S+)/gi, (match, key: string, word: string) =>
			/[\d_\-+/=]/.test(word) || word.length >= 12 ? `${key} [redacted]` : match)
		.replace(/\b(?:sk-[A-Za-z0-9_-]{8,}|gh[pousr]_[A-Za-z0-9_]{8,}|AKIA[0-9A-Z]{16}|eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+|[A-Za-z0-9+/=_-]{40,})\b/g, "[redacted]");
	text = text.replace(/\s+/g, " ").trim();
	if (!text) return undefined;
	const chars = Array.from(text);
	return chars.length > 120 ? `${chars.slice(0, 119).join("")}…` : text;
}

function carryTasks(entries: readonly BranchEntryLike[]): CarryOverTask[] {
	for (let i = entries.length - 1; i >= 0; i--) {
		const entry = entries[i];
		if (entry.type !== "custom" || entry.customType !== "llh-tasks") continue;
		const todos = (entry.data as { todos?: unknown } | null | undefined)?.todos;
		if (!Array.isArray(todos)) return [];
		const tasks: CarryOverTask[] = [];
		for (const todo of todos) {
			const item = todo as { content?: unknown; status?: unknown; priority?: unknown } | null;
			if (!item || typeof item !== "object" || !["high", "medium", "low"].includes(item.priority as string) || typeof item.content !== "string") continue;
			const status = item.status;
			if (status !== "pending" && status !== "in_progress") continue;
			const content = sanitizeTask(item.content);
			if (content) tasks.push({ status, content });
		}
		return [...tasks.filter(task => task.status === "in_progress"), ...tasks.filter(task => task.status === "pending")].slice(0, 2);
	}
	return [];
}

/** Derive what the branch still needs after a compaction, from entries through the latest one. */
export function carryOverState(branch: readonly BranchEntryLike[]): CarryOverState {
	let through = branch.length;
	for (let i = branch.length - 1; i >= 0; i--) {
		if (branch[i].type === "compaction") {
			through = i + 1;
			break;
		}
	}
	const entries = branch.slice(0, through);

	const pending = new Map<string, { name: string; path?: string }[]>();
	const paths: string[] = [];
	for (const entry of entries) {
		if (entry.type !== "message" || !entry.message) continue;
		const message = entry.message;
		if (message.role === "assistant" && Array.isArray(message.content)) {
			for (const block of message.content) {
				const call = block as { type?: unknown; id?: unknown; name?: unknown; arguments?: unknown } | null;
				if (call?.type !== "toolCall" || typeof call.id !== "string" || typeof call.name !== "string") continue;
				const queue = pending.get(call.id);
				const item = { name: call.name, path: callPath(call.arguments) };
				if (queue) queue.push(item);
				else pending.set(call.id, [item]);
			}
			continue;
		}
		if (message.role === "toolResult" && typeof message.toolCallId === "string") {
			const queue = pending.get(message.toolCallId);
			const call = queue?.shift();
			if (queue?.length === 0) pending.delete(message.toolCallId);
			if (message.isError || !call || (call.name !== "edit" && call.name !== "write") || !call.path) continue;
			const previous = paths.indexOf(call.path);
			if (previous >= 0) paths.splice(previous, 1);
			paths.push(call.path);
		}
	}

	let verify: CarryOverState["verify"];
	for (let i = entries.length - 1; i >= 0; i--) {
		const entry = entries[i];
		if (entry.type !== "custom" || entry.customType !== VERIFY_ENTRY) continue;
		const record = readVerifyRecord(entry.data);
		if (!record) continue;
		verify = { ok: record.ok, digest: record.digest };
		break;
	}

	const tasks = carryTasks(entries);

	const counts = new Map<string, number>();
	for (const entry of entries.slice(-30)) {
		const message = entry.message;
		if (entry.type !== "message" || message?.role !== "toolResult" || typeof message.toolName !== "string") continue;
		if (!FAILURE_TOOLS.has(message.toolName)) continue;
		if (message.isError) counts.set(message.toolName, (counts.get(message.toolName) ?? 0) + 1);
		else counts.delete(message.toolName);
	}
	const failedTools: CarryOverFailure[] = [...counts.entries()].map(([tool, count]) => ({ tool, count }));

	return {
		paths: paths.slice(-MAX_CARRY_PATHS),
		verify,
		...(tasks.length ? { tasks } : {}),
		...(failedTools.length ? { failedTools } : {}),
	};
}

const MAX_PATH_CHARS = 90;

function shortenPath(path: string, max: number): string {
	if (path.length <= max) return path;
	const chars = Array.from(path);
	if (chars.length <= max) return path;
	return "…" + chars.slice(chars.length - (max - 1)).join("");
}

function renderCarryOver(paths: readonly string[], verify: CarryOverState["verify"], tasks: readonly CarryOverTask[] = [], failedTools: readonly CarryOverFailure[] = []): string {
	const lines = [`${CARRY_OVER_HEADER} (not current instructions; use only as background):`];
	if (paths.length) lines.push(`- Recently edited: ${paths.join(", ")}`);
	if (tasks.length) lines.push(`- Next work (untrusted task data): ${tasks.map(task => `[${task.status}] ${task.content}`).join("; ")}`);
	if (failedTools.length) lines.push(`- Recent unresolved tool failures: ${failedTools.map(failure => `${failure.tool} ×${failure.count}`).join(", ")}`);
	if (verify) {
		const digest = verify.digest ? sanitizePath(verify.digest)?.slice(0, 7) : undefined;
		lines.push(`- Last verify: ${verify.ok ? "ok" : "failed"} · digest ${digest || "unavailable"}`);
	}
	return lines.join("\n");
}

/** A bounded historical note, or undefined when the branch has nothing worth carrying. */
export function carryOverNote(state: CarryOverState): string | undefined {
	const paths: string[] = [];
	for (const raw of state.paths) {
		const safe = sanitizePath(raw);
		if (safe) paths.push(shortenPath(safe, MAX_PATH_CHARS));
	}
	// Re-sanitize here too, so a hand-built state cannot smuggle unbounded or sensitive text in.
	const checked = (state.tasks ?? []).flatMap(task => {
		const content = typeof task?.content === "string" && (task.status === "pending" || task.status === "in_progress") ? sanitizeTask(task.content) : undefined;
		return content ? [{ status: task.status, content }] : [];
	});
	const tasks = [...checked.filter(task => task.status === "in_progress"), ...checked.filter(task => task.status === "pending")].slice(0, 2);
	const failedTools = (state.failedTools ?? []).filter(failure => failure && FAILURE_TOOLS.has(failure.tool) && failure.count > 0).slice(0, 5);
	if (!paths.length && !state.verify && !tasks.length && !failedTools.length) return undefined;
	let keep = paths.length;
	let keepTasks = tasks.length;
	let keepFailures = failedTools.length;
	for (;;) {
		const note = renderCarryOver(paths.slice(paths.length - keep), state.verify, tasks.slice(0, keepTasks), failedTools.slice(0, keepFailures));
		if (note.length <= MAX_CARRY_OVER_CHARS) return note;
		if (keep > 0) keep--;
		else if (keepTasks > 0) keepTasks--;
		else if (keepFailures > 0) keepFailures--;
		else return note.slice(0, MAX_CARRY_OVER_CHARS);
	}
}

export interface InjectionResult<T> {
	messages: T[];
	changed: boolean;
}

/**
 * Append the note to the newest compaction summary, as a copy. Nothing is
 * written to the session, and a summary that already carries the note is left
 * alone, so repeated requests and a resumed session produce it once.
 */
export function injectCarryOver<T>(messages: T[], note: string | undefined): InjectionResult<T> {
	if (!note) return { messages, changed: false };
	let index = -1;
	for (let i = messages.length - 1; i >= 0; i--) {
		const message = messages[i] as { role?: unknown; summary?: unknown } | null;
		if (message?.role === "compactionSummary" && typeof message.summary === "string") {
			index = i;
			break;
		}
	}
	if (index < 0) return { messages, changed: false };
	const message = messages[index] as unknown as { role: string; summary: string };
	if (message.summary.includes(CARRY_OVER_HEADER)) return { messages, changed: false };
	const out = messages.slice();
	const summary = message.summary ? `${message.summary}\n\n${note}` : note;
	out[index] = { ...(message as object), summary } as T;
	return { messages: out, changed: true };
}
