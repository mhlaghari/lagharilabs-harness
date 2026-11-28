import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { compareFiles, parseReport, validateReport } from "../lib/delegate-contract.ts";
import { RunningJobs, runWorker, type WorkerOptions } from "../lib/stunt.ts";

const report = { summary: "ok", files_changed: ["file"], verification: [{ command: "test", exit_code: 0 }], open_risks: [] };
const research = { summary: "ok", claims: [{ text: "claim", url: "https://example.test/doc", quote: "Some TEXT & more" }] };
const fenced = (data: unknown) => "\n```json\n" + JSON.stringify(data) + "\n```";

test("checks the last fenced report against the requested contract", () => {
	assert.deepEqual(parseReport(fenced(null) + fenced(report), "implement").problems, []);
	assert.deepEqual(parseReport(fenced(research), "research").problems, []);
	assert.match(parseReport("missing", "implement").problems[0], /missing fenced json/);
	assert.match(parseReport(fenced(report) + "\nlater", "implement").problems[0], /end with/);
	assert.deepEqual(parseReport(fenced({ summary: " ", files_changed: [1], verification: [{}], open_risks: 0 }), "implement").problems, [
		"summary must be a non-empty string", "files_changed must be a string array", "open_risks must be a string array",
		"verification[0].command must be a string", "verification[0].exit_code must be an integer",
	]);
	assert.match(parseReport(fenced({ ...research, claims: [] }), "research").problems[0], /at least one/);
	assert.deepEqual(compareFiles(["./ok", "ghost"], ["ok", "real"]), ["Changed but unreported: real", "Reported but unchanged: ghost"]);
});

test("research page checks follow redirects, normalize visible text, reject missing quotes, bad schemes and timeout", async () => {
	const reply = fenced(research);
	const options = { fetcher: async (_url: unknown, init?: RequestInit) => {
		assert.equal(init?.redirect, "follow");
		assert.ok(init?.signal);
		return new Response("<p> SOME\n<strong>text</strong>&nbsp;&amp; more</p>");
	} };
	assert.deepEqual((await validateReport(reply, "research", options)).problems, []);
	assert.match((await validateReport(reply, "research", { fetcher: async () => new Response("unrelated") })).problems[0], /quote missing/);
	assert.match((await validateReport(reply.replace("https:", "file:"), "research", { fetcher: () => assert.fail() })).problems[0], /HTTP\(S\)/);
	assert.deepEqual((await validateReport(reply, "research", { checkUrls: false, fetcher: () => assert.fail() })).problems, []);
	const slow: typeof fetch = async (_url, init) => {
		await delay(5000, null, { signal: init!.signal! });
		return new Response();
	};
	assert.match((await validateReport(reply, "research", { fetcher: slow, timeoutMs: 15 })).problems[0], /timed out/);
});

function fake(t: TestContext, code: string): WorkerOptions {
	const cwd = mkdtempSync(join(tmpdir(), "llh-stunt-"));
	const bin = join(cwd, "fake.cjs");
	writeFileSync(bin, "#!/usr/bin/env node\n" + code, { mode: 0o700 });
	const old = process.env.LLH_STUNT_BIN;
	process.env.LLH_STUNT_BIN = bin;
	t.after(() => {
		if (old === undefined) delete process.env.LLH_STUNT_BIN;
		else process.env.LLH_STUNT_BIN = old;
		rmSync(cwd, { recursive: true, force: true });
	});
	return { spec: "task", cwd, worker: "codex", kind: "implement", logDir: join(cwd, "logs"), timeoutMinutes: 1, signal: new AbortController().signal };
}

for (const repair of [true, false]) {
	test(`resumes exactly once with the contract errors (repair=${repair})`, async t => {
		const opts = fake(t, `const fs = require("node:fs");
fs.appendFileSync("calls", JSON.stringify(process.argv.slice(2)) + "\\n");
const result = process.argv[2] === "resume" && ${repair} ? ${JSON.stringify(fenced(report))} : "invalid";
console.log(JSON.stringify({result, session_id: "session", usage: {input_tokens: 12}, cost_usd: 0.1}));`);
		const { text, details } = await runWorker(opts);
		assert.equal(details.contractOk, repair);
		assert.equal(details.usage.input_tokens, 24);
		assert.equal(details.cost_usd, 0.2);
		assert.equal(text.startsWith("Contract failed: missing fenced json block"), !repair);
		const calls = readFileSync(join(opts.cwd, "calls"), "utf8").trim().split("\n").map(l => JSON.parse(l));
		assert.equal(calls.length, 2);
		assert.equal(calls[0][0], "exec");
		assert.match(calls[0][1], /files_changed/);
		assert.deepEqual(calls[1].slice(0, 2), ["resume", "session"]);
		assert.match(calls[1][2], /missing fenced json block/);
	});
}

