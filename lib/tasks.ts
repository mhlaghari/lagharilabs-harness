/**
 * Native task list for LLH: pure state, validation, persistence replay,
 * widget rendering and model-facing snapshot text. extensions/tasks.ts wires Pi.
 */

import { createHash } from "node:crypto";
import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";

export const TASKS_ENTRY = "llh-tasks";
export const LEGACY_TASKS_ENTRY = "rpiv-todo-state";
export const SNAPSHOT_CLOSE = "</llh-tasks>";

export const MAX_TASKS = 40;
export const MAX_CONTENT = 180;
export const DEFAULT_MAX_ROWS = 5;
export const HARD_MAX_ROWS = 10;
export const SNAPSHOT_BUDGET = 1400;

export const TASK_STATUSES = ["pending", "in_progress", "completed", "cancelled"] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];
export const TASK_PRIORITIES = ["high", "medium", "low"] as const;
export type TaskPriority = (typeof TASK_PRIORITIES)[number];

export interface Task {
	content: string;
	status: TaskStatus;
	priority: TaskPriority;
}

export interface TaskSnapshotData {
	todos: Task[];
}

export type TaskColor = "accent" | "success" | "error" | "warning" | "muted" | "dim";

export interface TaskColorizer {
	fg(color: TaskColor, text: string): string;
}

export interface TaskStatusStyle {
	glyph: string;
	color: TaskColor;
}

export const TASK_STATUS_STYLE: Record<TaskStatus, TaskStatusStyle> = {
	pending: { glyph: "○", color: "muted" },
	in_progress: { glyph: "◐", color: "accent" },
	completed: { glyph: "✓", color: "success" },
	cancelled: { glyph: "✗", color: "error" },
};

export const TASK_PRIORITY_COLOR: Record<TaskPriority, TaskColor> = {
	high: "warning",
	medium: "muted",
	low: "dim",
};

export type TodosResult = { ok: true; todos: Task[] } | { ok: false; error: string };
export type ChangeResult = { ok: true; todos: Task[]; changed: boolean } | { ok: false; error: string };

const ANSI_PATTERN = /\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)|[@-Z\\-_])/g;

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isStatus(value: unknown): value is TaskStatus {
	return typeof value === "string" && (TASK_STATUSES as readonly string[]).includes(value);
}

function isPriority(value: unknown): value is TaskPriority {
	return typeof value === "string" && (TASK_PRIORITIES as readonly string[]).includes(value);
}

/** Strip ANSI, control characters and line breaks, then collapse whitespace and trim. */
export function tidyText(raw: string): string {
	return raw
		.replace(ANSI_PATTERN, "")
		.replace(/[\t\n\r\f\v]/g, " ")
		.replace(/[\u0000-\u001f\u007f-\u009f]/g, "")
		.replace(/\s+/g, " ")
		.trim();
}

/** Cap plain text to MAX_CONTENT UTF-16 code units without splitting surrogate pairs. */
function capContent(text: string): string {
	if (text.length <= MAX_CONTENT) return text;
	let out = "";
	for (const ch of text) {
		if (out.length + ch.length > MAX_CONTENT - 1) break;
		out += ch;
	}
	return `${out.trimEnd()}…`;
}

/** Validate and normalize a complete todo array from the tool or a session snapshot. */
export function validateTodos(value: unknown): TodosResult {
	if (!Array.isArray(value)) return { ok: false, error: "todos must be an array." };
	if (value.length > MAX_TASKS) return { ok: false, error: `Too many tasks (${value.length}); the limit is ${MAX_TASKS}.` };
	const todos: Task[] = [];
	const seen = new Set<string>();
	let inProgress = 0;
	for (let i = 0; i < value.length; i++) {
		const raw = value[i];
		const where = `Task ${i + 1}`;
		if (!isRecord(raw)) return { ok: false, error: `${where} must be an object.` };
		if (typeof raw.content !== "string") return { ok: false, error: `${where} needs text.` };
		const content = tidyText(raw.content);
		if (!content) return { ok: false, error: `${where} needs text.` };
		if (content.length > MAX_CONTENT) {
			return { ok: false, error: `${where} is longer than ${MAX_CONTENT} characters.` };
		}
		const key = content.toLowerCase();
		if (seen.has(key)) return { ok: false, error: `Duplicate task: ${content.slice(0, 48)}` };
		if (!isStatus(raw.status)) return { ok: false, error: `${where} has an invalid status.` };
		let priority: TaskPriority = "medium";
		if (raw.priority !== undefined) {
			if (!isPriority(raw.priority)) return { ok: false, error: `${where} has an invalid priority.` };
			priority = raw.priority;
		}
		if (raw.status === "in_progress") inProgress++;
		if (inProgress > 1) return { ok: false, error: "Only one task can be in_progress." };
		seen.add(key);
		todos.push({ content, status: raw.status, priority });
	}
	return { ok: true, todos };
}

