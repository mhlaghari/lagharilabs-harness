import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import {
	CONFIG_DIR_NAME, type AgentBeforeSettleEvent, type AgentBeforeSettleEventResult, type ExtensionAPI, type ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import verify from "../extensions/verify.ts";
import { ShadowGit } from "../lib/shadow-git.ts";
import { filesChanged, runVerification, VERIFY_ENTRY, type VerifyRecord, workTreeDigest } from "../lib/verify-digest.ts";

const ENV_AGENT_DIR = "PI_CODING_AGENT_DIR";

const runGit: ExtensionAPI["exec"] = (command, args, options) => new Promise(resolve => {
	execFile(command, args, {
		cwd: options?.cwd, timeout: options?.timeout, encoding: "utf8", maxBuffer: 4 * 1024 * 1024,
	}, (err, stdout, stderr) => resolve({
		stdout, stderr, code: err ? Number(err.code) || 1 : 0, killed: err?.killed ?? false, truncated: false,
	}));
});

function project(t: TestContext) {
	const tmp = mkdtempSync(join(tmpdir(), "llh-verify-"));
	t.after(() => rmSync(tmp, { recursive: true, force: true }));
	const cwd = join(tmp, "project");
	const agentDir = join(tmp, "agent");
	mkdirSync(cwd);
	const write = (name: string, content: string) => writeFileSync(join(cwd, name), content);
	const git = (args: string[]) => runGit("git", args, { cwd });
	return { cwd, agentDir, write, git };
}

function harness(t: TestContext, options: { onlyIfFilesChanged?: boolean; format?: boolean; fail?: boolean; mutateEveryRun?: boolean } = {}) {
	const f = project(t);
	const previous = process.env[ENV_AGENT_DIR];
	process.env[ENV_AGENT_DIR] = f.agentDir;
	t.after(() => {
		if (previous === undefined) delete process.env[ENV_AGENT_DIR];
		else process.env[ENV_AGENT_DIR] = previous;
	});
	mkdirSync(join(f.cwd, CONFIG_DIR_NAME));
	f.write(join(CONFIG_DIR_NAME, "harness.json"), JSON.stringify({
		verify: { commands: ["check-a", "check-b"], onlyIfFilesChanged: options.onlyIfFilesChanged ?? true, maxRetries: 2 },
	}));
	f.write("source", "original");

	type Command = Parameters<ExtensionAPI["registerCommand"]>[1]["handler"];
	type Renderer = Parameters<ExtensionAPI["registerEntryRenderer"]>[1];
	type Hook = (event: unknown, ctx: ExtensionContext) => unknown;
	const hooks = new Map<string, Hook>();
	const entries: { type: "custom"; customType: string; data: VerifyRecord }[] = [];
	const reports: string[] = [];
	const calls: string[] = [];
	let mutations = 0;
	let status: string | undefined;
	let command!: Command;
	let renderer!: Renderer;
	const ctx = {
		cwd: f.cwd, hasUI: true,
		ui: {
			setStatus: (_key: string, text: string | undefined) => { status = text; },
			notify: (message: string) => { reports.push(message); },
		},
		sessionManager: { getSessionId: () => "verify-test", getBranch: () => entries.slice() },
	} as unknown as Parameters<Command>[1];
	const api = {
		on: (name: string, hook: Hook) => { hooks.set(name, hook); },
		registerCommand: (_name: string, definition: { handler: Command }) => { command = definition.handler; },
		registerEntryRenderer: (_type: string, render: Renderer) => { renderer = render; },
		appendEntry: (customType: string, data: VerifyRecord) => entries.push({ type: "custom", customType, data }),
		exec: async (name: string, args: string[], settings: Parameters<ExtensionAPI["exec"]>[2]) => {
			if (name !== "bash") return runGit(name, args, settings);
			calls.push(args[1]);
			if (options.mutateEveryRun) f.write("source", `mutated-${++mutations}`);
			else if (options.format) f.write("source", "formatted");
			return { stdout: "", stderr: "fake failure output", code: options.fail ? 7 : 0, killed: false, truncated: false };
		},
	};
	verify(api as unknown as ExtensionAPI);
	const fire = (name: string, event = {}) => hooks.get(name)?.(event, ctx);
	const start = () => fire("agent_start");
	const settle = () => fire("agent_before_settle", {
		type: "agent_before_settle", outcome: "completed", entries: [], continue: false,
	} satisfies Partial<AgentBeforeSettleEvent>) as Promise<AgentBeforeSettleEventResult | undefined>;
	const run = (args = "") => command(args, ctx);
	const render = () => renderer(entries.at(-1)! as Parameters<Renderer>[0], { expanded: false, keyText: () => "", keyHint: () => "" }, ctx.ui.theme)?.render(100);
	return { ...f, fire, start, settle, run, render, entries, calls, reports, status: () => status };
}

test("shadow tree digests reuse checkpoint plumbing without creating checkpoint refs", async t => {
	const f = project(t);
	f.write("source", "original");
	const repo = await ShadowGit.open(f.cwd, f.agentDir, "verify-test", runGit);
	const first = await repo.treeHash();
	const refs = () => runGit("git", ["--git-dir", repo.dir, "for-each-ref", "--format=%(refname)"]);
	assert.equal((await refs()).stdout, "");
	assert.equal((await repo.snapshot()).tree, first);
	f.write("source", "new");
	assert.notEqual(await repo.treeHash(), first);
	assert.equal((await refs()).stdout, "refs/llh/verify-test\n");
});

test("Git fallback hashes worktree bytes and ignores untracked ignored files", async t => {
	const f = project(t);
	assert.equal((await f.git(["init", "-q"])).code, 0);
	f.write(".gitignore", "ignored\n");
	f.write("tracked", "staged");
	assert.equal((await f.git(["add", "tracked"])).code, 0);
	const unavailable = { treeHash: async () => { throw new Error("shadow unavailable"); } };
	const digest = () => workTreeDigest(f.cwd, runGit, unavailable);
	const before = await digest();
	assert.match(before ?? "", /^[a-f0-9]{40}$/);
	f.write("ignored", "ignored change");
	assert.equal(await digest(), before);
	f.write("tracked", "unstaged change");
	const after = await digest();
	assert.notEqual(after, before);
	assert.equal((await f.git(["add", "tracked"])).code, 0);
	assert.equal(await digest(), after);
	f.write("untracked\nname", "untracked change");
	assert.notEqual(await digest(), after);
});

test("the fallback file cap defers to the tool-based signal", async t => {
	const { cwd } = project(t);
	const exec: ExtensionAPI["exec"] = async (_command, args) => ({
		stdout: args[0] === "rev-parse" ? cwd + "\n" : Array.from({ length: 20001 }, (_, i) => `file-${i}\0`).join(""),
		stderr: "", code: 0, killed: false, truncated: false,
	});
	assert.equal(await workTreeDigest(cwd, exec), null);
	assert.equal(filesChanged(null, null, true), true);
	assert.equal(filesChanged(null, null, false), false);
});

test("delegate edits trigger verification and append the digest, exits, and timings", async t => {
	const f = harness(t);
	await f.start();
	f.write("source", "delegated edit");
	await f.settle();
	assert.deepEqual(f.calls, ["check-a", "check-b"]);
	assert.equal(f.entries.length, 1);
	const [{ customType, data }] = f.entries;
	assert.equal(customType, VERIFY_ENTRY);
	assert.equal(data.ok, true);
	assert.match(data.digest ?? "", /^[a-f0-9]{40}$/);
	assert.deepEqual(data.commands.map(({ command, exitCode }) => [command, exitCode]), [["check-a", 0], ["check-b", 0]]);
	assert.ok(data.commands.every(({ ms }) => ms >= 0));
	assert.ok(data.at > 0);
	assert.match(f.status() ?? "", new RegExp(`✓ verified ${data.digest?.slice(0, 7)}`));
});

test("unchanged content skips checks even if an edit tool ran", async t => {
	const f = harness(t);
	await f.start();
	await f.fire("tool_result", { toolName: "edit" });
	await f.settle();
	assert.deepEqual(f.calls, []);
	assert.deepEqual(f.entries, []);
});

test("onlyIfFilesChanged false checks an unchanged work tree", async t => {
	const f = harness(t, { onlyIfFilesChanged: false });
	await f.start();
	await f.settle();
	assert.deepEqual(f.calls, ["check-a", "check-b"]);
});

test("formatters record and display the digest of the resulting tree", async t => {
	const f = harness(t, { format: true });
	await f.start();
	f.write("source", "needs formatting");
	const repo = await ShadowGit.open(f.cwd, f.agentDir, "compare", runGit);
	const before = await repo.treeHash();
	await f.settle();
	const record = f.entries[0].data;
	assert.deepEqual(f.calls, ["check-a", "check-b", "check-a", "check-b"]);
	assert.deepEqual(record.commands.map(({ command, exitCode }) => [command, exitCode]), [
		["check-a", 0], ["check-b", 0], ["check-a", 0], ["check-b", 0],
	]);
	assert.equal(record.formatted, true);
	assert.notEqual(record.digest, before);
	assert.equal(record.digest, await repo.treeHash());
	assert.match(f.render()?.join("\n") ?? "", new RegExp(`Verified after formatting ${record.digest}`));
});

test("/verify reports commands and staleness, and /verify run refreshes the digest", async t => {
	const f = harness(t);
	await f.run("run");
	const first = f.entries[0].data.digest;
	await f.fire("session_start");
	await f.run();
	assert.match(f.reports.at(-1) ?? "", new RegExp(`Verified ${first} · matches current work tree`));
	assert.match(f.reports.at(-1) ?? "", /check-b · exit 0/);
	f.write("source", "owner edit");
	await f.start();
	assert.match(f.status() ?? "", /· stale/);
	await f.run();
	assert.match(f.reports.at(-1) ?? "", new RegExp(`Verified ${first} · stale`));
	assert.deepEqual(f.calls, ["check-a", "check-b"]);
	await f.run("run");
	assert.notEqual(f.entries[1].data.digest, first);
	assert.match(f.reports.at(-1) ?? "", /matches current work tree/);
});

test("failed checks are recorded and retain the retry limit across low-level runs", async t => {
	const f = harness(t, { fail: true });
	await f.start();
	f.write("source", "broken");
	for (const shouldContinue of [true, true, false]) {
		assert.equal((await f.settle())?.continue, shouldContinue);
		await f.start();
	}
	assert.deepEqual(f.calls, ["check-a", "check-a", "check-a"]);
	for (const { data } of f.entries) {
		assert.equal(data.ok, false);
		assert.match(data.digest ?? "", /^[a-f0-9]{40}$/);
		assert.deepEqual(data.commands.map(({ exitCode }) => exitCode), [7]);
	}
	assert.match(f.status() ?? "", /✗ verify failed/);
	await f.fire("agent_settled");
	await f.start();
	await f.settle();
	assert.equal(f.entries.length, 3);
});

test("stable tree runs commands once with no extra digest pass", async () => {
	const before = "a".repeat(40);
	const calls: string[] = [];
	let digestCalls = 0;
	const { record, failure } = await runVerification(
		["check-a", "check-b"],
		before,
		async command => {
			calls.push(command);
			return { stdout: "", stderr: "", code: 0 };
		},
		async () => {
			digestCalls++;
			return before;
		},
	);
	assert.equal(failure, undefined);
	assert.equal(record.ok, true);
	assert.equal(record.digest, before);
	assert.equal(record.formatted, undefined);
	assert.deepEqual(calls, ["check-a", "check-b"]);
	assert.equal(digestCalls, 1);
	assert.equal(record.commands.length, 2);
});

test("command failure on second pass returns failure and records all timings in order", async () => {
	const d0 = "1".repeat(40);
	const d1 = "2".repeat(40);
	const calls: string[] = [];
	let pass = 1;
	const { record, failure } = await runVerification(
		["fmt", "test"],
		d0,
		async command => {
			calls.push(command);
			if (command === "test" && pass === 2) return { stdout: "", stderr: "formatted code broke test", code: 2 };
			return { stdout: "", stderr: "", code: 0 };
		},
		async () => {
			pass = 2;
			return d1;
		},
	);
	assert.deepEqual(calls, ["fmt", "test", "fmt", "test"]);
	assert.equal(record.ok, false);
	assert.equal(record.formatted, undefined);
	assert.equal(record.digest, d1);
	assert.deepEqual(record.commands.map(({ command, exitCode }) => [command, exitCode]), [
		["fmt", 0], ["test", 0], ["fmt", 0], ["test", 2],
	]);
	assert.deepEqual(failure, { command: "test", exitCode: 2, tail: "formatted code broke test" });
});

test("second pass mutation stops without looping and reports synthetic stable-tree failure", async () => {
	const digests = ["2".repeat(40), "3".repeat(40)];
	const calls: string[] = [];
	const { record, failure } = await runVerification(
		["fmt", "test"],
		"1".repeat(40),
		async command => {
			calls.push(command);
			return { stdout: "", stderr: "", code: 0 };
		},
		async () => digests.shift() ?? "4".repeat(40),
	);
	assert.deepEqual(calls, ["fmt", "test", "fmt", "test"]);
	assert.equal(record.ok, false);
	assert.equal(record.formatted, undefined);
	assert.equal(record.digest, "3".repeat(40));
	assert.deepEqual(record.commands.map(({ command, exitCode }) => [command, exitCode]), [
		["fmt", 0], ["test", 0], ["fmt", 0], ["test", 0], ["verify stable tree", 1],
	]);
	assert.equal(failure?.command, "verify stable tree");
	assert.equal(failure?.exitCode, 1);
	assert.equal(failure?.unstable, true);
	assert.match(failure?.tail ?? "", /second pass|stabilize/i);
});

test("lost digest on second pass returns unsuccessful record and synthetic failure", async () => {
	const digests: (string | null)[] = ["2".repeat(40), null];
	const { record, failure } = await runVerification(
		["fmt"],
		"1".repeat(40),
		async () => ({ stdout: "", stderr: "", code: 0 }),
		async () => digests.shift() ?? null,
	);
	assert.equal(record.ok, false);
	assert.equal(record.formatted, undefined);
	assert.equal(record.digest, null);
	assert.deepEqual(record.commands.map(({ command, exitCode }) => [command, exitCode]), [
		["fmt", 0], ["fmt", 0], ["verify stable tree", 1],
	]);
	assert.equal(failure?.command, "verify stable tree");
	assert.equal(failure?.exitCode, 1);
	assert.equal(failure?.unstable, true);
	assert.match(failure?.tail ?? "", /digest.*unavailable/i);
});

test("repeated changes give unstable-tree feedback without synthetic shell prompt", async t => {
	const f = harness(t, { mutateEveryRun: true });
	await f.start();
	f.write("source", "initial edit");
	const settled = await f.settle();
	assert.equal(settled?.continue, true);
	assert.deepEqual(f.calls, ["check-a", "check-b", "check-a", "check-b"]);
	assert.equal(f.entries.length, 1);
	assert.equal(f.entries[0].data.ok, false);
	const message = settled?.entries?.at(-1) as { content?: string } | undefined;
	const content = message?.content ?? "";
	assert.match(content, /verify stable tree/);
	assert.doesNotMatch(content, /\$ verify stable tree/);
	assert.match(content, /Inspect the changing files and check output, fix the cause, then rerun the configured checks/);
	assert.doesNotMatch(content, /re-run the command yourself/);
	await f.run();
	const report = f.reports.at(-1) ?? "";
	assert.match(report, /\nverify stable tree · exit 1/);
	assert.doesNotMatch(report, /\$ verify stable tree/);
});

test("missing initial digest does not certify a later tree or rerun commands", async () => {
	const calls: string[] = [];
	let digestCalls = 0;
	const { record, failure } = await runVerification(
		["check-a"],
		null,
		async command => {
			calls.push(command);
			return { stdout: "", stderr: "", code: 0 };
		},
		async () => {
			digestCalls++;
			return "f".repeat(40);
		},
	);
	assert.equal(failure, undefined);
	assert.equal(record.ok, true);
	assert.equal(record.digest, null);
	assert.equal(record.formatted, undefined);
	assert.deepEqual(calls, ["check-a"]);
	assert.equal(digestCalls, 0);
});

test("unconfigured fresh project skips tree digest and runs no automatic commands", async t => {
	const f = project(t);
	const previous = process.env[ENV_AGENT_DIR];
	process.env[ENV_AGENT_DIR] = f.agentDir;
	t.after(() => {
		if (previous === undefined) delete process.env[ENV_AGENT_DIR];
		else process.env[ENV_AGENT_DIR] = previous;
	});
	f.write("source", "original");

	type Hook = (event: unknown, ctx: ExtensionContext) => unknown;
	const hooks = new Map<string, Hook>();
	const execCalls: string[] = [];
	const entries: unknown[] = [];
	const ctx = {
		cwd: f.cwd, hasUI: true,
		ui: { setStatus: () => {}, notify: () => {} },
		sessionManager: { getSessionId: () => "fresh-test", getBranch: () => [] },
	} as unknown as ExtensionContext;
	const api = {
		on: (name: string, hook: Hook) => { hooks.set(name, hook); },
		registerCommand: () => {},
		registerEntryRenderer: () => {},
		appendEntry: (_type: string, data: unknown) => { entries.push(data); },
		exec: async (name: string, args: string[]) => {
			execCalls.push(`${name} ${args.join(" ")}`);
			return { stdout: "", stderr: "", code: 0, killed: false, truncated: false };
		},
	};
	verify(api as unknown as ExtensionAPI);
	await hooks.get("agent_start")?.({}, ctx);
	f.write("source", "modified");
	await hooks.get("tool_result")?.({ toolName: "edit" }, ctx);
	const settled = await hooks.get("agent_before_settle")?.({
		type: "agent_before_settle", outcome: "completed", entries: [], continue: false,
	} satisfies Partial<AgentBeforeSettleEvent>, ctx);
	assert.equal(settled, undefined);
	assert.deepEqual(execCalls, []);
	assert.deepEqual(entries, []);
});
