import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

// lib/config.ts reads the agent dir from PI_CODING_AGENT_DIR through Pi's getAgentDir().
const root = mkdtempSync(join(tmpdir(), "llh-orchestrator-"));
const agent = join(root, "agent");
const project = join(root, "project");
mkdirSync(agent, { recursive: true });
mkdirSync(project, { recursive: true });
process.env.PI_CODING_AGENT_DIR = agent;
const configPath = join(agent, "harness.json");
const writeConfig = (data: unknown) => writeFileSync(configPath, JSON.stringify(data));
const { createOrchestrator } = await import("../extensions/orchestrator.ts");
const lib = await import("../lib/orchestrator.ts");
const { SENSITIVE_KEYS } = await import("../lib/config.ts");

test.after(() => { delete process.env.LLH_CLOUD; rmSync(root, { recursive: true, force: true }); });

test("arguments pick setup, status, one job or the pipeline", () => {
	assert.deepEqual(lib.parseArgs(""), { kind: "setup" });
	assert.deepEqual(lib.parseArgs("status"), { kind: "status" });
	assert.deepEqual(lib.parseArgs("fix the login bug"), { kind: "pipeline", task: "fix the login bug" });
	assert.deepEqual(lib.parseArgs("debugger the test hangs"), { kind: "job", job: "debugger", task: "the test hangs" });
	assert.deepEqual(lib.parseArgs("scout"), { kind: "usage", job: "scout" });
	assert.deepEqual(lib.parseArgs("planning the work"), { kind: "pipeline", task: "planning the work" });
});

test("settings: off values, model and role names, and which pipeline jobs run", () => {
	for (const v of [undefined, "", "off", "OFF", "n/a", "na", 5, null, {}]) assert.equal(lib.isOff(v), true, String(v));
	assert.equal(lib.isOff("fast"), false);
	assert.deepEqual(lib.parseRef("oathbreaker/oathbreaker-glm-5.3"), { provider: "oathbreaker", model: "oathbreaker-glm-5.3" });
	assert.deepEqual(lib.parseRef("ollama/huihui_ai/Qwen4-abliterated:latest"), { provider: "ollama", model: "huihui_ai/Qwen4-abliterated:latest" });
	assert.deepEqual(lib.parseRef("deep"), { role: "deep" });
	assert.deepEqual(lib.pipelineJobs({ planner: "deep", executor: "off", reviewer: "x/y", debugger: "fast" }), ["planner", "reviewer"]);
});

test("replies and specs are read from a finished run", () => {
	const reply = lib.lastReply([
		{ role: "user", content: "x" },
		{ role: "assistant", content: [{ type: "thinking", thinking: "hmm" }, { type: "text", text: "one" }, { type: "text", text: "two" }], stopReason: "stop" },
	]);
	assert.deepEqual(reply, { text: "one\ntwo", aborted: false, failed: false });
	assert.equal(lib.lastReply([{ role: "assistant", content: [], stopReason: "aborted" }]).aborted, true);
	assert.equal(lib.lastReply([{ role: "assistant", content: [], stopReason: "error" }]).failed, true);
	assert.equal(lib.lastReply([]).failed, true);
	assert.equal(lib.extractSpec("Plan:\n```spec\n# Task\nDo X\n```\nbye"), "# Task\nDo X");
	assert.equal(lib.extractSpec("  just text  "), "just text");
});

test("each step's prompt carries the persona and the right input", () => {
	const plan = lib.stepPrompt("planner", "SOUL-P", { task: "T" });
	assert.match(plan, /act as the planner/);
	assert.match(plan, /SOUL-P/);
	assert.match(plan, /Task from the owner:\nT/);
	assert.match(lib.stepPrompt("executor", "SOUL-E", { task: "T", spec: "S" }), /Spec to carry out:\nS$/);
	assert.match(lib.stepPrompt("executor", "SOUL-E", { task: "T" }), /Spec to carry out:\nT$/);
	const review = lib.stepPrompt("reviewer", "SOUL-R", { task: "T", spec: "S", report: "R" });
	assert.match(review, /carried out this spec:\nS/);
	assert.match(review, /Executor report:\nR/);
	assert.match(lib.stepPrompt("debugger", "SOUL-D", { task: "T" }), /---\nT$/);
});

