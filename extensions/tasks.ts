/**
 * Tasks Extension — compact native task list (replaces rpiv-todo).
 *
 * Tool: todowrite (one optional todos array; omit it to read the list).
 * State: custom session entry "llh-tasks" with { todos }, replayed from the
 * active branch; legacy rpiv-todo-state entries are imported only when no
 * native snapshot exists. /todos shows or edits the list. A live widget above
 * the editor shows active tasks first, priorities, overflow and collapsed
 * finished tasks. The context event injects a bounded snapshot before the last
 * user message (or after compactionSummary on split-turn compaction) only when
 * the latest trusted snapshot does not match the current list.
 */

import type { ContextEvent, ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { section } from "../lib/config.ts";
import {
	applyProofEvent,
	checkManualDone,
	isCheckTask,
	screenTodoReplacement,
	taskKey,
	TASK_PROOF_EVENT,
} from "../lib/task-proof.ts";
import {
	MAX_CONTENT,
	MAX_TASKS,
	TASKS_ENTRY,
	addTask,
	clampMaxRows,
	clearTasks,
	contextInsertIndex,
	latestSnapshotHash,
	readTodos,
	sameTasks,
	setTaskStatus,
	startTask,
	taskHash,
	taskListText,
	taskReadSnapshot,
	taskSnapshot,
	taskWidgetLines,
	validateTodos,
	type Task,
	type TaskSnapshotData,
} from "../lib/tasks.ts";

type ContextMessage = ContextEvent["messages"][number];

interface TaskToolDetails {
	todos: Task[];
	changed: boolean;
	error?: string;
}

const WIDGET_KEY = "tasks";
const USAGE = "Usage: /todos [add <text> | start N | done N | cancel N | clear | toggle]";

const TodoItemSchema = Type.Object({
	content: Type.String({ minLength: 1, maxLength: MAX_CONTENT }),
	status: Type.Union([
		Type.Literal("pending"),
		Type.Literal("in_progress"),
		Type.Literal("completed"),
		Type.Literal("cancelled"),
	]),
	priority: Type.Optional(Type.Union([Type.Literal("high"), Type.Literal("medium"), Type.Literal("low")])),
});

const TaskParams = Type.Object({
	todos: Type.Optional(Type.Array(TodoItemSchema, { maxItems: MAX_TASKS })),
});

function report(ctx: ExtensionContext, message: string, level: "info" | "warning" | "error" = "info"): void {
	if (ctx.hasUI) ctx.ui.notify(message, level);
	else console.log(message);
}

function requireVerification(cwd: string): boolean {
	return section<{ requireVerification?: unknown }>(cwd, "tasks").requireVerification === true;
}

function parseIndex(rest: string): number | undefined {
	if (!/^\d+$/.test(rest)) return undefined;
	const index = Number(rest);
	return Number.isSafeInteger(index) ? index : undefined;
}

export default function (pi: ExtensionAPI) {
	let todos: Task[] = [];
	let loaded = false;
	let loadedSession: string | undefined;
	let maxRows = clampMaxRows(undefined);
	let collapseFinished = true;
	let widgetMounted = false;
	let requestRender: (() => void) | undefined;
	let requested = new Set<string>();
	let activeCtx: ExtensionContext | undefined;

	function loadState(ctx: ExtensionContext): void {
		todos = readTodos(ctx.sessionManager.getBranch());
		loadedSession = ctx.sessionManager.getSessionId();
		loaded = true;
		requested = new Set();
		activeCtx = ctx;
	}

	function syncSession(ctx: ExtensionContext): void {
		const id = ctx.sessionManager.getSessionId();
		if (loaded && id === loadedSession) {
			activeCtx = ctx;
			return;
		}
		collapseFinished = true;
		loadState(ctx);
		widgetMounted = false;
		requestRender = undefined;
	}

	function refreshWidget(ctx: ExtensionContext): void {
		if (!ctx.hasUI) return;
		maxRows = clampMaxRows(section<{ maxRows?: unknown }>(ctx.cwd, "tasks").maxRows);
		if (todos.length === 0) {
			ctx.ui.setWidget(WIDGET_KEY, undefined);
			widgetMounted = false;
			requestRender = undefined;
			return;
		}
		if (!widgetMounted) {
			ctx.ui.setWidget(
				WIDGET_KEY,
				(tui, theme) => {
					requestRender = () => tui.requestRender();
					return {
						render: (width: number) =>
							taskWidgetLines(todos, width, maxRows, { fg: (color, text) => theme.fg(color, text) }, collapseFinished),
						invalidate: () => {},
					};
				},
				{ placement: "aboveEditor" },
			);
			widgetMounted = true;
			return;
		}
		requestRender?.();
	}

	function commit(next: Task[], ctx: ExtensionContext): void {
		const data: TaskSnapshotData = { todos: next };
		pi.appendEntry(TASKS_ENTRY, data);
		todos = next;
		refreshWidget(ctx);
	}

	pi.on("session_start", (_event, ctx) => {
		collapseFinished = true;
		widgetMounted = false;
		requestRender = undefined;
		loadState(ctx);
		refreshWidget(ctx);
	});

	pi.on("session_tree", (_event, ctx) => {
		widgetMounted = false;
		requestRender = undefined;
		loadState(ctx);
		refreshWidget(ctx);
	});

	pi.on("session_shutdown", () => {
		widgetMounted = false;
		requestRender = undefined;
		requested = new Set();
		activeCtx = undefined;
	});

	function onProofEvent(raw: unknown): void {
		const ctx = activeCtx;
		if (!ctx || !loaded) return;
		syncSession(ctx);
		if (!requireVerification(ctx.cwd)) return;
		const outcome = applyProofEvent(todos, requested, raw, { requireVerification: true });
		requested = new Set(outcome.requested);
		if (!outcome.changed) return;
		commit(outcome.todos, ctx);
		if (outcome.promoted.length) {
			report(ctx, `Verification passed; completed: ${outcome.promoted.join(", ")}`);
		}
		if (outcome.reopened.length) {
			report(ctx, `Verification not current; reopened pending: ${outcome.reopened.join(", ")}`, "warning");
		}
	}

	pi.events?.on(TASK_PROOF_EVENT, onProofEvent);

	pi.on("context", (event, ctx) => {
		syncSession(ctx);
		const latest = latestSnapshotHash(event.messages);
		if (todos.length === 0 && latest === undefined) return undefined;
		if (latest === taskHash(todos)) return undefined;
		const at = contextInsertIndex(event.messages);
		if (at < 0) return undefined;
		const ref = event.messages[at] ?? event.messages[at - 1];
		const timestamp =
			typeof ref === "object" && ref !== null && "timestamp" in ref && typeof ref.timestamp === "number"
				? ref.timestamp
				: Date.now();
		const injected: ContextMessage = {
			role: "custom",
			customType: TASKS_ENTRY,
			content: taskSnapshot(todos),
			display: false,
			timestamp,
		};
		return { messages: [...event.messages.slice(0, at), injected, ...event.messages.slice(at)] };
	});

	pi.registerTool({
		name: "todowrite",
		label: "Todo list",
		description: "Replace the task list. For multi-step work, send the whole list before starting and update it as steps finish. Omit todos to read.",
		parameters: TaskParams,
		async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
			syncSession(ctx);
			const rawTodos = params && typeof params === "object" ? (params as { todos?: unknown }).todos : undefined;
			if (rawTodos === undefined) {
				return {
					content: [{ type: "text", text: taskReadSnapshot(todos) }],
					details: { todos, changed: false } satisfies TaskToolDetails,
				};
			}
			const checked = validateTodos(rawTodos);
			if (!checked.ok) {
				return {
					content: [{ type: "text", text: `Task list unchanged: ${checked.error}` }],
					details: { todos, changed: false, error: checked.error } satisfies TaskToolDetails,
					isError: true,
				};
			}
			const require = requireVerification(ctx.cwd);
			let nextTodos = checked.todos;
			let blocked: string[] = [];
			let restored: string[] = [];
			if (require) {
				const screened = screenTodoReplacement(checked.todos, todos, { requireVerification: true, requested });
				if (screened.overflow.length) {
					const message = `Task list unchanged: list is full (${checked.todos.length} items); cannot preserve outstanding [check] tasks: ${screened.overflow.join(", ")}`;
					report(ctx, message, "warning");
					return {
						content: [{ type: "text", text: message }],
						details: { todos, changed: false, error: message } satisfies TaskToolDetails,
						isError: true,
					};
				}
				nextTodos = screened.todos;
				requested = new Set(screened.requested);
				blocked = screened.blocked;
				restored = screened.restored;
			} else {
				requested = new Set();
			}
			const changed = !sameTasks(todos, nextTodos);
			if (changed) commit(nextTodos, ctx);
			const lead = !changed
				? "Task list unchanged."
				: nextTodos.length === 0
					? "Task list cleared."
					: "Task list updated.";
			let text = `${lead}\n${taskSnapshot(nextTodos)}`;
			if (blocked.length) {
				text += `\nVerification required before completing: ${blocked.join(", ")}. Run /verify run.`;
				report(ctx, `Verification required before completing ${blocked.join(", ")}. Run /verify run.`, "warning");
			}
			if (restored.length) text += `\nPreserved outstanding [check] tasks: ${restored.join(", ")}.`;
			return {
				content: [{ type: "text", text }],
				details: { todos: nextTodos, changed } satisfies TaskToolDetails,
			};
		},
	});

	pi.registerCommand("todos", {
		description: "Show the full task list or edit it: /todos [add <text> | start N | done N | cancel N | clear | toggle]",
		handler: async (args, ctx) => {
			syncSession(ctx);
			const raw = args.trim();
			if (!raw) {
				report(ctx, taskListText(todos));
				return;
			}
			const match = /^(\S+)(?:\s+([\s\S]*))?$/.exec(raw);
			const action = (match?.[1] ?? "").toLowerCase();
			const rest = (match?.[2] ?? "").trim();
			switch (action) {
				case "add": {
					if (!rest) {
						report(ctx, "Usage: /todos add <text>", "warning");
						return;
					}
					const result = addTask(todos, rest);
					if (!result.ok) {
						report(ctx, result.error, "warning");
						return;
					}
					commit(result.todos, ctx);
					const added = result.todos[result.todos.length - 1];
					report(ctx, `Added task ${result.todos.length}: ${added.content}`);
					return;
				}
				case "start": {
					const index = parseIndex(rest);
					if (index === undefined) {
						report(ctx, "Usage: /todos start N (N is 1-based)", "warning");
						return;
					}
					const target = todos[index - 1];
					const result = startTask(todos, index);
					if (!result.ok) {
						report(ctx, result.error, "warning");
						return;
					}
					if (target && isCheckTask(target.content)) requested.delete(taskKey(target.content));
					if (!result.changed) {
						report(ctx, `Task ${index} is already in progress.`);
						return;
					}
					commit(result.todos, ctx);
					report(ctx, `Task ${index} started: ${result.todos[index - 1].content}`);
					return;
				}
				case "done":
				case "cancel": {
					const index = parseIndex(rest);
					if (index === undefined) {
						report(ctx, `Usage: /todos ${action} N (N is 1-based)`, "warning");
						return;
					}
					const status = action === "done" ? "completed" : "cancelled";
					if (action === "done") {
						const gate = checkManualDone(todos, index, requireVerification(ctx.cwd));
						if (gate.blocked && gate.key) {
							requested.add(gate.key);
							report(ctx, `Task ${index} requires verification before completion. Run /verify run.`, "warning");
							return;
						}
					}
					const target = todos[index - 1];
					const result = setTaskStatus(todos, index, status);
					if (result.ok && target && isCheckTask(target.content)) {
						requested.delete(taskKey(target.content));
					}
					if (!result.ok) {
						report(ctx, result.error, "warning");
						return;
					}
					if (!result.changed) {
						report(ctx, `Task ${index} is already ${status}.`);
						return;
					}
					commit(result.todos, ctx);
					report(ctx, `Task ${index} ${action}.`);
					return;
				}
				case "clear": {
					const result = clearTasks(todos);
					if (!result.changed) {
						report(ctx, "Task list is already empty.");
						return;
					}
					requested = new Set();
					commit(result.todos, ctx);
					report(ctx, "Task list cleared.");
					return;
				}
				case "toggle": {
					collapseFinished = !collapseFinished;
					refreshWidget(ctx);
					report(ctx, collapseFinished ? "Finished tasks collapsed." : "Finished tasks expanded.");
					return;
				}
				default:
					report(ctx, USAGE, "warning");
			}
		},
	});
}
