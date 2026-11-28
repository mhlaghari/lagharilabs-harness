import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
	existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, rmSync, symlinkSync,
	unlinkSync, utimesSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { applyCopy, changes, createCopy, discardCopy, pruneCopies } from "../lib/workcopy.ts";

function fixture(t: TestContext) {
	const root = mkdtempSync(join(tmpdir(), "llh-workcopy-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const project = join(root, "project");
	const agent = join(root, "agent");
	mkdirSync(project);
	const git = (...args: string[]) => execFileSync("git", ["-c", "core.hooksPath=/dev/null", "-c", "user.name=test",
		"-c", "user.email=test@localhost", ...args], { cwd: project, encoding: "utf8" });
	return { agent, project, git };
}

test("dirty Git snapshot, private baseline and apply preserve the owner's index, HEAD and stash", t => {
	const { agent, project, git } = fixture(t);
	git("init", "-q");
	writeFileSync(join(project, "edit"), "first\n");
	writeFileSync(join(project, "delete"), "old\n");
	writeFileSync(join(project, ".gitignore"), "node_modules/\n*.log\n");
	git("add", ".");
	git("commit", "-qm", "one");
	writeFileSync(join(project, "edit"), "stash");
	git("stash", "push", "-q");
	writeFileSync(join(project, "edit"), "owner edit\n");
	writeFileSync(join(project, "new file"), "untracked\n");
	writeFileSync(join(project, "ignore.log"), "ignored");
	mkdirSync(join(project, "node_modules"));
	const ownerState = () => ({
		index: readFileSync(join(project, ".git/index")), mtime: lstatSync(join(project, ".git/index"), { bigint: true }).mtimeNs,
		head: git("rev-parse", "HEAD"), stash: git("rev-parse", "refs/stash"),
	});
	const before = ownerState();
	const copy = createCopy(agent, project);
	assert.equal(readFileSync(join(copy.dir, "edit"), "utf8"), "owner edit\n");
	assert.equal(readFileSync(join(copy.dir, "new file"), "utf8"), "untracked\n");
	assert.equal(existsSync(join(copy.dir, "ignore.log")), false);
	assert.ok(lstatSync(join(copy.dir, "node_modules")).isSymbolicLink());
	assert.equal(readlinkSync(join(copy.dir, "node_modules")), join(copy.project, "node_modules"));
	assert.deepEqual(changes(copy).names, []);
	writeFileSync(join(copy.dir, "edit"), "worker\n");
	unlinkSync(join(copy.dir, "delete"));
	writeFileSync(join(copy.dir, "added\nfile"), "new\n");
	const result = changes(copy, true);
	assert.deepEqual(result.names, ["added\nfile", "delete", "edit"]);
	assert.equal(result.added, 2);
	assert.equal(result.removed, 2);
	assert.match(result.patch, /\+worker/);
	assert.deepEqual(applyCopy(copy), []);
	assert.equal(readFileSync(join(project, "edit"), "utf8"), "worker\n");
	assert.equal(readFileSync(join(project, "added\nfile"), "utf8"), "new\n");
	assert.ok(!existsSync(join(project, "delete")) && !existsSync(copy.dir));
	assert.deepEqual(ownerState(), before);
});

test("non-git source, excludes and conflicts on both modified and newly occupied paths", t => {
	const { agent, project } = fixture(t);
	mkdirSync(join(project, "dist"));
	writeFileSync(join(project, "dist/bundle"), "out");
	writeFileSync(join(project, "existing"), "baseline");
	const copy = createCopy(agent, project);
	assert.ok(!existsSync(join(copy.dir, "dist")));
	writeFileSync(join(copy.dir, "a"), "worker");
	writeFileSync(join(copy.dir, "b"), "worker");
	writeFileSync(join(copy.dir, "existing"), "worker");
	writeFileSync(join(project, "b"), "owner");
	writeFileSync(join(project, "existing"), "owner");
	assert.deepEqual(applyCopy(copy), ["b", "existing"]);
	assert.ok(!existsSync(join(project, "a")) && existsSync(copy.dir));
	assert.equal(readFileSync(join(project, "existing"), "utf8"), "owner");
	discardCopy(copy);
	assert.equal(existsSync(copy.dir), false);
});

test("a new symlink ancestor at apply is a conflict and expiry removes only old copies", t => {
	const { project, agent } = fixture(t);
	const copy = createCopy(agent, project);
	mkdirSync(join(copy.dir, "folder"));
	writeFileSync(join(copy.dir, "folder/child"), "new");
	symlinkSync(agent, join(project, "folder"));
	assert.deepEqual(applyCopy(copy), ["folder/child"]);
	assert.equal(existsSync(join(agent, "child")), false);
	unlinkSync(join(project, "folder"));
	const fresh = createCopy(agent, project);
	utimesSync(copy.dir, new Date(0), new Date(0));
	assert.deepEqual(pruneCopies(agent), [copy.id]);
	assert.ok(existsSync(fresh.dir));
});

test("a worker commit still differs from the baseline of an unborn owner repository", t => {
	const { project, agent, git } = fixture(t);
	git("init", "-q");
	const copy = createCopy(agent, project);
	writeFileSync(join(copy.dir, "committed"), "data");
	execFileSync("git", ["add", "."], { cwd: copy.dir });
	execFileSync("git", ["-c", "core.hooksPath=/dev/null", "-c", "user.name=test", "-c", "user.email=test@localhost", "commit", "-qm", "worker"], { cwd: copy.dir });
	assert.deepEqual(changes(copy).names, ["committed"]);
	assert.equal(existsSync(join(project, ".git/index")), false);
});

test("file/directory replacements protect ignored owner content and apply both directions", t => {
	const { project, agent } = fixture(t);
	writeFileSync(join(project, "old-file"), "baseline");
	mkdirSync(join(project, "old-dir"));
	writeFileSync(join(project, "old-dir/child"), "baseline");
	const copy = createCopy(agent, project);
	unlinkSync(join(copy.dir, "old-file"));
	mkdirSync(join(copy.dir, "old-file"));
	writeFileSync(join(copy.dir, "old-file/new"), "worker");
	rmSync(join(copy.dir, "old-dir"), { recursive: true });
	writeFileSync(join(copy.dir, "old-dir"), "worker");
	writeFileSync(join(project, "old-dir/private"), "keep");
	assert.deepEqual(applyCopy(copy), ["old-dir"]);
	assert.equal(readFileSync(join(project, "old-file"), "utf8"), "baseline");
	unlinkSync(join(project, "old-dir/private"));
	assert.deepEqual(applyCopy(copy), []);
	assert.equal(readFileSync(join(project, "old-dir"), "utf8"), "worker");
	assert.equal(readFileSync(join(project, "old-file/new"), "utf8"), "worker");
});