test("a project file can never set the orchestrator models", () => {
	assert.ok(SENSITIVE_KEYS.includes("orchestrator"));
});

type Handler = (event: Record<string, unknown>) => unknown;
interface Options {
	startDelay?: number; refuse?: boolean; throwOnSend?: boolean; busy?: boolean; stray?: boolean; retry?: boolean;
	abort?: boolean; shutdownMidStep?: boolean; restoreFails?: boolean; cloudBaseUrl?: string; selects?: string[]; waitMs?: number;
	/** A second agent loop after the reply, as the handoff nudge or failed checks start. */
	continuation?: string;
	/** Pi counts the agent busy from the send, before compaction and before_agent_start. */
	busyWhileStarting?: boolean;
	/** setModel fails for this provider, as Pi does without a login. */
	noLogin?: string;
}

/** A fake Pi host. Runs start after `startDelay`, as in Pi where hooks run before agent_start. */
function host(replies: Record<string, string>, o: Options = {}) {
	const handlers = new Map<string, Handler[]>();
	let command: ((args: string, ctx: ExtensionContext) => Promise<void>) | undefined;
	const log = {
		prompts: [] as string[], modelsAtStart: [] as string[], notes: [] as string[], edits: [] as unknown[], reads: [] as unknown[],
		levels: [] as string[], setModels: [] as string[], selects: [] as string[][],
	};
	let current = "orig/model";
	let active = false;
	const fire = (name: string, event: Record<string, unknown> = {}) => (handlers.get(name) ?? []).map(h => h(event)).find(r => r !== undefined);
	const reply = (text: string, stopReason = "stop") => ({ role: "assistant", content: [{ type: "text", text }], stopReason });
	const pi = {
		on: (name: string, fn: Handler) => { handlers.set(name, [...(handlers.get(name) ?? []), fn]); },
		registerCommand: (_: string, def: { handler: typeof command }) => { command = def.handler; },
		setModel: async (m: { provider: string; id: string }) => {
			const name = `${m.provider}/${m.id}`;
			log.setModels.push(name);
			if (o.restoreFails && name === "orig/model") return false;
			if (m.provider === o.noLogin) return false;
			current = name;
			return true;
		},
		setThinkingLevel: (level: string) => { log.levels.push(level); },
		getThinkingLevel: () => "off",
		sendUserMessage(prompt: string) {
			if (o.throwOnSend) throw new Error("agent is streaming");
			log.prompts.push(prompt);
			if (o.refuse) return;
			const job = /act as the (\w+)/.exec(prompt)?.[1] ?? "?";
			if (o.stray) {
				// A run from somewhere else ends first. The orchestrator must ignore it.
				fire("agent_end", { messages: [reply("STRAY")] });
				fire("agent_settled", { aborted: false });
			}
			if (o.busyWhileStarting) active = true;
			setTimeout(() => {
				active = true;
				log.modelsAtStart.push(current);
				fire("before_agent_start", { messageType: "user", prompt });
				log.edits.push(fire("tool_call", { toolName: "edit" }));
				log.reads.push(fire("tool_call", { toolName: "read" }));
				if (o.shutdownMidStep) { fire("session_shutdown"); return; }
				setTimeout(() => {
					if (o.retry) fire("agent_end", { messages: [{ role: "assistant", content: [], stopReason: "error" }] });
					fire("agent_end", { messages: [reply(replies[job] ?? "", o.abort ? "aborted" : "stop")] });
					if (o.continuation) fire("agent_end", { messages: [reply(o.continuation)] });
					active = false;
					fire("agent_settled", { aborted: o.abort === true });
				}, 10);
			}, o.startDelay ?? 0);
		},
	};
	createOrchestrator(pi as unknown as ExtensionAPI, o.waitMs ?? 300);
	const selects = [...(o.selects ?? [])];
	const ctx = {
		cwd: project, hasUI: true,
		get model() { return { provider: "orig", id: "model" }; },
		modelRegistry: {
			find: (provider: string, id: string) => ({ provider, id, baseUrl: o.cloudBaseUrl }),
			getAvailable: () => [{ provider: "prov", id: "m1" }],
		},
		isIdle: () => !o.busy && !active,
		ui: {
			notify: (m: string) => { log.notes.push(m); }, setStatus() {},
			select: async (_: string, choices: string[]) => { log.selects.push(choices); return selects.shift(); },
		},
	};
	return { run: (args: string) => command!(args, ctx as unknown as ExtensionContext), log, current: () => current, fire };
}