/** Parse a persisted { todos } snapshot; undefined when it is not valid. */
export function parseSnapshot(data: unknown): Task[] | undefined {
	if (!isRecord(data) || !("todos" in data)) return undefined;
	const result = validateTodos(data.todos);
	return result.ok ? result.todos : undefined;
}

/**
 * Convert a legacy rpiv-todo-state entry { tasks: [{ subject, status }] }.
 * Deleted tasks are omitted; malformed rows are skipped; extra in_progress rows
 * are demoted so the result meets the native invariants.
 */
export function importLegacy(data: unknown): Task[] | undefined {
	if (!isRecord(data) || !Array.isArray(data.tasks)) return undefined;
	const todos: Task[] = [];
	const seen = new Set<string>();
	let hasInProgress = false;
	for (const raw of data.tasks) {
		if (todos.length >= MAX_TASKS) break;
		if (!isRecord(raw)) continue;
		if (raw.status === "deleted") continue;
		if (typeof raw.subject !== "string") continue;
		let content = tidyText(raw.subject);
		if (!content) continue;
		if (content.length > MAX_CONTENT) content = capContent(content);
		const key = content.toLowerCase();
		if (seen.has(key)) continue;
		seen.add(key);
		let status: TaskStatus = "pending";
		if (raw.status === "in_progress") {
			if (!hasInProgress) {
				status = "in_progress";
				hasInProgress = true;
			}
		} else if (raw.status === "completed") {
			status = "completed";
		} else if (raw.status === "cancelled") {
			status = "cancelled";
		}
		todos.push({ content, status, priority: "medium" });
	}
	return todos;
}

/**
 * Read the latest valid native snapshot from branch entries (including an empty
 * list). Only when no native snapshot exists, import the latest legacy
 * rpiv-todo-state entry.
 */
export function readTodos(entries: readonly unknown[]): Task[] {
	for (let i = entries.length - 1; i >= 0; i--) {
		const entry = entries[i];
		if (!isRecord(entry) || entry.type !== "custom" || entry.customType !== TASKS_ENTRY) continue;
		const todos = parseSnapshot(entry.data);
		if (todos) return todos;
	}
	for (let i = entries.length - 1; i >= 0; i--) {
		const entry = entries[i];
		if (!isRecord(entry) || entry.type !== "custom" || entry.customType !== LEGACY_TASKS_ENTRY) continue;
		const todos = importLegacy(entry.data);
		if (todos) return todos;
	}
	return [];
}

export function sameTasks(a: readonly Task[], b: readonly Task[]): boolean {
	if (a.length !== b.length) return false;
	for (let i = 0; i < a.length; i++) {
		if (a[i].content !== b[i].content || a[i].status !== b[i].status || a[i].priority !== b[i].priority) return false;
	}
	return true;
}

/** Add a pending medium-priority task after validation. */
export function addTask(todos: readonly Task[], raw: unknown): ChangeResult {
	if (typeof raw !== "string") return { ok: false, error: "Task text must be a string." };
	const content = tidyText(raw);
	if (!content) return { ok: false, error: "Task text is empty." };
	if (content.length > MAX_CONTENT) return { ok: false, error: `Task text is longer than ${MAX_CONTENT} characters.` };
	if (todos.length >= MAX_TASKS) return { ok: false, error: `Task list is full (${MAX_TASKS} items).` };
	const key = content.toLowerCase();
	if (todos.some((t) => t.content.toLowerCase() === key)) return { ok: false, error: "A task with that text already exists." };
	return { ok: true, todos: [...todos, { content, status: "pending", priority: "medium" }], changed: true };
}

function indexError(todos: readonly Task[], index: number): string | undefined {
	if (!Number.isInteger(index) || index < 1 || index > todos.length) {
		return todos.length ? `Task ${index} does not exist (choose 1-${todos.length}).` : "The task list is empty.";
	}
	return undefined;
}

/** Start task N (one-based, original order), demoting any previous in_progress task. */
export function startTask(todos: readonly Task[], index: number): ChangeResult {
	const error = indexError(todos, index);
	if (error) return { ok: false, error };
	let changed = false;
	const next = todos.map((task, i) => {
		if (i === index - 1) {
			if (task.status === "in_progress") return { ...task };
			changed = true;
			return { ...task, status: "in_progress" as const };
		}
		if (task.status === "in_progress") {
			changed = true;
			return { ...task, status: "pending" as const };
		}
		return { ...task };
	});
	return { ok: true, todos: next, changed };
}