for (const reason of ["abort", "timeout", "shutdown", "escalate"]) {
	test(`${reason} stops the worker process group and confirms the sleeping child is gone`, async t => {
		const opts = fake(t, `const child = require("node:child_process").spawn("sleep", ["120"]);
if (${reason === "escalate"}) process.on("SIGTERM", () => {});
require("node:fs").writeFileSync("pids", [process.pid, child.pid].join(" "));
setInterval(() => {}, 1000);`);
		const controller = new AbortController();
		const running = new RunningJobs();
		const task = running.run(controller.signal, signal => runWorker({ ...opts, timeoutMinutes: reason === "timeout" ? 0.02 : 1, signal }));
		const check = assert.rejects(task, reason === "timeout" ? /timed out: stopped/ : /cancelled: stopped/);
		const path = join(opts.cwd, "pids");
		for (let i = 0; i < 200 && !existsSync(path); i++) await delay(10);
		const pids = readFileSync(path, "utf8").split(" ").map(Number);
		if (reason === "abort" || reason === "escalate") controller.abort();
		if (reason === "shutdown") await running.shutdown();
		await check;
		for (const pid of pids) assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
	});
}

test("delegate tool keeps isolated feedback in the same copy, and its commands list and apply the job", async t => {
	const { default: delegate } = await import("../extensions/delegate.ts");
	const opts = fake(t, `const fs = require("node:fs");
const resumed = process.argv[2] === "resume";
if (resumed && fs.readFileSync("work", "utf8") !== "initial") process.exit(2);
fs.writeFileSync("work", resumed ? "revised" : "initial");
const result = ["\x60\x60\x60json", JSON.stringify({summary:"ok",files_changed:["work"],verification:[],open_risks:[]}), "\x60\x60\x60"].join("\\n");
console.log(JSON.stringify({result, session_id:"sid", backend:process.env.STUNTMAN_WORKER}));`);
	const { mkdirSync } = await import("node:fs");
	const { locateCopy } = await import("../lib/workcopy.ts");
	const agent = join(opts.cwd, "agent");
	const project = join(opts.cwd, "project");
	mkdirSync(project);
	const old = process.env.PI_CODING_AGENT_DIR;
	process.env.PI_CODING_AGENT_DIR = agent;
	t.after(() => {
		if (old === undefined) delete process.env.PI_CODING_AGENT_DIR;
		else process.env.PI_CODING_AGENT_DIR = old;
	});
	const notes: string[] = [];
	const ctx = { cwd: project, hasUI: false, ui: {
		notify(message: string) { notes.push(message); }, setStatus() {}, setWorkingMessage() {},
	} };
	type Result = Awaited<ReturnType<typeof runWorker>>["details"];
	let tool!: { execute(id: string, args: object, signal: undefined, update: undefined, context: typeof ctx): Promise<{ details: Result }> };
	const commands = new Map<string, (args: string, context: typeof ctx) => Promise<void>>();
	delegate({
		on() {}, appendEntry() {},
		registerTool(registered: typeof tool) { tool = registered; },
		registerCommand(name: string, options: { handler: (args: string, context: typeof ctx) => Promise<void> }) { commands.set(name, options.handler); },
	} as unknown as import("@earendil-works/pi-coding-agent").ExtensionAPI);
	const run = (args: object) => tool.execute("call", args, undefined, undefined, ctx);
	const first = await run({ spec: "task", worker: "codex", isolate: true });
	assert.ok(first.details.copyId);
	const copy = locateCopy(agent, project, first.details.copyId);
	assert.equal(first.details.contractOk, true);
	assert.equal(existsSync(join(project, "work")), false);
	const resumed = await run({ session_id: "sid", feedback: "revise" });
	assert.equal(resumed.details.backend, "codex");
	assert.equal(resumed.details.copyId, copy.id);
	assert.deepEqual(resumed.details.differences, []);
	ctx.hasUI = true;
	await commands.get("delegate")!("jobs", ctx);
	assert.ok(notes.at(-1)?.includes(copy.dir));
	await commands.get("delegate")!("apply " + copy.id, ctx);
	assert.equal(readFileSync(join(project, "work"), "utf8"), "revised");
	assert.equal(existsSync(copy.dir), false);
});
