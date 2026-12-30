import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import type { ExtensionAPI, ExtensionCommandContext, ExtensionToolContext, ToolDefinition } from "@earendil-works/pi-coding-agent";
import repoMapExtension from "../extensions/repo-map.ts";
import {
	buildRepoMap,
	CAP_MAX_CHARS,
	clampMaxChars,
	DEFAULT_MAX_CHARS,
	isSafeRelativePath,
	isSecretPath,
	MAX_FILE_BYTES,
	splitTokens,
} from "../lib/repo-map.ts";

function makeTempDir(t: TestContext, prefix: string): string {
	const dir = mkdtempSync(join(tmpdir(), prefix));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	return dir;
}

function writeFiles(root: string, files: Record<string, string | Buffer>): void {
	for (const [rel, content] of Object.entries(files)) {
		const full = join(root, rel);
		mkdirSync(join(full, ".."), { recursive: true });
		writeFileSync(full, content);
	}
}

function initGitRepo(t: TestContext, files: Record<string, string | Buffer>): string {
	const dir = makeTempDir(t, "repo-map-");
	execFileSync("git", ["init", "-q"], { cwd: dir });
	writeFiles(dir, files);
	execFileSync("git", ["add", "-A"], { cwd: dir });
	return dir;
}

test("extracts TS and Python symbols with exact line numbers and never emits bodies, strings, or comments", async (t) => {
	const dir = initGitRepo(t, {
		"src/auth.ts": [
			"// COMMENT_MARKER_NEVER_EMIT",
			"/* BLOCK_COMMENT_MARKER",
			"export function FakeInsideBlockComment() {}",
			"*/",
			"export interface AuthSession {",
			"\tuserId: string;",
			"}",
			"",
			"export type TokenKind = \"ACCESS_SECRET_STRING\";",
			"",
			"export class TokenValidator {",
			"\tvalidate() {",
			"\t\tconst BODY_LITERAL_NEVER_EMIT = \"super_body_secret\";",
			"\t\treturn BODY_LITERAL_NEVER_EMIT;",
			"\t}",
			"}",
			"",
			"export function verifyAuthToken(raw: string): boolean {",
			"\treturn raw !== \"INLINE_STRING_NEVER_EMIT\";",
			"}",
		].join("\n"),
		"py/worker.py": [
			"# PY_COMMENT_NEVER_EMIT",
			"\"\"\"",
			"def fake_inside_docstring():",
			"    pass",
			"\"\"\"",
			"MAX_RETRIES = 5",
			"",
			"class QueueRunner:",
			"    def inner_method(self):",
			"        msg = \"PY_BODY_STRING_NEVER_EMIT\"",
			"        return msg",
			"",
			"def dispatch_job(job_id: str) -> None:",
			"    pass",
		].join("\n"),
	});

	const res = await buildRepoMap(dir);
	assert.equal(res.matched, true);
	assert.match(res.text, /^src\/auth\.ts:5 interface AuthSession$/m);
	assert.match(res.text, /^src\/auth\.ts:9 type TokenKind$/m);
	assert.match(res.text, /^src\/auth\.ts:11 class TokenValidator$/m);
	assert.match(res.text, /^src\/auth\.ts:18 fn verifyAuthToken$/m);
	assert.match(res.text, /^py\/worker\.py:6 const MAX_RETRIES$/m);
	assert.match(res.text, /^py\/worker\.py:8 class QueueRunner$/m);
	assert.match(res.text, /^py\/worker\.py:13 def dispatch_job$/m);

	for (const forbidden of [
		"COMMENT_MARKER_NEVER_EMIT",
		"BLOCK_COMMENT_MARKER",
		"FakeInsideBlockComment",
		"ACCESS_SECRET_STRING",
		"BODY_LITERAL_NEVER_EMIT",
		"super_body_secret",
		"INLINE_STRING_NEVER_EMIT",
		"PY_COMMENT_NEVER_EMIT",
		"fake_inside_docstring",
		"PY_BODY_STRING_NEVER_EMIT",
		"inner_method",
	]) {
		assert.equal(res.text.includes(forbidden), false, `output leaked: ${forbidden}`);
	}
});

