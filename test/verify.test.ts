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
import { filesChanged, VERIFY_ENTRY, type VerifyRecord, workTreeDigest } from "../lib/verify-digest.ts";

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

function harness(t: TestContext, options: { onlyIfFilesChanged?: boolean; format?: boolean; fail?: boolean } = {}) {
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
			if (options.format) f.write("source", "formatted");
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
