import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readlinkSync, realpathSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

export function projectRoot(cwd: string): string {
	try {
		return execFileSync("git", ["-C", cwd, "rev-parse", "--show-toplevel"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trimEnd();
	} catch { return resolve(cwd); }
}

export function isDirectory(path: string): boolean {
	return statSync(path, { throwIfNoEntry: false })?.isDirectory() ?? false;
}

// Resolve symlinked parents even if the final component is a new file.
export function canonicalPath(path: string, links = 0): string {
	try { return realpathSync.native(path); } catch {
		const parent = dirname(path);
		if (parent === path) return path;
		if (links < 40) {
			// A dangling link can target the approvals file before its first save.
			let target: string | undefined;
			try { target = readlinkSync(path); } catch { /* Not a symbolic link. */ }
			if (target) return canonicalPath(resolve(parent, target), links + 1);
		}
		return join(canonicalPath(parent, links), basename(path));
	}
}

function readStore(file: string): Record<string, string[]> {
	if (!existsSync(file)) return Object.create(null);
	const value: unknown = JSON.parse(readFileSync(file, "utf8"));
	if (!value || Array.isArray(value) || typeof value !== "object" ||
		!Object.values(value).every(commands => Array.isArray(commands) && commands.every(c => typeof c === "string"))) {
		throw new Error("Invalid approvals file: " + file);
	}
	return value as Record<string, string[]>;
}

export function loadApprovals(file: string, project: string): Set<string> {
	return new Set(readStore(file)[project] ?? []);
}

export async function saveApproval(file: string, project: string, normalized: string): Promise<void> {
	mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
	// Serialize the read/merge/rename across Pi processes. A busy or abandoned lock
	// fails visibly instead of overwriting another session's approvals.
	const lock = file + ".lock";
	let handle: number;
	for (let retry = 0; ; retry++) {
		try { handle = openSync(lock, "wx", 0o600); break; } catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "EEXIST" || retry >= 50) throw error;
			await delay(20);
		}
	}
	const temp = file + "." + randomUUID() + ".tmp";
	try {
		const all = readStore(file);
		const commands = new Set(all[project]);
		if (commands.has(normalized)) return;
		commands.add(normalized);
		all[project] = [...commands];
		writeFileSync(temp, JSON.stringify(all) + "\n", { mode: 0o600, flag: "wx" });
		renameSync(temp, file);
	} finally {
		closeSync(handle);
		unlinkSync(lock);
		if (existsSync(temp)) unlinkSync(temp);
	}
}
