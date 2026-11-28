// Capture files before each user prompt. Pi's session entries keep checkpoint
// numbers stable on resume and associate fork points with their file state.
import { getAgentDir, type ExtensionAPI, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { section } from "../lib/config.ts";
import { CheckpointLimit, ShadowGit, type Limits, type Snapshot } from "../lib/shadow-git.ts";

interface Entry extends Snapshot {
	at: number;
	prompt: string;
}
const entryType = "harness-checkpoint";
const disabledType = "harness-checkpoint-disabled";

function checkpoint(entry: ReturnType<ExtensionContext["sessionManager"]["getEntries"]>[number]) {
	if (entry.type !== "custom" || entry.customType !== entryType) return;
	const data = entry.data as Partial<Entry> | undefined;
	if (typeof data?.commit === "string" && /^[0-9a-f]{40}$/.test(data.commit) &&
		typeof data.tree === "string" && typeof data.at === "number" && typeof data.prompt === "string") return data as Entry;
}

function entries(ctx: ExtensionContext) {
	return ctx.sessionManager.getEntries().map(checkpoint).filter((cp): cp is Entry => !!cp);
}

function report(ctx: ExtensionContext, message: string, level: "info" | "warning" | "error" = "info") {
	if (ctx.hasUI) ctx.ui.notify(message, level);
	else console.error(message);
}

export default function (pi: ExtensionAPI) {
	let repo: ShadowGit | undefined;
	let disabled = "";
	let skipped: string[] = [];

	function failure(ctx: ExtensionContext, err: unknown) {
		const reason = err instanceof Error ? err.message : String(err);
		if (err instanceof CheckpointLimit) {
			disabled = `Checkpoints off for this session: ${reason}`;
			pi.appendEntry(disabledType, { session: ctx.sessionManager.getSessionId(), reason: disabled });
			report(ctx, disabled, "warning");
		} else report(ctx, `Checkpoint failed: ${reason}`, "error");
	}

	function record(ctx: ExtensionContext, snapshot: Snapshot, prompt: string) {
		skipped = snapshot.skipped;
		if (entries(ctx).at(-1)?.commit === snapshot.commit) return;
		pi.appendEntry(entryType, { ...snapshot, at: Date.now(), prompt: prompt.slice(0, 80) });
	}

	pi.on("session_start", async (_event, ctx) => {
		repo = undefined;
		const session = ctx.sessionManager.getSessionId();
		disabled = "";
		for (const entry of ctx.sessionManager.getEntries()) {
			if (entry.type !== "custom" || entry.customType !== disabledType) continue;
			const data = entry.data as { session?: unknown; reason?: unknown } | undefined;
			if (data?.session === session && typeof data.reason === "string") disabled = data.reason;
		}
		const last = entries(ctx).at(-1);
		skipped = last?.skipped ?? [];
		try {
			repo = await ShadowGit.open(ctx.cwd, getAgentDir(), session, pi.exec,
				section<Limits>(ctx.cwd, "checkpoint"), last?.commit);
		} catch (err) {
			disabled = `Checkpoints unavailable: ${err instanceof Error ? err.message : err}`;
			report(ctx, disabled, "warning");
		}
	});

	pi.on("before_agent_start", async (event, ctx) => {
		if (!repo || disabled || event.messageType !== "user") return;
		try { record(ctx, await repo.snapshot(), event.prompt); } catch (err) { failure(ctx, err); }
	});

	async function rewind(ctx: ExtensionContext, target: Entry) {
		if (!repo || disabled) return false;
		try {
			return await repo.restore(target.commit, snapshot => record(ctx, snapshot, "before rewind"),
				async (restored, deleted) => !ctx.hasUI || ctx.ui.confirm("Restore checkpoint?",
					`${restored} files restored, ${deleted} files deleted`));
		} catch (err) {
			failure(ctx, err);
			return false;
		}
	}

	pi.on("session_before_fork", async (event, ctx) => {
		if (!repo || disabled || !ctx.hasUI) return;
		const point = ctx.sessionManager.getBranch(event.entryId).map(checkpoint).filter(cp => !!cp).at(-1);
		if (point && await ctx.ui.select("Restore code state?", ["Restore files", "Keep current files"]) === "Restore files") {
			if (!await rewind(ctx, point)) return { cancel: true };
		}
	});

	function choices(ctx: ExtensionContext) {
		return entries(ctx).map((cp, i) => ({
			cp, number: String(i + 1),
			label: `#${i + 1} ${new Date(cp.at).toTimeString().slice(0, 8)} ${cp.prompt.replace(/\s+/g, " ")}` +
				(cp.skipped?.length ? ` (${cp.skipped.length} oversized skipped)` : ""),
		})).reverse();
	}

	pi.registerCommand("checkpoints", {
		description: "List this session's file checkpoints",
		handler: async (_args, ctx) => {
			const lines = choices(ctx).map(item => item.label);
			if (!lines.length) lines.push("No checkpoints");
			if (skipped.length) lines.push(`Skipped oversized files in latest snapshot: ${skipped.join(", ")}`);
			if (disabled) lines.push(disabled);
			report(ctx, lines.join("\n"));
		},
	});

	pi.registerCommand("rewind", {
		description: "Restore files to a checkpoint (/rewind [number])",
		handler: async (args, ctx) => {
			if (!repo || disabled) return report(ctx, disabled || "Checkpoints unavailable", "warning");
			const list = choices(ctx);
			if (!list.length) return report(ctx, "No checkpoints");
			const number = args.trim();
			if (!number && !ctx.hasUI) return report(ctx, "Specify a checkpoint number with /rewind <n>", "error");
			let chosen = list.find(item => item.number === number);
			if (!number) {
				const label = await ctx.ui.select("Rewind to checkpoint", list.map(item => item.label));
				if (!label) return;
				chosen = list.find(item => item.label === label);
			}
			if (!chosen) return report(ctx, `Unknown checkpoint number: ${number}`, "error");
			if (await rewind(ctx, chosen.cp)) report(ctx, `Restored checkpoint #${chosen.number}`);
		},
	});
}
