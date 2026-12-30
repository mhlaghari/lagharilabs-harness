import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import pacing from "../extensions/pacing.ts";
import {
	applyUserPrompt, buildPacingContext, emptyPacingState, estimateContextPercent, evaluateHardTurnPause,
	evaluateSoftSignals, MAX_CONTEXT_CHARS, PACING_ENTRY, pacingConfig, recordToolOutcome, restorePacingState,
} from "../lib/pacing.ts";

function fixture(t: TestContext, options: Record<string, unknown> = {}) {
	const cwd = mkdtempSync(join(tmpdir(), "llh-pace-"));
	const original = process.env.PI_CODING_AGENT_DIR;
	const patch = process.env.LLH_PATCH;
	process.env.PI_CODING_AGENT_DIR = cwd;
	process.env.LLH_PATCH = join(cwd, "empty.json");
	writeFileSync(process.env.LLH_PATCH, JSON.stringify({ pacing: { enabled: true, ...options } }));
	t.after(() => {
		if (original === undefined) delete process.env.PI_CODING_AGENT_DIR;
		else process.env.PI_CODING_AGENT_DIR = original;
		if (patch === undefined) delete process.env.LLH_PATCH;
		else process.env.LLH_PATCH = patch;
		rmSync(cwd, { recursive: true, force: true });
	});
	const entries: unknown[] = [];
	const notices: string[] = [];
	const submitted: string[] = [];
	const hooks = new Map<string, (event: unknown, ctx: unknown) => { messages?: {content: string}[] } | undefined>();
	let command!: (args: string, ctx: unknown) => Promise<void>;
	let aborts = 0;
	const ctx = {
		cwd, model: { provider: "ollama", contextWindow: 16384, baseUrl: "http://localhost" },
		getContextUsage: () => ({ tokens: 0, percent: 0, contextWindow: 16384 }),
		isProjectTrusted: () => true, isIdle: () => true,
		sessionManager: { getBranch: () => entries, getSessionId: () => "a" },
		hasUI: true, ui: { setStatus() {}, notify(message: string) { notices.push(message); } },
		abort() { aborts++; },
	};
	pacing({
		on(name: string, callback: Parameters<typeof hooks.set>[1]) { hooks.set(name, callback); },
		appendEntry(customType: string, data: unknown) { entries.push({ type: "custom", customType, data }); },
		registerCommand(_name: string, spec: {handler: typeof command}) { command = spec.handler; },
		sendUserMessage(message: string) { submitted.push(message); },
	} as unknown as ExtensionAPI);
	const emit = (name: string, event: unknown = {}) => hooks.get(name)!(event, ctx);
	emit("session_start");
	const prompt = (prompt: string) => emit("before_agent_start", { messageType: "user", prompt });
	const context = (messages: unknown[] = [{ role: "user", content: "Continue" }]) => emit("context", {messages})?.messages;
	const tool = (toolName = "read", path = "index.ts", isError = false) => {
		const result = { toolName, isError, toolCallId: "same-id", input: {path}, content: [{ type: "text", text: "private output" }] };
		emit("tool_result", result);
		emit("turn_end", { toolResults: [result], outcome: "completed" });
	};
	return { ctx, entries, emit, tool, prompt, context, notices, submitted, run: (args: string) => command(args, ctx), aborts: () => aborts };
}

test("steering redirects the goal and retains observed files without saving credentials", t => {
	const f = fixture(t);
	f.prompt("Fix output");
	f.emit("message_start", { message: { role: "user", content: "Fix output" } });
	f.tool("edit", "main.ts");
	f.emit("message_start", { message: { role: "user", content: [{ type: "text", text: "Check output only" }] } });
	assert.match(f.context()![0].content, /Check output only.*turn 0.*main.ts/s);
	for (const input of ["token=example", "run --password example"]) {
		assert.equal(applyUserPrompt(emptyPacingState(), input).goal, undefined);
	}
	f.emit("turn_end", { outcome: "aborted", toolResults: [] });
	assert.equal(f.entries.length, 1);
});

test("pacing is opt-in and does nothing when disabled", t => {
	assert.equal(pacingConfig().enabled, false);
	const f = fixture(t, { enabled: false, maxTurns: 1 });
	f.prompt("First");
	f.tool();
	assert.equal(f.context(), undefined);
	assert.equal(f.aborts(), 0);
	assert.equal(f.entries.length, 0);
});

