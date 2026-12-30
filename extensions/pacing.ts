/**
 * Pacing Extension — bounded agent loops and ephemeral pre-context for small local models.
 *
 * Disabled by default unless `section(cwd, "pacing").enabled === true`.
 * - Tracks per-branch work state (sanitized goal, successful read/edit paths,
 *   last tool outcome, consecutive errors, consecutive exploration calls, turns,
 *   pause reason) and persists small snapshots via pi.appendEntry on turn_end.
 * - On `context`, injects one bounded ephemeral background message (<= 850 chars)
 *   before the last user message for trusted local models only.
 * - On `turn_end` during ongoing tool loops, pauses reliably via ctx.abort()
 *   after recording state when hard limits hit; never aborts final answers or
 *   in-flight tools.
 * - On `context_with_system`, enforces hard context preflight via
 *   ctx.getContextUsage() (or conservative chars estimate when unavailable),
 *   aborting before the next provider request at the stop threshold.
 * - Registers `/pace [status|resume|reset]`.
 */

import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { section } from "../lib/config.ts";
import { isLocalModel } from "../lib/local.ts";
import {
	applyUserPrompt,
	buildPacingContext,
	emptyPacingState,
	estimateContextPercent,
	evaluateHardContextPause,
	evaluateHardTurnPause,
	formatPacingStatus,
	injectPacingContext,
	isPacingMessage,
	PACING_ENTRY,
	pacingConfig,
	recordToolOutcome,
	restorePacingState,
	resumePacingState,
	serializePacingState,
	type ContextUsageLike,
	type PacingConfig,
	type PacingState,
} from "../lib/pacing.ts";

const STATUS_KEY = "pacing";
const USAGE = "Usage: /pace [status|resume|reset]";

function loadConfig(cwd: string): PacingConfig {
	return pacingConfig(section<Record<string, unknown>>(cwd, "pacing"));
}

function isTrusted(ctx: ExtensionContext): boolean {
	try {
		return ctx.isProjectTrusted();
	} catch {
		return false;
	}
}

function isTrustedLocal(ctx: ExtensionContext): boolean {
	try {
		return !!ctx.model && isTrusted(ctx) && isLocalModel(ctx.cwd, ctx.model);
	} catch {
		return false;
	}
}

function safeBranch(ctx: ExtensionContext): readonly unknown[] {
	try {
		return ctx.sessionManager.getBranch();
	} catch {
		return [];
	}
}

function safeSessionId(ctx: ExtensionContext): string | undefined {
	try {
		return typeof ctx.sessionManager.getSessionId === "function"
			? ctx.sessionManager.getSessionId()
			: undefined;
	} catch {
		return undefined;
	}
}

function safeContextUsage(ctx: ExtensionContext): ContextUsageLike | undefined {
	try {
		return typeof ctx.getContextUsage === "function" ? ctx.getContextUsage() : undefined;
	} catch {
		return undefined;
	}
}

function safeSystemPromptLength(ctx: ExtensionContext): number {
	try {
		if (typeof ctx.getSystemPrompt !== "function") return 0;
		const prompt = ctx.getSystemPrompt();
		return typeof prompt === "string" ? prompt.length : 0;
	} catch {
		return 0;
	}
}

function modelContextWindow(ctx: ExtensionContext): number | undefined {
	const value = (ctx.model as { contextWindow?: unknown } | undefined)?.contextWindow;
	return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : undefined;
}

function setStatus(ctx: ExtensionContext, text: string | undefined): void {
	try {
		if (ctx.hasUI) ctx.ui.setStatus(STATUS_KEY, text);
	} catch {
		// Status bar is best-effort decoration.
	}
}

function report(ctx: ExtensionContext, text: string, level: "info" | "warning" | "error" = "info"): void {
	if (ctx.hasUI) {
		try {
			ctx.ui.notify(text, level);
			return;
		} catch {
			// Fall through to console below.
		}
	}
	if (level === "error" || level === "warning") console.error(text);
	else console.log(text);
}

function reportPause(ctx: ExtensionContext, reason: string): void {
	if (ctx.hasUI) {
		try {
			ctx.ui.notify(reason, "warning");
			return;
		} catch {
			// Fall through to stderr.
		}
	}
	console.error(reason);
}

function toolCallArgsFromMessage(message: unknown): Map<string, unknown> {
	const out = new Map<string, unknown>();
	if (typeof message !== "object" || message === null) return out;
	const content = (message as { content?: unknown }).content;
	if (!Array.isArray(content)) return out;
	for (const block of content) {
		if (typeof block !== "object" || block === null) continue;
		const call = block as { type?: unknown; id?: unknown; arguments?: unknown };
		if (call.type === "toolCall" && typeof call.id === "string") {
			out.set(call.id, call.arguments);
		}
	}
	return out;
}

