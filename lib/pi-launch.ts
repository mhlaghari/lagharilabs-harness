/**
 * Launcher helpers for Windows and direct JS entries (LLH_PI_ENTRY).
 *
 * - findPiEntry(): the JS file to run with node. LLH_PI_ENTRY (absolute file) wins on every
 *   platform; otherwise read "bin.pi" from @earendil-works/pi-coding-agent/package.json under
 *   each absolute PATH folder's node_modules, plus %APPDATA%\npm on Windows.
 * - childEnvWithGit(): on Windows, prepend the Git for Windows bin folder that holds bash.exe
 *   (LLH_GIT_BIN, %ProgramFiles%\Git\bin, %LOCALAPPDATA%\Programs\Git\bin) to the child Path.
 *   Never adds the WSL stub in System32.
 * - runNode(): spawn node on the entry with inherited stdio, no shell, and return its exit code.
 */

import { spawnSync } from "node:child_process";
import { readFileSync, statSync } from "node:fs";
import { posix, win32 } from "node:path";

type Env = Record<string, string | undefined>;

export interface LaunchDeps {
	readText?: (path: string) => string;
	isFile?: (path: string) => boolean;
	platform?: NodeJS.Platform;
	env?: Env;
}

type Resolved = Required<LaunchDeps>;

function resolveDeps(opts: LaunchDeps): Resolved {
	return {
		readText: opts.readText ?? ((path) => readFileSync(path, "utf-8")),
		isFile: opts.isFile ?? ((path) => statSync(path, { throwIfNoEntry: false })?.isFile() === true),
		platform: opts.platform ?? process.platform,
		env: opts.env ?? process.env,
	};
}

function paths(platform: NodeJS.Platform) {
	return platform === "win32" ? win32 : posix;
}

/** Env lookup; on Windows key names are case-insensitive ("Path" / "PATH"). */
function envGet(env: Env, name: string, platform: NodeJS.Platform): string | undefined {
	if (env[name] !== undefined) return env[name];
	if (platform !== "win32") return undefined;
	const key = Object.keys(env).find((k) => k.toLowerCase() === name.toLowerCase());
	return key ? env[key] : undefined;
}

/** JSON.parse after stripping a leading UTF-8 BOM. */
export function parseJsonText(text: string): unknown {
	return JSON.parse(text.replace(/^\uFEFF/, ""));
}

function errorText(err: unknown): string {
	return err instanceof Error ? err.message : String(err);
}

function unquote(value: string): string {
	const t = value.trim();
	return t.length >= 2 && t.startsWith('"') && t.endsWith('"') ? t.slice(1, -1) : t;
}

/** Absolute PATH folders to search for the global npm tree (empty and relative entries are ignored). */
export function piSearchDirs(opts: LaunchDeps = {}): string[] {
	const { env, platform } = resolveDeps(opts);
	const p = paths(platform);
	const delim = platform === "win32" ? ";" : ":";
	const out: string[] = [];
	const seen = new Set<string>();
	const add = (raw: string | undefined) => {
		if (!raw) return;
		const dir = unquote(raw);
		if (!dir || !p.isAbsolute(dir)) return;
		const norm = p.normalize(dir);
		const key = platform === "win32" ? norm.replace(/[\\/]+$/, "").toLowerCase() : norm.replace(/\/+$/, "") || "/";
		if (!seen.has(key)) {
			seen.add(key);
			out.push(dir);
		}
	};
	for (const part of (envGet(env, "PATH", platform) ?? "").split(delim)) add(part);
	const appData = envGet(env, "APPDATA", platform);
	if (platform === "win32" && appData) {
		const appDir = unquote(appData);
		if (appDir && p.isAbsolute(appDir)) add(p.join(appDir, "npm"));
	}
	return out;
}

/** Where Pi's package.json would be, in search order. */
export function piManifestPaths(opts: LaunchDeps = {}): string[] {
	const { platform } = resolveDeps(opts);
	const p = paths(platform);
	return piSearchDirs(opts).map((dir) => p.join(dir, "node_modules", "@earendil-works", "pi-coding-agent", "package.json"));
}

