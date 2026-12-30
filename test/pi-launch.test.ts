import assert from "node:assert/strict";
import { type SpawnSyncReturns, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { childEnvWithGit, findPiEntry, gitBinDir, parseJsonText, piSearchDirs, runNode } from "../lib/pi-launch.ts";

const ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)));

function virtualFs(files: Record<string, string>) {
	return {
		isFile: (p: string) => Object.prototype.hasOwnProperty.call(files, p),
		readText: (p: string) => {
			if (!Object.prototype.hasOwnProperty.call(files, p)) throw new Error(`ENOENT: ${p}`);
			return files[p];
		},
	};
}

test("findPiEntry resolves bin.pi from Windows PATH with spaces, Unicode and BOM, ignoring relative/empty entries", () => {
	const npmDir = "C:\\Users\\Hamza Laghari — café\\Global Tools\\npm";
	const manifest = `${npmDir}\\node_modules\\@earendil-works\\pi-coding-agent\\package.json`;
	const cli = `${npmDir}\\node_modules\\@earendil-works\\pi-coding-agent\\dist\\bundle\\cli.js`;
	const fs = virtualFs({
		[manifest]: `\uFEFF${JSON.stringify({ name: "@earendil-works/pi-coding-agent", bin: { pi: "dist/bundle/cli.js" } })}`,
		[cli]: "// fake pi",
	});
	const env = {
		Path: `;.;relative\\bin;C:drive-rel;  ;"${npmDir}";C:\\Windows\\System32`,
	};
	assert.deepEqual(piSearchDirs({ platform: "win32", env }), [npmDir, "C:\\Windows\\System32"]);
	assert.equal(findPiEntry({ platform: "win32", env, ...fs }), cli);
});

test("findPiEntry falls back to APPDATA\\npm on Windows when PATH omits it", () => {
	const appData = "C:\\Users\\José María\\AppData\\Roaming";
	const manifest = `${appData}\\npm\\node_modules\\@earendil-works\\pi-coding-agent\\package.json`;
	const cli = `${appData}\\npm\\node_modules\\@earendil-works\\pi-coding-agent\\dist\\bundle\\cli.js`;
	const fs = virtualFs({
		[manifest]: JSON.stringify({ bin: { pi: "./dist/bundle/cli.js" } }),
		[cli]: "// fake pi",
	});
	const env = { Path: "C:\\Windows\\System32", APPDATA: appData };
	assert.equal(findPiEntry({ platform: "win32", env, ...fs }), cli);
});

test("findPiEntry supports absolute LLH_PI_ENTRY override on Windows and POSIX", () => {
	const winEntry = "D:\\My Tools\\pi — 日本語\\dist\\bundle\\cli.js";
	assert.equal(
		findPiEntry({
			platform: "win32",
			env: { LLH_PI_ENTRY: `"${winEntry}"`, Path: "" },
			...virtualFs({ [winEntry]: "// win" }),
		}),
		winEntry,
	);
	const posixEntry = "/opt/my tools/pi café/dist/bundle/cli.js";
	assert.equal(
		findPiEntry({
			platform: "darwin",
			env: { LLH_PI_ENTRY: posixEntry, PATH: "" },
			...virtualFs({ [posixEntry]: "// posix" }),
		}),
		posixEntry,
	);
});

test("findPiEntry throws actionable errors for invalid override, missing package, bad JSON, missing bin.pi or missing target", () => {
	assert.throws(
		() => findPiEntry({ platform: "win32", env: { LLH_PI_ENTRY: "dist\\cli.js" }, ...virtualFs({}) }),
		/LLH_PI_ENTRY must be an absolute path/,
	);
	assert.throws(
		() => findPiEntry({ platform: "darwin", env: { LLH_PI_ENTRY: "/missing/cli.js" }, ...virtualFs({}) }),
		/LLH_PI_ENTRY points to a file that does not exist/,
	);
	assert.throws(
		() => findPiEntry({ platform: "win32", env: { Path: "C:\\Empty\\npm" }, ...virtualFs({}) }),
		/npm install -g @earendil-works\/pi-coding-agent/,
	);
	const manifest = "C:\\npm\\node_modules\\@earendil-works\\pi-coding-agent\\package.json";
	assert.throws(
		() => findPiEntry({ platform: "win32", env: { Path: "C:\\npm" }, ...virtualFs({ [manifest]: "{broken" }) }),
		/cannot read/,
	);
	assert.throws(
		() => findPiEntry({ platform: "win32", env: { Path: "C:\\npm" }, ...virtualFs({ [manifest]: JSON.stringify({ bin: {} }) }) }),
		/no "bin\.pi" entrypoint/,
	);
	assert.throws(
		() => findPiEntry({ platform: "win32", env: { Path: "C:\\npm" }, ...virtualFs({ [manifest]: JSON.stringify({ bin: { pi: "dist/cli.js" } }) }) }),
		/was not found/,
	);
});

