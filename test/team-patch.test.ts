import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { execFileSync } from "node:child_process";
import { linkSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildPatch, classifyTestRun, parseModelResponse, validateRelPath, type TestRunResult } from "../lib/team-patch.ts";

function report(ok: boolean, suite = "a"): TestRunResult {
	return { exitCode: ok ? 0 : 1, stdout: "LLH 2 " + suite.repeat(64) + (ok ? " OK" : " FAILED"), stderr: "", timedOut: false };
}
function fixture(t: TestContext) {
	const root = mkdtempSync(join(tmpdir(), "team-test-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	mkdirSync(join(root, "app"));
	writeFileSync(join(root, "app/id.py"), "field = 'id'\n");
	writeFileSync(join(root, "test_id.py"), "PRIVATE_CASE");
	const ask = async () => JSON.stringify({ files: [{ path: "app/id.py", content: "field = 'job_id'\n" }] });
	return { root, spec: "use job_id", files: ["app/id.py"], tests: ["test_id.py"], ask };
}
test("patch runner retries with local stronger model and exports a clean diff only", async t => {
	const opts = fixture(t);
	let runs = 0;
	const result = await buildPatch({
		...opts, runner: async () => report(++runs === 2),
		ask: async (_, prompt) => {
			assert.ok(!prompt.includes("PRIVATE_CASE"));
			return "not JSON";
		},
		retryAsk: opts.ask,
	});
	assert.equal(result.attempts, 2);
	assert.equal(result.verified, true);
	assert.equal(readFileSync(join(opts.root, "app/id.py"), "utf8"), "field = 'id'\n");
	assert.ok(!result.patch.includes("PRIVATE_CASE"));
	execFileSync("git", ["apply", "--check", "-"], { cwd: opts.root, input: result.patch });
});
test("reject escaped paths, aliases, changed trees and unapproved edits", async t => {
	for (const p of ["../a.py", "a/../../b.py", "a.cmd", "CON.py", "/a.py", "a\\b.py"]) assert.throws(() => validateRelPath(p));
	assert.throws(() => parseModelResponse('{"files":[{"path":"test_id.py","content":"pass"}]}', new Map(), 2));
	const opts = fixture(t);
	const path = join(opts.root, opts.files[0]);
	const runner = async () => report(false);
	writeFileSync(path, "\ufeffdata");
	await assert.rejects(buildPatch({ ...opts, runner }), /BOM/);
	writeFileSync(path, "before");
	let runs = 0;
	await assert.rejects(buildPatch({ ...opts, runner: async () => {
		writeFileSync(path, "during");
		return report(++runs > 1);
	} }), /changed/i);
	linkSync(path, join(opts.root, "alias.py"));
	await assert.rejects(buildPatch({ ...opts, runner }), /Hardlink/);
});
test("never treat skipped tests, missing reports or a different suite as proof", async t => {
	const opts = fixture(t);
	for (const stdout of ["", "Ran 1 test in 0.1s\n\nOK (skipped=1)", "LLH 0 " + "a".repeat(64) + " OK"]) {
		const res = { ...report(true), stdout };
		assert.equal(classifyTestRun(res).testsRan, 0);
		await assert.rejects(buildPatch({ ...opts, runner: async () => res }));
	}
	await assert.rejects(buildPatch({ ...opts, runner: async () => report(true) }), /already pass/);
	let runs = 0;
	const fail = await buildPatch({ ...opts, runner: async () => ++runs === 1 ? report(false) : report(true, "b") });
	assert.equal(fail.verified, false);
	assert.equal(fail.patch, "");
});
