// The project's repository is used only for read-only root discovery.
import { createHash } from "node:crypto";
import { lstatSync, mkdirSync, readdirSync, realpathSync, rmdirSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, sep } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";

export interface Limits {
	maxFiles: number;
	timeoutMs: number;
	maxFileBytes: number;
	keepDays: number;
}
export const defaults: Limits = { maxFiles: 20000, timeoutMs: 10000, maxFileBytes: 20 * 1024 * 1024, keepDays: 14 };
export type Exec = (command: string, args: string[], options: { cwd: string; timeout?: number }) =>
	Promise<{ stdout: string; stderr: string; code: number; killed?: boolean; truncated?: boolean }>;

export interface Snapshot {
	commit: string;
	tree: string;
	skipped: string[];
}
export class CheckpointLimit extends Error {}

const excludes = ["node_modules/", ".venv/", "venv/", "__pycache__/", "dist/", "build/", ".next/", "target/", ".DS_Store", "*.log"];
const oid = /^[0-9a-f]{40}$/;
const fields = (output: string) => output.split("\0").filter(Boolean);
const stat = (path: string) => lstatSync(path, { throwIfNoEntry: false });

function validPath(path: string) {
	if (isAbsolute(path) || path.split(sep).some(part => !part || part === "." || part === ".." || part.toLowerCase() === ".git"))
		throw new Error("Unsafe path in checkpoint");
	return path;
}

function git(exec: Exec, dir: string, root: string, args: string[], timeout?: number) {
	// pi.exec has no env option. Strip inherited Git overrides, config, hooks and filters.
	return exec("env", ["-i", `PATH=${process.env.PATH}`, `GIT_DIR=${dir}`, `GIT_WORK_TREE=${root}`,
		`GIT_INDEX_FILE=${join(dir, "llh-index")}`, "GIT_CONFIG_GLOBAL=/dev/null", "GIT_CONFIG_NOSYSTEM=1",
		"GIT_ATTR_NOSYSTEM=1", "GIT_TERMINAL_PROMPT=0", "git", "-c", "core.autocrlf=false",
		"-c", "core.quotepath=off", "-c", "core.hooksPath=/dev/null", "-c", "gc.auto=0", ...args], { cwd: root, timeout });
}

async function projectRoot(cwd: string, exec: Exec) {
	const start = realpathSync.native(cwd);
	for (let root = start; ; root = dirname(root)) {
		if (root.split(sep).some(part => part.toLowerCase() === ".git")) throw new Error("Inside Git metadata");
		const metadata = join(root, ".git");
		if (stat(metadata)) {
			const result = await git(exec, metadata, root, ["rev-parse", "--show-toplevel"]);
			if (result.code !== 0) throw new Error(result.stderr.trim());
			return realpathSync.native(result.stdout.replace(/\n$/, ""));
		}
		if (stat(join(root, "HEAD")) && stat(join(root, "objects")) && stat(join(root, "refs")))
			throw new Error("Inside a bare Git repository");
		if (dirname(root) === root) return start;
	}
}

export class ShadowGit {
	readonly root: string;
	readonly dir: string;
	private readonly exec: Exec;
	private readonly ref: string;
	private readonly activity: string;
	private readonly limits: Limits;
	private first = true;
	private deadline = 0;