test("gitBinDir and childEnvWithGit prepend Git for Windows bin (avoiding WSL) in priority order", () => {
	const pfGit = "C:\\Program Files\\Git\\bin";
	const localGit = "C:\\Users\\Hamza — café\\AppData\\Local\\Programs\\Git\\bin";
	const customGit = "D:\\Custom Tools\\Git — portable\\bin";

	// ProgramFiles\Git\bin wins over LOCALAPPDATA when LLH_GIT_BIN is unset
	const env1 = childEnvWithGit({
		platform: "win32",
		env: {
			Path: "C:\\Windows\\System32;C:\\Windows",
			ProgramFiles: "C:\\Program Files",
			LOCALAPPDATA: "C:\\Users\\Hamza — café\\AppData\\Local",
		},
		...virtualFs({ [`${pfGit}\\bash.exe`]: "", [`${localGit}\\bash.exe`]: "" }),
	});
	assert.equal(env1.Path, `${pfGit};C:\\Windows\\System32;C:\\Windows`);

	// Falls back to LOCALAPPDATA\Programs\Git\bin when ProgramFiles lacks bash.exe
	const env2 = childEnvWithGit({
		platform: "win32",
		env: {
			Path: "C:\\Windows\\System32",
			ProgramFiles: "C:\\Program Files",
			LOCALAPPDATA: "C:\\Users\\Hamza — café\\AppData\\Local",
		},
		...virtualFs({ [`${localGit}\\bash.exe`]: "" }),
	});
	assert.equal(env2.Path, `${localGit};C:\\Windows\\System32`);

	// LLH_GIT_BIN wins and accepts either the bin dir or bash.exe directly
	const env3 = childEnvWithGit({
		platform: "win32",
		env: {
			Path: "C:\\Windows\\System32",
			LLH_GIT_BIN: `${customGit}\\bash.exe`,
			ProgramFiles: "C:\\Program Files",
		},
		...virtualFs({ [`${customGit}\\bash.exe`]: "", [`${pfGit}\\bash.exe`]: "" }),
	});
	assert.equal(env3.Path, `${customGit};C:\\Windows\\System32`);

	// Avoids duplicating if already first in Path
	const env4 = childEnvWithGit({
		platform: "win32",
		env: { Path: `${pfGit};C:\\Windows\\System32`, ProgramFiles: "C:\\Program Files" },
		...virtualFs({ [`${pfGit}\\bash.exe`]: "" }),
	});
	assert.equal(env4.Path, `${pfGit};C:\\Windows\\System32`);

	// Avoids WSL when no Git for Windows is installed
	const env5 = childEnvWithGit({
		platform: "win32",
		env: { Path: "C:\\Windows\\System32", ProgramFiles: "C:\\Program Files" },
		...virtualFs({ "C:\\Windows\\System32\\bash.exe": "", "C:\\Users\\x\\AppData\\Local\\Microsoft\\WindowsApps\\bash.exe": "" }),
	});
	assert.equal(env5.Path, "C:\\Windows\\System32");

	// POSIX leaves env unchanged
	assert.equal(gitBinDir({ platform: "darwin", env: { LLH_GIT_BIN: "/usr/bin" } }), undefined);
	assert.deepEqual(childEnvWithGit({ platform: "linux", env: { PATH: "/usr/bin" } }), { PATH: "/usr/bin" });
});

