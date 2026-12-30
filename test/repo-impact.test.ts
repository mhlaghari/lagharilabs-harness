import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { buildRepoMap } from "../lib/repo-map.ts";

function makeTempDir(prefix: string): string {
	const dir = mkdtempSync(join(tmpdir(), prefix));
	return dir;
}

function writeFiles(root: string, files: Record<string, string | Buffer>): void {
	for (const [rel, content] of Object.entries(files)) {
		const full = join(root, rel);
		mkdirSync(join(full, ".."), { recursive: true });
		writeFileSync(full, content);
	}
}

function initGitRepo(files: Record<string, string | Buffer>): string {
	const dir = makeTempDir("repo-impact-");
	execFileSync("git", ["init", "-q"], { cwd: dir });
	writeFiles(dir, files);
	execFileSync("git", ["add", "-A"], { cwd: dir });
	return dir;
}

test("appends 'Imported by:' for exact filename match with relative imports", async () => {
	const dir = initGitRepo({
		"src/utils.ts": "export function helper() {}\n",
		"src/main.ts": "import { helper } from \"./utils.ts\";\nexport function run() { return helper(); }\n",
		"src/other.ts": "import { helper } from \"./utils.ts\";\nexport function other() { return helper(); }\n",
	});

	const res = await buildRepoMap(dir, { query: "src/utils.ts" });
	assert.match(res.text, /^src\/utils\.ts:1 fn helper$/m);
	assert.match(res.text, /Imported by: src\/main\.ts, src\/other\.ts/);
});

test("appends 'Imported by:' for exact symbol match", async () => {
	const dir = initGitRepo({
		"src/core.ts": "export function createClient() {}\n",
		"src/a.ts": "import { createClient } from \"./core.ts\";\nexport function runA() { return createClient(); }\n",
		"src/b.ts": "import { createClient } from \"./core.ts\";\nexport function runB() { return createClient(); }\n",
	});

	const res = await buildRepoMap(dir, { query: "createClient" });
	assert.match(res.text, /^src\/core\.ts:1 fn createClient$/m);
	assert.match(res.text, /Imported by: src\/a\.ts, src\/b\.ts/);
});

test("prioritizes test files in importer list", async () => {
	const dir = initGitRepo({
		"src/utils.ts": "export function helper() {}\n",
		"src/main.ts": "import { helper } from \"./utils.ts\";\nexport function run() { return helper(); }\n",
		"src/utils.test.ts": "import { helper } from \"./utils.ts\";\nexport function testHelper() { return helper(); }\n",
		"src/other.ts": "import { helper } from \"./utils.ts\";\nexport function other() { return helper(); }\n",
		"src/another.test.ts": "import { helper } from \"./utils.ts\";\nexport function anotherTest() { return helper(); }\n",
	});

	const res = await buildRepoMap(dir, { query: "src/utils.ts" });
	assert.match(res.text, /Imported by: src\/utils\.test\.ts, src\/another\.test\.ts, src\/main\.ts, src\/other\.ts/);
});

test("limits importer list to 4 entries", async () => {
	const dir = initGitRepo({
		"src/utils.ts": "export function helper() {}\n",
		"src/a.ts": "import { helper } from \"./utils.ts\";\nexport function a() { return helper(); }\n",
		"src/b.ts": "import { helper } from \"./utils.ts\";\nexport function b() { return helper(); }\n",
		"src/c.ts": "import { helper } from \"./utils.ts\";\nexport function c() { return helper(); }\n",
		"src/d.ts": "import { helper } from \"./utils.ts\";\nexport function d() { return helper(); }\n",
		"src/e.ts": "import { helper } from \"./utils.ts\";\nexport function e() { return helper(); }\n",
	});

	const res = await buildRepoMap(dir, { query: "src/utils.ts" });
	const lines = res.text.split("\n");
	const impLine = lines.find(l => l.startsWith("Imported by:"));
	assert.ok(impLine);
	const importers = impLine!.replace("Imported by: ", "").split(", ");
	assert.equal(importers.length, 4);
});

test("shows no 'Imported by:' when file has no importers", async () => {
	const dir = initGitRepo({
		"src/isolated.ts": "export function standalone() {}\n",
		"src/main.ts": "export function run() {}\n",
	});

	const res = await buildRepoMap(dir, { query: "src/isolated.ts" });
	assert.match(res.text, /^src\/isolated\.ts:1 fn standalone$/m);
	const lines = res.text.split("\n");
	const hasImportedBy = lines.some(l => l.startsWith("Imported by:"));
	assert.equal(hasImportedBy, false);
});

test("respects character budget with importer line", async () => {
	const dir = initGitRepo({
		"src/utils.ts": "export function helper() {}\n",
		"src/main.ts": "import { helper } from \"./utils.ts\";\nexport function run() { return helper(); }\n",
	});

	const res = await buildRepoMap(dir, { query: "src/utils.ts", maxChars: 80 });
	assert.ok(res.text.length <= 80);
	assert.match(res.text, /^src\/utils\.ts:1 fn helper$/m);
});

test("excludes unrelated files from importer list", async () => {
	const dir = initGitRepo({
		"src/utils.ts": "export function helper() {}\n",
		"src/main.ts": "import { helper } from \"./utils.ts\";\nexport function run() { return helper(); }\n",
		"src/unrelated.ts": "export function nothing() {}\n",
		"other/random.ts": "export function random() {}\n",
	});

	const res = await buildRepoMap(dir, { query: "src/utils.ts" });
	const lines = res.text.split("\n");
	const impLine = lines.find(l => l.startsWith("Imported by:"));
	assert.ok(impLine);
	assert.equal(impLine.includes("unrelated"), false);
	assert.equal(impLine.includes("random"), false);
});

test("handles JS files with relative imports", async () => {
	const dir = initGitRepo({
		"src/utils.js": "export function helper() {}\n",
		"src/main.js": "import { helper } from \"./utils.js\";\nexport function run() { return helper(); }\n",
	});

	const res = await buildRepoMap(dir, { query: "src/utils.js" });
	assert.match(res.text, /^src\/utils\.js:1 fn helper$/m);
	assert.match(res.text, /Imported by: src\/main\.js/);
});

test("no 'Imported by:' for non-exact query matches", async () => {
	const dir = initGitRepo({
		"src/utils.ts": "export function helper() {}\n",
		"src/main.ts": "import { helper } from \"./utils.ts\";\nexport function run() { return helper(); }\n",
	});

	const res = await buildRepoMap(dir, { query: "help" });
	assert.match(res.text, /^src\/utils\.ts:1 fn helper$/m);
	const lines = res.text.split("\n");
	const hasImportedBy = lines.some(l => l.startsWith("Imported by:"));
	assert.equal(hasImportedBy, false);
});