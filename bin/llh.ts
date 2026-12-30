// Laghari Labs Harness launcher: composes a profile (profiles.json → bundles → modules.json)
// and replaces itself with `pi -ne -e <module> …`, like `dsh <profile>`.
//
//   llh [profile] [pi args]      start a profile (default from profiles.json)
//   llh --profile <name> …       same, explicit
//   llh --patch <file.json> …    one-run harness.json overlay (highest layer)
//   llh --explain [profile]      show modules, request cost and config layers; start nothing
//   llh --profiles               list profiles
//   llh room [team args]         alias for node bin/team.ts
//   llh model-check [args]       alias for node bin/model-check.ts

import { accessSync, constants, existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

import { type Module, moduleArgs, moduleKind } from "../lib/modules.ts";
import { explainPersona, personaArgs, type PersonaSpec } from "../lib/persona-args.ts";
import { childEnvWithGit, findPiEntry, runNode } from "../lib/pi-launch.ts";

type Json = Record<string, unknown>;
interface Profile {
	about?: string;
	bundles: string[];
	patch?: Json;
	/** A persona folder (personas/<name>) with persona.json: soul and context files go into the system prompt. */
	persona?: string;
}

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const AGENT_DIR = process.env.PI_CODING_AGENT_DIR ?? join(homedir(), ".pi", "agent");

function readJson(path: string): Json {
	return JSON.parse(readFileSync(path, "utf-8").replace(/^\uFEFF/, "")) as Json;
}

function fail(msg: string): never {
	console.error(`llh: ${msg}`);
	process.exit(2);
}

// ── subcommand routing (before config lookup) ──────────────────────────────
const argv = process.argv.slice(2);
const cmd = argv[0];
if (cmd === "room" || cmd === "model-check") {
	const script = cmd === "room" ? "bin/team.ts" : "bin/model-check.ts";
	const r = spawnSync(process.execPath, [join(ROOT, script), ...argv.slice(1)], { stdio: "inherit" });
	process.exit(r.status ?? (r.signal ? 128 : 1));
}

const catalog = readJson(join(ROOT, "modules.json")) as { modules: Record<string, Module>; bundles: Record<string, string[]> };
const shipped = readJson(join(ROOT, "profiles.json")) as { default: string; profiles: Record<string, Profile> };
const userFile = join(AGENT_DIR, "llh-profiles.json");
const user = existsSync(userFile) ? (readJson(userFile) as { default?: string; profiles?: Record<string, Profile> }) : {};
const profiles: Record<string, Profile> = { ...shipped.profiles, ...(user.profiles ?? {}) };
const defaultProfile = user.default ?? (process.platform === "win32" ? "small" : shipped.default);

// ── arguments ──────────────────────────────────────────────────────────────
const rest: string[] = [];
let profileName: string | undefined;
let patchFile: string | undefined;
let explain = false;
let list = false;
for (let i = 0; i < argv.length; i++) {
	const a = argv[i];
	if (a === "--profile") profileName = argv[++i] ?? fail("--profile needs a name");
	else if (a.startsWith("--profile=")) profileName = a.slice(10);
	else if (a === "--patch") patchFile = resolve(argv[++i] ?? fail("--patch needs a file"));
	else if (a.startsWith("--patch=")) patchFile = resolve(a.slice(8));
	else if (a === "--explain") explain = true;
	else if (a === "--profiles") list = true;
	else if (!profileName && rest.length === 0 && !a.startsWith("-") && a in profiles) profileName = a;
	else rest.push(a);
}
profileName ??= defaultProfile;
const profile = profiles[profileName] ?? fail(`unknown profile "${profileName}" (have: ${Object.keys(profiles).join(", ")})`);
if (patchFile && !existsSync(patchFile)) fail(`patch file not found: ${patchFile}`);

if (list) {
	for (const [name, p] of Object.entries(profiles)) {
		console.log(`${name === defaultProfile ? "*" : " "} ${name.padEnd(10)} ${(p.about ?? "").padEnd(40)} ${p.bundles.join(" + ")}`);
	}
	process.exit(0);
}

// ── compose ────────────────────────────────────────────────────────────────
const moduleNames: string[] = [];
for (const bundle of profile.bundles) {
	const members = catalog.bundles[bundle] ?? fail(`profile "${profileName}" names unknown bundle "${bundle}"`);
	for (const m of members) if (!moduleNames.includes(m)) moduleNames.push(m);
}

const piArgs: string[] = ["-ne"];
const missing: string[] = [];
const onDemandSkills = new Set<string>();
const onDemandModules = new Set<string>();
for (const name of moduleNames) {
	const m = catalog.modules[name] ?? fail(`bundle names unknown module "${name}"`);
	const r = moduleArgs(m, ROOT, AGENT_DIR);
	piArgs.push(...r.args);
	if (r.onDemandSkills) {
		onDemandModules.add(name);
		for (const dir of r.onDemandSkills) onDemandSkills.add(dir);
	}
	for (const p of r.missing) missing.push(`${name} (${p})`);
}
// A persona's soul and context files join the system prompt at startup (not per turn), so the
// prompt is stable and warm.ts's cache warm-up still matches the first real request.
const personaDir = profile.persona ? join(ROOT, profile.persona) : undefined;
let persona: ReturnType<typeof personaArgs> | undefined;
if (personaDir) {
	const spec = join(personaDir, "persona.json");
	if (!existsSync(spec)) fail(`persona not found: ${spec}`);
	persona = personaArgs(readJson(spec) as PersonaSpec, {
		root: ROOT,
		personaDir,
		home: homedir(),
		path: process.env.PATH,
		isFile: (p) => statSync(p, { throwIfNoEntry: false })?.isFile() === true,
		children: (p) => statSync(p, { throwIfNoEntry: false })?.isDirectory() ? readdirSync(p) : [],
	});
	piArgs.push(...persona.args);
	for (const dir of persona.onDemandSkills ?? []) onDemandSkills.add(dir);
	missing.push(...persona.missing);
}
if (missing.length) console.error(`llh: skipped missing modules: ${missing.join(", ")}  (install with: pi install npm:<package> or git:<repo>)`);
// A tiny profile defaults to the tiny role; any explicit role, provider or model wins.
const flagArgs = rest.includes("--") ? rest.slice(0, rest.indexOf("--")) : rest;
const hasFlag = (name: string) => flagArgs.some((a) => a === name || a.startsWith(`${name}=`));
if (!hasFlag("--role") && !hasFlag("--provider") && !hasFlag("--model")) piArgs.push("--role", profileName === "small" ? "tiny" : "worker");

const env: Record<string, string> = { ...(process.env as Record<string, string>), ...persona?.env, LLH_PROFILE: profileName, LLH_MODULES: moduleNames.join(",") };
if (onDemandSkills.size) env.LLH_SKILLBOOK = JSON.stringify([...onDemandSkills]);
else delete env.LLH_SKILLBOOK;
if (profile.patch) env.LLH_PROFILE_PATCH = JSON.stringify(profile.patch);
else delete env.LLH_PROFILE_PATCH;
if (patchFile) env.LLH_PATCH = patchFile;
else delete env.LLH_PATCH;
if (personaDir) env.LLH_PERSONA_DIR = personaDir;
else delete env.LLH_PERSONA_DIR;

// ── explain ────────────────────────────────────────────────────────────────
if (explain) {
	const costsFile = join(ROOT, "docs", "module-costs.json");
	const costs = existsSync(costsFile) ? (readJson(costsFile) as { base?: number; modules?: Record<string, { bytes: number; tools: string[] }> }) : {};
	const kb = (n: number) => `${(n / 1024).toFixed(1)} KB`;
	console.log(`profile  ${profileName}${profileName === defaultProfile ? " (default)" : ""} — ${profile.about ?? ""}`);
	console.log(`bundles  ${profile.bundles.join(" → ")}`);
	if (persona && profile.persona) console.log(explainPersona(profile.persona, persona, homedir()));
	let catalogueBytes = 0;
	if (onDemandModules.size || persona?.onDemandSkills) {
		const { buildCatalogue, readSkillbook } = await import("../lib/skillbook.ts");
		const book = readSkillbook(onDemandSkills);
		catalogueBytes = book.size ? Buffer.byteLength(buildCatalogue(book)) : 0;
		console.log(`skills   ${book.size} on demand · catalogue ${catalogueBytes} B`);
	}
	console.log("");
	let total = (costs.base ?? 0) + catalogueBytes;
	for (const name of moduleNames) {
		const m = catalog.modules[name];
		const kind = moduleKind(m);
		const onDemand = onDemandModules.has(name);
		const c = onDemand ? undefined : costs.modules?.[name];
		if (c) total += c.bytes;
		const cost = onDemand ? "on demand" : c ? `${kb(c.bytes).padStart(8)}  ${c.tools.join(", ")}` : "       ?";
		console.log(`  ${name.padEnd(13)} ${kind.padEnd(8)} ${(m.about ?? "").padEnd(50)} ${cost}`);
	}
	if (costs.base !== undefined) console.log(`\n  fixed bytes per request ≈ ${kb(total)} (bare pi ${kb(costs.base)}; measured by bin/measure-modules.ts)`);
	if (missing.length) console.log(`  missing: ${missing.join(", ")}`);
	console.log("\nconfig layers (later wins):");
	console.log(`  1 profile patch   ${profile.patch ? JSON.stringify(profile.patch) : "(none)"}`);
	const layerFiles = [join(AGENT_DIR, "harness.json"), join(process.cwd(), ".pi", "harness.json"), patchFile];
	["2 global         ", "3 project        ", "4 --patch        "].forEach((label, i) => {
		const f = layerFiles[i];
		// lib/config.ts SENSITIVE_KEYS: a project file never sets cloud, providers, models, guards, phone, worker.
		const note = i === 1 && existsSync(f ?? "") ? "  (used only if Pi trusts this folder; never sets cloud, models, guards or phone)" : "";
		console.log(`  ${label} ${f ? `${f}${existsSync(f) ? "" : " (none)"}` : "(none)"}${note}`);
	});
	console.log(`\npi ${[...piArgs, ...rest].map((a) => (a.includes(" ") ? JSON.stringify(a) : a)).join(" ")}`);
	process.exit(0);
}

// ── exec ───────────────────────────────────────────────────────────────────
if (process.platform === "win32") {
	let entry: string;
	let launchEnv: Record<string, string | undefined>;
	try {
		entry = findPiEntry({ env });
		launchEnv = childEnvWithGit({ env });
	} catch (err) {
		fail(err instanceof Error ? err.message : String(err));
	}
	let status: number;
	try {
		status = runNode(entry, [...piArgs, ...rest], { env: launchEnv });
	} catch (err) {
		fail(err instanceof Error ? err.message : String(err));
	}
	process.exit(status);
}

if (env.LLH_PI_ENTRY?.trim()) {
	let entry: string;
	try {
		entry = findPiEntry({ env });
	} catch (err) {
		fail(err instanceof Error ? err.message : String(err));
	}
	if (!process.execve) fail("process.execve is unavailable on this platform");
	try {
		process.execve(process.execPath, [process.execPath, entry, ...piArgs, ...rest], env);
	} catch (err) {
		fail(err instanceof Error ? err.message : String(err));
	}
}

function findPi(): string {
	for (const dir of (process.env.PATH ?? "").split(delimiter)) {
		if (!dir || !isAbsolute(dir)) continue;
		const p = join(dir, "pi");
		try {
			accessSync(p, constants.X_OK);
			return p;
		} catch {}
	}
	return fail("pi not found on PATH");
}

if (!process.execve) fail("process.execve is unavailable on this platform");
process.execve(findPi(), ["pi", ...piArgs, ...rest], env);