/** Absolute path of Pi's JS entrypoint (LLH_PI_ENTRY, or bin.pi from the global Pi package). */
export function findPiEntry(opts: LaunchDeps = {}): string {
	const { env, platform, isFile, readText } = resolveDeps(opts);
	const p = paths(platform);
	const overrideRaw = envGet(env, "LLH_PI_ENTRY", platform);
	const override = overrideRaw === undefined ? "" : unquote(overrideRaw);
	if (override) {
		if (!p.isAbsolute(override)) {
			throw new Error(`LLH_PI_ENTRY must be an absolute path to Pi's JS entrypoint (dist/bundle/cli.js), got "${override}"`);
		}
		if (!isFile(override)) throw new Error(`LLH_PI_ENTRY points to a file that does not exist: ${override}`);
		return override;
	}
	const manifests = piManifestPaths(opts);
	for (const manifest of manifests) {
		if (!isFile(manifest)) continue;
		let data: unknown;
		try {
			data = parseJsonText(readText(manifest));
		} catch (err) {
			throw new Error(`cannot read ${manifest}: ${errorText(err)}`);
		}
		const bin = (data as { bin?: unknown } | null)?.bin;
		const rel = typeof bin === "string"
			? bin
			: bin && typeof bin === "object" && !Array.isArray(bin)
				? ((bin as Record<string, unknown>).pi ?? (bin as Record<string, unknown>)["pi-coding-agent"])
				: undefined;
		if (typeof rel !== "string" || !rel.trim()) throw new Error(`${manifest} has no "bin.pi" entrypoint; reinstall @earendil-works/pi-coding-agent`);
		const entry = p.resolve(p.dirname(manifest), rel.trim());
		if (!isFile(entry)) throw new Error(`Pi entrypoint "${rel}" listed in ${manifest} was not found: ${entry}`);
		return entry;
	}
	const where = manifests.length ? ` (looked in: ${manifests.join(", ")})` : "";
	throw new Error(
		`Pi (@earendil-works/pi-coding-agent) was not found in the global npm folders on PATH${where}. Install it with "npm install -g @earendil-works/pi-coding-agent", or set LLH_PI_ENTRY to the absolute path of Pi's cli.js.`,
	);
}

function isWslDir(dir: string): boolean {
	return /(?:^|[\\/])(system32|sysnative|syswow64|windowsapps)(?:$|[\\/])/i.test(dir);
}

/** Git for Windows' bin folder (the one holding bash.exe), or undefined when none is installed. */
export function gitBinDir(opts: LaunchDeps = {}): string | undefined {
	const { env, platform, isFile } = resolveDeps(opts);
	if (platform !== "win32") return undefined;
	const p = win32;
	const explicit = envGet(env, "LLH_GIT_BIN", platform);
	const raw = explicit === undefined || explicit.trim() === "" ? undefined : unquote(explicit);
	if (raw) {
		if (!p.isAbsolute(raw)) {
			throw new Error(`LLH_GIT_BIN must be an absolute path to Git for Windows' bin folder (containing bash.exe), got "${raw}"`);
		}
		const dir = /[\\/]bash\.exe$/i.test(raw) ? p.dirname(raw) : raw;
		if (isWslDir(dir)) {
			throw new Error(`LLH_GIT_BIN must point to Git for Windows, not WSL: ${dir}`);
		}
		if (!isFile(p.join(dir, "bash.exe"))) {
			throw new Error(`LLH_GIT_BIN has no bash.exe: ${dir}`);
		}
		return dir;
	}
	const candidates: string[] = [];
	const programFiles = envGet(env, "ProgramFiles", platform);
	if (programFiles) {
		const base = unquote(programFiles);
		if (base && p.isAbsolute(base)) candidates.push(p.join(base, "Git", "bin"));
	}
	const localAppData = envGet(env, "LOCALAPPDATA", platform);
	if (localAppData) {
		const base = unquote(localAppData);
		if (base && p.isAbsolute(base)) candidates.push(p.join(base, "Programs", "Git", "bin"));
	}
	for (const dir of candidates) {
		if (isWslDir(dir)) continue;
		if (isFile(p.join(dir, "bash.exe"))) return dir;
	}
	return undefined;
}

/**
 * Environment for the child node process. On Windows with Git for Windows installed, its bin
 * folder is prepended to Path so a Pi `bash` tool call can find Git Bash instead of WSL.
 */
export function childEnvWithGit(opts: LaunchDeps = {}): Env {
	const { env, platform } = resolveDeps(opts);
	const out: Env = { ...env };
	if (platform !== "win32") return out;
	const dir = gitBinDir(opts);
	if (!dir) return out;
	const key = Object.keys(out).find((k) => k.toLowerCase() === "path") ?? "Path";
	const prev = out[key];
	const first = prev?.split(";").find((s) => s.trim() !== "");
	const norm = (s: string) => win32.normalize(unquote(s)).replace(/[\\/]+$/, "").toLowerCase();
	if (first && norm(first) === norm(dir)) return out;
	out[key] = prev ? `${dir};${prev}` : dir;
	return out;
}

export interface RunNodeOptions {
	env?: Env;
	/** Node binary; defaults to the running node. */
	node?: string;
	/** Test seam; defaults to node:child_process spawnSync. */
	spawn?: typeof spawnSync;
}

/**
 * Run `node [entry, ...args]` with inherited stdio and no shell. Returns node's exit status
 * (1 when a signal ended it). Throws an actionable error when node itself could not start.
 */
export function runNode(entry: string, args: string[], opts: RunNodeOptions = {}): number {
	const node = opts.node ?? process.execPath;
	const spawn = opts.spawn ?? spawnSync;
	const result = spawn(node, [entry, ...args], {
		stdio: "inherit",
		shell: false,
		env: (opts.env ?? process.env) as NodeJS.ProcessEnv,
	});
	if (result.error) throw new Error(`could not start node (${node}) for ${entry}: ${result.error.message}`);
	return result.status ?? 1;
}
