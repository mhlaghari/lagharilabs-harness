import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
	chmodSync, copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync,
	readlinkSync, realpathSync, renameSync, rmdirSync, rmSync, statSync, symlinkSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

const deps = new Set(["node_modules", ".venv"]);
const excludes = new Set([".git", ...deps, "dist", "build", "target", ".next"]);
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const sha1 = (data: string | Buffer) => createHash("sha1").update(data).digest("hex");

export interface WorkCopy {
	id: string;
	project: string;
	dir: string;
}

interface Manifest {
	base: string;
	files: Record<string, string>;
}

function git(cwd: string, args: string[], index?: string, input?: string, owner = false) {
	const env = { ...process.env };
	for (const key of Object.keys(env)) if (key.startsWith("GIT_")) delete env[key];
	env.GIT_OPTIONAL_LOCKS = "0";
	env.LC_ALL = "C";
	if (!owner) Object.assign(env, { GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_DIR: join(cwd, ".git"), GIT_WORK_TREE: cwd });
	if (index) env.GIT_INDEX_FILE = index;
	return execFileSync("git", [
		"-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false", "-c", "core.quotePath=false",
		...args,
	], { cwd, env, input, encoding: "utf8", stdio: ["pipe", "pipe", "pipe"], maxBuffer: 128 * 1024 * 1024 });
}

const ownerGit = (project: string, args: string[]) => git(project, args, undefined, undefined, true);

function gitTree(project: string) {
	try {
		return ownerGit(project, ["rev-parse", "--is-inside-work-tree"]).trim() === "true";
	} catch (err) {
		if (String(err).includes("not a git repository")) return false;
		throw err;
	}
}

const fields = (s: string) => s.split("\0").filter(Boolean);
const stat = (p: string) => lstatSync(p, { throwIfNoEntry: false });

function safeName(name: string) {
	if (isAbsolute(name) || name.split("/").some(p => !p || p === ".." || p === "." || p.toLowerCase() === ".git")) {
		throw new Error(`Unsafe work copy path: ${name}`);
	}
}

function safeParents(root: string, name: string) {
	safeName(name);
	let path = root;
	for (const part of name.split("/").slice(0, -1)) {
		path = join(path, part);
		const info = stat(path);
		if (info && !info.isDirectory()) return false;
	}
	return true;
}

function walk(root: string, dir = ""): string[] {
	return readdirSync(join(root, dir), { withFileTypes: true }).flatMap(entry => {
		if (excludes.has(entry.name)) return [];
		const name = join(dir, entry.name);
		return entry.isDirectory() ? walk(root, name) : [name];
	});
}

function gitFiles(project: string): string[] {
	const names = new Set(fields(ownerGit(project, ["ls-files", "-coz", "--exclude-standard", "--", "."])));
	return [...names].flatMap(entry => {
		const name = entry.replace(/\/$/, "");
		if (deps.has(name.split("/")[0]) || !safeParents(project, name)) return [];
		const path = join(project, name);
		// git lists an embedded repository or submodule as a single directory.
		if (stat(path)?.isDirectory()) {
			const nested = stat(join(path, ".git")) ? gitFiles(path) : [];
			return nested.map(child => join(name, child));
		}
		return [name];
	});
}

function fingerprint(path: string) {
	const info = stat(path);
	if (!info) return undefined;
	if (info.isSymbolicLink()) return "link:" + sha1(readlinkSync(path));
	if (info.isFile()) return `file:${info.mode & 0o111 ? "x" : "-"}:${sha1(readFileSync(path))}`;
	return "directory or special file";
}

function copyLeaf(from: string, to: string) {
	mkdirSync(dirname(to), { recursive: true });
	const info = lstatSync(from);
	if (info.isSymbolicLink()) symlinkSync(readlinkSync(from), to);
	else if (info.isFile()) {
		copyFileSync(from, to);
		chmodSync(to, info.mode & 0o777);
	} else throw new Error(`Unsupported file: ${from}`);
}

function safeLink(root: string, name: string) {
	const target = readlinkSync(join(root, name));
	const rel = relative(root, resolve(root, dirname(name), target));
	if (isAbsolute(target) || rel === ".." || rel.startsWith(".." + sep) || rel.split(sep).some(p => p.toLowerCase() === ".git")) {
		throw new Error(`Link outside the private project: ${name}`);
	}
}

export function locateCopy(agentDir: string, project: string, id: string): WorkCopy {
	if (!uuid.test(id)) throw new Error("Invalid work copy ID");
	project = realpathSync(project);
	return { id, project, dir: join(agentDir, "llh-workcopies", sha1(project), id) };
}