	private constructor(root: string, dir: string, session: string, exec: Exec, config: Partial<Limits>) {
		// Pi also accepts custom IDs containing ".." or ending in ".lock", which
		// Git rejects in a ref. "+" keeps their fallback names disjoint from Pi IDs.
		const refName = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,199}$/.test(session) && !session.includes("..") &&
			!session.endsWith(".lock") && !session.endsWith(".") ? session : "+" + createHash("sha1").update(session).digest("hex");
		this.root = root;
		this.dir = dir;
		this.ref = `refs/llh/${refName}`;
		this.activity = join(dir, "llh-activity", refName);
		this.exec = exec;
		this.limits = { ...defaults };
		for (const key of Object.keys(defaults) as (keyof Limits)[]) {
			const value = config[key];
			if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0) this.limits[key] = value;
		}
	}

	static async open(cwd: string, agentDir: string, session: string, exec: Exec, config: Partial<Limits> = {}, inherited?: string) {
		const root = await projectRoot(cwd, exec);
		const base = join(agentDir, "llh-checkpoints");
		const dir = join(base, createHash("sha1").update(root).digest("hex").slice(0, 16));
		mkdirSync(dir, { recursive: true, mode: 0o700 });
		const repo = new ShadowGit(root, realpathSync(dir), session, exec, config);
		await repo.locked(async () => {
			if (!stat(join(dir, "HEAD")) || !stat(join(dir, "info", "attributes"))) {
				// Git rejects "init --bare" with GIT_WORK_TREE set. Initialize the detached
				// gitdir and set the same bare configuration without dropping the isolation env.
				await repo.run(["init", "--quiet", "--template="]);
				await repo.run(["config", "--local", "--unset-all", "core.worktree"], [0, 5]);
				await repo.run(["config", "--local", "core.bare", "true"]);
				await repo.run(["config", "--local", "core.logallrefupdates", "false"]);
				mkdirSync(join(dir, "info"), { recursive: true });
				writeFileSync(join(dir, "info", "exclude"), excludes.join("\n") + "\n");
				// Store worktree bytes even when project attributes request conversions.
				writeFileSync(join(dir, "info", "attributes"), "* -text -crlf -ident -filter !working-tree-encoding -eol\n");
			}
			if (inherited && oid.test(inherited) && !(await repo.head()) &&
				(await repo.run(["cat-file", "-t", inherited], [0, 128])).trim() === "commit")
				await repo.run(["update-ref", repo.ref, inherited]);
			await repo.cleanup();
		});
		return repo;
	}

	private async locked<T>(action: () => Promise<T>, until = Date.now() + this.limits.timeoutMs): Promise<T> {
		// A SQLite write transaction is an OS-backed interprocess lock. It also
		// releases on process death without a stale sentinel to remove by hand.
		const lock = new DatabaseSync(join(this.dir, "llh-lock.sqlite"));
		try {
			for (;;) {
				try {
					lock.exec("BEGIN IMMEDIATE");
					break;
				} catch (err) {
					if ((err as { errcode?: number }).errcode !== 5) throw err;
					if (Date.now() >= until) throw this.timeout();
					await delay(40);
				}
			}
			return await action();
		} finally { lock.close(); }
	}

	private timeout() {
		return new CheckpointLimit(`snapshot exceeded timeoutMs (${this.limits.timeoutMs} ms)`);
	}

	private remaining() {
		if (!this.deadline) return undefined;
		const ms = this.deadline - Date.now();
		if (ms <= 0) throw this.timeout();
		return ms;
	}

	private async run(args: string[], allowed = [0]) {
		const result = await git(this.exec, this.dir, this.root, args, this.remaining());
		if (this.deadline && result.killed && !result.truncated)
			throw this.timeout();
		this.remaining();
		if (!allowed.includes(result.code) || result.truncated) throw new Error(result.stderr.trim() || `git ${args[0]} failed`);
		return result.stdout;
	}

	private async head() {
		return (await this.run(["rev-parse", "--verify", "--quiet", this.ref], [0, 1])).trim();
	}

	private async cleanup() {
		const cutoff = Date.now() - this.limits.keepDays * 86400000;
		const activity = dirname(this.activity);
		mkdirSync(activity, { recursive: true });
		const refs = await this.run(["for-each-ref", "--format=%(refname) %(committerdate:unix)", "refs/llh/"]);
		let removed = false;
		for (const line of refs.trim().split("\n").filter(Boolean)) {
			const [ref, timestamp] = line.split(" ");
			const marker = join(activity, ref.slice("refs/llh/".length));
			if (ref === this.ref) {
				writeFileSync(this.activity, "");
				continue;
			}
			if ((stat(marker)?.mtimeMs ?? Number(timestamp) * 1000) >= cutoff) continue;
			await this.run(["update-ref", "-d", ref]);
			if (stat(marker)) unlinkSync(marker);
			removed = true;
		}
		if (removed) await this.run(["gc", "--prune=now", "--quiet"]);
	}

	snapshot(): Promise<Snapshot> {
		const deadline = Date.now() + this.limits.timeoutMs;
		return this.locked(() => this.capture(deadline), deadline);
	}

	/** Build a worktree digest without advancing or creating a checkpoint. */
	treeHash(): Promise<string> {
		const deadline = Date.now() + this.limits.timeoutMs;
		return this.locked(async () => {
			this.deadline = deadline;
			try {
				const { tree, skipped } = await this.stageTree(true);
				if (skipped.length) throw new CheckpointLimit("Worktree digest omitted oversized files");
				return tree;
			} finally { this.deadline = 0; }
		}, deadline);
	}

	private async stageTree(checkFileCount: boolean) {
		// Start empty so files that have grown or become ignored drop out of the tree.
		await this.run(["read-tree", "--empty"]);
		const storage = relative(this.root, dirname(this.dir));
		const pathspec = [".", ...excludes.map(pattern =>
			":(exclude,top,glob)**/" + (pattern.endsWith("/") ? pattern + "**" : pattern))];
		const excludePath = (path: string) => pathspec.push(":(exclude,top,literal)" + path);
		if (storage && storage !== ".." && !storage.startsWith(".." + sep)) excludePath(storage);
		const paths = fields(await this.run(["ls-files", "-coz", "--exclude-standard", "--", ...pathspec]));
		if (checkFileCount && paths.length > this.limits.maxFiles)
			throw new CheckpointLimit(`${paths.length} files exceeds maxFiles (${this.limits.maxFiles})`);
		const skipped: string[] = [];
		for (const path of paths) {
			this.remaining();
			if (path.endsWith("/")) {
				excludePath(path.slice(0, -1)); // Embedded Git worktree.
				continue;
			}
			validPath(path);
			const info = stat(join(this.root, path));
			if (info && info.size > this.limits.maxFileBytes) {
				skipped.push(path);
				excludePath(path);
			}
		}
		// NUL-delimited literal exclusions cover even names containing newlines.
		const list = join(this.dir, "llh-paths");
		writeFileSync(list, pathspec.join("\0") + "\0");
		try {
			await this.run(["add", "-A", "--pathspec-from-file=" + list, "--pathspec-file-nul"]);
		} finally { unlinkSync(list); }
		const tree = (await this.run(["write-tree"])).trim();
		return { tree, skipped };
	}

	private async capture(deadline = Date.now() + this.limits.timeoutMs): Promise<Snapshot> {
		this.deadline = deadline;
		try {
			const { tree, skipped } = await this.stageTree(this.first);
			let commit = await this.head();
			if (!commit || tree !== (await this.run(["rev-parse", commit + "^{tree}"])).trim()) {
				const parent = commit ? ["-p", commit] : [];
				commit = (await this.run(["-c", "user.name=llh", "-c", "user.email=llh@localhost",
					"commit-tree", tree, ...parent, "-m", "LLH checkpoint"])).trim();
				await this.run(["update-ref", this.ref, commit]);
			}
			writeFileSync(this.activity, "");
			this.first = false;
			return { commit, tree, skipped };
		} finally { this.deadline = 0; }
	}

	async restore(target: string, record: (current: Snapshot) => void,
		confirm: (restored: number, deleted: number) => Promise<boolean>) {
		if (!oid.test(target)) throw new Error("Invalid checkpoint commit");
		const { current, deleted, added, restored } = await this.locked(async () => {
			const current = await this.capture();
			record(current); // Durable undo point before the first destructive operation.
			const changes = fields(await this.run(["diff", "--name-status", "--no-renames", "-z", target, current.commit, "--"]));
			const deleted: string[] = [];
			const added: string[] = [];
			let restored = 0;
			for (let i = 0; i < changes.length; i += 2) {
				const path = validPath(changes[i + 1]);
				if (changes[i] === "A") deleted.push(path);
				else {
					restored++;
					if (changes[i] === "D") added.push(path);
				}
			}
			return { current, deleted, added, restored };
		});
		if (!await confirm(restored, deleted.length)) return false;
		return this.locked(async () => {
			const checked = await this.capture();
			if (checked.tree !== current.tree) {
				record(checked);
				throw new Error("Files changed during confirmation. Run /rewind again.");
			}
			const removing = new Set(deleted);
			const parents = new Set<string>();
			for (const path of deleted) {
				for (let dir = dirname(path); dir !== "."; dir = dirname(dir)) parents.add(dir);
			}
			// Refuse before deleting anything if checkout would clobber unsaved contents.
			const inspectDirectory = (dir: string) => {
				for (const item of readdirSync(join(this.root, dir), { withFileTypes: true })) {
					const path = join(dir, item.name);
					if (item.isDirectory() && parents.has(path)) inspectDirectory(path);
					else if (!removing.has(path)) throw new Error(`Rewind would overwrite excluded path ${path}`);
				}
			};
			for (const path of added) {
				let prefix = "";
				for (const part of path.split(sep)) {
					prefix = join(prefix, part);
					if (removing.has(prefix)) break;
					const info = stat(join(this.root, prefix));
					if (!info) break;
					if (!info.isDirectory()) {
						// A case-only rename on macOS can give the target an existing
						// spelling which the deletion list already covers.
						const parent = dirname(prefix);
						const names = readdirSync(join(this.root, parent));
						if (!names.includes(part) && names.some(name => removing.has(join(parent, name)) &&
							name.normalize().toLowerCase() === part.normalize().toLowerCase())) break;
						throw new Error(`Rewind would overwrite excluded path ${prefix}`);
					}
					if (prefix === path) inspectDirectory(path);
				}
			}
			await this.run(["read-tree", target]);
			for (const path of deleted) unlinkSync(join(this.root, path));
			for (const dir of [...parents].sort((a, b) => b.length - a.length)) {
				try { rmdirSync(join(this.root, dir)); } catch (err) {
					if ((err as NodeJS.ErrnoException).code !== "ENOTEMPTY") throw err;
				}
			}
			await this.run(["checkout-index", "-a", "-f"]);
			return true;
		});
	}
}