test("gitBinDir throws actionable errors for invalid or WSL LLH_GIT_BIN even when ProgramFiles Git exists", () => {
	const pfBash = { "C:\\Program Files\\Git\\bin\\bash.exe": "" };
	assert.throws(
		() => gitBinDir({ platform: "win32", env: { LLH_GIT_BIN: "Git\\bin", ProgramFiles: "C:\\Program Files" }, ...virtualFs(pfBash) }),
		/LLH_GIT_BIN must be an absolute path/,
	);
	assert.throws(
		() => gitBinDir({ platform: "win32", env: { LLH_GIT_BIN: "C:\\Windows\\System32", ProgramFiles: "C:\\Program Files" }, ...virtualFs({ ...pfBash, "C:\\Windows\\System32\\bash.exe": "" }) }),
		/not WSL/,
	);
	assert.throws(
		() => gitBinDir({ platform: "win32", env: { LLH_GIT_BIN: "C:\\NoGit\\bin", ProgramFiles: "C:\\Program Files" }, ...virtualFs(pfBash) }),
		/LLH_GIT_BIN has no bash\.exe/,
	);
});

test("runNode invokes node with shell:false, inherited stdio, and handles errors and signal exits", () => {
	let seen: { cmd: string; args: readonly string[]; opts: unknown } | undefined;
	const fakeSpawn = ((cmd: string, args: readonly string[], opts: unknown) => {
		seen = { cmd, args, opts };
		return { status: 0, signal: null, pid: 1, output: [], stdout: null, stderr: null } as unknown as SpawnSyncReturns<Buffer>;
	}) as unknown as typeof spawnSync;

	const status = runNode("/fake/cli.js", ["-ne", "--role", "tiny"], {
		node: "/custom/node",
		env: { TEST_VAR: "ok" },
		spawn: fakeSpawn,
	});
	assert.equal(status, 0);
	assert.deepEqual(seen, {
		cmd: "/custom/node",
		args: ["/fake/cli.js", "-ne", "--role", "tiny"],
		opts: { stdio: "inherit", shell: false, env: { TEST_VAR: "ok" } },
	});

	// Signal termination returns 1
	const sigStatus = runNode("/fake/cli.js", [], {
		spawn: (() => ({ status: null, signal: "SIGTERM" })) as unknown as typeof spawnSync,
	});
	assert.equal(sigStatus, 1);

	// Spawn error throws actionable message
	assert.throws(
		() => runNode("/fake/cli.js", [], {
			node: "/missing/node",
			spawn: (() => ({ status: null, error: new Error("ENOENT") })) as unknown as typeof spawnSync,
		}),
		/could not start node \(\/missing\/node\) for \/fake\/cli\.js: ENOENT/,
	);
});

test("runNode executes a real JS entry in a path with spaces/Unicode and preserves metacharacters, env and exit code", (t) => {
	const base = mkdtempSync(join(tmpdir(), "llh launch café "));
	t.after(() => rmSync(base, { recursive: true, force: true }));
	const entry = join(base, "fake pi — 日本語.mjs");
	const outFile = join(base, "captured.json");
	writeFileSync(
		entry,
		[
			"import { writeFileSync } from 'node:fs';",
			"writeFileSync(process.env.CAPTURE_FILE, JSON.stringify({ argv: process.argv.slice(2), marker: process.env.LLH_MARKER }));",
			"process.exit(Number(process.env.EXIT_CODE ?? 0));",
		].join("\n"),
	);
	const trickyArgs = [
		"hello & echo pwned",
		"a|b>c<d^e",
		"%PATH% $HOME `uname` $(id)",
		"\"quoted\" 'single' ; (parens)",
		"café — 日本語",
	];
	const code = runNode(entry, trickyArgs, {
		env: { ...process.env, CAPTURE_FILE: outFile, LLH_MARKER: "value with spaces & café", EXIT_CODE: "42" },
	});
	assert.equal(code, 42);
	const captured = JSON.parse(readFileSync(outFile, "utf-8")) as { argv: string[]; marker: string };
	assert.deepEqual(captured.argv, trickyArgs);
	assert.equal(captured.marker, "value with spaces & café");
});