export default function (pi: ExtensionAPI) {
	let state: PacingState = emptyPacingState();
	let loaded = false;
	let loadedSession: string | undefined;
	let runAborted = false;
	let awaitingUserMessage = false;
	let opening: string | undefined;
	const seenToolCalls = new Set<string>();

	function refreshStatus(ctx: ExtensionContext, config: PacingConfig): void {
		if (!config.enabled) {
			setStatus(ctx, undefined);
			return;
		}
		if (state.pauseReason) {
			setStatus(ctx, `pace paused · ${state.turns}/${config.maxTurns}`);
			return;
		}
		if (state.turns > 0 || state.goal) {
			setStatus(ctx, `pace ${state.turns}/${config.maxTurns}`);
			return;
		}
		setStatus(ctx, undefined);
	}

	function restore(ctx: ExtensionContext): void {
		opening = undefined;
		state = restorePacingState(safeBranch(ctx));
		loadedSession = safeSessionId(ctx);
		loaded = true;
		runAborted = false;
		awaitingUserMessage = false;
		seenToolCalls.clear();
		refreshStatus(ctx, loadConfig(ctx.cwd));
	}

	function syncSession(ctx: ExtensionContext): void {
		const id = safeSessionId(ctx);
		if (!loaded || (id !== undefined && id !== loadedSession)) {
			restore(ctx);
		}
	}

	pi.on("session_start", (_event, ctx) => restore(ctx));
	pi.on("session_tree", (_event, ctx) => restore(ctx));
	pi.on("session_compact", (_event, ctx) => restore(ctx));

	pi.on("session_shutdown", (_event, ctx) => {
		state = emptyPacingState();
		loaded = false;
		loadedSession = undefined;
		runAborted = false;
		seenToolCalls.clear();
		setStatus(ctx, undefined);
	});

	pi.on("before_agent_start", (event, ctx) => {
		const config = loadConfig(ctx.cwd);
		syncSession(ctx);
		if (!config.enabled) return;
		if (event.messageType !== "user") return;
		state = applyUserPrompt(state, event.prompt);
		opening = undefined;
		awaitingUserMessage = true;
		runAborted = false;
		seenToolCalls.clear();
		refreshStatus(ctx, config);
	});

	// Steering and queued messages can arrive without before_agent_start.
	pi.on("message_start", ({ message }, ctx) => {
		if (message.role !== "user" || !loadConfig(ctx.cwd).enabled) return;
		syncSession(ctx);
		if (awaitingUserMessage) {
			awaitingUserMessage = false;
			return;
		}
		const text = typeof message.content === "string" ? message.content :
			message.content.map(block => block.type === "text" ? block.text : "").join("\n");
		if (!text.trim() || runAborted) return;
		const { readPaths, editPaths } = state;
		state = { ...applyUserPrompt(state, text), readPaths, editPaths };
		opening = undefined;
		refreshStatus(ctx, loadConfig(ctx.cwd));
	});

	pi.on("tool_result", (event, ctx) => {
		const config = loadConfig(ctx.cwd);
		if (!config.enabled) return;
		if (event.parentToolCallId) return;
		syncSession(ctx);
		if (typeof event.toolCallId === "string" && event.toolCallId) {
			seenToolCalls.add(event.toolCallId);
		}
		state = recordToolOutcome(state, event.toolName, event.input, Boolean(event.isError));
	});

	pi.on("turn_end", (event, ctx) => {
		const config = loadConfig(ctx.cwd);
		if (!config.enabled) return undefined;
		syncSession(ctx);

		const toolResults = Array.isArray(event.toolResults) ? event.toolResults : [];
		if (toolResults.length > 0) {
			const argsById = toolCallArgsFromMessage(event.message);
			for (const tr of toolResults) {
				if (tr.toolCallId && seenToolCalls.has(tr.toolCallId)) continue;
				state = recordToolOutcome(state, tr.toolName, argsById.get(tr.toolCallId), Boolean(tr.isError));
			}
		}
		seenToolCalls.clear();

		if (runAborted || event.outcome === "aborted" || event.outcome === "error") {
			if (!runAborted && toolResults.length) pi.appendEntry(PACING_ENTRY, serializePacingState(state));
			return undefined;
		}
		state = { ...state, turns: state.turns + 1 };

		if (toolResults.length) {
			const usageEstimate = estimateContextPercent(safeContextUsage(ctx), undefined, []);
			const pause = evaluateHardTurnPause(state, config, usageEstimate?.percent);
			if (pause) {
				state = { ...state, pauseReason: pause.reason };
				runAborted = true;
				pi.appendEntry(PACING_ENTRY, serializePacingState(state));
				refreshStatus(ctx, config);
				reportPause(ctx, pause.reason);
				ctx.abort();
				return { continue: false };
			}
		}

		pi.appendEntry(PACING_ENTRY, serializePacingState(state));
		refreshStatus(ctx, config);
		return undefined;
	});

	// Pi can prepare one more request after a tool turn even if the boundary
	// requested a stop. Keep the system message intact and cancel at both hooks.
	pi.on("before_provider_request", (_event, ctx) => {
		if (runAborted) ctx.abort();
	});

	pi.on("agent_before_settle", (_event, ctx) => {
		if (!loadConfig(ctx.cwd).enabled) return undefined;
		if (runAborted) return { continue: false };
		return undefined;
	});

	pi.on("agent_settled", () => {
		runAborted = false;
		seenToolCalls.clear();
	});

	pi.on("context", (event, ctx) => {
		const config = loadConfig(ctx.cwd);
		syncSession(ctx);
		if (!config.enabled || !isTrustedLocal(ctx)) {
			const stripped = event.messages.filter((m) => !isPacingMessage(m));
			return stripped.length < event.messages.length ? { messages: stripped } : undefined;
		}
		const estimate = estimateContextPercent(
			safeContextUsage(ctx),
			modelContextWindow(ctx),
			event.messages,
			safeSystemPromptLength(ctx),
		);
		const text = buildPacingContext({
			state,
			config,
			branch: safeBranch(ctx),
			contextPercent: estimate?.percent,
		});
		// Keep the initial brief fixed across tool calls. Changing it in front
		// of the user prompt invalidates the model's entire working prefix.
		const tail = event.messages.at(-1);
		if (tail?.role !== "toolResult") opening = text;
		const messages = injectPacingContext(event.messages, opening ?? text);
		if (tail?.role === "toolResult" && opening && text !== opening) {
			// Evidence stays in the result. Add only the current progress and
			// warnings to a request-local copy, after the complete tool batch.
			const update = text.split("\n").filter(line =>
				/^(Progress:|Guidance |Edited:|Read:|Step:|Checks:)/.test(line)).join("\n");
			if (update) messages[messages.length - 1] = {
				...tail, content: [...tail.content, { type: "text", text: "\n[LLH progress]\n" + update }],
			};
		}
		return messages.length === event.messages.length && messages.every((m, i) => m === event.messages[i])
			? undefined
			: { messages };
	});

	pi.on("context_with_system", (event, ctx) => {
		const config = loadConfig(ctx.cwd);
		if (!config.enabled) return undefined;
		syncSession(ctx);
		if (runAborted) {
			ctx.abort();
			return;
		}
		const estimate = estimateContextPercent(safeContextUsage(ctx), modelContextWindow(ctx), event.messages);
		const pause = evaluateHardContextPause(config, estimate);
		if (!pause) return undefined;
		state = { ...state, pauseReason: pause.reason };
		runAborted = true;
		pi.appendEntry(PACING_ENTRY, serializePacingState(state));
		refreshStatus(ctx, config);
		reportPause(ctx, pause.reason);
		ctx.abort();
		return;
	});

	pi.registerCommand("pace", {
		description: "Show pacing status, resume after a pause, or reset pacing state: /pace [status|resume|reset]",
		handler: async (args, ctx) => {
			const config = loadConfig(ctx.cwd);
			syncSession(ctx);
			const word = (args ?? "").trim().toLowerCase().split(/\s+/)[0] || "status";
			if (word === "status") {
				const estimate = estimateContextPercent(safeContextUsage(ctx), undefined, []);
				report(ctx, formatPacingStatus(state, config, safeBranch(ctx), estimate));
				return;
			}
			if (word === "resume") {
				if (!config.enabled) {
					report(ctx, "Pacing is disabled.", "warning");
					return;
				}
				if (!ctx.isIdle()) {
					report(ctx, "Agent is busy; wait until idle before running /pace resume.", "warning");
					return;
				}
				state = resumePacingState(state);
				runAborted = false;
				seenToolCalls.clear();
				pi.appendEntry(PACING_ENTRY, serializePacingState(state));
				refreshStatus(ctx, config);
				pi.sendUserMessage("Resume");
				report(ctx, "Pacing counters reset; resuming.");
				return;
			}
			if (word === "reset") {
				if (!ctx.isIdle()) return report(ctx, "Wait for the current run to finish before resetting.", "warning");
				opening = undefined;
				state = emptyPacingState();
				runAborted = false;
				seenToolCalls.clear();
				if (config.enabled) {
					pi.appendEntry(PACING_ENTRY, serializePacingState(state));
				}
				setStatus(ctx, undefined);
				report(ctx, "Pacing state reset.");
				return;
			}
			report(ctx, USAGE, "warning");
		},
	});
}