test("ranks central imported files first, favors exact filename/symbol matches, and splits camel/snake case", async (t) => {
	assert.deepEqual(splitTokens("parseAuthToken"), ["parse", "auth", "token"]);
	assert.deepEqual(splitTokens("parse_auth_token"), ["parse", "auth", "token"]);

	const dir = initGitRepo(t, {
		"src/core.ts": [
			"export function createClient() {}",
			"export const DEFAULT_TIMEOUT = 1000;",
		].join("\n"),
		"src/a.ts": "import { createClient } from \"./core.ts\";\nexport function runA() { return createClient(); }\n",
		"src/b.ts": "import { createClient } from \"./core.ts\";\nexport function runB() { return createClient(); }\n",
		"src/c.ts": "import { createClient } from \"./core.ts\";\nexport function runC() { return createClient(); }\n",
		"src/billing.ts": "export function calculateInvoiceTotal() {}\n",
		"py/payments.py": "def calculate_invoice_total():\n    pass\n",
	});

	// Without query: src/core.ts is imported by 3 files so it should rank first
	const full = await buildRepoMap(dir);
	const firstLine = full.text.split("\n")[0];
	assert.match(firstLine, /^src\/core\.ts:/);

	// Exact filename match ranks first
	const byFile = await buildRepoMap(dir, { query: "billing" });
	assert.match(byFile.text.split("\n")[0], /^src\/billing\.ts:1 fn calculateInvoiceTotal$/);

	// CamelCase + snake_case splitting matches both TS and Python symbols
	const byTokens = await buildRepoMap(dir, { query: "invoice total" });
	assert.match(byTokens.text, /src\/billing\.ts:1 fn calculateInvoiceTotal/);
	assert.match(byTokens.text, /py\/payments\.py:1 def calculate_invoice_total/);

	// Exact symbol match ranks above partial matches
	const byExact = await buildRepoMap(dir, { query: "calculate_invoice_total" });
	assert.match(byExact.text.split("\n")[0], /^py\/payments\.py:1 def calculate_invoice_total$/);

	// No matches reports cleanly
	const none = await buildRepoMap(dir, { query: "nonexistent_zebra_symbol" });
	assert.equal(none.matched, false);
	assert.match(none.text, /No matches/i);
});

test("refuses unsafe paths, secrets, ignored/generated dirs, symlinks, binary, and oversized files", async (t) => {
	assert.equal(isSafeRelativePath("/etc/passwd"), false);
	assert.equal(isSafeRelativePath("../outside.ts"), false);
	assert.equal(isSafeRelativePath("src/../secret.ts"), false);
	assert.equal(isSafeRelativePath("src/bad\x07name.ts"), false);
	assert.equal(isSafeRelativePath("src/bad\tname.ts"), false);
	assert.equal(isSafeRelativePath("src/bad\x1bname.ts"), false);
	assert.equal(isSafeRelativePath("src/bad\x7fname.ts"), false);
	assert.equal(isSafeRelativePath("src/ok.ts"), true);
	assert.equal(isSecretPath(".env"), true);
	assert.equal(isSecretPath(".env.production"), true);
	assert.equal(isSecretPath(".envrc.ts"), true);
	assert.equal(isSecretPath("keys.ts"), true);
	assert.equal(isSecretPath("src/privateKey.ts"), true);
	assert.equal(isSecretPath("src/apiKeys.py"), true);
	assert.equal(isSecretPath("config/secrets/db.ts"), true);
	assert.equal(isSecretPath("src/api_key.ts"), true);
	assert.equal(isSecretPath("certs/server.key"), true);
	assert.equal(isSecretPath("src/router.ts"), false);

	const outside = makeTempDir(t, "repo-map-outside-");
	writeFiles(outside, {
		"escaped.ts": "export function EscapedSecretFunction() {}\n",
		"dir/outsideFile.ts": "export function OutsideDirFunction() {}\n",
	});

	const dir = initGitRepo(t, {
		"src/good.ts": "export function visibleSymbol() {}\n",
		".env": "SECRET_TOKEN=123\n",
		".env.local": "export const ENV_LEAK = 1;\n",
		".envrc.ts": "export function envrcLeak() {}\n",
		"keys.ts": "export function keysLeak() {}\n",
		"src/privateKey.ts": "export function privateKeyLeak() {}\n",
		"src/apiKeys.py": "def api_keys_leak():\n    pass\n",
		"secrets/keys.ts": "export function secretDirFn() {}\n",
		"src/db_credentials.py": "def cred_leak():\n    pass\n",
		"src/private.key": "export function keyLeak() {}\n",
		"node_modules/pkg/index.ts": "export function depFn() {}\n",
		"dist/bundle.js": "export function distFn() {}\n",
		"vendor/lib.go": "package v\nfunc VendorFn() {}\n",
		"src/app.min.js": "function minifiedFn(){}\n",
		"src/oversized.ts": `export function hugeSymbol() {}\n${"// a\n".repeat(Math.ceil((MAX_FILE_BYTES + 2048) / 5))}`,
		"src/binary.ts": Buffer.concat([Buffer.from("export function binaryFn() {}\n"), Buffer.from([0, 1, 2, 3])]),
	});

	// Symlink file & symlink directory escaping cwd (untracked, picked up by git ls-files --others)
	symlinkSync(join(outside, "escaped.ts"), join(dir, "src/link-escaped.ts"));
	symlinkSync(join(outside, "dir"), join(dir, "linked-dir"));
	// Also symlink inside repo to confirm symlink paths themselves are refused
	symlinkSync(join(dir, "src/good.ts"), join(dir, "src/link-internal.ts"));

	const res = await buildRepoMap(dir);
	assert.match(res.text, /^src\/good\.ts:1 fn visibleSymbol$/m);
	for (const blocked of [
		"ENV_LEAK",
		"envrcLeak",
		"keysLeak",
		"privateKeyLeak",
		"api_keys_leak",
		"secretDirFn",
		"cred_leak",
		"keyLeak",
		"depFn",
		"distFn",
		"VendorFn",
		"minifiedFn",
		"hugeSymbol",
		"binaryFn",
		"EscapedSecretFunction",
		"OutsideDirFunction",
		"link-internal",
		"link-escaped",
		"linked-dir",
	]) {
		assert.equal(res.text.includes(blocked), false, `should exclude: ${blocked}`);
	}
});