test("bin/llh.cmd uses CRLF, DisableDelayedExpansion, and preserves non-bundled node launch", () => {
	const raw = readFileSync(join(ROOT, "bin", "llh.cmd"), "utf-8");
	assert.ok(raw.includes("\r\n"), "bin/llh.cmd must use CRLF");
	assert.equal(raw.replace(/\r\n/g, "").includes("\n"), false, "bin/llh.cmd must not contain bare LF");
	const lines = raw.trim().split("\r\n");
	assert.equal(lines[0], "@echo off");
	assert.equal(lines[1], "setlocal DisableDelayedExpansion");
	assert.ok(lines.includes('node --disable-warning=ExperimentalWarning "%~dp0llh.ts" %*'));
	assert.ok(lines.includes("exit /b %ERRORLEVEL%"));
	assert.equal(lines.some((l) => /^\s*(cd|chdir|pushd)\b/i.test(l)), false, "must retain caller cwd");
});

test("bin/llh.cmd detects bundled runtime, prepends PATH and sets default env vars safely", () => {
	const lines = readFileSync(join(ROOT, "bin", "llh.cmd"), "utf-8").trim().split("\r\n");
	assert.ok(lines.some((l) => l.includes('"%~dp0..\\runtime\\node.exe"')), "checks bundled runtime\\node.exe");
	assert.ok(lines.includes('for %%I in ("%~dp0..\\runtime") do set "LLH_RUNTIME=%%~fI"'), "normalizes absolute runtime dir");
	assert.ok(lines.includes('set "PATH=%LLH_RUNTIME%;%PATH%"'), "prepends bundled runtime dir to PATH");
	assert.ok(
		lines.includes('if not defined LLH_PI_ENTRY set "LLH_PI_ENTRY=%LLH_RUNTIME%\\node_modules\\@earendil-works\\pi-coding-agent\\dist\\bundle\\cli.js"'),
		"sets LLH_PI_ENTRY only when not already defined",
	);
	assert.ok(
		lines.includes('if not defined PI_CODING_AGENT_DIR if defined LOCALAPPDATA set "PI_CODING_AGENT_DIR=%LOCALAPPDATA%\\LaghariLabs\\LLH\\agent"'),
		"sets PI_CODING_AGENT_DIR only when not already defined",
	);
	assert.ok(
		lines.includes('"%LLH_RUNTIME%\\node.exe" --disable-warning=ExperimentalWarning "%~dp0llh.ts" %*'),
		"launches absolute bundled node.exe with raw %*",
	);
	// Bundled LLH_PI_ENTRY path resolves through findPiEntry on Windows (with spaces/Unicode)
	const bundledRuntime = "C:\\Program Files (x86)\\LaghariLabs — café\\LLH\\runtime";
	const bundledCli = `${bundledRuntime}\\node_modules\\@earendil-works\\pi-coding-agent\\dist\\bundle\\cli.js`;
	assert.equal(
		findPiEntry({
			platform: "win32",
			env: { Path: `${bundledRuntime};C:\\Windows\\System32`, LLH_PI_ENTRY: bundledCli },
			...virtualFs({ [bundledCli]: "// bundled pi" }),
		}),
		bundledCli,
	);
});