test("only trusted local requests receive one work record and tool results stay private", t => {
	const f = fixture(t);
	f.prompt("Fix spelling");
	f.tool("edit", "a.ts");
	const first = f.context()!;
	assert.match(first[0].content, /Goal: Fix spelling.*Edited: a.ts/s);
	assert.doesNotMatch(JSON.stringify(f.entries), /private output/);
	assert.equal(f.context(first)?.length, first.length);
	f.ctx.isProjectTrusted = () => false;
	assert.equal(f.context(first)?.length, 1);
	f.ctx.isProjectTrusted = () => true;
	f.ctx.model = { provider: "remote", baseUrl: "https://remote.invalid", contextWindow: 16384 };
	assert.equal(f.context(), undefined);
	assert.equal(f.context(first)?.length, 1);
});

test("read loop pauses once per batch, survives compaction and resumes only on request", async t => {
	const f = fixture(t, { maxReads: 2 });
	f.prompt("Fix pagination");
	f.tool("read", "cursor.ts");
	assert.equal(f.aborts(), 0);
	f.tool("todowrite");
	f.tool("grep");
	assert.equal(f.aborts(), 1);
	assert.match(f.notices.at(-1)!, /exploration/);
	f.emit("agent_settled");
	f.emit("session_compact");
	assert.deepEqual(f.submitted, []);
	await f.run("resume");
	assert.deepEqual(f.submitted, ["Resume"]);
	f.prompt("Resume");
	assert.match(f.context()![0].content, /Fix pagination.*explore 0\/2.*cursor.ts/s);
	f.entries.length = 0;
	f.emit("session_tree");
	assert.doesNotMatch(f.context()![0].content, /cursor.ts|pagination/);
});

test("consecutive failures warn then pause, successful work resets counters", t => {
	const f = fixture(t, { maxErrors: 3 });
	f.prompt("Fix import");
	f.tool("edit", "wrong.ts", true);
	f.tool("edit", "wrong.ts", true);
	assert.match(f.context()![0].content, /consecutive failures/);
	f.tool("write", "right.ts");
	assert.match(f.context()![0].content, /errors 0\/3/);
	f.tool("edit", "bad", true);
	f.tool("edit", "bad", true);
	f.tool("edit", "bad", true);
	assert.equal(f.aborts(), 1);
	assert.match(f.notices.at(-1)!, /tool failures/);
	assert.doesNotMatch(JSON.stringify(f.entries), /wrong.ts/);
});

test("tool-turn cap cannot kill a finished answer, reset is branch-local", async t => {
	const f = fixture(t, { maxTurns: 1 });
	f.prompt("Explain this");
	f.emit("turn_end", { toolResults: [], outcome: "completed" });
	assert.equal(f.aborts(), 0);
	f.prompt("Diagnose");
	f.tool("bash");
	assert.equal(f.aborts(), 1);
	await f.run("reset");
	assert.deepEqual(restorePacingState(f.entries), emptyPacingState());
});

test("preflight counts system sections, tools and new messages even with stale usage", t => {
	const messages = [{ role: "system", sections: ["a".repeat(32000)], toolsAdded: [{ description: "z".repeat(10000) }] }];
	const f = fixture(t);
	f.prompt("Investigate");
	assert.equal(f.emit("context_with_system", {messages}), undefined);
	assert.equal(f.aborts(), 1);
	assert.match(f.notices[0], /compact-now/);
	assert.ok(estimateContextPercent(undefined, 16384, messages)!.percent > 80);
	assert.equal(estimateContextPercent({ percent: 95, contextWindow: 100, tokens: 95 }, 16384, [])?.percent, 95);
	assert.equal(evaluateSoftSignals(emptyPacingState(), pacingConfig(), 65).nearContext, true);
});

test("sanitized branch history is bounded and preserves tasks and historical checks", () => {
	let state = applyUserPrompt(emptyPacingState(), "password=examplecred");
	assert.equal(state.goal, undefined);
	state = applyUserPrompt(state, "🪴".repeat(250));
	for (let i = 0; i < 20; i++) state = recordToolOutcome(state, "edit", { path: "a".repeat(120) + i }, false);
	assert.equal(state.editPaths.length, 6);
	const branch = [
		{ type: "custom", customType: PACING_ENTRY, data: state },
		{ type: "custom", customType: "llh-tasks", data: { todos: [{ content: "Test input", priority: "medium", status: "in_progress" }] } },
		{ type: "custom", customType: "harness-verify", data: { ok: false, digest: null, commands: [], at: 1 } },
	];
	const text = buildPacingContext({ state, branch, config: pacingConfig() });
	assert.ok(text.length <= MAX_CONTEXT_CHARS);
	assert.match(text, /Test input/);
	assert.match(text, /failed.*historical/);
	assert.equal(evaluateHardTurnPause(state, pacingConfig()), undefined);
	assert.deepEqual(applyUserPrompt(state, "New work").editPaths, []);
});
