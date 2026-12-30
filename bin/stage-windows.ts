// Stage the Windows small-profile folder from an explicit allowlist.
// Usage (from the repo root): node bin/stage-windows.ts <new output folder>

import { lstatSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { dirname, resolve, sep } from "node:path";

type Json = Record<string, unknown>;

const ROOT = process.cwd();
const ROOT_REAL = realpathSync(ROOT);
const PLAN = new Map<string, Buffer>();


const BIN_CMD = ["bin/setup.cmd", "bin/doctor.cmd", "bin/llh.cmd"];
const BIN_TS = ["bin/office.ts", "bin/llh.ts", "bin/team.ts", "bin/model-check.ts"];
const DOCS = ["docs/windows.md", "docs/coding-workflow.md", "docs/module-costs.json", "docs/team.md", "docs/team-research.md"];


const START_HERE = [
	"LLH for Windows x64 - small profile",
	"===================================",
	"",
	"Extract the whole folder to a short path such as C:\\Tools\\LLH.",
	"Open Windows Terminal (PowerShell) and run:",
	"",
	"  C:\\Tools\\LLH\\bin\\setup.cmd",
	"  C:\\Tools\\LLH\\bin\\doctor.cmd --probe",
	"  cd C:\\Work\\MyProject",
	"  C:\\Tools\\LLH\\bin\\llh.cmd small",
	"  C:\\Tools\\LLH\\bin\\llh.cmd --explain small",
	"",
	"setup.cmd writes local model settings; doctor.cmd checks Node, Git Bash and config.",
	"Git Bash is required (install Git for Windows). For a custom Git install, set",
	"LLH_GIT_BIN to its bin folder containing bash.exe.",
	"",
	"Ollama is a separate install and the model weights are a separate download:",
	"  ollama pull qwen3.5:4b",
	"",
	"Optional private team room: LLH does not include the room server. See docs\\team.md.",
	"Connector help: bin\\llh.cmd room --help",
	"Model diagnostics: bin\\llh.cmd model-check --help",
	"Use a private server and keep session files and invitations private.",
	"",
	"The portable folder ships Node.js and Pi under runtime\\ (added by packaging).",
	"If runtime\\node.exe is absent, install Node.js 24+ and Pi 1.10.0 globally.",
	"Docs: docs\\windows.md, docs\\coding-workflow.md, docs\\team.md, docs\\team-research.md",
	"",
].join("\r\n");

function fail(message: string): never {
	throw new Error(`stage-windows: ${message}`);
}

function isRecord(value: unknown): value is Json {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function assertSafeRel(rel: string, what: string): void {
	if (!rel || rel.includes("\0") || rel.includes("\\") || rel.startsWith("/") || /^[A-Za-z]:/.test(rel)) {
		fail(`unsafe path for ${what}: ${JSON.stringify(rel)}`);
	}
	const parts = rel.split("/");
	if (parts.some((part) => part === "" || part === "." || part === "..")) {
		fail(`unsafe path for ${what}: ${rel}`);
	}
}

function sourcePath(rel: string, what = "source file"): string {
	assertSafeRel(rel, what);
	const full = resolve(ROOT, rel);
	if (full !== ROOT && !full.startsWith(ROOT + sep)) fail(`unsafe path escapes repo: ${rel}`);
	let stat: ReturnType<typeof lstatSync>;
	try {
		stat = lstatSync(full);
	} catch {
		fail(`missing file: ${rel}`);
	}
	if (stat.isSymbolicLink() || !stat.isFile()) fail(`not a regular file: ${rel}`);
	let real: string;
	try {
		real = realpathSync(full);
	} catch {
		fail(`missing file: ${rel}`);
	}
	if (real !== ROOT_REAL && !real.startsWith(ROOT_REAL + sep)) fail(`unsafe path outside repo: ${rel}`);
	return full;
}

function readText(rel: string): string {
	return readFileSync(sourcePath(rel), "utf8");
}

function readJson(rel: string): unknown {
	const text = readText(rel).replace(/^\uFEFF/, "");
	try {
		return JSON.parse(text) as unknown;
	} catch {
		fail(`invalid JSON in ${rel}`);
	}
}

function cloneJson<T>(value: T): T {
	return JSON.parse(JSON.stringify(value)) as T;
}

function put(rel: string, data: Buffer | string): void {
	assertSafeRel(rel, "output file");
	if (!PLAN.has(rel)) PLAN.set(rel, typeof data === "string" ? Buffer.from(data, "utf8") : data);
}

function addSource(rel: string): void {
	assertSafeRel(rel, "source file");
	if (PLAN.has(rel)) return;
	const full = sourcePath(rel);
	PLAN.set(rel, readFileSync(full));

}

function toCrlf(text: string): string {
	const out = text.replace(/\r\n?/g, "\n").replace(/\n/g, "\r\n");
	return out.endsWith("\r\n") ? out : `${out}\r\n`;
}

function addCmd(rel: string): void {
	assertSafeRel(rel, "launcher");
	put(rel, toCrlf(readText(rel)));
}

function stagePlan(): void {
	const pkg = readJson("package.json");
	if (!isRecord(pkg)) fail("package.json must be an object");
	for (const key of ["name", "version", "license"]) {
		const value = pkg[key];
		if (typeof value !== "string" || value.trim() === "") fail(`package.json missing ${key}`);
	}
	put("package.json", `${JSON.stringify({ name: pkg.name, version: pkg.version, license: pkg.license, private: true, type: "module" }, null, 2)}\n`);

	const modulesRaw = readJson("modules.json");
	if (!isRecord(modulesRaw) || !isRecord(modulesRaw.modules) || !isRecord(modulesRaw.bundles)) {
		fail("modules.json must contain modules and bundles objects");
	}
	const catalog = modulesRaw.modules;
	const bundles = modulesRaw.bundles;
	const smallMembers = bundles.small;
	if (!Array.isArray(smallMembers) || smallMembers.length === 0) fail("modules.json missing small bundle");
	const outModules: Json = {};
	const seen = new Set<string>();
	for (const rawName of smallMembers) {
		if (typeof rawName !== "string" || rawName === "") fail("small bundle contains an invalid module name");
		if (seen.has(rawName)) continue;
		seen.add(rawName);
		const entry = catalog[rawName];
		if (!isRecord(entry)) fail(`small bundle names unknown module "${rawName}"`);
		for (const key of ["npm", "git", "builtin", "prompt", "skills", "onDemand"]) {
			if (key in entry) fail(`module "${rawName}" is not an llh module (has ${key})`);
		}
		const path = entry.llh;
		if (typeof path !== "string" || path === "") fail(`module "${rawName}" is not an llh module`);
		if (!path.startsWith("extensions/") || !path.endsWith(".ts")) fail(`module "${rawName}" has unsafe llh path: ${path}`);
		assertSafeRel(path, `module ${rawName}`);
		addSource(path);
		outModules[rawName] = cloneJson(entry);
	}
	put("modules.json", `${JSON.stringify({ modules: outModules, bundles: { small: smallMembers } }, null, 2)}\n`);

	const profilesRaw = readJson("profiles.json");
	if (!isRecord(profilesRaw) || !isRecord(profilesRaw.profiles)) fail("profiles.json must contain profiles");
	const smallProfile = profilesRaw.profiles.small;
	if (!isRecord(smallProfile)) fail("profiles.json missing small profile");
	if (!Array.isArray(smallProfile.bundles) || smallProfile.bundles.length === 0) fail("small profile missing bundles");
	for (const bundle of smallProfile.bundles) {
		if (bundle !== "small") fail(`small profile references unsupported bundle "${String(bundle)}"`);
	}
	put("profiles.json", `${JSON.stringify({ default: "small", profiles: { small: cloneJson(smallProfile) } }, null, 2)}\n`);

	addSource("LICENSE");
	for (const rel of DOCS) addSource(rel);
	for (const rel of BIN_CMD) addCmd(rel);
	for (const rel of BIN_TS) addSource(rel);

	// Keep the portable build independent of untracked project files.
	const libs = ["approvals", "brand-kit", "classifier", "compact", "config", "edit-hints", "guard-rules", "leftoff", "lessons", "local", "loop-guard", "memory", "modules", "pacing", "persona-args", "pi-launch", "prune", "repo-map", "shadow-git", "skillbook", "spill", "task-proof", "tasks", "team-model", "team-patch", "team-room", "verify-digest"];
	for (const name of libs) addSource(`lib/${name}.ts`);

	put("START HERE.txt", toCrlf(START_HERE));

}

function checkDestination(dest: string): void {
	let exists = true;
	try {
		lstatSync(dest);
	} catch (err) {
		if ((err as NodeJS.ErrnoException).code === "ENOENT") exists = false;
		else fail(`cannot check destination: ${(err as Error).message}`);
	}
	if (exists) fail(`destination already exists: ${dest}`);
	if (dest === ROOT || dest === ROOT_REAL) fail("destination must not be the repo root");
}

function writePlan(dest: string): void {
	checkDestination(dest);
	const parent = dirname(dest);
	mkdirSync(parent, { recursive: true });
	try {
		mkdirSync(dest);
	} catch (err) {
		if ((err as NodeJS.ErrnoException).code === "EEXIST") fail(`destination already exists: ${dest}`);
		fail(`cannot create destination: ${(err as Error).message}`);
	}
	try {
		for (const rel of [...PLAN.keys()].sort()) {
			const full = resolve(dest, rel);
			if (!full.startsWith(dest + sep)) fail(`unsafe output path: ${rel}`);
			mkdirSync(dirname(full), { recursive: true });
			writeFileSync(full, PLAN.get(rel) as Buffer, { flag: "wx" });
		}
	} catch (err) {
		rmSync(dest, { recursive: true, force: true });
		fail((err as Error).message);
	}
}

function main(): void {
	const args = process.argv.slice(2);
	if (args.length !== 1 || args[0] === "--help" || args[0] === "-h") {
		console.error("usage: node bin/stage-windows.ts <new output LLH folder>");
		process.exitCode = 2;
		return;
	}
	const raw = args[0] as string;
	if (raw.trim() === "" || raw.includes("\0")) fail("unsafe destination path");
	const dest = resolve(raw);
	checkDestination(dest);
	stagePlan();
	writePlan(dest);
	console.log(`stage-windows: staged ${PLAN.size} files in ${dest}`);
}

try {
	main();
} catch (err) {
	console.error(err instanceof Error ? err.message : String(err));
	process.exitCode = 1;
}
