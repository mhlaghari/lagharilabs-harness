import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { bashCommand, useShadow } from "../extensions/verify.ts";
import { decide, type Call, type DecisionOptions } from "../lib/guard-rules.ts";
import { posixModes, readBoundedRegularFile, sameFile } from "../lib/memory.ts";

const base = { cwd: "/work/repo", project: "/work/repo", home: "/home/owner", tui: false };
const pathCall = (tool: string, path: string): Call => ({ tool, input: { path } });
const check = (tool: string, path: string, options: Partial<DecisionOptions> = {}) => decide(pathCall(tool, path), { ...base, ...options });

function temp(t: TestContext) {
	const dir = mkdtempSync(join(tmpdir(), "llh-portable-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	return dir;
}

test("Windows drive and UNC paths match protected and secret entries case-insensitively", () => {
	for (const p of [
		"C:\\Users\\Test\\.SSH",
		"C:\\Users\\Test\\.SSH\\config",
		"c:\\users\\test\\.ssh\\id_ed25519",
		"C:/Users/Test/.SSH/id_rsa",
		"\\\\server\\share\\.SSH\\config",
		"\\\\server\\share\\Library\\Keychains\\login.db",
		"C:\\Users\\Test\\.ENV",
		"C:\\Users\\Test\\auth.json",
		"C:\\Users\\Test\\AUTH.JSON",
		"\\\\server\\share\\AUTH.JSON",
	]) {
		assert.equal(check("read", p).rule, "secret", p);
	}
	for (const p of [
		"C:\\Users\\Test\\.SSH",
		"C:\\Users\\Test\\.git",
		"C:\\Users\\Test\\.GIT\\config",
		"C:\\Users\\Test\\.git\\hooks\\pre-commit",
		"C:\\Users\\Test\\.ENV",
		"C:\\Users\\Test\\.env.local",
		"C:\\Users\\Test\\sub\\..\\.ENV",
		"C:\\Users\\Test\\LLH-APPROVALS.JSON",
		"C:\\Users\\Test\\AUTH.JSON",
		"\\\\server\\share\\LLH-APPROVALS.JSON",
	]) {
		assert.equal(check("write", p).action, "deny", p);
	}
});

test("Windows paths leave ordinary names and .env examples alone", () => {
	for (const p of [
		"C:\\Users\\Test\\notes.txt",
		"C:\\Users\\Test\\.envelope.md",
		"C:\\Users\\Test\\my-auth.json",
		"C:\\Users\\Test\\.env.example",
		"C:\\Users\\Test\\.env.SAMPLE",
		"C:\\Users\\Test\\.ENV.TEMPLATE",
		"\\\\server\\share\\docs\\readme.md",
	]) {
		for (const tool of ["read", "write", "edit"]) assert.equal(check(tool, p).action, "allow", p);
	}
});

test("configured Windows and UNC entries compare accurately while POSIX semantics stay intact", () => {
	const config = { protectedPaths: ["C:\\Secret\\", "\\\\Server\\Share\\Vault", "$HOME/Private", "~/Notes/"] };
	const winPaths = { cwd: "C:\\Users\\Test\\repo", project: "C:\\Users\\Test\\repo", home: "C:\\Users\\Test\\" };
	assert.equal(check("write", "c:\\secret\\file.txt", { config }).action, "deny");
	assert.equal(check("write", "c:/other/../secret/file.txt", { config }).action, "deny");
	assert.equal(check("write", "c:\\secrets\\file.txt", { config }).action, "allow");
	assert.equal(check("write", "\\\\server\\share\\vault\\key.txt", { config }).action, "deny");
	assert.equal(check("write", "\\\\server\\share\\sub\\..\\vault\\key.txt", { config }).action, "deny");
	assert.equal(check("write", "\\\\server\\share\\vaults\\key.txt", { config }).action, "allow");
	assert.equal(check("write", "C:\\Users\\Test\\Private\\secret.txt", { ...winPaths, config }).action, "deny");
	assert.equal(check("write", "c:/users/test/private", { ...winPaths, config }).action, "deny");
	assert.equal(check("write", "C:\\Users\\Test\\Privates\\ok.txt", { ...winPaths, config }).action, "allow");
	assert.equal(check("write", "C:\\Users\\Test\\notes\\todo.md", { ...winPaths, config }).action, "deny");
	assert.equal(check("write", "~\\.SSH\\config", winPaths).action, "deny");

	for (const p of ["/x/.env", "~/.ssh/config", "k.pem"]) assert.equal(check("read", p).rule, "secret", p);
	for (const p of ["/x/.env.example", "notes/.envelope.md", "my-auth.json"]) assert.equal(check("read", p).action, "allow", p);
	assert.equal(check("write", "/home/owner/Private/key.txt", { config: { protectedPaths: ["$HOME/Private"] } }).action, "deny");
	if (process.platform !== "win32") {
		assert.equal(check("write", "/work/repo/.ENV").action, "allow");
		assert.equal(check("write", "/home/owner/private/key.txt", { config: { protectedPaths: ["$HOME/Private"] } }).action, "allow");
		assert.equal(check("write", "/work/repo/secret/file.txt", { config: { protectedPaths: ["/work/repo/Secret"] } }).action, "allow");
	}
});

test("Windows paths are matched for recursive removal at root, UNC share, home and traversals", () => {
	const winPaths = { ...base, cwd: "C:\\work\\repo", project: "C:\\work\\repo", home: "C:\\Users\\owner\\" };
	for (const cmd of [
		"rm -rf C:/",
		"rm -rf 'C:\\'",
		"rm -rf C:/*",
		"rm -rf 'C:\\*'",
		"rm -rf C:/a/..",
		"rm -rf '\\\\server\\share'",
		"rm -rf '\\\\server\\share\\'",
		"rm -rf '\\\\server\\share\\*'",
		"rm -rf 'C:\\Users\\owner'",
		"rm -rf 'C:\\Users\\owner\\'",
		"rm -rf C:/Users/owner/",
		"rm -rf 'C:\\Users\\owner\\*'",
		"rm -rf '../'",
		"rm -rf '..\\'",
		"rm -rf 'sub\\..\\..\\outside'",
		"rm -rf sub/../../outside",
	]) {
		assert.equal(decide({ tool: "bash", input: { command: cmd } }, winPaths).rule, "floor", cmd);
	}
	assert.equal(decide({ tool: "bash", input: { command: "rm -r .." } }, { ...winPaths, cwd: "C:\\work\\repo\\src" }).rule, "default");
	assert.equal(decide({ tool: "bash", input: { command: "rm -rf 'C:\\work\\repo\\dist'" } }, winPaths).rule, "dangerous");
});

test("bounded reads refuse symlinks, directories, missing files and mismatched file identity", t => {
	const dir = temp(t);
	writeFileSync(join(dir, "HANDOFF.md"), "- plan one\n- plan two\n");
	const read = readBoundedRegularFile(join(dir, "HANDOFF.md"));
	assert.equal(read?.text, "- plan one\n- plan two\n");
	assert.ok(read?.updatedAt);
	assert.equal(readBoundedRegularFile(join(dir, "HANDOFF.md"), 10)?.text, "- plan one");
	mkdirSync(join(dir, "folder"));
	assert.equal(readBoundedRegularFile(join(dir, "folder")), undefined);
	assert.equal(readBoundedRegularFile(join(dir, "missing.md")), undefined);
	assert.equal(sameFile({ ino: 10n, dev: 2n }, { ino: 10n, dev: 2n }), true);
	assert.equal(sameFile({ ino: 10n, dev: 2n }, { ino: 11n, dev: 2n }), false);
	assert.equal(sameFile({ ino: 10n, dev: 2n }, { ino: 10n, dev: 3n }), false);
	if (process.platform !== "win32") {
		symlinkSync(join(dir, "HANDOFF.md"), join(dir, "STATUS.md"));
		assert.equal(readBoundedRegularFile(join(dir, "STATUS.md")), undefined);
	}
});

test("mode tightening and verification launchers branch on the platform", () => {
	assert.equal(posixModes("darwin"), true);
	assert.equal(posixModes("linux"), true);
	assert.equal(posixModes("win32"), false);
	assert.equal(useShadow("darwin"), true);
	assert.equal(useShadow("linux"), true);
	assert.equal(useShadow("win32"), false);
	assert.equal(bashCommand("C:\\Program Files\\Git\\bin", "darwin"), "bash");
	assert.equal(bashCommand("C:\\Program Files\\Git\\bin", "linux"), "bash");
	assert.equal(bashCommand(undefined, "win32"), "bash");
	assert.equal(bashCommand("   ", "win32"), "bash");
	assert.equal(bashCommand("C:\\Program Files\\Git\\bin", "win32"), "C:\\Program Files\\Git\\bin\\bash.exe");
});