export function setTaskStatus(
	todos: readonly Task[],
	index: number,
	status: "completed" | "cancelled",
): ChangeResult {
	const error = indexError(todos, index);
	if (error) return { ok: false, error };
	let changed = false;
	const next = todos.map((task, i) => {
		if (i === index - 1 && task.status !== status) {
			changed = true;
			return { ...task, status };
		}
		return { ...task };
	});
	return { ok: true, todos: next, changed };
}

export function clearTasks(todos: readonly Task[]): { ok: true; todos: Task[]; changed: boolean } {
	return { ok: true, todos: [], changed: todos.length > 0 };
}

/** task maxRows config: default 5, clamped to 1..10. */
export function clampMaxRows(value: unknown): number {
	const raw = typeof value === "number" && Number.isFinite(value) ? Math.floor(value) : DEFAULT_MAX_ROWS;
	return Math.max(1, Math.min(HARD_MAX_ROWS, raw));
}

/** Short deterministic hash of the normalized full task list. */
export function taskHash(todos: readonly Task[]): string {
	const canonical = todos.map((t) => [t.content, t.status, t.priority]);
	return createHash("sha256").update(JSON.stringify(canonical)).digest("hex").slice(0, 8);
}

function snapshotOpen(hash: string): string {
	return `<llh-tasks hash="${hash}">`;
}

function formatTaskLine(task: Task, index: number): string {
	return `${index + 1}. [${task.status}] ${task.priority} · ${task.content}`;
}

/** Full task list for explicit todowrite({}) reads, preserving original 1-based indices. */
export function taskReadSnapshot(todos: readonly Task[]): string {
	const open = snapshotOpen(taskHash(todos));
	if (todos.length === 0) return `${open}\nTask list is empty.\n${SNAPSHOT_CLOSE}`;
	const done = todos.filter((t) => t.status === "completed").length;
	const lines = todos.map((task, i) => formatTaskLine(task, i));
	return `${open}\nTask list ${done}/${todos.length} done (1-based; full list):\n${lines.join("\n")}\n${SNAPSHOT_CLOSE}`;
}

/**
 * Concise bounded task snapshot for updates and context injection.
 * Prioritizes active items (in_progress, then pending, then finished) while
 * preserving original 1-based indices, and embeds the full-list hash so changes
 * in hidden rows invalidate.
 */
export function taskSnapshot(todos: readonly Task[], budget = SNAPSHOT_BUDGET): string {
	const open = snapshotOpen(taskHash(todos));
	if (todos.length === 0) return `${open}\nTask list is empty.\n${SNAPSHOT_CLOSE}`;
	const done = todos.filter((t) => t.status === "completed").length;
	const head = `${open}\nTask list ${done}/${todos.length} done (1-based; omit todos in todowrite for full list):`;
	const tail = `\n${SNAPSHOT_CLOSE}`;
	const order: number[] = [];
	for (const status of ["in_progress", "pending", "completed", "cancelled"] as const) {
		for (let i = 0; i < todos.length; i++) {
			if (todos[i].status === status) order.push(i);
		}
	}
	const render = (indices: readonly number[]): string => {
		const hidden = todos.length - indices.length;
		const body = indices.length ? `\n${indices.map((i) => formatTaskLine(todos[i], i)).join("\n")}` : "";
		const footer = hidden > 0 ? `\n… +${hidden} more` : "";
		return `${head}${body}${footer}${tail}`;
	};
	const selected: number[] = [];
	for (const idx of order) {
		const next = [...selected, idx].sort((a, b) => a - b);
		if (render(next).length > budget) break;
		selected.length = 0;
		selected.push(...next);
	}
	return render(selected);
}

/** Text of one message for snapshot detection (string content or text blocks). */
export function messageText(message: unknown): string {
	if (!isRecord(message)) return "";
	const content = message.content;
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	const parts: string[] = [];
	for (const part of content) {
		if (isRecord(part) && part.type === "text" && typeof part.text === "string") parts.push(part.text);
	}
	return parts.join("\n");
}

const TRUSTED_SNAPSHOT_RE = /^(?:Task list [^\n]+\n)?<llh-tasks hash="([0-9a-f]{8})">\n[\s\S]*\n<\/llh-tasks>$/;

function isTrustedSnapshotMessage(message: unknown): boolean {
	if (!isRecord(message)) return false;
	if (message.role === "toolResult") return message.toolName === "todowrite" && message.isError !== true;
	if (message.role === "custom") return message.customType === TASKS_ENTRY;
	return false;
}

