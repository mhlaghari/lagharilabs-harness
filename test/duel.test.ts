import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { ExtensionAPI, ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import duel from "../extensions/duel.ts";
import { locateCopy } from "../lib/workcopy.ts";

test("duel runs both sides concurrently, verifies privately, displays the diff, and applies only the pick", async t => {
	const root = mkdtempSync(join(tmpdir(), "llh-duel-test-"));
	const agent = join(root, "agent");
	const project = join(root, "project");
	const bin = join(root, "stunt.cjs");
	const old = { ...process.env };
	Object.assign(process.env, { PATH: root + ":" + old.PATH, LLH_STUNT_BIN: bin, PI_CODING_AGENT_DIR: agent, LLH_PROFILE_PATCH: "{}", LLH_PATCH: "" });
	t.after(() => {
		for (const key of ["PATH", "LLH_STUNT_BIN", "PI_CODING_AGENT_DIR", "LLH_PROFILE_PATCH", "LLH_PATCH"]) {
			if (old[key] === undefined) delete process.env[key];
			else process.env[key] = old[key];
		}
		rmSync(root, { recursive: true, force: true });
	});
	mkdirSync(join(project, ".pi"), { recursive: true });
	writeFileSync(join(project, ".pi/harness.json"), JSON.stringify({ verify: { commands: ["test -f winner", "false"], timeoutSeconds: 17 } }));
	writeFileSync(join(project, "spec.md"), "Put your worker name in winner.");
	writeFileSync(join(root, "opencode-dgx"), '#!/bin/sh\nprintf dgx\n', { mode: 0o700 });
	writeFileSync(join(root, "opencode"), '#!/bin/sh\nprintf plain\n', { mode: 0o700 });
	writeFileSync(bin, `#!/usr/bin/env node
const fs = require("node:fs"), path = require("node:path");
const worker = process.env.STUNTMAN_WORKER, agent = process.env.PI_CODING_AGENT_DIR;
const route = require("node:child_process").execFileSync("opencode", [], {encoding:"utf8"});
if (route !== (worker === "opencode" ? "dgx" : "plain")) process.exit(6);
if (!process.argv.at(-1).includes("Put your worker name")) process.exit(4);
fs.writeFileSync(path.join(agent, worker), "ready");
async function main() {
	const other = path.join(agent, worker === "opencode" ? "codex" : "opencode");
	for (let i=0; i<100 && !fs.existsSync(other); i++) await new Promise(r => setTimeout(r, 20));
	if (!fs.existsSync(other)) process.exit(5);
	fs.writeFileSync("winner", worker + "\\n");
	const report = { summary: worker, files_changed: ["winner"], verification: [], open_risks: [] };
	const result = ["\x60\x60\x60json", JSON.stringify(report), "\x60\x60\x60"].join("\\n");
	console.log(JSON.stringify({backend:worker, result, session_id: worker, usage:{input_tokens:7,output_tokens:2},cost_usd:0.03}));
}
main();`, { mode: 0o700 });
	let handler!: Parameters<ExtensionAPI["registerCommand"]>[1]["handler"];
	const entries: { customType: string; data: unknown }[] = [];
	const widgets: (string[] | undefined)[] = [];
	const notes: string[] = [];
	const messages: string[] = [];
	const copies: string[] = [];
	const pi = {
		on() {}, registerCommand(_name: string, options: { handler: typeof handler }) { handler = options.handler; },
		appendEntry(customType: string, data: unknown) { entries.push({ customType, data }); },
		sendMessage(m: { content: string }) { messages.push(m.content); },
		async exec(_bin: string, args: string[], opts: { cwd: string; timeout: number }) {
			assert.equal(opts.timeout, 17000);
			assert.notEqual(opts.cwd, project);
			copies.push(opts.cwd);
			try {
				execFileSync(_bin, args, { cwd: opts.cwd });
				return { code: 0, killed: false };
			} catch { return { code: 1, killed: false }; }
		},
	};
	duel(pi as unknown as ExtensionAPI);
	const ctx = { cwd: project, hasUI: true, ui: {
		setWidget(_key: string, lines?: string[]) { widgets.push(lines); }, notify(msg: string) { notes.push(msg); },
	} } as unknown as ExtensionCommandContext;
	await handler("@spec.md", ctx);
	assert.equal(entries.at(-1)?.customType, "llh-duel", notes.join("\n"));
	const score = entries.at(-1)!.data as { sides: { worker: string; copyId: string; files: string[]; contractOk: boolean;
		added: number; removed: number; tokens: number; cost: number; verification: { passed: boolean }[] }[] };
	assert.deepEqual(score.sides.map(s => s.worker), ["opencode", "codex"]);
	for (const s of score.sides) {
		assert.equal(s.contractOk, true);
		assert.deepEqual(s.files, ["winner"]);
		assert.deepEqual(s.verification.map(v => v.passed), [true, false]);
		assert.deepEqual([s.added, s.removed, s.tokens, s.cost], [1, 0, 9, 0.03]);
		assert.ok(existsSync(locateCopy(agent, project, s.copyId).dir));
	}
	assert.equal(new Set(copies).size, 2);
	assert.match(widgets.at(-1)!.join("\n"), /contract pass/);
	await handler("diff a", ctx);
	assert.match(messages.at(-1)!, /\+opencode/);
	assert.equal(existsSync(join(project, "winner")), false);
	writeFileSync(join(project, "winner"), "owner");
	await handler("pick b", ctx);
	assert.match(notes.at(-1)!, /Conflicting paths: winner/);
	assert.ok(copies.every(p => existsSync(p)));
	rmSync(join(project, "winner"));
	await handler("pick b", ctx);
	assert.equal(readFileSync(join(project, "winner"), "utf8"), "codex\n");
	assert.ok(copies.every(p => !existsSync(p)));
	assert.equal(widgets.at(-1), undefined);
	assert.equal(entries.at(-1)?.customType, "llh-duel-closed");
});
