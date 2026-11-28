import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { getAgentDir, type ExtensionAPI, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { BRAND, chip } from "../lib/brand-kit.ts";
import { section } from "../lib/config.ts";
import { defaults, RunningJobs, runWorker, workers } from "../lib/stunt.ts";
import { applyCopy, changes, createCopy, discardCopy, locateCopy, pruneCopies, type WorkCopy } from "../lib/workcopy.ts";

interface Side {
	worker: string;
	copyId?: string;
	clean: boolean;
	contractOk: boolean;
	verification: { command: string; passed: boolean; detail: string }[];
	files: string[];
	added: number;
	removed: number;
	durationMs: number;
	tokens?: number;
	cost?: number;
	errors: string[];
}

interface Duel {
	project: string;
	task: string;
	sides: Side[];
}

function scoreboard(duel: Duel) {
	return duel.sides.flatMap((side, i) => {
		const tokens = side.tokens === undefined ? "tokens unavailable" : `${side.tokens} tok`;
		const cost = side.cost === undefined ? "cost unavailable" : `$${side.cost}`;
		return [
			chip(i === 0 ? BRAND.blue : BRAND.purple, `${i === 0 ? "A" : "B"} · ${side.worker}`)
				+ ` contract ${side.contractOk ? "pass" : "fail"} · ${side.files.length} files (+${side.added}/-${side.removed}) · ${(side.durationMs / 1000).toFixed(1)}s · ${tokens} · ${cost}`,
			...(side.verification.length ? side.verification.map(v => `  ${v.passed ? "✓" : "✗"} ${v.command} ${v.detail}`) : ["  verify skipped"]),
			...side.errors.map(e => "  " + e),
		];
	});
}

export default function (pi: ExtensionAPI) {
	const running = new RunningJobs();
	let current: Duel | undefined;
	let busy = false;

	function restore(ctx: ExtensionContext) {
		current = undefined;
		for (const e of ctx.sessionManager.getBranch()) {
			if (e.type !== "custom") continue;
			if (e.customType === "llh-duel") current = e.data as Duel;
			if (e.customType === "llh-duel-closed") current = undefined;
		}
		if (ctx.hasUI) ctx.ui.setWidget("llh-duel", current && scoreboard(current));
	}

	pi.on("session_start", async (_event, ctx) => {
		const removed = pruneCopies(getAgentDir());
		if (ctx.hasUI && removed.length) ctx.ui.notify("Expired work copies: " + removed.join(", "), "info");
		restore(ctx);
	});
	pi.on("session_tree", async (_event, ctx) => restore(ctx));
	pi.on("session_shutdown", async () => { await running.shutdown(); });

	async function race(task: string, pair: string[], project: string, signal: AbortSignal): Promise<Duel> {
		const cfg = { ...defaults, ...section<typeof defaults>(project, "stuntman") };
		const verify = { commands: [] as string[], timeoutSeconds: 600, ...section<{ commands: string[]; timeoutSeconds: number }>(project, "verify") };
		const unsetGit = Object.keys(process.env).filter(key => key.startsWith("GIT_")).flatMap(key => ["-u", key]);
		const runs = await Promise.all(pair.map(async worker => {
			const side: Side = {
				worker, clean: false, contractOk: false, verification: [], files: [], added: 0, removed: 0, durationMs: 0, errors: [],
			};
			let copy: WorkCopy | undefined;
			const start = Date.now();
			try {
				signal.throwIfAborted();
				copy = createCopy(getAgentDir(), project);
				side.copyId = copy.id;
				const { details } = await runWorker({
					spec: task, worker, dgx: worker === "opencode", model: worker === cfg.worker ? cfg.model : "",
					kind: "implement", cwd: copy.dir, copy, logDir: join(getAgentDir(), "llh-worker-logs"),
					signal, timeoutMinutes: cfg.timeoutMinutes,
				});
				side.contractOk = details.contractOk;
				if (details.is_error) side.errors.push(`Worker failed (log: ${details.logPath})`);
				side.errors.push(...details.problems, ...details.differences);
				if (details.hasUsage) side.tokens = details.usage.input_tokens + details.usage.output_tokens;
				if (details.hasCost) side.cost = details.cost_usd;
			} catch (err) {
				side.errors.push(String(err));
			}
			side.durationMs = Date.now() - start;
			return { side, copy };
		}));
		await Promise.all(runs.map(async ({ side, copy }) => {
			if (!copy) return;
			for (const command of verify.commands) {
				if (signal.aborted) break;
				try {
					const result = await pi.exec("env", [...unsetGit, "bash", "-lc", command], { cwd: copy.dir, signal, timeout: verify.timeoutSeconds * 1000 });
					const passed = result.code === 0 && !result.killed;
					side.verification.push({ command, passed, detail: passed ? "" : `(exit ${result.code}${result.killed ? ", killed" : ""})` });
				} catch (err) {
					side.verification.push({ command, passed: false, detail: String(err) });
				}
			}
			try {
				const change = changes(copy);
				Object.assign(side, { files: change.names, added: change.added, removed: change.removed });
				if (!change.names.length) {
					discardCopy(copy);
					side.clean = true;
				}
			} catch (err) {
				side.errors.push(String(err));
			}
		}));
		return { project, task, sides: runs.map(r => r.side) };
	}

	function openCopy(duel: Duel, side: Side) {
		if (side.clean) return undefined;
		if (!side.copyId) throw new Error("This worker did not create a work copy");
		const copy = locateCopy(getAgentDir(), duel.project, side.copyId);
		if (!existsSync(copy.dir)) throw new Error(`Work copy expired or missing: ${copy.id}`);
		return copy;
	}

	pi.registerCommand("duel", {
		description: "Compare two isolated workers, diff or pick a|b, or discard both",
		handler: async (args, ctx) => {
			if (!ctx.hasUI) return;
			if (busy) return ctx.ui.notify("Duel is running", "warning");
			const text = args.trim();
			const action = /^(diff|pick)\s+(a|b)$/.exec(text);
			try {
				if (text === "discard" || action) {
					if (!current) throw new Error("No open duel");
					if (action) {
						const side = current.sides[action[2] === "a" ? 0 : 1];
						const copy = openCopy(current, side);
						if (action[1] === "diff") {
							const diff = copy && changes(copy, true);
							pi.sendMessage({ customType: "llh-duel-diff", content: diff ? diff.stat + "\n" + diff.patch : "No changes", display: true });
							return;
						}
						const conflicts = copy ? applyCopy(copy) : [];
						if (conflicts.length) throw new Error("Conflicting paths: " + conflicts.join(", "));
					}
					for (const side of current.sides) {
						if (side.copyId) discardCopy(locateCopy(getAgentDir(), current.project, side.copyId));
					}
					pi.appendEntry("llh-duel-closed", { pick: action?.[2] });
					current = undefined;
					ctx.ui.setWidget("llh-duel", undefined);
					return ctx.ui.notify(action ? `Applied side ${action[2].toUpperCase()}` : "Discarded duel", "info");
				}
				if (current) throw new Error("Pick a side or /duel discard before starting another duel");
				if (!text || /^(diff|pick|discard)(\s|$)/.test(text)) throw new Error("Usage: /duel [workerA workerB] <task or @spec>, diff a|b, pick a|b, discard");
				const valid = (s: string) => workers.some(w => w === s);
				let pair = section<{ pair: string[] }>(ctx.cwd, "duel").pair ?? ["opencode", "codex"];
				let task = text;
				const explicit = /^(\S+)\s+(\S+)(?:\s+([\s\S]+))?$/.exec(text);
				if (explicit && valid(explicit[1]) && valid(explicit[2])) {
					pair = explicit.slice(1, 3);
					task = explicit[3] ?? "";
				}
				if (!Array.isArray(pair) || pair.length !== 2 || !pair.every(valid)) throw new Error("duel.pair must name two Stuntman workers");
				if (task.startsWith("@")) task = readFileSync(resolve(ctx.cwd, task.slice(1)), "utf8");
				if (!task.trim()) throw new Error("Duel needs a task");
				busy = true;
				current = await running.run(ctx.signal, signal => race(task, pair, ctx.cwd, signal));
				pi.appendEntry("llh-duel", current);
				ctx.ui.setWidget("llh-duel", scoreboard(current));
			} catch (err) {
				ctx.ui.notify(String(err), "error");
			} finally {
				busy = false;
			}
		},
	});
}
