/**
 * Compact Extension — a compaction layer alongside Pi's own compaction.
 *
 * It does not replace, intercept or cancel a compaction request; Pi and any
 * other compaction extension keep working. It adds three things:
 *
 * 1. Context pressure relief (context_with_system). Old successful plain-text
 *    output of read/bash/grep/find/ls is condensed once the older output passes
 *    `toolBudgetBytes`, down to half the budget. Newest results, errors, images,
 *    tool ids and every other message stay. Choices are remembered per branch so
 *    the request prefix stays stable as the context grows, and are forgotten on
 *    session_start, session_tree and session_compact.
 * 2. /compact-now runs ctx.compact() with instructions that keep the work state,
 *    plus an optional focus. /compact-status shows usage, bytes saved and the
 *    last compaction.
 * 3. Carry-over. After any successful compaction, a short historical note (last
 *    edited paths, last harness-verify digest/status) is added next to the
 *    compaction summary on local models. It comes from the session branch, needs
 *    no request, and is not persisted.
 *
 * Config (harness.json key "compact"):
 * { "enabled": true, "toolBudgetBytes": 64000, "keepRecent": 6 }
 */

import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import {
	carryOverNote, carryOverState, compactConfig, ContextRelief, injectCarryOver, type CompactConfig,
} from "../lib/compact.ts";
import { section } from "../lib/config.ts";
import { isLocalModel } from "../lib/local.ts";

interface LastCompaction {
	tokensBefore: number;
	summaryChars: number;
	input?: number;
	output?: number;
}

const COMPACT_INSTRUCTIONS = [
	"Preserve the work state, not the conversation. The summary must keep:",
	"- the current goals and what the owner asked for;",
	"- constraints and rules that still apply;",
	"- decisions already made, and why;",
	"- pending steps, in order;",
	"- paths touched (files read, edited, created or deleted);",
	"- checks run and their outcomes;",
	"- failures or errors that are not fixed yet.",
	"Keep exact file paths, command names and error text that matter. Drop chit-chat, repeated output and superseded plans.",
].join("\n");

function deriveLastCompaction(branch: ReturnType<ExtensionContext["sessionManager"]["getBranch"]>): LastCompaction | undefined {
	for (let i = branch.length - 1; i >= 0; i--) {
		const entry = branch[i];
		if (entry.type !== "compaction") continue;
		return {
			tokensBefore: entry.tokensBefore,
			summaryChars: entry.summary.length,
			input: entry.usage?.input,
			output: entry.usage?.output,
		};
	}
	return undefined;
}

function statusText(ctx: ExtensionContext, relief: ContextRelief, config: CompactConfig, last: LastCompaction | undefined): string {
	const lines: string[] = [];
	const usage = ctx.getContextUsage();
	if (!usage) {
		lines.push("Context: usage unavailable");
	} else {
		const percent = usage.percent === null ? "?" : `${Math.round(usage.percent)}%`;
		const tokens = usage.tokens === null ? "tokens unknown" : `${usage.tokens} tokens`;
		lines.push(`Context: ${percent} of ${usage.contextWindow} · ${tokens}`);
	}
	const status = relief.status();
	const disabled = config.enabled ? "" : " (disabled)";
	lines.push(`Relief: ${status.savedBytes} bytes saved · ${status.trimmed} tool result(s) condensed · budget ${status.budgetBytes} · keep ${status.keepRecent}${disabled}`);
	if (last) {
		const usageText = last.input === undefined && last.output === undefined ? "" : ` · ${last.input ?? 0} in / ${last.output ?? 0} out`;
		lines.push(`Last compaction: ${last.tokensBefore} tokens before · summary ${last.summaryChars} chars${usageText}`);
	} else {
		lines.push("Last compaction: none in this session");
	}
	return lines.join("\n");
}

function notify(ctx: ExtensionContext, text: string, level: "info" | "error" = "info"): void {
	if (ctx.hasUI) ctx.ui.notify(text, level);
	else if (level === "error") console.error(text);
	else console.log(text);
}

export default function (pi: ExtensionAPI) {
	const relief = new ContextRelief();
	let config: CompactConfig = compactConfig();
	let note: string | undefined;
	let lastCompaction: LastCompaction | undefined;

	function loadConfig(ctx: ExtensionContext) {
		config = compactConfig(section<CompactConfig>(ctx.cwd, "compact"));
		relief.configure(config);
	}

	function refresh(ctx: ExtensionContext) {
		relief.reset();
		loadConfig(ctx);
		const branch = ctx.sessionManager.getBranch();
		note = carryOverNote(carryOverState(branch));
		lastCompaction = deriveLastCompaction(branch);
	}

	pi.on("session_start", (_event, ctx) => refresh(ctx));
	pi.on("session_tree", (_event, ctx) => refresh(ctx));
	pi.on("session_compact", (event, ctx) => {
		relief.reset();
		loadConfig(ctx);
		const entry = event.compactionEntry;
		lastCompaction = {
			tokensBefore: entry.tokensBefore,
			summaryChars: entry.summary.length,
			input: entry.usage?.input,
			output: entry.usage?.output,
		};
		note = carryOverNote(carryOverState(ctx.sessionManager.getBranch()));
	});

	pi.on("context_with_system", (event, ctx) => {
		if (!config.enabled) return undefined;
		let messages = event.messages;
		let changed = false;
		const relieved = relief.relieve(messages);
		messages = relieved.messages;
		changed = relieved.changed;
		if (note && ctx.model && isLocalModel(ctx.cwd, ctx.model)) {
			const injected = injectCarryOver(messages, note);
			messages = injected.messages;
			changed = changed || injected.changed;
		}
		return changed ? { messages } : undefined;
	});

	pi.registerCommand("compact-now", {
		description: "Compact now, preserving goals, decisions, pending steps, paths, checks and failures (optional focus is best-effort)",
		handler: async (args, ctx) => {
			const focus = args.trim();
			ctx.compact({
				customInstructions: focus ? `${COMPACT_INSTRUCTIONS}\n\nOwner's focus for this compaction: ${focus}` : COMPACT_INSTRUCTIONS,
				onError: (err) => notify(ctx, `Compaction failed: ${err instanceof Error && err.message ? err.message : String(err)}`, "error"),
			});
			const text = focus ? `Compaction requested · focus (best-effort): ${focus}` : "Compaction requested.";
			notify(ctx, text);
		},
	});

	pi.registerCommand("compact-status", {
		description: "Show context usage, bytes saved by compaction relief, and the last compaction",
		handler: async (_args, ctx) => {
			notify(ctx, statusText(ctx, relief, config, lastCompaction));
		},
	});
}
