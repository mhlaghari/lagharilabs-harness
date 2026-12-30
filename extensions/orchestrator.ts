/**
 * /orchestrator: choose a model for each job once, then give it a task. The planner writes a spec, the
 * executor carries it out and the reviewer checks it, each on its own model. A job set to off is skipped.
 * `/orchestrator <job> <task>` runs one job alone. Setup with no arguments saves to ~/.pi/agent/harness.json.
 * The step runs in this session: the model is switched, the persona's prompt goes in with the input, and the
 * persona's denyTools are blocked for that step. The cloud gate and the guards still apply.
 *
 * A step is one run that starts from our own prompt (matched in before_agent_start) and ends at agent_settled,
 * so a retry or a compaction inside the run does not end it early and a run from anywhere else is ignored.
 */

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { getAgentDir, type ExtensionAPI, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { BRAND, chip } from "../lib/brand-kit.ts";
import { section } from "../lib/config.ts";
import { isLocalModel } from "../lib/local.ts";
import { extractSpec, isOff, JOBS, lastReply, parseArgs, parseRef, pipelineJobs, stepPrompt, type Job } from "../lib/orchestrator.ts";

type Models = Partial<Record<string, string>>;
type Candidate = { provider: string; model: string; thinking?: string };
type Level = ReturnType<ExtensionAPI["getThinkingLevel"]>;
type Run = { prompt: string; mine: boolean; replies: string[]; end?: { aborted: boolean; failed: boolean }; settle: (aborted: boolean) => void };

const START_WAIT_MS = 20000;

function persona(job: Job): { soul: string; deny: string[] } | undefined {
	try {
		const meta = import.meta as unknown as { dirname?: string; url?: string };
		const here = typeof meta.dirname === "string" ? meta.dirname : typeof meta.url === "string" ? dirname(fileURLToPath(meta.url)) : undefined;
		if (!here) return undefined;
		const dir = join(here, "..", "personas", job);
		const spec = JSON.parse(readFileSync(join(dir, "persona.json"), "utf-8")) as { soul?: string; denyTools?: string[] };
		const soulFile = spec.soul ? join(dir, spec.soul) : undefined;
		return { soul: soulFile && existsSync(soulFile) ? readFileSync(soulFile, "utf-8") : "", deny: spec.denyTools ?? [] };
	} catch {
		return undefined;
	}
}

/** The extension. Tests pass a short wait for a step to start; Pi uses the default export. */
export function createOrchestrator(pi: ExtensionAPI, startWaitMs = START_WAIT_MS) {
	let running = false;
	let run: Run | undefined;
	let deny = new Set<string>();
	let step = "";

	pi.on("before_agent_start", (event) => {
		if (run && event.messageType === "user" && event.prompt === run.prompt) run.mine = true;
		return undefined;
	});
	// One run can hold several agent loops: a retry, or a continuation such as the handoff nudge or failed
	// checks. Each agent_end carries only its own loop's messages, so keep every loop's reply.
	pi.on("agent_end", (event) => {
		if (!run?.mine) return;
		const reply = lastReply(event.messages as readonly unknown[]);
		if (reply.text) run.replies.push(reply.text);
		run.end = reply;
	});
	pi.on("agent_settled", (event) => {
		if (run?.mine) run.settle(event.aborted);
	});
	pi.on("session_shutdown", () => {
		run?.settle(true);
	});
	pi.on("tool_call", (event) => {
		if (running && deny.has(event.toolName)) return { block: true, reason: `The ${step} step cannot use ${event.toolName}.` };
		return undefined;
	});

	const models = (cwd: string) => section<Record<string, string>>(cwd, "orchestrator") as Models;
	// Merged across the config layers, as roles.ts reads them.
	const rolesOf = (cwd: string) => section<Record<string, Candidate[]>>(cwd, "roles");

	function table(cwd: string): string {
		const cur = models(cwd);
		return JOBS.map(job => `${job.padEnd(9)} ${isOff(cur[job]) ? "off" : cur[job]}`).join("\n");
	}

	function save(job: Job, value: string): string | undefined {
		const path = join(getAgentDir(), "harness.json");
		let data: Record<string, unknown> = {};
		if (existsSync(path)) {
			let parsed: unknown;
			try { parsed = JSON.parse(readFileSync(path, "utf-8")); } catch { return `${path} is not valid JSON, so I left it alone.`; }
			if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return `${path} is not a JSON object, so I left it alone.`;
			data = parsed as Record<string, unknown>;
		}
		const old = data.orchestrator && typeof data.orchestrator === "object" && !Array.isArray(data.orchestrator) ? data.orchestrator : {};
		data.orchestrator = { ...old, [job]: value };
		mkdirSync(dirname(path), { recursive: true });
		const temp = `${path}.tmp-${process.pid}`;
		writeFileSync(temp, `${JSON.stringify(data, null, 2)}\n`, "utf-8");
		renameSync(temp, path);
		return undefined;
	}

	async function setup(ctx: ExtensionContext) {
		for (;;) {
			const rows = table(ctx.cwd).split("\n");
			const picked = await ctx.ui.select("Orchestrator: pick a job to set its model", [...rows, "Done"]);
			if (!picked || picked === "Done") break;
			const job = JOBS[rows.indexOf(picked)];
			if (!job) continue;
			const roleNames = Object.keys(rolesOf(ctx.cwd));
			const modelNames = ctx.modelRegistry.getAvailable().map(m => `${m.provider}/${m.id}`).sort();
			const labels = ["off (skip this job)", ...roleNames.map(r => `${r} (role)`), ...modelNames];
			const values = ["off", ...roleNames, ...modelNames];
			const choice = await ctx.ui.select(`Model for the ${job}`, labels);
			if (!choice) continue;
			const problem = save(job, values[labels.indexOf(choice)]);
			if (problem) { ctx.ui.notify(problem, "error"); break; }
		}
		ctx.ui.notify(`orchestrator\n${table(ctx.cwd)}\nRun /orchestrator <task> to use it.`, "info");
	}

	/** Switch the session to the model a setting names. Returns an error message, or the label of the model. */
	async function useModel(ctx: ExtensionContext, ref: string, level: Level): Promise<{ error: string } | { label: string }> {
		const parsed = parseRef(ref);
		const candidates: Candidate[] = "role" in parsed ? rolesOf(ctx.cwd)[parsed.role] ?? [] : [{ provider: parsed.provider, model: parsed.model }];
		if (!candidates.length) return { error: `"${ref}" is not a role or a provider/model name.` };
		// As with /role, the first candidate that exists, is allowed and has a login wins.
		const problems: string[] = [];
		for (const c of candidates) {
			const name = `${c.provider}/${c.model}`;
			const model = ctx.modelRegistry.find(c.provider, c.model);
			if (!model) { problems.push(`${name} is not in models.json.`); continue; }
			// roles.ts publishes its cloud switch here. Switching to a cloud model while it is off would be
			// undone by roles.ts a moment later, so skip it before the switch.
			if (process.env.LLH_CLOUD === "0" && !isLocalModel(ctx.cwd, model)) {
				problems.push(`${name} is a cloud model and cloud is off. Run /cloud on.`);
				continue;
			}
			if (!(await pi.setModel(model))) { problems.push(`No login for ${c.provider}.`); continue; }
			pi.setThinkingLevel((c.thinking as Level | undefined) ?? level);
			return { label: name };
		}
		return { error: problems.join(" ") };
	}

	/** Send one prompt and wait until the run it starts has fully settled. */
	async function runStep(ctx: ExtensionContext, prompt: string): Promise<{ text: string } | { error: string }> {
		let settle!: (aborted: boolean) => void;
		const settled = new Promise<boolean>(resolve => { settle = resolve; });
		const current: Run = { prompt, mine: false, replies: [], settle };
		run = current;
		try {
			try { pi.sendUserMessage(prompt); } catch (err) { return { error: `Could not send the step: ${err}` }; }
			const deadline = Date.now() + startWaitMs;
			// Pi marks the agent busy before it compacts and runs the other start hooks, all before
			// before_agent_start. While it is busy the step may still be starting, so keep waiting.
			while (!current.mine && (Date.now() < deadline || !ctx.isIdle())) await new Promise(resolve => setTimeout(resolve, 100));
			if (!current.mine) return { error: `The step did not start within ${Math.round(startWaitMs / 1000)} seconds. Check the model's login, then try again.` };
			const aborted = await settled;
			if (aborted || current.end?.aborted) return { error: "Stopped." };
			const text = current.replies.join("\n\n");
			if (!current.end || current.end.failed || !text) return { error: "The model gave no reply. Check its login and try again." };
			return { text };
		} finally {
			run = undefined;
		}
	}

	pi.registerCommand("orchestrator", {
		description: "Pick a model per job, then /orchestrator <task> runs planner, executor, reviewer. /orchestrator <job> <task> runs one job.",
		handler: async (args, ctx) => {
			const cmd = parseArgs(args ?? "");
			if (cmd.kind === "setup") {
				if (ctx.hasUI) await setup(ctx);
				else ctx.ui.notify(table(ctx.cwd), "info");
				return;
			}
			if (cmd.kind === "status") { ctx.ui.notify(`orchestrator\n${table(ctx.cwd)}`, "info"); return; }
			if (cmd.kind === "usage") { ctx.ui.notify(`Usage: /orchestrator ${cmd.job} <task>`, "error"); return; }
			if (running) { ctx.ui.notify("The orchestrator is already running.", "warning"); return; }
			if (!ctx.isIdle()) { ctx.ui.notify("The agent is busy. Wait for it to finish, then run /orchestrator again.", "warning"); return; }

			const cur = models(ctx.cwd);
			const jobs = cmd.kind === "job" ? [cmd.job] : pipelineJobs(cur);
			if (cmd.kind === "job" && isOff(cur[cmd.job])) {
				ctx.ui.notify(`${cmd.job} is off. Run /orchestrator to give it a model.`, "warning");
				return;
			}
			if (!jobs.length) { ctx.ui.notify("No job has a model. Run /orchestrator to set them.", "warning"); return; }

			running = true;
			const original = ctx.model;
			const level = pi.getThinkingLevel();
			let switched = false;
			let spec: string | undefined;
			let report: string | undefined;
			try {
				for (const [i, job] of jobs.entries()) {
					step = job;
					const prompts = persona(job);
					if (!prompts) { ctx.ui.notify(`${job}: personas/${job}/persona.json is missing or not valid.`, "error"); return; }
					const picked = await useModel(ctx, cur[job]!, level);
					if ("error" in picked) { ctx.ui.notify(`${job}: ${picked.error}`, "error"); return; }
					switched = true;
					deny = new Set(prompts.deny);
					ctx.ui.setStatus("orchestrator", chip(BRAND.yellow, `${job} ${i + 1}/${jobs.length} · ${picked.label}`));
					ctx.ui.notify(`orchestrator: ${job} on ${picked.label}`, "info");
					const result = await runStep(ctx, stepPrompt(job, prompts.soul, { task: cmd.task, spec, report }));
					if ("error" in result) { ctx.ui.notify(`${job}: ${result.error}`, "error"); return; }
					if (job === "planner") spec = extractSpec(result.text);
					if (job === "executor") report = result.text;
				}
				ctx.ui.notify(`orchestrator: done (${jobs.join(" → ")})`, "info");
			} finally {
				running = false;
				deny = new Set();
				ctx.ui.setStatus("orchestrator", undefined);
				if (switched) {
					if (original) {
						if (!(await pi.setModel(original))) ctx.ui.notify(`Could not switch back to ${original.provider}/${original.id}. Use /model.`, "warning");
					} else {
						ctx.ui.notify("The model stays on the last step's model. Use /model to change it.", "warning");
					}
					pi.setThinkingLevel(level);
				}
			}
		},
	});
}

export default function (pi: ExtensionAPI) {
	createOrchestrator(pi);
}
