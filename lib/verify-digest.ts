import { createHash } from "node:crypto";
import { constants, lstatSync, readlinkSync, realpathSync } from "node:fs";
import { open } from "node:fs/promises";
import { dirname, isAbsolute, join, sep } from "node:path";
import type { Exec } from "./shadow-git.ts";

type Digest = string | null;

export const VERIFY_ENTRY = "harness-verify";
export const STABLE_TREE_CHECK = "verify stable tree";

export interface VerifyRecord {
	digest: Digest;
	commands: { command: string; exitCode: number; ms: number; unstable?: true }[];
	ok: boolean;
	at: number;
	formatted?: true;
}

export interface VerifyFailure {
	command: string;
	exitCode: number;
	tail: string;
	unstable?: true;
}

export function readVerifyRecord(data: unknown): VerifyRecord | undefined {
	const record = data as Partial<VerifyRecord> | null | undefined;
	if (record && (record.digest === null || (typeof record.digest === "string" && /^[a-f0-9]{40}$/.test(record.digest))) &&
		typeof record.ok === "boolean" && typeof record.at === "number" && Array.isArray(record.commands) &&
		record.commands.every(item => item && typeof item.command === "string" &&
			typeof item.exitCode === "number" && typeof item.ms === "number")) return record as VerifyRecord;
}

async function gitFilesDigest(cwd: string, exec: Exec): Promise<Digest> {
	const top = await exec("git", ["rev-parse", "--show-toplevel"], { cwd, timeout: 10000 });
	if (top.code !== 0 || top.killed || top.truncated) return null;
	const root = realpathSync.native(top.stdout.replace(/\n$/, ""));
	const listed = await exec("git", ["ls-files", "-coz", "--exclude-standard"], { cwd: root, timeout: 10000 });
	if (listed.code !== 0 || listed.killed || listed.truncated) return null;

	const paths = [...new Set(listed.stdout.split("\0").filter(Boolean))];
	if (paths.length > 20000) return null;
	const hash = createHash("sha1");
	for (const path of paths.sort()) {
		if (path.includes("\uFFFD") || isAbsolute(path) || path.split("/").some(part => part === ".." || part === ".git")) return null;
		const file = join(root, path);
		let info;
		try {
			// A tracked directory may now be a symlink. Hash the link, never its children.
			const parent = dirname(file);
			if (realpathSync.native(parent) !== parent) continue;
			info = lstatSync(file, { throwIfNoEntry: false });
		} catch (err) {
			const { code } = err as NodeJS.ErrnoException;
			if (code === "ENOENT" || code === "ENOTDIR") continue;
			throw err;
		}
		if (!info || info.isDirectory()) continue;
		hash.update(path + "\0");
		if (info.isSymbolicLink()) {
			hash.update("120000\0").update(createHash("sha1").update(readlinkSync(file, { encoding: "buffer" })).digest());
		} else if (info.isFile()) {
			const content = createHash("sha1");
			const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
			for await (const chunk of handle.createReadStream()) {
				content.update(chunk);
			}
			hash.update(info.mode & 0o100 ? "100755\0" : "100644\0").update(content.digest());
		} else return null;
	}
	return hash.digest("hex");
}

export async function workTreeDigest(cwd: string, exec: Exec, shadow?: { treeHash(): Promise<string> }): Promise<Digest> {
	if (shadow) {
		try { return await shadow.treeHash(); } catch { /* Try the project index instead. */ }
	}
	try { return await gitFilesDigest(cwd, exec); } catch { return null; }
}

export function filesChanged(before: Digest, after: Digest, toolChanged: boolean): boolean {
	return before !== null && after !== null ? before !== after : toolChanged;
}

type CommandRunner = (command: string) => Promise<{
	stdout: string; stderr: string; code: number; killed?: boolean; truncated?: boolean;
}>;

export async function runVerification(
	commands: string[],
	before: Digest,
	run: CommandRunner,
	digest: () => Promise<Digest>,
): Promise<{ record: VerifyRecord; failure?: VerifyFailure }> {
	const results: VerifyRecord["commands"] = [];
	const runPass = async (passDigest: Digest) => {
		for (const command of commands) {
			const start = performance.now();
			const { code, stdout, stderr, killed, truncated } = await run(command);
			results.push({ command, exitCode: code, ms: Math.round(performance.now() - start) });
			if (code !== 0 || killed || truncated) {
				return {
					record: { digest: passDigest, commands: results, ok: false, at: Date.now() },
					failure: { command, exitCode: code, tail: (stdout + stderr).slice(-4000) },
				};
			}
		}
		return undefined;
	};

	const firstFailure = await runPass(before);
	if (firstFailure) return firstFailure;
	if (before === null) return { record: { digest: null, commands: results, ok: true, at: Date.now() } };

	const after = await digest();
	if (after === null || after === before) {
		return { record: { digest: after, commands: results, ok: true, at: Date.now() } };
	}

	const secondFailure = await runPass(after);
	if (secondFailure) return secondFailure;

	const checkStart = performance.now();
	const finalDigest = await digest();
	if (finalDigest === after) {
		return { record: { digest: finalDigest, commands: results, ok: true, at: Date.now(), formatted: true } };
	}

	const tail = finalDigest === null
		? "Work tree digest became unavailable after the verification rerun; cannot verify a stable tree."
		: "Verification commands modified files again on the second pass; the work tree did not stabilize.";
	results.push({ command: STABLE_TREE_CHECK, exitCode: 1, ms: Math.round(performance.now() - checkStart), unstable: true });
	return {
		record: { digest: finalDigest, commands: results, ok: false, at: Date.now() },
		failure: { command: STABLE_TREE_CHECK, exitCode: 1, tail, unstable: true },
	};
}