export function createCopy(agentDir: string, project: string, id: string = randomUUID()): WorkCopy {
	const copy = locateCopy(agentDir, project, id);
	const { dir } = copy;
	project = copy.project;
	if (dir.startsWith(project + sep)) throw new Error("Work copy storage must be outside the project");
	const versioned = gitTree(project);
	const names = versioned ? gitFiles(project) : walk(project);
	mkdirSync(dirname(dir), { recursive: true, mode: 0o700 });
	mkdirSync(dir, { mode: 0o700 });
	try {
		const files: Manifest["files"] = Object.create(null);
		for (const name of new Set(names)) {
			if (deps.has(name.split("/")[0])) continue;
			if (!safeParents(project, name)) continue; // A tracked directory may now be a symlink.
			const from = join(project, name);
			const info = stat(from);
			if (!info) continue; // Tracked deletion in the owner's working tree.
			if (info.isSymbolicLink()) safeLink(project, name);
			copyLeaf(from, join(dir, name));
			files[name] = fingerprint(join(dir, name))!;
		}
		for (const name of deps) {
			const from = join(project, name);
			if (existsSync(from) && statSync(from).isDirectory()) symlinkSync(from, join(dir, name));
		}
		git(dir, ["init", "-q", "--template="]);
		if (!versioned) {
			mkdirSync(join(dir, ".git/info"), { recursive: true });
			writeFileSync(join(dir, ".git/info/exclude"), [...excludes].map(name => name + "/").join("\n") + "\n");
		}
		// Include tracked files even when a current ignore rule matches them.
		git(dir, ["add", "--force", "--all", "--", "."]);
		git(dir, ["-c", "user.name=llh", "-c", "user.email=llh@localhost", "commit", "-qm", "LLH baseline", "--allow-empty"]);
		const manifest: Manifest = { files, base: git(dir, ["rev-parse", "HEAD"]).trim() };
		writeFileSync(dir + ".json", JSON.stringify(manifest), { mode: 0o600, flag: "wx" });
		return copy;
	} catch (err) {
		discardCopy(copy);
		throw err;
	}
}

export function projectChanges(project: string): string[] | undefined {
	if (!gitTree(project)) return undefined;
	const prefix = ownerGit(project, ["rev-parse", "--show-prefix"]).replace(/\n$/, "");
	return fields(ownerGit(project, ["status", "--porcelain=v1", "-z", "-uall", "--no-renames", "--", "."]))
		.map(line => line.slice(3 + prefix.length));
}

function manifest(copy: WorkCopy): Manifest {
	if (!stat(copy.dir)?.isDirectory() || !stat(join(copy.dir, ".git"))?.isDirectory()) {
		throw new Error(`Private repository missing for ${copy.id}`);
	}
	return JSON.parse(readFileSync(copy.dir + ".json", "utf8"));
}

export function changes(copy: WorkCopy, preview = false) {
	const { base } = manifest(copy);
	// A temporary index includes untracked, staged and worker-committed edits, without
	// disturbing the worker's staging area. Always compare to the original baseline.
	const temp = mkdtempSync(join(tmpdir(), "llh-index-"));
	const index = join(temp, "index");
	try {
		const run = (args: string[]) => git(copy.dir, args, index);
		run(["read-tree", base]);
		const status = run(["status", "--porcelain=v1", "-z", "--untracked-files=all"]);
		if (status) run(["add", "-A", "--", "."]);
		// The worker can force-add or commit an ignored file after our baseline.
		const ignored = fields(git(copy.dir, ["ls-files", "-ci", "-z", "--exclude-standard"])).filter(name =>
			safeParents(copy.dir, name) && stat(join(copy.dir, name)) && !deps.has(name.split("/")[0]));
		if (ignored.length) git(copy.dir, ["--literal-pathspecs", "add", "-f", "--pathspec-from-file=-", "--pathspec-file-nul"],
			index, ignored.join("\0") + "\0");
		const diff = (...args: string[]) => run(["diff", "--cached", "--no-ext-diff", "--no-textconv", "--no-renames",
			...args, base, "--", ".", ":(exclude)node_modules", ":(exclude).venv"]);
		const names = fields(diff("--name-only", "-z"));
		let added = 0;
		let removed = 0;
		for (const line of fields(diff("--numstat", "-z"))) {
			const [a, d] = line.split("\t");
			added += Number(a) || 0;
			removed += Number(d) || 0;
		}
		return { names, added, removed, stat: diff("--stat"), patch: preview ? diff().split("\n").slice(0, 200).join("\n") : "" };
	} finally {
		rmSync(temp, { recursive: true, force: true });
	}
}

export function discardCopy(copy: WorkCopy) {
	rmSync(copy.dir, { recursive: true, force: true });
	rmSync(copy.dir + ".json", { force: true });
}