const pipeline = () => writeConfig({
	orchestrator: { planner: "prov/plan-model", executor: "fast", reviewer: "prov/review-model" },
	roles: { fast: [{ provider: "prov", model: "exec-model", thinking: "low" }] },
});
const replies = { planner: "Plan.\n```spec\n# Task\nDo X\n```", executor: "Changed a.ts; tests pass.", reviewer: "No issues." };

test("a task runs planner, executor, reviewer on their own models and restores yours", async () => {
	pipeline();
	const h = host(replies);
	await h.run("add a retry to fetch");
	assert.deepEqual(h.log.modelsAtStart, ["prov/plan-model", "prov/exec-model", "prov/review-model"]);
	assert.match(h.log.prompts[0], /Task from the owner:\nadd a retry to fetch/);
	assert.match(h.log.prompts[1], /Spec to carry out:\n# Task\nDo X$/);
	assert.match(h.log.prompts[2], /carried out this spec:\n# Task\nDo X/);
	assert.match(h.log.prompts[2], /Executor report:\nChanged a.ts; tests pass./);
	assert.equal(h.current(), "orig/model");
	assert.match(h.log.notes.at(-1)!, /done \(planner → executor → reviewer\)/);
	// The planner and the reviewer cannot edit; the executor can. Reading is always allowed.
	assert.equal((h.log.edits[0] as { block?: boolean })?.block, true);
	assert.equal(h.log.edits[1], undefined);
	assert.equal((h.log.edits[2] as { block?: boolean })?.block, true);
	assert.deepEqual(h.log.reads, [undefined, undefined, undefined]);
	// The role's thinking level applies to its step; a plain model keeps yours. Yours comes back at the end.
	assert.deepEqual(h.log.levels, ["off", "low", "off", "off"]);
	// Nothing is blocked after the run.
	assert.equal(h.fire("tool_call", { toolName: "edit" }), undefined);
});

test("a slow start does not end the step early or restore the model under a running step", async () => {
	pipeline();
	const h = host(replies, { startDelay: 600, waitMs: 3000 });
	await h.run("add a retry to fetch");
	assert.deepEqual(h.log.modelsAtStart, ["prov/plan-model", "prov/exec-model", "prov/review-model"]);
	assert.match(h.log.notes.at(-1)!, /done/);
});

test("a start that waits on a busy agent, as during a compaction, is not given up at the deadline", async () => {
	pipeline();
	const h = host(replies, { startDelay: 500, waitMs: 150, busyWhileStarting: true });
	await h.run("add a retry to fetch");
	assert.deepEqual(h.log.modelsAtStart, ["prov/plan-model", "prov/exec-model", "prov/review-model"]);
	assert.match(h.log.notes.at(-1)!, /done/);
	assert.equal(h.current(), "orig/model");
});

test("a continuation inside a step, such as the handoff nudge, keeps the step's own reply", async () => {
	pipeline();
	const h = host(replies, { continuation: "Updated HANDOFF.md and STATUS.md." });
	await h.run("add a retry to fetch");
	assert.match(h.log.prompts[1], /Spec to carry out:\n# Task\nDo X$/);
	assert.match(h.log.prompts[2], /Executor report:\nChanged a.ts; tests pass.\n\nUpdated HANDOFF.md and STATUS.md./);
	assert.match(h.log.notes.at(-1)!, /done/);
});

test("a role skips cloud models while cloud is off and models with no login, as /role does", async () => {
	writeConfig({
		orchestrator: { planner: "cheap" },
		roles: { cheap: [{ provider: "cloudp", model: "c1" }, { provider: "llama.cpp", model: "n1" }, { provider: "ollama", model: "local1" }] },
	});
	process.env.LLH_CLOUD = "0";
	try {
		const h = host({ planner: "Plan." }, { cloudBaseUrl: "https://cloud.example.com/v1", noLogin: "llama.cpp" });
		await h.run("do a thing");
		assert.deepEqual(h.log.setModels, ["llama.cpp/n1", "ollama/local1", "orig/model"]);
		assert.deepEqual(h.log.modelsAtStart, ["ollama/local1"]);
		assert.match(h.log.notes.at(-1)!, /done \(planner\)/);
		writeConfig({ orchestrator: { planner: "cheap" }, roles: { cheap: [{ provider: "cloudp", model: "c1" }, { provider: "llama.cpp", model: "n1" }] } });
		const none = host({}, { cloudBaseUrl: "https://cloud.example.com/v1", noLogin: "llama.cpp" });
		await none.run("do a thing");
		assert.equal(none.log.prompts.length, 0);
		assert.match(none.log.notes.at(-1)!, /cloudp\/c1 is a cloud model and cloud is off\. Run \/cloud on\. No login for llama\.cpp\./);
	} finally {
		delete process.env.LLH_CLOUD;
	}
});

test("role names are read across the config layers, as roles.ts reads them", async () => {
	pipeline(); // the global layer defines the role "fast"
	const patch = join(root, "patch.json");
	writeFileSync(patch, JSON.stringify({ roles: { extra: [{ provider: "prov", model: "extra-model" }] } }));
	process.env.LLH_PATCH = patch;
	try {
		const h = host(replies);
		await h.run("executor rename foo");
		assert.deepEqual(h.log.modelsAtStart, ["prov/exec-model"]);
	} finally {
		delete process.env.LLH_PATCH;
	}
});

test("runs that are not ours, and a retry inside our run, do not confuse it", async () => {
	pipeline();
	const stray = host(replies, { stray: true });
	await stray.run("add a retry to fetch");
	assert.match(stray.log.prompts[1], /Spec to carry out:\n# Task\nDo X$/);
	assert.match(stray.log.notes.at(-1)!, /done/);
	const retry = host(replies, { retry: true });
	await retry.run("add a retry to fetch");
	assert.match(retry.log.prompts[2], /Executor report:\nChanged a.ts; tests pass./);
	assert.match(retry.log.notes.at(-1)!, /done/);
});

test("a job set to off is skipped, and the executor gets the task when there is no planner", async () => {
	writeConfig({ orchestrator: { planner: "off", executor: "prov/exec-model", reviewer: "n/a" } });
	const h = host({ executor: "Done." });
	await h.run("rename foo to bar");
	assert.deepEqual(h.log.modelsAtStart, ["prov/exec-model"]);
	assert.match(h.log.prompts[0], /Spec to carry out:\nrename foo to bar$/);
});

test("one job runs alone on its model; an off job is refused", async () => {
	writeConfig({ orchestrator: { debugger: "prov/debug-model", scout: "off" } });
	const h = host({ debugger: "Found it." });
	await h.run("debugger the login test hangs");
	assert.deepEqual(h.log.modelsAtStart, ["prov/debug-model"]);
	assert.match(h.log.prompts[0], /---\nthe login test hangs$/);
	await h.run("scout map the api");
	assert.equal(h.log.prompts.length, 1);
	assert.match(h.log.notes.at(-1)!, /scout is off/);
});

test("a step that never starts stops the run, says why, and restores the model", async () => {
	pipeline();
	const h = host({}, { refuse: true });
	await h.run("do a thing");
	assert.equal(h.log.prompts.length, 1);
	assert.match(h.log.notes.at(-1)!, /did not start within/);
	assert.equal(h.current(), "orig/model");
});

test("a send that throws, a busy agent and a bad model name stop the run cleanly", async () => {
	pipeline();
	const thrown = host({}, { throwOnSend: true });
	await thrown.run("do a thing");
	assert.match(thrown.log.notes.at(-1)!, /Could not send the step.*streaming/);
	assert.equal(thrown.current(), "orig/model");
	assert.equal(thrown.fire("tool_call", { toolName: "edit" }), undefined);
	const busy = host(replies, { busy: true });
	await busy.run("do a thing");
	assert.deepEqual(busy.log.setModels, []);
	assert.match(busy.log.notes.at(-1)!, /agent is busy/);
	writeConfig({ orchestrator: { planner: "nonexistent-role" } });
	const bad = host({});
	await bad.run("do a thing");
	assert.equal(bad.log.prompts.length, 0);
	assert.match(bad.log.notes.at(-1)!, /planner: "nonexistent-role" is not a role/);
});

test("a cloud model while cloud is off is refused before the model is switched", async () => {
	pipeline();
	process.env.LLH_CLOUD = "0";
	try {
		const h = host(replies, { cloudBaseUrl: "https://cloud.example.com/v1" });
		await h.run("do a thing");
		assert.deepEqual(h.log.setModels, []);
		assert.equal(h.log.prompts.length, 0);
		assert.match(h.log.notes.at(-1)!, /planner: prov\/plan-model is a cloud model and cloud is off\. Run \/cloud on\./);
		process.env.LLH_CLOUD = "1";
		const on = host(replies, { cloudBaseUrl: "https://cloud.example.com/v1" });
		await on.run("do a thing");
		assert.match(on.log.notes.at(-1)!, /done/);
	} finally {
		delete process.env.LLH_CLOUD;
	}
});

test("Escape, a closing session and a failed restore end the run with a clear message", async () => {
	pipeline();
	const aborted = host(replies, { abort: true });
	await aborted.run("do a thing");
	assert.match(aborted.log.notes.at(-1)!, /planner: Stopped\./);
	assert.equal(aborted.log.prompts.length, 1);
	assert.equal(aborted.current(), "orig/model");
	const closing = host(replies, { shutdownMidStep: true });
	await closing.run("do a thing");
	assert.match(closing.log.notes.at(-1)!, /Stopped\./);
	const stuck = host(replies, { restoreFails: true });
	await stuck.run("do a thing");
	assert.ok(stuck.log.notes.some(n => /Could not switch back to orig\/model/.test(n)));
});

test("setup saves one job at a time, keeps every other key, and never overwrites a file it cannot read", async () => {
	writeConfig({ cloud: false, roles: { fast: [] }, orchestrator: { executor: "fast" } });
	const h = host({}, { selects: ["planner   off", "off (skip this job)", "executor  fast", "prov/m1", "Done"] });
	await h.run("");
	const saved = JSON.parse(readFileSync(configPath, "utf-8"));
	assert.deepEqual(saved.orchestrator, { executor: "prov/m1", planner: "off" });
	assert.equal(saved.cloud, false);
	assert.deepEqual(saved.roles, { fast: [] });
	assert.deepEqual(h.log.selects[0].at(-1), "Done");
	assert.ok(h.log.selects[1].includes("fast (role)") && h.log.selects[1].includes("prov/m1"));
	for (const bad of ["[1,2]", "null", "{ not json"]) {
		writeFileSync(configPath, bad);
		const g = host({}, { selects: ["planner   off", "off (skip this job)"] });
		await g.run("");
		assert.equal(readFileSync(configPath, "utf-8"), bad);
		assert.ok(g.log.notes.some(n => /left it alone/.test(n)), bad);
	}
	writeConfig({ orchestrator: { planner: 5, executor: null } });
	const odd = host({});
	await odd.run("status");
	assert.match(odd.log.notes.at(-1)!, /planner +off/);
});