test("enforces maxChars truncation with file diversity, prioritizes query names before candidate cap, respects abort and non-git", async (t) => {
	const files: Record<string, string> = {};
	for (let i = 0; i < 12; i++) {
		const id = String(i).padStart(2, "0");
		files[`src/mod_${id}.ts`] = [
			`export function alpha_${id}() {}`,
			`export function beta_${id}() {}`,
			`export function gamma_${id}() {}`,
			`export function delta_${id}() {}`,
		].join("\n");
	}
	files["src/zz_target_needle.ts"] = "export function findNeedleTarget() {}\n";

	const dir = initGitRepo(t, files);

	// Tight maxChars truncates, stays within budget, and shows diverse files
	const tight = await buildRepoMap(dir, { maxChars: 260 });
	assert.equal(tight.truncated, true);
	assert.ok(tight.text.length <= 260, `length ${tight.text.length} exceeded 260`);
	assert.match(tight.text, /\[truncated: output limited/);
	assert.ok(tight.filesShown >= 4, `expected diverse files, got ${tight.filesShown}`);

	// Candidate cap: even when capped to 3 candidates, query prioritizes matching filename before truncating
	const capped = await buildRepoMap(dir, { query: "needle", maxCandidateFiles: 3 });
	assert.equal(capped.truncated, true);
	assert.match(capped.text, /\[truncated: partial scan/);
	assert.match(capped.text, /src\/zz_target_needle\.ts:1 fn findNeedleTarget/);

	// Byte cap stops reading and marks truncated
	const byteCapped = await buildRepoMap(dir, { maxTotalBytes: 250 });
	assert.equal(byteCapped.truncated, true);
	assert.match(byteCapped.text, /\[truncated: partial scan/);

	// Abort signal aborts cleanly
	const ac = new AbortController();
	ac.abort();
	await assert.rejects(() => buildRepoMap(dir, { signal: ac.signal }), /Abort/i);

	// Non-git directory fails without filesystem fallback
	const nonGit = makeTempDir(t, "repo-map-nongit-");
	writeFiles(nonGit, { "src/index.ts": "export function shouldNotFallback() {}\n" });
	await assert.rejects(() => buildRepoMap(nonGit), /Not a git repository/i);
});

test("extension gates tool and /map command by project trust and enforces config maxChars cap", async (t) => {
	assert.equal(clampMaxChars(undefined), DEFAULT_MAX_CHARS);
	assert.equal(clampMaxChars(-5), DEFAULT_MAX_CHARS);
	assert.equal(clampMaxChars(99999), CAP_MAX_CHARS);
	assert.equal(clampMaxChars(1500), 1500);

	const dir = initGitRepo(t, {
		"src/hello.ts": "export function greetUser() {}\n",
		".pi/harness.json": JSON.stringify({ repoMap: { maxChars: 50000 } }),
	});

	let registeredTool: ToolDefinition<any, any, any> | undefined;
	let registeredCommand: { description?: string; handler: (args: string, ctx: ExtensionCommandContext) => Promise<void> } | undefined;

	const mockPi = {
		registerTool(tool: ToolDefinition<any, any, any>) {
			registeredTool = tool;
		},
		registerCommand(name: string, opts: { description?: string; handler: (args: string, ctx: ExtensionCommandContext) => Promise<void> }) {
			if (name === "map") registeredCommand = opts;
		},
	} as unknown as ExtensionAPI;

	repoMapExtension(mockPi);
	assert.ok(registeredTool, "repo_map tool should be registered");
	assert.equal(registeredTool.name, "repo_map");
	assert.ok(registeredTool.description.length < 150, `description too long: ${registeredTool.description.length}`);
	assert.ok(registeredCommand, "/map command should be registered");

	const notifications: { text: string; level?: string }[] = [];
	const makeCtx = (trusted: boolean) =>
		({
			cwd: dir,
			hasUI: true,
			isProjectTrusted: () => trusted,
			signal: undefined,
			ui: {
				notify(text: string, level?: string) {
					notifications.push({ text, level });
				},
			},
		}) as unknown as ExtensionToolContext & ExtensionCommandContext;

	// Untrusted project: tool throws and /map warns without scanning
	await assert.rejects(
		() => registeredTool!.execute("call-1", {}, undefined, undefined, makeCtx(false)),
		/trusted project/i,
	);
	await registeredCommand!.handler("greet", makeCtx(false));
	assert.equal(notifications.length, 1);
	assert.equal(notifications[0].level, "warning");
	assert.match(notifications[0].text, /trusted project/i);

	// Trusted project: tool returns symbol outline and /map notifies result
	const toolRes = await registeredTool!.execute("call-2", { query: "greet" }, undefined, undefined, makeCtx(true));
	const firstBlock = toolRes.content[0];
	assert.equal(firstBlock.type, "text");
	assert.match(firstBlock.text, /src\/hello\.ts:1 fn greetUser/);

	notifications.length = 0;
	await registeredCommand!.handler("greet", makeCtx(true));
	assert.equal(notifications.length, 1);
	assert.equal(notifications[0].level, "info");
	assert.match(notifications[0].text, /src\/hello\.ts:1 fn greetUser/);
});

test("regression: exact symbol/path outrank scripts and vendored trees, suppresses extension-only matches, ignores multiline strings/inline comments, caps query and maxChars", async (t) => {
	const dir = initGitRepo(t, {
		"lib/verify-digest.ts": "export const VERIFY_ENTRY = \"harness-verify\";\nexport function readVerifyRecord(data: unknown) { return data; }\n",
		"extensions/roles.ts": "export function applyRole() {}\n",
		"lib/roles-helper.ts": "export function resolveRoles() {}\n",
		"lib/a.ts": "import { resolveRoles } from \"./roles-helper.ts\";\nexport function a1() { return resolveRoles(); }\n",
		"lib/b.ts": "import { resolveRoles } from \"./roles-helper.ts\";\nexport function b1() { return resolveRoles(); }\n",
		"lib/c.ts": "import { resolveRoles } from \"./roles-helper.ts\";\nexport function c1() { return resolveRoles(); }\n",
		"skills/helper/verify_read.py": "def read_record():\n    pass\ndef verify_record():\n    pass\n",
		"skills-pack/read_verify.py": "from verify_read import read_record\ndef run_verify():\n    pass\n",
		"docs/pi-reference/types.d.ts": "export interface ExtensionAPI {}\nexport interface ExtensionContext {}\n",
		"src/strings.ts": [
			"export const TEMPLATE = `",
			"export function FakeInTemplate() {}",
			"class FakeClassInTemplate {}",
			"`;",
			"/* export function FakeInInlineBlock() {} */",
			"export const AFTER_INLINE = 1; /* multi start",
			"export function FakeInTrailingBlock() {}",
			"*/ export function realAfterComments() {}",
			"export const HAS_STAR = \"/* not a comment\";",
			"export function realAfterStringStar() {}",
		].join("\n"),
		"py/multiline.py": [
			"PROMPT = \"\"\"",
			"def fake_in_assigned_triple():",
			"    pass",
			"class FakeAssignedClass:",
			"    pass",
			"\"\"\"",
			"def real_after_assigned_triple():",
			"    pass",
		].join("\n"),
	});

	// 1a) Exact symbol readVerifyRecord ranks first over python scripts and ahead of earlier symbol in same file
	const bySym = await buildRepoMap(dir, { query: "readVerifyRecord" });
	assert.match(bySym.text.split("\n")[0], /^lib\/verify-digest\.ts:2 fn readVerifyRecord$/);

	// 1b) Exact path extensions/roles.ts ranks first over heavily imported roles-helper.ts
	const byPath = await buildRepoMap(dir, { query: "extensions/roles.ts" });
	assert.match(byPath.text.split("\n")[0], /^extensions\/roles\.ts:1 fn applyRole$/);

	// 1c) nonexistentzzz.ts does not match .ts files and never echoes raw query
	const noMatch = await buildRepoMap(dir, { query: "nonexistentzzz.ts" });
	assert.equal(noMatch.matched, false);
	assert.match(noMatch.text, /^No matches/i);
	assert.equal(noMatch.text.includes("nonexistentzzz"), false);

	// 1d) Unfiltered scan downranks docs/pi-reference and skills* behind core files; explicit query surfaces them
	const unfiltered = await buildRepoMap(dir);
	const lines = unfiltered.text.split("\n");
	const coreIdx = lines.findIndex((l) => l.startsWith("lib/roles-helper.ts:"));
	const refIdx = lines.findIndex((l) => l.startsWith("docs/pi-reference/types.d.ts:"));
	const skillIdx = lines.findIndex((l) => l.startsWith("skills/"));
	assert.ok(coreIdx >= 0 && refIdx > coreIdx && skillIdx > coreIdx, `expected core before vendored/skills:\n${unfiltered.text}`);

	const explicitRef = await buildRepoMap(dir, { query: "docs/pi-reference/types.d.ts" });
	assert.match(explicitRef.text.split("\n")[0], /^docs\/pi-reference\/types\.d\.ts:/);

	// 2) Multiline template literals, Python assigned triple quotes, and inline block comments ignored; following symbols included
	const stringsTs = await buildRepoMap(dir, { query: "src/strings.ts" });
	assert.match(stringsTs.text, /^src\/strings\.ts:1 const TEMPLATE$/m);
	assert.match(stringsTs.text, /^src\/strings\.ts:6 const AFTER_INLINE$/m);
	assert.match(stringsTs.text, /^src\/strings\.ts:8 fn realAfterComments$/m);
	assert.match(stringsTs.text, /^src\/strings\.ts:10 fn realAfterStringStar$/m);
	for (const fake of ["FakeInTemplate", "FakeClassInTemplate", "FakeInInlineBlock", "FakeInTrailingBlock"]) {
		assert.equal(stringsTs.text.includes(fake), false, `unexpected fake symbol: ${fake}`);
	}

	const multiPy = await buildRepoMap(dir, { query: "py/multiline.py" });
	assert.match(multiPy.text, /^py\/multiline\.py:1 const PROMPT$/m);
	assert.match(multiPy.text, /^py\/multiline\.py:7 def real_after_assigned_triple$/m);
	for (const fake of ["fake_in_assigned_triple", "FakeAssignedClass"]) {
		assert.equal(multiPy.text.includes(fake), false, `unexpected fake python symbol: ${fake}`);
	}

	// 4) Query capped to 200 chars before tokenization, never echoes raw query, and maxChars enforced on no-match path
	const longQuery = `${"x".repeat(210)} readVerifyRecord`;
	const cappedQuery = await buildRepoMap(dir, { query: longQuery, maxChars: 24 });
	assert.equal(cappedQuery.matched, false);
	assert.ok(cappedQuery.text.length <= 24, `expected <= 24 chars, got ${cappedQuery.text.length}`);
	assert.equal(cappedQuery.text.includes("xxxx"), false);
});
