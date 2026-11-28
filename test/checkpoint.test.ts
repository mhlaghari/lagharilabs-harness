import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import { CheckpointLimit, ShadowGit, type Exec, type Limits, type Snapshot } from "../lib/shadow-git.ts";

const exec: Exec = (cmd, args, options) => new Promise(resolve => {
	execFile(cmd, args, { ...options, encoding: "utf8" }, (err, stdout, stderr) => {
		resolve({ stdout, stderr, code: err ? Number(err.code) || 1 : 0, killed: err?.killed });
	});
});
const yes = async () => true;

function fixture(t: TestContext) {
	const base = realpathSync(mkdtempSync(join(tmpdir(), "llh-checkpoint-")));
	t.after(() => rmSync(base, { recursive: true, force: true }));
	const root = join(base, "project");
	const agent = join(base, "agent");
	mkdirSync(root);
	const file = (name: string) => join(root, name);
	const write = (name: string, content = name) => {
		mkdirSync(dirname(file(name)), { recursive: true });
		writeFileSync(file(name), content);
	};
	const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=test", "-c", "user.email=test@localhost",
		...args], { cwd: root, encoding: "utf8", env: { PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" } });
	const open = (config: Partial<Limits> = {}, session = "session-1", cwd = root) => ShadowGit.open(cwd, agent, session, exec, config);
	return { file, write, git, open, root, agent, read: (name: string) => readFileSync(file(name), "utf8") };
}

test("outside Git, rewind restores edited and missing files, removes new paths, and is undoable", async t => {
	const f = fixture(t);
	for (const path of ["a", "b", "dir/c"]) f.write(path);
	const repo = await f.open();
	const first = await repo.snapshot();
	f.write("a", "edited");
	rmSync(f.file("b"));
	f.write("d");
	f.write("dir2/e");
	let undo!: Snapshot;
	assert.equal(await repo.restore(first.commit, cp => { undo = cp; }, async (restored, deleted) => {
		assert.deepEqual([restored, deleted], [2, 2]);
		return true;
	}), true);
	assert.deepEqual(["a", "b", "dir/c"].map(f.read), ["a", "b", "dir/c"]);
	assert.ok(!existsSync(f.file("d")) && !existsSync(f.file("dir2")));
	await repo.restore(undo.commit, () => {}, yes);
	assert.deepEqual(["a", "d", "dir2/e"].map(f.read), ["edited", "d", "dir2/e"]);
	assert.ok(!existsSync(f.file("b")));
});

for (const state of ["clean", "dirty", "unborn"]) {
	test(`snapshot and rewind leave the ${state} project repository intact`, async t => {
		const f = fixture(t);
		f.git("init", "-q");
		f.write("sub/a", "original");
		if (state !== "unborn") {
			f.git("add", ".");
			f.git("commit", "-qm", "initial");
			if (state === "dirty") {
				f.write("sub/a", "staged");
				f.git("add", ".");
				f.write("sub/a", "unstaged");
				f.write("untracked");
			}
		}
		const metadata = () => ({
			status: f.git("--no-optional-locks", "status", "--porcelain"),
			stash: f.git("stash", "list"), head: state === "unborn" ? f.git("symbolic-ref", "HEAD") : f.git("rev-parse", "HEAD"),
			index: statSync(f.file(".git/index"), { throwIfNoEntry: false, bigint: true })?.mtimeNs,
			config: f.read(".git/config"), refs: f.git("for-each-ref", "--format=%(refname) %(objectname)"),
		});
		const before = metadata();
		const repo = await f.open({}, undefined, f.file("sub"));
		assert.equal(repo.root, f.root);
		const snapshot = await repo.snapshot();
		assert.deepEqual(metadata(), before);
		f.write("sub/a", "agent edit");
		f.write("new");
		await repo.restore(snapshot.commit, () => {}, yes);
		assert.equal(f.read("sub/a"), state === "dirty" ? "unstaged" : "original");
		assert.deepEqual(metadata(), before);
	});
}

test("ignore rules and oversized files apply afresh; excluded contents survive rewind", async t => {
	const f = fixture(t);
	f.write(".gitignore", "secret.txt");
	f.write("was-small", "x");
	const repo = await f.open({ maxFileBytes: 16 });
	const target = await repo.snapshot();
	for (const name of ["secret.txt", "node_modules/x", "nested/build/x"]) f.write(name);
	f.write("huge\n[1]", "x".repeat(17));
	f.write("was-small", "y".repeat(17));
	const current = await repo.snapshot();
	assert.deepEqual(current.skipped.sort(), ["huge\n[1]", "was-small"]);
	await assert.rejects(repo.restore(target.commit, () => {}, yes), /overwrite excluded path was-small/);
	assert.equal(f.read("was-small"), "y".repeat(17));
	rmSync(f.file("was-small"));
	await repo.restore(target.commit, () => {}, yes);
	for (const name of ["secret.txt", "node_modules/x", "nested/build/x"]) assert.equal(f.read(name), name);
	assert.equal(f.read("huge\n[1]"), "x".repeat(17));
	assert.equal(f.read("was-small"), "x");
});

test("identical files reuse the same commit across resume", async t => {
	const f = fixture(t);
	f.write("a");
	const repo = await f.open();
	const point = await repo.snapshot();
	assert.deepEqual(await repo.snapshot(), point);
	assert.deepEqual(await (await f.open()).snapshot(), point);
});

test("file count and elapsed-time limits refuse snapshots with a reason", async t => {
	const f = fixture(t);
	f.write("a");
	f.write("b");
	const crowded = await f.open({ maxFiles: 1 });
	await assert.rejects(crowded.snapshot(), { name: "Error", message: "2 files exceeds maxFiles (1)" });
	const slow = await f.open({ timeoutMs: 0 });
	await assert.rejects(slow.snapshot(), (err: unknown) => err instanceof CheckpointLimit && /timeoutMs/.test(err.message));
});

test("Git attributes, unusual names, and file/directory transitions round-trip", async t => {
	const f = fixture(t);
	f.write(".gitattributes", "* text eol=lf ident\n");
	f.write("odd\n[*]", "\u0000data\r\n");
	f.write("text", "$Id$\r\n");
	f.write("swap", "file");
	const repo = await f.open();
	const first = await repo.snapshot();
	rmSync(f.file("swap"));
	f.write("swap/child");
	rmSync(f.file("odd\n[*]"));
	f.write("text", "changed");
	let undo!: Snapshot;
	await repo.restore(first.commit, cp => { undo = cp; }, yes);
	assert.equal(f.read("text"), "$Id$\r\n");
	assert.equal(f.read("odd\n[*]"), "\u0000data\r\n");
	assert.equal(f.read("swap"), "file");
	await repo.restore(undo.commit, () => {}, yes);
	assert.equal(f.read("swap/child"), "swap/child");
});

test("refuses an excluded symlink ancestor before deleting files", async t => {
	const f = fixture(t);
	f.write("dir/a");
	const repo = await f.open();
	const first = await repo.snapshot();
	rmSync(f.file("dir"), { recursive: true });
	f.write(".gitignore", "dir\n");
	f.write("untouched");
	symlinkSync(f.agent, f.file("dir"));
	await assert.rejects(repo.restore(first.commit, () => {}, yes), /overwrite excluded path dir/);
	assert.equal(f.read("untouched"), "untouched");
});

test("cleanup expires only stale sessions in this project", async t => {
	const f = fixture(t);
	const old = await f.open({}, "old");
	f.write("a");
	await old.snapshot();
	const fresh = await f.open({}, "fresh");
	// Restore the live session's own checkpoint: an expired session's commits are pruned by design
	// (restoring old's commit only passed when both snapshots fell in the same second).
	const point = await fresh.snapshot();
	f.write("a", "different");
	utimesSync(join(old.dir, "llh-activity", "old"), new Date(0), new Date(0));
	const other = await f.open({}, "other");
	await other.snapshot();
	const refs = f.git("--git-dir", old.dir, "for-each-ref", "--format=%(refname)", "refs/llh");
	assert.equal(refs, "refs/llh/fresh\nrefs/llh/other\n");
	await fresh.restore(point.commit, () => {}, yes);
	assert.equal(f.read("a"), "a");
});

test("concurrent sessions serialize the shared index and retain independent refs", async t => {
	const f = fixture(t);
	f.write("a");
	const [one, two] = await Promise.all([f.open({}, "one"), f.open({}, "two")]);
	const [first, second] = await Promise.all([one.snapshot(), two.snapshot()]);
	assert.equal(first.tree, second.tree);
	f.write("b");
	await one.snapshot();
	assert.equal(f.git("--git-dir", one.dir, "rev-parse", "refs/llh/two").trim(), second.commit);
});

test("cancel and changes made during confirmation leave newer files intact", async t => {
	const f = fixture(t);
	f.write("a");
	const repo = await f.open();
	const first = await repo.snapshot();
	f.write("a", "later");
	assert.equal(await repo.restore(first.commit, () => {}, async () => false), false);
	assert.equal(f.read("a"), "later");
	await assert.rejects(repo.restore(first.commit, () => {}, async () => {
		f.write("a", "newer");
		return true;
	}), /changed during confirmation/);
	assert.equal(f.read("a"), "newer");
});

test("rewind handles case-only renames", async t => {
	const f = fixture(t);
	f.write("First");
	const repo = await f.open();
	const first = await repo.snapshot();
	rmSync(f.file("First"));
	f.write("first", "renamed");
	await repo.restore(first.commit, () => {}, yes);
	assert.equal(f.read("First"), "First");
	assert.equal(realpathSync.native(f.file("First")), f.file("First"));
});

test("an empty tree is a restore target, including with explicit ignore negations", async t => {
	const f = fixture(t);
	const repo = await f.open();
	const empty = await repo.snapshot();
	f.write(".gitignore", "!*.log\n!node_modules/\n!node_modules/**\n");
	f.write("nested/example.log");
	f.write("node_modules/x");
	f.write("new");
	await repo.restore(empty.commit, () => {}, yes);
	assert.ok(!existsSync(f.file("new")) && !existsSync(f.file(".gitignore")));
	assert.equal(f.read("nested/example.log"), "nested/example.log");
	assert.equal(f.read("node_modules/x"), "node_modules/x");
});

test("root discovery works with a linked Git worktree and leaves its gitfile alone", async t => {
	const f = fixture(t);
	f.git("init", "-q");
	f.write("a");
	f.git("add", ".");
	f.git("commit", "-qm", "initial");
	const worktree = join(dirname(f.root), "linked");
	f.git("worktree", "add", "--detach", "-q", worktree);
	const gitfile = readFileSync(join(worktree, ".git"), "utf8");
	mkdirSync(join(worktree, "sub"));
	const repo = await f.open({}, undefined, join(worktree, "sub"));
	assert.equal(repo.root, worktree);
	const cp = await repo.snapshot();
	writeFileSync(join(worktree, "a"), "new");
	await repo.restore(cp.commit, () => {}, yes);
	assert.equal(readFileSync(join(worktree, "a"), "utf8"), "a");
	assert.equal(readFileSync(join(worktree, ".git"), "utf8"), gitfile);
});