function directoriesToCreate(root: string, name: string) {
	const missing: string[] = [];
	let dir = dirname(join(root, name));
	while (dir !== root && !stat(dir)) {
		missing.unshift(dir);
		dir = dirname(dir);
	}
	return missing;
}

function ancestorIn(name: string, set: Set<string>) {
	let parent = dirname(name);
	while (parent !== ".") {
		if (set.has(parent)) return parent;
		parent = dirname(parent);
	}
	return undefined;
}

// A file may become a directory or vice versa. Every leaf being replaced
// must be independently accounted for, including ignored files in the owner.
function containsOnlyChanges(root: string, name: string, expected: Set<string>): boolean {
	return readdirSync(join(root, name), { withFileTypes: true }).every(entry => {
		const child = join(name, entry.name);
		if (!entry.isDirectory()) return expected.has(child);
		return [...expected].some(path => path.startsWith(child + "/")) && containsOnlyChanges(root, child, expected);
	});
}

export function applyCopy(copy: WorkCopy): string[] {
	const lock = join(dirname(copy.dir), "apply.lock");
	mkdirSync(lock);
	try {
		if (realpathSync(copy.project) !== copy.project) return [copy.project];
		const { files } = manifest(copy);
		const names = changes(copy).names;
		const changed = new Set(names);
		const roots = names.filter(name => !ancestorIn(name, changed));
		const conflicts = names.filter(name => {
			const before = Object.hasOwn(files, name) ? files[name] : undefined;
			if (!safeParents(copy.project, name)) {
				const parent = ancestorIn(name, changed);
				// A matching baseline file is itself being replaced by a directory.
				return !parent || !Object.hasOwn(files, parent) || before !== undefined;
			}
			const dest = join(copy.project, name);
			if (stat(dest)?.isDirectory()) {
				return before !== undefined || !names.some(n => n.startsWith(name + "/") && Object.hasOwn(files, n))
					|| !containsOnlyChanges(copy.project, name, changed);
			}
			return fingerprint(dest) !== before;
		});
		if (conflicts.length) return conflicts;
		// Stage only changed leaves. Keeping backups on the same filesystem permits
		// atomic renames and retains exact original files if a later rename fails.
		const transaction = mkdtempSync(join(copy.project, ".llh-apply-"));
		const prepared = join(transaction, "new");
		const backups = join(transaction, "old");
		const installed: string[] = [];
		const saved: string[] = [];
		const createdDirs: string[] = [];
		let canClean = true;
		try {
			for (const name of names) {
				if (!safeParents(copy.dir, name)) continue; // Deleted below a replacement leaf.
				const source = join(copy.dir, name);
				const info = stat(source);
				if (!info || info.isDirectory()) continue;
				if (info.isSymbolicLink()) safeLink(copy.dir, name);
				copyLeaf(source, join(prepared, name));
			}
			for (const name of roots) {
				const dest = join(copy.project, name);
				if (stat(dest)) {
					const backup = join(backups, name);
					mkdirSync(dirname(backup), { recursive: true });
					renameSync(dest, backup);
					saved.push(name);
				}
				const stage = join(prepared, name);
				if (stat(stage)) {
					for (const dir of directoriesToCreate(copy.project, name)) {
						mkdirSync(dir);
						createdDirs.push(dir);
					}
					renameSync(stage, dest);
					installed.push(name);
				}
			}
		} catch (err) {
			canClean = false;
			for (const name of installed.reverse()) renameSync(join(copy.project, name), join(prepared, name));
			for (const dir of createdDirs.reverse()) rmdirSync(dir);
			for (const name of saved.reverse()) renameSync(join(backups, name), join(copy.project, name));
			canClean = true;
			throw err;
		} finally {
			if (canClean) rmSync(transaction, { recursive: true, force: true });
		}
		discardCopy(copy);
		return [];
	} finally {
		rmdirSync(lock);
	}
}

export function pruneCopies(agentDir: string, now = Date.now()): string[] {
	const root = join(agentDir, "llh-workcopies");
	if (!existsSync(root)) return [];
	const removed: string[] = [];
	for (const project of readdirSync(root, { withFileTypes: true })) {
		if (!project.isDirectory() || !/^[a-f0-9]{40}$/.test(project.name)) continue;
		const parent = join(root, project.name);
		for (const job of readdirSync(parent, { withFileTypes: true })) {
			if (!job.isDirectory() || !uuid.test(job.name)) continue;
			const dir = join(parent, job.name);
			if ((stat(dir)?.mtimeMs ?? now) >= now - 7 * 86400000) continue;
			discardCopy({ dir, id: job.name, project: project.name });
			removed.push(job.name);
		}
	}
	return removed;
}