test("bin/llh.ts launches LLH_PI_ENTRY directly with role rules, metacharacters, BOM configs and exit status", (t) => {
	const base = mkdtempSync(join(tmpdir(), "llh-cli café "));
	t.after(() => rmSync(base, { recursive: true, force: true }));
	const agentDir = join(base, "agent");
	const entry = join(base, "fake pi.mjs");
	const outFile = join(base, "out.json");
	const patchFile = join(base, "patch.json");
	mkdirSync(agentDir, { recursive: true });
	writeFileSync(join(agentDir, "llh-profiles.json"), `\uFEFF${JSON.stringify({ profiles: {} })}`);
	writeFileSync(patchFile, `\uFEFF${JSON.stringify({ pacing: { enabled: false } })}`);
	writeFileSync(
		entry,
		[
			"import { writeFileSync } from 'node:fs';",
			"writeFileSync(process.env.OUT, JSON.stringify({ argv: process.argv.slice(2), profile: process.env.LLH_PROFILE, patch: process.env.LLH_PROFILE_PATCH }));",
			"process.exit(Number(process.env.FAKE_EXIT ?? 0));",
		].join("\n"),
	);

	const runLlh = (args: string[], extraEnv: Record<string, string> = {}) => {
		const res = spawnSync(process.execPath, ["--disable-warning=ExperimentalWarning", join(ROOT, "bin", "llh.ts"), ...args], {
			env: { ...process.env, PI_CODING_AGENT_DIR: agentDir, LLH_PI_ENTRY: entry, OUT: outFile, ...extraEnv },
			encoding: "utf-8",
		});
		return { res, data: res.status !== 2 ? (JSON.parse(readFileSync(outFile, "utf-8")) as { argv: string[]; profile: string; patch?: string }) : undefined };
	};

	// small profile defaults to --role tiny and preserves metacharacter args + exit code
	const meta = ["foo & bar | baz", "%COMSPEC% $USER", "\"a\" 'b'"];
	const small = runLlh(["small", "--patch", patchFile, ...meta], { FAKE_EXIT: "7" });
	assert.equal(small.res.status, 7);
	assert.equal(small.data?.profile, "small");
	assert.deepEqual(JSON.parse(small.data?.patch ?? "{}"), {
		compact: { toolBudgetBytes: 12000, keepRecent: 3 },
		memory: { budget: 800 },
		repoMap: { maxChars: 1800 },
		pacing: { enabled: true },
	});
	const roleIdx = small.data!.argv.indexOf("--role");
	assert.notEqual(roleIdx, -1);
	assert.equal(small.data!.argv[roleIdx + 1], "tiny");
	assert.deepEqual(small.data!.argv.slice(-meta.length), meta);

	// Never auto-inject --role when explicit --provider or --model is given
	for (const explicit of [["focus", "--provider", "ollama"], ["focus", "--provider=ollama"], ["focus", "--model", "qwen3.5:4b"], ["small", "--model=qwen3.5:4b"]]) {
		const run = runLlh(explicit);
		assert.equal(run.res.status, 0);
		assert.equal(run.data!.argv.includes("--role"), false, `unexpected --role for ${explicit.join(" ")}`);
	}

	// Non-small profile still defaults to --role worker when no role/provider/model is given
	const focus = runLlh(["focus"]);
	assert.equal(focus.res.status, 0);
	const focusRole = focus.data!.argv.indexOf("--role");
	assert.equal(focus.data!.argv[focusRole + 1], "worker");
});

test("parseJsonText and lib/config.ts strip leading UTF-8 BOM", async (t) => {
	assert.deepEqual(parseJsonText('\uFEFF{"ok":true}'), { ok: true });
	const base = mkdtempSync(join(tmpdir(), "llh-bom-"));
	t.after(() => rmSync(base, { recursive: true, force: true }));
	const agentDir = join(base, "agent");
	const projectDir = join(base, "project");
	mkdirSync(agentDir, { recursive: true });
	mkdirSync(join(projectDir, ".pi"), { recursive: true });
	writeFileSync(join(agentDir, "harness.json"), `\uFEFF${JSON.stringify({ pacing: { enabled: true } })}`);
	writeFileSync(join(projectDir, ".pi", "harness.json"), `\uFEFF${JSON.stringify({ memory: { budget: 400 } })}`);
	const prevAgent = process.env.PI_CODING_AGENT_DIR;
	const prevTrusted = process.env.LLH_PROJECT_TRUSTED;
	process.env.PI_CODING_AGENT_DIR = agentDir;
	process.env.LLH_PROJECT_TRUSTED = "1";
	t.after(() => {
		if (prevAgent === undefined) delete process.env.PI_CODING_AGENT_DIR;
		else process.env.PI_CODING_AGENT_DIR = prevAgent;
		if (prevTrusted === undefined) delete process.env.LLH_PROJECT_TRUSTED;
		else process.env.LLH_PROJECT_TRUSTED = prevTrusted;
	});
	const { section } = await import("../lib/config.ts");
	assert.deepEqual(section<{ enabled: boolean }>(projectDir, "pacing"), { enabled: true });
	assert.deepEqual(section<{ budget: number }>(projectDir, "memory"), { budget: 400 });
});