/** Hash from the latest trusted todowrite toolResult or llh-tasks custom snapshot. */
export function latestSnapshotHash(messages: readonly unknown[]): string | undefined {
	for (let i = messages.length - 1; i >= 0; i--) {
		const message = messages[i];
		if (!isTrustedSnapshotMessage(message)) continue;
		const match = TRUSTED_SNAPSHOT_RE.exec(messageText(message));
		if (match) return match[1];
	}
	return undefined;
}

/** Index of the last real user prompt, or -1. */
export function lastUserIndex(messages: readonly unknown[]): number {
	for (let i = messages.length - 1; i >= 0; i--) {
		const message = messages[i];
		if (isRecord(message) && message.role === "user") return i;
	}
	return -1;
}

/**
 * Insertion index for a context snapshot: before the last user prompt when one
 * exists, otherwise right after compactionSummary (before assistant/tool pairs)
 * for split-turn compactions without a retained user message.
 */
export function contextInsertIndex(messages: readonly unknown[]): number {
	const userIdx = lastUserIndex(messages);
	if (userIdx >= 0) return userIdx;
	for (let i = messages.length - 1; i >= 0; i--) {
		const message = messages[i];
		if (isRecord(message) && message.role === "compactionSummary") return i + 1;
	}
	return -1;
}

/** Full list for /todos, one-based in original order. */
export function taskListText(todos: readonly Task[]): string {
	if (todos.length === 0) return "No tasks. Use /todos add <text>.";
	const done = todos.filter((t) => t.status === "completed").length;
	const lines = [`Tasks ${done}/${todos.length}`];
	todos.forEach((task, i) => {
		const style = TASK_STATUS_STYLE[task.status];
		lines.push(`${i + 1}. ${style.glyph} [${task.status}] ${task.priority} · ${task.content}`);
	});
	return lines.join("\n");
}

function renderTaskRow(task: Task, width: number, colors: TaskColorizer): string {
	const style = TASK_STATUS_STYLE[task.status];
	const leftWidth = visibleWidth(`  ${style.glyph} `);
	const suffixPlain = ` · ${task.priority}`;
	let contentWidth = width - leftWidth - visibleWidth(suffixPlain);
	const showSuffix = contentWidth >= 4;
	if (!showSuffix) contentWidth = width - leftWidth;
	if (contentWidth < 1) return truncateToWidth(`  ${style.glyph} ${task.content}${suffixPlain}`, width, "…");
	const content = truncateToWidth(task.content, contentWidth, "…");
	const suffix = showSuffix ? ` · ${colors.fg(TASK_PRIORITY_COLOR[task.priority], task.priority)}` : "";
	return `  ${colors.fg(style.color, style.glyph)} ${content}${suffix}`;
}

function finishedSummary(finished: readonly Task[], width: number, colors: TaskColorizer): string {
	const done = finished.filter((t) => t.status === "completed").length;
	const cancelled = finished.filter((t) => t.status === "cancelled").length;
	const parts: string[] = [];
	if (done) parts.push(`${colors.fg("success", TASK_STATUS_STYLE.completed.glyph)} ${done} done`);
	if (cancelled) parts.push(`${colors.fg("error", TASK_STATUS_STYLE.cancelled.glyph)} ${cancelled} cancelled`);
	return truncateToWidth(`  ${parts.join(" · ")}`, width, "…");
}

/**
 * Widget lines: header done/total, active tasks first (in_progress then pending),
 * priorities, clipped content, "+N hidden" overflow and a collapsed finished
 * summary unless expanded.
 */
export function taskWidgetLines(
	todos: readonly Task[],
	width: number,
	maxRows: number,
	colors: TaskColorizer,
	collapseFinished = true,
): string[] {
	if (todos.length === 0 || width < 12) return [];
	const limit = clampMaxRows(maxRows);
	const done = todos.filter((t) => t.status === "completed").length;
	const lines: string[] = [];
	lines.push(truncateToWidth(` ${colors.fg(done === todos.length ? "success" : "accent", `Tasks ${done}/${todos.length}`)}`, width, "…"));

	const active = [
		...todos.filter((t) => t.status === "in_progress"),
		...todos.filter((t) => t.status === "pending"),
	];
	const finished = [
		...todos.filter((t) => t.status === "completed"),
		...todos.filter((t) => t.status === "cancelled"),
	];
	const ordered = collapseFinished ? active : [...active, ...finished];
	const visible = ordered.slice(0, limit);
	for (const task of visible) lines.push(renderTaskRow(task, width, colors));
	const hidden = ordered.length - visible.length;
	if (hidden > 0) {
		lines.push(truncateToWidth(`  ${colors.fg("dim", `+${hidden} hidden`)}`, width, "…"));
	}
	if (collapseFinished && finished.length > 0) lines.push(finishedSummary(finished, width, colors));
	return lines;
}
