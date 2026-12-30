/**
 * Pure task-verification gate helpers shared by the tasks and verify extensions.
 * A todo whose content starts with "[check] " may only complete after a fresh,
 * successful verification with a real work-tree digest and nonempty checks.
 */

import type { Task } from "./tasks.ts";

export const TASK_PROOF_EVENT = "llh:task-proof";
export const CHECK_PREFIX = "[check] ";
export const MAX_PROOF_TASKS = 40;

export type ProofEvent =
	| { kind: "verified"; digest: string; checks: number }
	| { kind: "failed"; digest?: string | null }
	| { kind: "unknown"; digest?: string | null }
	| { kind: "stale"; digest?: string | null };

export interface ScreenOptions {
	requireVerification?: boolean;
	requested: ReadonlySet<string>;
	maxTasks?: number;
}

export interface ScreenResult {
	todos: Task[];
	requested: string[];
	blocked: string[];
	restored: string[];
	overflow: string[];
}

export interface ProofOutcome {
	todos: Task[];
	requested: string[];
	changed: boolean;
	promoted: string[];
	reopened: string[];
}

export interface ManualDoneCheck {
	blocked: boolean;
	key?: string;
	task?: Task;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isCheckTask(content: string): boolean {
	return content.slice(0, CHECK_PREFIX.length).toLowerCase() === CHECK_PREFIX;
}

export function taskKey(content: string): string {
	return content.toLowerCase();
}

export function realDigest(value: unknown): value is string {
	return typeof value === "string" && /^[a-f0-9]{40}$/.test(value);
}

/** Validate a bus payload; an invalid verified claim degrades to unknown. */
export function parseProofEvent(value: unknown): ProofEvent | undefined {
	if (!isRecord(value) || typeof value.kind !== "string") return undefined;
	if (value.kind === "verified") {
		const digest = realDigest(value.digest) ? value.digest : null;
		if (digest !== null && typeof value.checks === "number" && Number.isInteger(value.checks) && value.checks > 0) {
			return { kind: "verified", digest, checks: value.checks };
		}
		return { kind: "unknown", digest };
	}
	if (value.kind === "failed" || value.kind === "unknown" || value.kind === "stale") {
		return { kind: value.kind, digest: typeof value.digest === "string" ? value.digest : null };
	}
	return undefined;
}

/** Whether /todos done N must wait for /verify run instead of completing. */
export function checkManualDone(todos: readonly Task[], index: number, requireVerification: boolean): ManualDoneCheck {
	const task = todos[index - 1];
	if (!task || !requireVerification || !isCheckTask(task.content) || task.status === "completed") {
		return { blocked: false };
	}
	return { blocked: true, key: taskKey(task.content), task };
}

/**
 * Apply a todowrite replacement: block unverified marked completions, keep
 * explicit cancellations, and restore omitted outstanding marked work.
 */
export function screenTodoReplacement(
	incoming: readonly Task[],
	current: readonly Task[],
	options: ScreenOptions,
): ScreenResult {
	const requested = new Set(options.requested);
	if (options.requireVerification !== true) {
		return { todos: incoming.map((task) => ({ ...task })), requested: [...requested], blocked: [], restored: [], overflow: [] };
	}
	const incomingActive = incoming.some((task) => task.status === "in_progress");
	const currentByKey = new Map<string, Task>();
	for (const task of current) {
		if (isCheckTask(task.content)) currentByKey.set(taskKey(task.content), task);
	}
	const todos: Task[] = [];
	const blocked: string[] = [];
	for (const raw of incoming) {
		const task: Task = { ...raw };
		if (isCheckTask(task.content)) {
			const key = taskKey(task.content);
			const old = currentByKey.get(key);
			if (task.status === "cancelled" || task.status === "pending" || task.status === "in_progress") {
				requested.delete(key);
			} else if (task.status === "completed") {
				if (old?.status === "completed") {
					requested.delete(key);
				} else {
					blocked.push(task.content);
					requested.add(key);
					task.status = old?.status === "in_progress" && !incomingActive ? "in_progress" : "pending";
				}
			}
		}
		todos.push(task);
	}
	const present = new Set(todos.map((task) => taskKey(task.content)));
	let hasInProgress = todos.some((task) => task.status === "in_progress");
	const maxTasks = options.maxTasks ?? MAX_PROOF_TASKS;
	const restored: string[] = [];
	const overflow: string[] = [];
	for (const old of current) {
		if (!isCheckTask(old.content) || old.status === "completed" || old.status === "cancelled") continue;
		const key = taskKey(old.content);
		if (present.has(key)) continue;
		if (todos.length >= maxTasks) {
			overflow.push(old.content);
			continue;
		}
		let status = old.status;
		if (status === "in_progress" && hasInProgress) status = "pending";
		if (status === "in_progress") hasInProgress = true;
		todos.push({ ...old, status });
		present.add(key);
		restored.push(old.content);
	}
	for (const key of [...requested]) {
		const task = todos.find((item) => isCheckTask(item.content) && taskKey(item.content) === key);
		if (!task || task.status === "cancelled" || task.status === "completed") requested.delete(key);
	}
	return { todos, requested: [...requested], blocked, restored, overflow };
}

/**
 * React to a verification event. Success promotes only marked tasks that
 * explicitly requested completion; failure/unknown/stale reopens marked
 * completed tasks as pending.
 */
export function applyProofEvent(
	todos: readonly Task[],
	requested: ReadonlySet<string>,
	raw: unknown,
	options: { requireVerification?: boolean } = {},
): ProofOutcome {
	const req = new Set(requested);
	const next = todos.map((task) => ({ ...task }));
	if (options.requireVerification !== true) {
		return { todos: next, requested: [...req], changed: false, promoted: [], reopened: [] };
	}
	const event = parseProofEvent(raw);
	if (!event) return { todos: next, requested: [...req], changed: false, promoted: [], reopened: [] };
	const promoted: string[] = [];
	const reopened: string[] = [];
	if (event.kind === "verified") {
		for (const task of next) {
			if (!isCheckTask(task.content)) continue;
			const key = taskKey(task.content);
			if (!req.has(key)) continue;
			req.delete(key);
			if (task.status === "cancelled" || task.status === "completed") continue;
			task.status = "completed";
			promoted.push(task.content);
		}
	} else {
		for (const task of next) {
			if (!isCheckTask(task.content) || task.status !== "completed") continue;
			task.status = "pending";
			reopened.push(task.content);
		}
	}
	return {
		todos: next,
		requested: [...req],
		changed: promoted.length > 0 || reopened.length > 0,
		promoted,
		reopened,
	};
}
