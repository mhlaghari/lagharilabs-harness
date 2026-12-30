import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { StringEnum } from "@earendil-works/pi-ai";
import { getAgentDir, type ExtensionAPI, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { BRAND, chip } from "../lib/brand-kit.ts";
import { section } from "../lib/config.ts";
import type { ReportKind } from "../lib/delegate-contract.ts";
import { defaults, resolveStunt, RunningJobs, runWorker, workers, type JobDetails } from "../lib/stunt.ts";
import { applyCopy, changes, createCopy, discardCopy, locateCopy, pruneCopies, type WorkCopy } from "../lib/workcopy.ts";

function extensionDir(): string | undefined {
	try {
		const meta = import.meta as unknown as { dirname?: string; url?: string };
		if (typeof meta.dirname === "string") return meta.dirname;
		if (typeof meta.url === "string") return dirname(fileURLToPath(meta.url));
	} catch {
		/* ignore */
	}
	return undefined;
}

function loadSpecTemplate(): string {
	const fallback = "# Task\n\n## Goal\n\n## Acceptance criteria\n\n## Files to create/modify (absolute or repo-relative paths, exact changes)\n\n## Constraints\n\n## Verification (exact commands)\n";
	try {
		const dir = extensionDir();
		if (dir) {
			const p = join(dir, "..", "prompts", "spec.md");
			if (existsSync(p)) return readFileSync(p, "utf-8");
		}
	} catch {
		/* ignore, use fallback */
	}
	return fallback;
}

const DelegateParams = Type.Object({
	spec: Type.Optional(Type.String()),
	worker: Type.Optional(StringEnum(workers)),
	model: Type.Optional(Type.String()),
	session_id: Type.Optional(Type.String()),
	feedback: Type.Optional(Type.String()),
	cwd: Type.Optional(Type.String()),
	kind: Type.Optional(StringEnum(["implement", "research"] as const)),
	isolate: Type.Optional(Type.Boolean()),
});

interface Args {
	spec?: string; worker?: string; model?: string; session_id?: string; feedback?: string;
	cwd?: string; kind?: ReportKind; isolate?: boolean;
}

export default function (pi: ExtensionAPI) {
	let jobs: JobDetails[] = [];
	const copies = new Map<string, WorkCopy>();
	const busy = new Set<string>();
	const running = new RunningJobs();

	function status(ctx: ExtensionContext) {
		if (!ctx.hasUI) return;
		const tokens = jobs.reduce((n, j) => n + j.usage.input_tokens + j.usage.output_tokens, 0);
		const cost = jobs.reduce((n, j) => n + j.cost_usd, 0);
		ctx.ui.setStatus("stuntman", jobs.length ? chip(BRAND.blue, `${jobs.length} jobs · ${tokens} tok · $${cost.toFixed(2)}`) : undefined);
	}

	function restore(ctx: ExtensionContext) {
		jobs = [];
		copies.clear();
		for (const entry of ctx.sessionManager.getBranch()) {
			if (entry.type === "custom" && entry.customType === "llh-delegate-copy") {
				const { project, id } = entry.data as WorkCopy;
				if (existsSync(project)) copies.set(id, locateCopy(getAgentDir(), project, id));
			}
			if (entry.type !== "message") continue;
			const msg = entry.message;
			if ((msg.role === "toolResult" && msg.toolName === "delegate") || (msg.role === "custom" && msg.customType === "stuntman-result")) {
				const details = msg.details as JobDetails | undefined;
				if (details?.backend) jobs.push(details);
			}
		}
		status(ctx);
	}

	pi.on("session_start", async (_event, ctx) => {
		const removed = pruneCopies(getAgentDir());
		if (ctx.hasUI && removed.length) ctx.ui.notify("Expired work copies: " + removed.join(", "), "info");
		restore(ctx);
	});
	pi.on("session_tree", async (_event, ctx) => restore(ctx));
	pi.on("session_shutdown", async (_event, ctx) => {
		for (const result of await running.shutdown()) {
			if (ctx.hasUI && result.status === "rejected") ctx.ui.notify(String(result.reason), "warning");
		}
	});

	async function run(args: Args, ctx: ExtensionContext, signal?: AbortSignal) {
		const prior = args.session_id ? [...jobs].reverse().find(j => j.session_id === args.session_id) : undefined;
		const project = resolve(ctx.cwd, args.cwd ?? prior?.project ?? ".");
		const cfg = { ...defaults, ...section<typeof defaults>(project, "stuntman") };
		if (args.session_id && jobs.filter(j => j.session_id === args.session_id && j.kind === "resume").length >= cfg.maxFeedbackRounds) {
			throw new Error(`Feedback limit reached for ${args.session_id} (${cfg.maxFeedbackRounds} rounds)`);
		}
		const spec = args.session_id ? args.feedback : args.spec;
		if (!spec?.trim()) throw new Error("delegate needs a spec or session_id + feedback");
		return running.run(signal, async active => {
			active.throwIfAborted();
			let copy: WorkCopy | undefined;
			if (prior?.copyId) {
				copy = copies.get(prior.copyId);
				if (!copy || !existsSync(copy.dir)) {
					if (!prior.cleanCopy) throw new Error("The isolated session's copy has been closed");
					copy = createCopy(getAgentDir(), prior.project, prior.copyId);
					copies.set(copy.id, copy);
				}
			} else if (args.isolate) {
				copy = createCopy(getAgentDir(), project);
				copies.set(copy.id, copy);
				pi.appendEntry("llh-delegate-copy", { project: copy.project, id: copy.id });
			}
			if (copy && busy.has(copy.id)) throw new Error("Work copy is busy");
			if (copy) busy.add(copy.id);
			const worker = args.worker ?? prior?.worker ?? cfg.worker;
			if (ctx.hasUI) ctx.ui.setWorkingMessage(`Stuntman worker (${worker}) running…`);
			let clean = false;
			try {
				const result = await runWorker({
					spec, worker, session_id: args.session_id, model: args.model ?? prior?.model ?? (cfg.model || undefined),
					kind: args.kind ?? prior?.reportKind ?? "implement", cwd: copy?.dir ?? project, copy,
					logDir: copy ? join(getAgentDir(), "llh-worker-logs") : join(project, ".pi", "stuntman"),
					timeoutMinutes: cfg.timeoutMinutes, signal: active,
					checkUrls: section<{ checkUrls: boolean }>(project, "delegate").checkUrls,
				});
				jobs.push(result.details);
				status(ctx);
				if (copy) {
					clean = result.details.cleanCopy === true;
					result.text += clean ? `\nJob ${copy.id}: clean copy removed` : `\nJob ${copy.id}: ${copy.dir}`;
				}
				return result;
			} catch (err) {
				if (copy && !String(err).includes("could not confirm stop")) {
					try { clean = !changes(copy).names.length; } catch { /* Preserve an unreadable copy for inspection. */ }
				}
				throw err;
			} finally {
				if (copy) {
					busy.delete(copy.id);
					if (clean) discardCopy(copy);
				}
				if (ctx.hasUI) ctx.ui.setWorkingMessage();
			}
		});
	}

	pi.registerTool({
		name: "delegate", label: "Delegate", description: "Send a spec or feedback to a Stuntman worker and check its final report. Workers: opencode, codex, agy, muse, claude. For Claude models use worker agy with model claude-opus-5-5-high or claude-sonnet-5-5-high; worker claude needs a local proxy.",
		parameters: DelegateParams, executionMode: "sequential",
		async execute(_id, params, signal, _update, ctx) {
			const { text, details } = await run(params as Args, ctx, signal);
			return { content: [{ type: "text", text }], details };
		},
	});

	function listJobs() {
		const lines = jobs.map(j => `${j.copyId ?? j.id ?? "-"} ${j.backend} · ${j.session_id ?? "no session"} · ${j.usage.input_tokens + j.usage.output_tokens} tok · $${j.cost_usd}${j.is_error ? " ERROR" : ""}`);
		for (const copy of copies.values()) {
			if (existsSync(copy.dir)) lines.push(`${copy.id} ${copy.dir}${busy.has(copy.id) ? " (running)" : ""}`);
		}
		return lines.join("\n") || "No jobs yet";
	}

	pi.registerCommand("delegate", {
		description: "Run a worker, list jobs, or apply/discard an isolated job",
		handler: async (args, ctx) => {
			if (!ctx.hasUI) return;
			try {
				let spec = args.trim();
				if (spec === "jobs") return ctx.ui.notify(listJobs(), "info");
				const action = /^(apply|discard)(?:\s+(\S+))?$/.exec(spec);
				if (action) {
					const copy = copies.get(action[2]);
					if (!copy || !existsSync(copy.dir)) throw new Error("Expected an open job ID from /delegate jobs");
					if (busy.has(copy.id)) throw new Error("Work copy is busy");
					if (action[1] === "apply") {
						const conflicts = applyCopy(copy);
						if (conflicts.length) throw new Error("Conflicting paths: " + conflicts.join(", "));
					} else discardCopy(copy);
					return ctx.ui.notify(`${action[1] === "apply" ? "Applied" : "Discarded"} ${copy.id}`, "info");
				}
				if (!spec) spec = (await ctx.ui.editor("Stuntman spec", loadSpecTemplate()))?.trim() ?? "";
				if (!spec) return;
				const { text, details } = await run({ spec }, ctx, ctx.signal);
				pi.sendMessage({ customType: "stuntman-result", content: text, display: true, details }, { triggerTurn: true });
			} catch (err) {
				ctx.ui.notify(String(err), "error");
			}
		},
	});

	pi.registerCommand("stuntman", {
		description: "List worker jobs, resume a session or check backend availability",
		handler: async (args, ctx) => {
			if (!ctx.hasUI) return;
			const command = args.trim();
			try {
				if (!command) return ctx.ui.notify(listJobs(), "info");
				if (command === "status") {
					const cfg = { ...defaults, ...section<typeof defaults>(ctx.cwd, "stuntman") };
					const checks = await Promise.all(workers.map(async name => `${name}=${(await pi.exec("which", [name])).code === 0 ? "yes" : "no"}`));
					return ctx.ui.notify(`stunt: ${resolveStunt() ?? "missing"}\nworker: ${cfg.worker} model: ${cfg.model || "(none)"}\ncli: ${checks.join(" ")}`, "info");
				}
				const match = /^resume\s+(\S+)\s+([\s\S]+)$/.exec(command);
				if (!match) throw new Error("Usage: /stuntman [resume <sid> <feedback> | status]");
				const { text, details } = await run({ session_id: match[1], feedback: match[2] }, ctx, ctx.signal);
				pi.sendMessage({ customType: "stuntman-result", content: text, display: true, details }, { triggerTurn: true });
			} catch (err) {
				ctx.ui.notify(String(err), "error");
			}
		},
	});
}
