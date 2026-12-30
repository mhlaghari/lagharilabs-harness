// Windows office setup and doctor for the Laghari Labs Harness small profile.
//
//   node bin/office.ts setup  [--model <name>] [--base-url <.../v1>] [--context <tokens>]
//                             [--key-env <ENV_VAR>] [--trust-endpoint]
//   node bin/office.ts doctor [--probe]
//
// Setup installs nothing and never touches the network. It writes models.json
// and harness.json into the Pi agent directory only when they do not exist yet.
// Doctor writes nothing. Only node:* builtins are used.

import { spawnSync } from "node:child_process";
import { accessSync, constants, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

type JsonObject = Record<string, unknown>;

const DEFAULT_MODEL = "qwen3.5:4b";
const DEFAULT_BASE_URL = "http://127.0.0.1:11434/v1";
const DEFAULT_PROVIDER = "ollama";
const REMOTE_PROVIDER = "office";
const DEFAULT_CONTEXT_WINDOW = 16384;
const MIN_CONTEXT_WINDOW = 4096;
const DEFAULT_MAX_TOKENS = 2048;
const DEFAULT_LOCAL_PROVIDERS = ["ollama", "llama.cpp", "lmstudio", "mlx", "vllm"];
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const USAGE = [
	"office: Windows setup and diagnostics for the Laghari Labs Harness small profile",
	"usage:",
	"  office.ts setup [--model <name>] [--base-url <http(s) OpenAI-compatible URL>] [--context <tokens>] [--key-env <ENV_VAR>] [--trust-endpoint]",
	"  office.ts doctor [--probe]",
].join("\n");

export function agentDir(env: NodeJS.ProcessEnv = process.env): string {
	const configured = env.PI_CODING_AGENT_DIR?.trim();
	return configured ? resolve(configured) : join(homedir(), ".pi", "agent");
}

function isRecord(value: unknown): value is JsonObject {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isPositiveInt(value: unknown): value is number {
	return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

export function stripBom(text: string): string {
	return text.startsWith("\uFEFF") ? text.slice(1) : text;
}

/** Loopback hosts: localhost, *.localhost, ::1 and the whole 127.0.0.0/8 range. */
export function isLoopbackHost(hostnameRaw: string): boolean {
	let host = hostnameRaw.trim().toLowerCase();
	if (host.startsWith("[") && host.endsWith("]")) host = host.slice(1, -1);
	if (host === "localhost" || host.endsWith(".localhost") || host === "::1") return true;
	const octets = /^127\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
	return octets !== null && octets.slice(1).every((octet) => Number(octet) <= 255);
}

export function isLoopbackUrl(raw: string): boolean {
	try {
		return isLoopbackHost(new URL(raw).hostname);
	} catch {
		return false;
	}
}

interface ParsedBaseUrl {
	normalized: string;
	loopback: boolean;
}

/** Parse and validate a base URL. Error messages never echo the raw value, so credentials in it stay secret. */
export function parseBaseUrl(raw: string): ParsedBaseUrl {
	const trimmed = raw.trim();
	if (!trimmed || /\s/.test(trimmed)) throw new Error("--base-url must be an http(s) URL without whitespace");
	let url: URL;
	try {
		url = new URL(trimmed);
	} catch {
		throw new Error("--base-url must be a valid http(s) OpenAI-compatible /v1 URL");
	}
	if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error("--base-url must use http or https");
	if (url.username || url.password) throw new Error("--base-url must not contain credentials");
	if (url.search || url.hash) throw new Error("--base-url must not contain a query string or fragment");
	if (!url.hostname) throw new Error("--base-url must include a host");
	const path = url.pathname.replace(/\/+$/, "");
	return { normalized: `${url.origin}${path}`, loopback: isLoopbackHost(url.hostname) };
}

interface ParsedArgs {
	values: Map<string, string>;
	flags: Set<string>;
}

function parseArgs(args: string[], valueFlags: readonly string[], boolFlags: readonly string[]): ParsedArgs {
	const values = new Map<string, string>();
	const flags = new Set<string>();
	for (let i = 0; i < args.length; i++) {
		const arg = args[i] as string;
		if (arg === "--help" || arg === "-h") {
			flags.add("--help");
			continue;
		}
		const eq = arg.indexOf("=");
		const flag = eq >= 0 ? arg.slice(0, eq) : arg;
		const inline = eq >= 0 ? arg.slice(eq + 1) : undefined;
		if (valueFlags.includes(flag)) {
			const value = inline ?? args[++i];
			if (value === undefined) throw new Error(`${flag} needs a value`);
			values.set(flag, value);
		} else if (boolFlags.includes(flag)) {
			if (inline === undefined || inline === "true") flags.add(flag);
			else if (inline !== "false") throw new Error(`${flag} does not take a value`);
		} else if (flag.startsWith("-")) {
			throw new Error(`unknown argument: ${flag}`);
		} else {
			throw new Error("unexpected positional argument");
		}
	}
	return { values, flags };
}

function validateModelName(raw: string): string {
	const model = raw.trim();
	if (!model) throw new Error("--model must not be empty");
	if (model.length > 256 || /\s/.test(model) || /[\u0000-\u001f\u007f]/.test(model)) throw new Error("--model must not contain whitespace or control characters");
	if (model.startsWith("-")) throw new Error("--model must not start with -");
	return model;
}

function parseContext(raw: string): number {
	if (!/^\d+$/.test(raw.trim())) throw new Error(`--context must be a whole number of at least ${MIN_CONTEXT_WINDOW} tokens`);
	const value = Number(raw.trim());
	if (!Number.isSafeInteger(value) || value < MIN_CONTEXT_WINDOW || value > 100_000_000) throw new Error(`--context must be a whole number of at least ${MIN_CONTEXT_WINDOW} tokens`);
	return value;
}

function validateKeyEnv(raw: string): string {
	if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(raw) || raw.length > 128) throw new Error("--key-env must be an environment variable name such as OFFICE_API_KEY");
	return raw;
}

interface BuiltSetup {
	provider: string;
	model: string;
	baseUrl: string;
	loopback: boolean;
	apiKey: string;
	contextWindow: number;
	maxTokens: number;
}

export function buildSetupOptions(values: Map<string, string>, flags: Set<string>): BuiltSetup {
	const model = validateModelName(values.get("--model") ?? DEFAULT_MODEL);
	const contextWindow = values.has("--context") ? parseContext(values.get("--context") as string) : DEFAULT_CONTEXT_WINDOW;
	const baseRaw = values.get("--base-url");
	const parsed = parseBaseUrl(baseRaw ?? DEFAULT_BASE_URL);
	if (!parsed.loopback && baseRaw !== undefined && !flags.has("--trust-endpoint")) {
		throw new Error("--base-url is not loopback; pass --trust-endpoint to trust it as a local provider");
	}
	const keyEnv = values.get("--key-env");
	// The apiKey is an env reference such as "$OFFICE_API_KEY"; the secret itself is never read or printed here.
	const apiKey = keyEnv === undefined ? "ollama" : `$${validateKeyEnv(keyEnv)}`;
	return {
		provider: parsed.loopback ? DEFAULT_PROVIDER : REMOTE_PROVIDER,
		model,
		baseUrl: parsed.normalized,
		loopback: parsed.loopback,
		apiKey,
		contextWindow,
		maxTokens: Math.min(DEFAULT_MAX_TOKENS, contextWindow),
	};
}

export function buildModelsConfig(built: BuiltSetup): JsonObject {
	return {
		providers: {
			[built.provider]: {
				baseUrl: built.baseUrl,
				api: "openai-completions",
				apiKey: built.apiKey,
				compat: { supportsDeveloperRole: false },
				models: [
					{
						id: built.model,
						reasoning: false,
						input: ["text"],
						contextWindow: built.contextWindow,
						maxTokens: built.maxTokens,
						cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
					},
				],
			},
		},
	};
}

export function buildHarnessConfig(built: BuiltSetup): JsonObject {
	const entry = { provider: built.provider, model: built.model, thinking: "off" };
	return {
		cloud: false,
		localProviders: [built.provider],
		defaultRole: "worker",
		roles: { worker: [entry], tiny: [{ ...entry }] },
	};
}

export function buildSettingsConfig(built: BuiltSetup): JsonObject {
	return {
		compaction: {
			enabled: true,
			reserveTokens: Math.floor(built.contextWindow / 5),
			keepRecentTokens: Math.floor(built.contextWindow / 8),
		},
		retry: {
			enabled: false,
		},
	};
}

/** Structural validation of a models.json value. Issues never contain file contents or credential values. */
export function validateModelsConfig(data: unknown): string[] {
	if (!isRecord(data)) return ["models.json: top level must be a JSON object"];
	const providers = data.providers;
	if (!isRecord(providers) || Object.keys(providers).length === 0) return ["models.json: providers must be a non-empty object"];
	const issues: string[] = [];
	for (const [name, provider] of Object.entries(providers)) {
		const prefix = `models.json: providers.${name}`;
		if (!isRecord(provider)) {
			issues.push(`${prefix} must be an object`);
			continue;
		}
		if ("baseUrl" in provider) {
			if (typeof provider.baseUrl !== "string") issues.push(`${prefix}.baseUrl must be a string`);
			else {
				try {
					parseBaseUrl(provider.baseUrl);
				} catch (err) {
					issues.push(`${prefix}.baseUrl is invalid: ${(err as Error).message}`);
				}
			}
		}
		if ("api" in provider && (typeof provider.api !== "string" || provider.api === "")) issues.push(`${prefix}.api must be a non-empty string`);
		if ("apiKey" in provider && typeof provider.apiKey !== "string") issues.push(`${prefix}.apiKey must be a string`);
		if ("compat" in provider && !isRecord(provider.compat)) issues.push(`${prefix}.compat must be an object`);
		if (!("models" in provider)) continue;
		if (!Array.isArray(provider.models)) {
			issues.push(`${prefix}.models must be an array`);
			continue;
		}
		provider.models.forEach((entry, index) => {
			const at = `${prefix}.models[${index}]`;
			if (!isRecord(entry)) {
				issues.push(`${at} must be an object`);
				return;
			}
			if (typeof entry.id !== "string" || entry.id === "") issues.push(`${at}.id must be a non-empty string`);
			if ("contextWindow" in entry && !isPositiveInt(entry.contextWindow)) issues.push(`${at}.contextWindow must be a positive whole number`);
			if ("maxTokens" in entry && !isPositiveInt(entry.maxTokens)) issues.push(`${at}.maxTokens must be a positive whole number`);
			if ("reasoning" in entry && typeof entry.reasoning !== "boolean") issues.push(`${at}.reasoning must be a boolean`);
			if ("input" in entry && !(Array.isArray(entry.input) && entry.input.every((v) => v === "text" || v === "image"))) issues.push(`${at}.input must list "text" and/or "image"`);
			if ("compat" in entry && !isRecord(entry.compat)) issues.push(`${at}.compat must be an object`);
			if ("cost" in entry) {
				if (!isRecord(entry.cost)) issues.push(`${at}.cost must be an object`);
				else {
					for (const key of ["input", "output", "cacheRead", "cacheWrite"]) {
						const v = entry.cost[key];
						if (v !== undefined && (typeof v !== "number" || !Number.isFinite(v) || v < 0)) issues.push(`${at}.cost.${key} must be a non-negative number`);
					}
				}
			}
		});
	}
	return issues;
}

/** Structural validation of a harness.json value. */
export function validateHarnessConfig(data: unknown): string[] {
	if (!isRecord(data)) return ["harness.json: top level must be a JSON object"];
	const issues: string[] = [];
	if ("cloud" in data && typeof data.cloud !== "boolean") issues.push("harness.json: cloud must be a boolean");
	if ("localProviders" in data && !(Array.isArray(data.localProviders) && data.localProviders.every((v) => typeof v === "string"))) issues.push("harness.json: localProviders must be a list of provider names");
	if ("defaultRole" in data && typeof data.defaultRole !== "string") issues.push("harness.json: defaultRole must be a string");
	if (!("roles" in data)) return issues;
	if (!isRecord(data.roles)) return [...issues, "harness.json: roles must be an object"];
	for (const [role, entries] of Object.entries(data.roles)) {
		if (!Array.isArray(entries)) {
			issues.push(`harness.json: roles.${role} must be a list`);
			continue;
		}
		entries.forEach((entry, index) => {
			if (!isRecord(entry) || typeof entry.provider !== "string" || entry.provider === "" || typeof entry.model !== "string" || entry.model === "") {
				issues.push(`harness.json: roles.${role}[${index}] must name a provider and a model`);
			} else if ("thinking" in entry && typeof entry.thinking !== "string") {
				issues.push(`harness.json: roles.${role}[${index}].thinking must be a string`);
			}
		});
	}
	return issues;
}

interface TinyInfo {
	errors: string[];
	warnings: string[];
	provider?: string;
	model?: string;
	baseUrl?: string;
	loopback?: boolean;
}

function roleEntry(harness: unknown, role: string): JsonObject | undefined {
	if (!isRecord(harness) || !isRecord(harness.roles)) return undefined;
	const entries = harness.roles[role];
	if (!Array.isArray(entries) || entries.length === 0) return undefined;
	const first = entries[0];
	return isRecord(first) && typeof first.provider === "string" && first.provider !== "" && typeof first.model === "string" && first.model !== "" ? first : undefined;
}

/** Cross-checks roles.tiny against models.json and flags trust problems. */
export function checkTiny(models: unknown, harness: unknown): TinyInfo {
	const info: TinyInfo = { errors: [], warnings: [] };
	const tiny = roleEntry(harness, "tiny");
	if (!tiny) {
		info.errors.push("harness.json: roles.tiny must name a provider and a model");
		return info;
	}
	info.provider = tiny.provider as string;
	info.model = tiny.model as string;
	if ("thinking" in tiny && tiny.thinking !== "off") info.warnings.push(`harness.json: roles.tiny thinking is "${String(tiny.thinking)}", expected "off"`);
	if (!roleEntry(harness, "worker")) info.warnings.push("harness.json: roles.worker is missing");
	const providers = isRecord(models) && isRecord(models.providers) ? models.providers : undefined;
	const provider = providers?.[info.provider];
	if (!isRecord(provider)) {
		info.errors.push(`harness.json: roles.tiny provider "${info.provider}" is not in models.json providers`);
		return info;
	}
	if (typeof provider.baseUrl === "string") {
		try {
			const parsed = parseBaseUrl(provider.baseUrl);
			info.baseUrl = parsed.normalized;
			info.loopback = parsed.loopback;
		} catch {
			info.loopback = undefined;
		}
	}
	const listed = Array.isArray(provider.models) && provider.models.some((m) => isRecord(m) && m.id === info.model);
	if (!listed) {
		info.errors.push(`harness.json: roles.tiny model "${info.model}" is not listed in models.json providers.${info.provider}.models`);
		return info;
	}
	const effectiveLocal = isRecord(harness) && Array.isArray(harness.localProviders) && harness.localProviders.every((v) => typeof v === "string")
		? (harness.localProviders as string[])
		: DEFAULT_LOCAL_PROVIDERS;
	if (!effectiveLocal.includes(info.provider)) {
		if (info.loopback) info.warnings.push(`harness.json: localProviders does not include "${info.provider}" (its loopback baseUrl still counts as local)`);
		else info.errors.push(`harness.json: localProviders does not include "${info.provider}", so the cloud gate will treat it as cloud`);
	}
	if (isRecord(harness) && harness.cloud === true) info.warnings.push("harness.json: cloud is true; office setup defaults to cloud: false");
	return info;
}

interface LoadedConfig {
	path: string;
	exists: boolean;
	data?: unknown;
	issues: string[];
	bom: boolean;
}

function loadConfig(path: string, label: string): LoadedConfig {
	if (!existsSync(path)) return { path, exists: false, issues: [`${label} is missing: ${path}`], bom: false };
	let text: string;
	try {
		text = readFileSync(path, "utf-8");
	} catch {
		return { path, exists: true, issues: [`${label} could not be read: ${path}`], bom: false };
	}
	const bom = text.startsWith("\uFEFF");
	try {
		return { path, exists: true, data: JSON.parse(stripBom(text)) as unknown, issues: [], bom };
	} catch {
		return { path, exists: true, issues: [`${label} is not valid JSON: ${path}`], bom };
	}
}

function writeIfAbsent(path: string, data: JsonObject): boolean {
	try {
		writeFileSync(path, `${JSON.stringify(data, null, 2)}\n`, { encoding: "utf-8", flag: "wx" });
		return true;
	} catch (err) {
		if ((err as NodeJS.ErrnoException).code === "EEXIST") return false;
		throw err;
	}
}

function printSetupInstructions(built: BuiltSetup, env: NodeJS.ProcessEnv): void {
	const steps: string[] = [];
	if (!env.LLH_PI_ENTRY?.trim()) steps.push("Install Pi:              npm install -g @earendil-works/pi-coding-agent@1.10.0");
	steps.push("Install Git for Windows (provides Git Bash), then open a new terminal.");
	if (built.loopback) steps.push(`Pull the local model:    ollama pull ${built.model}`);
	steps.push("Check the setup:         bin/doctor.cmd");
	steps.push("Start the small profile: bin/llh.cmd small");
	console.log("office setup: next steps (nothing was installed for you):");
	steps.forEach((step, index) => console.log(`  ${index + 1}. ${step}`));
}

export function runSetup(args: string[], env: NodeJS.ProcessEnv = process.env): number {
	let parsed: ParsedArgs;
	try {
		parsed = parseArgs(args, ["--model", "--base-url", "--context", "--key-env"], ["--trust-endpoint"]);
	} catch (err) {
		console.error(`office setup: ${(err as Error).message}`);
		return 2;
	}
	if (parsed.flags.has("--help")) {
		console.log(USAGE);
		return 0;
	}
	let built: BuiltSetup;
	try {
		built = buildSetupOptions(parsed.values, parsed.flags);
	} catch (err) {
		console.error(`office setup: ${(err as Error).message}`);
		return 2;
	}
	const modelsConfig = buildModelsConfig(built);
	const harnessConfig = buildHarnessConfig(built);
	const settingsConfig = buildSettingsConfig(built);
	// Validate the generated configs before writing anything.
	const generatedIssues = [...validateModelsConfig(modelsConfig), ...validateHarnessConfig(harnessConfig), ...checkTiny(modelsConfig, harnessConfig).errors];
	if (generatedIssues.length > 0) {
		for (const issue of generatedIssues) console.error(`office setup: ${issue}`);
		return 1;
	}

	const dir = agentDir(env);
	const modelsPath = join(dir, "models.json");
	const harnessPath = join(dir, "harness.json");
	const settingsPath = join(dir, "settings.json");
	const modelsExisting = loadConfig(modelsPath, "models.json");
	const harnessExisting = loadConfig(harnessPath, "harness.json");
	const existingIssues: string[] = [];
	if (modelsExisting.exists) existingIssues.push(...(modelsExisting.issues.length > 0 ? modelsExisting.issues : validateModelsConfig(modelsExisting.data)));
	if (harnessExisting.exists) existingIssues.push(...(harnessExisting.issues.length > 0 ? harnessExisting.issues : validateHarnessConfig(harnessExisting.data)));
	if (existingIssues.length > 0) {
		for (const issue of existingIssues) console.error(`office setup: ${issue}`);
		console.error(`office setup: fix the existing file(s) above manually; nothing was overwritten or written in ${dir}.`);
		return 1;
	}

	// Validate the resulting models.json + harness.json pair before writing anything.
	const resultingModels = modelsExisting.exists ? modelsExisting.data : modelsConfig;
	const resultingHarness = harnessExisting.exists ? harnessExisting.data : harnessConfig;
	const resultingTiny = checkTiny(resultingModels, resultingHarness);
	const pairIssues: string[] = [...resultingTiny.errors];
	if (modelsExisting.exists && !harnessExisting.exists && resultingTiny.loopback !== true) {
		const exactConsent = parsed.flags.has("--trust-endpoint") && parsed.values.has("--base-url") && resultingTiny.baseUrl !== undefined && resultingTiny.baseUrl === built.baseUrl;
		if (!exactConsent) {
			pairIssues.push(`existing models.json provider "${built.provider}" does not use a loopback baseUrl; refusing to create harness.json trusting it as local without exact --base-url and --trust-endpoint consent`);
		}
	}
	if (pairIssues.length > 0) {
		for (const issue of pairIssues) console.error(`office setup: ${issue}`);
		console.error(`office setup: resolve the mismatch or endpoint trust in ${dir} manually (or pass matching options); nothing was written.`);
		return 1;
	}

	const isNewInstall = !modelsExisting.exists && !harnessExisting.exists;
	try {
		mkdirSync(dir, { recursive: true });
	} catch (err) {
		console.error(`office setup: could not create agent directory ${dir}: ${(err as Error).message}`);
		return 1;
	}
	let wroteModels = false;
	let wroteHarness = false;
	let wroteSettings = false;
	try {
		wroteModels = writeIfAbsent(modelsPath, modelsConfig);
		wroteHarness = writeIfAbsent(harnessPath, harnessConfig);
		if (isNewInstall) wroteSettings = writeIfAbsent(settingsPath, settingsConfig);
	} catch (err) {
		console.error(`office setup: could not write config in ${dir}: ${(err as Error).message}`);
		return 1;
	}
	console.log(wroteModels ? `office setup: wrote ${modelsPath}` : `office setup: ${modelsPath} already exists — left unchanged`);
	console.log(wroteHarness ? `office setup: wrote ${harnessPath}` : `office setup: ${harnessPath} already exists — left unchanged`);
	if (isNewInstall) {
		console.log(wroteSettings ? `office setup: wrote ${settingsPath}` : `office setup: ${settingsPath} already exists — left unchanged`);
	}
	if (!built.loopback) {
		console.log(`office setup: note: ${built.baseUrl} is not loopback. With --trust-endpoint it will be trusted as local: provider "${REMOTE_PROVIDER}" is listed in harness.json localProviders.`);
	}
	if (!wroteModels) {
		console.log(`office setup: merge guidance for models.json: add provider "${built.provider}" with baseUrl "${built.baseUrl}", api "openai-completions" and model "${built.model}" yourself if you want the office settings. Your existing apiKey values were not shown or changed.`);
	}
	if (!wroteHarness) {
		console.log(`office setup: merge guidance for harness.json: set "cloud": false, include "${built.provider}" in localProviders, and point roles worker and tiny at provider "${built.provider}" model "${built.model}" with thinking "off" if you want the office settings.`);
	}
	for (const warning of resultingTiny.warnings) console.log(`office setup: warning: ${warning}`);
	printSetupInstructions(built, env);
	return 0;
}

function isFile(path: string): boolean {
	try {
		return statSync(path).isFile();
	} catch {
		return false;
	}
}

function isExecutableFile(path: string): boolean {
	if (!isFile(path)) return false;
	if (process.platform === "win32") return true;
	try {
		accessSync(path, constants.X_OK);
		return true;
	} catch {
		return false;
	}
}

function executableNames(name: string): string[] {
	if (process.platform === "win32" && !/\.(exe|cmd|bat)$/i.test(name)) return [`${name}.exe`, name, `${name}.cmd`];
	return [name];
}

function findInDirs(dirs: readonly string[], name: string, requireExec: boolean): string | undefined {
	for (const dir of dirs) {
		for (const candidate of executableNames(name)) {
			const path = join(dir, candidate);
			if (requireExec ? isExecutableFile(path) : isFile(path)) return path;
		}
	}
	return undefined;
}

function pathDirs(env: NodeJS.ProcessEnv): string[] {
	return (env.PATH ?? "").split(delimiter).filter((dir) => dir !== "");
}

function defaultGitBinDirs(env: NodeJS.ProcessEnv): string[] {
	if (process.platform !== "win32") return [];
	const dirs: string[] = [];
	const programFiles = env.ProgramFiles ?? env.PROGRAMFILES;
	const localAppData = env.LOCALAPPDATA ?? env.LocalAppData;
	if (programFiles) dirs.push(join(programFiles, "Git", "bin"));
	if (localAppData) dirs.push(join(localAppData, "Programs", "Git", "bin"));
	return dirs;
}

function findGit(env: NodeJS.ProcessEnv): { path?: string; folderError?: string } {
	const bin = env.LLH_GIT_BIN?.trim();
	if (bin) {
		const folder = resolve(bin);
		const inFolder = findInDirs([folder], "git", false);
		if (inFolder) return { path: inFolder };
	}
	return { path: findInDirs([...pathDirs(env), ...defaultGitBinDirs(env)], "git", true) };
}

function findGitBash(env: NodeJS.ProcessEnv): { path?: string; folderError?: string } {
	const bin = env.LLH_GIT_BIN?.trim();
	if (bin) {
		const folder = resolve(bin);
		const path = findInDirs([folder], "bash", false);
		return path ? { path } : { folderError: `Git Bash not found in LLH_GIT_BIN folder ${folder} (expected bash.exe or bash)` };
	}
	if (process.platform === "win32") return { path: findInDirs(defaultGitBinDirs(env), "bash", false) };
	return { path: findInDirs(pathDirs(env), "bash", true) };
}

interface LlhRun {
	status: number | null;
	stdout: string;
	stderr: string;
	failed: boolean;
}

function shippedHasProfile(name: string): boolean {
	try {
		const parsed = JSON.parse(stripBom(readFileSync(join(ROOT, "profiles.json"), "utf-8"))) as unknown;
		return isRecord(parsed) && isRecord(parsed.profiles) && name in parsed.profiles;
	} catch {
		return false;
	}
}

function runLlh(args: string[], env: NodeJS.ProcessEnv): LlhRun {
	const result = spawnSync(process.execPath, ["--disable-warning=ExperimentalWarning", join(ROOT, "bin", "llh.ts"), ...args], {
		encoding: "utf-8",
		shell: false,
		timeout: args.includes("--list-models") ? 30_000 : 10_000,
		maxBuffer: 16 * 1024 * 1024,
		env: { ...env, PI_OFFLINE: "1" },
	});
	return { status: result.status, stdout: result.stdout ?? "", stderr: result.stderr ?? "", failed: result.error !== undefined || result.status !== 0 };
}

function shortDetail(text: string): string {
	const line = text.trim().split("\n").filter((l) => l.trim() !== "").pop() ?? "";
	return line.length > 200 ? `${line.slice(0, 200)}…` : line;
}

type CheckLevel = "ok" | "warn" | "error";
interface Check {
	level: CheckLevel;
	message: string;
}

export async function runDoctor(args: string[], env: NodeJS.ProcessEnv = process.env): Promise<number> {
	let parsed: ParsedArgs;
	try {
		parsed = parseArgs(args, [], ["--probe"]);
	} catch (err) {
		console.error(`office doctor: ${(err as Error).message}`);
		return 2;
	}
	if (parsed.flags.has("--help")) {
		console.log(USAGE);
		return 0;
	}
	const checks: Check[] = [];
	const push = (level: CheckLevel, message: string) => checks.push({ level, message });
	const dir = agentDir(env);
	push("ok", `agent directory: ${dir}`);

	// Node.js runtime.
	const major = Number.parseInt((process.versions.node.split(".")[0] ?? "0"), 10);
	if (major >= 24) push("ok", `Node.js v${process.versions.node} (>= 24)`);
	else push("error", `Node.js v${process.versions.node} is too old; office setup needs Node.js 24 or newer`);

	// Git.
	const git = findGit(env);
	if (git.folderError) push("error", `Git: ${git.folderError}`);
	else if (!git.path) push("error", "Git not found on PATH; install Git for Windows");
	else {
		const version = spawnSync(git.path, ["--version"], { encoding: "utf-8", shell: false, timeout: 5_000, env });
		const firstLine = (version.stdout ?? "").trim().split("\n")[0] ?? "";
		if (version.status === 0 && firstLine) push("ok", `Git: ${firstLine} (${git.path})`);
		else push("error", `Git at ${git.path} did not run --version cleanly`);
	}

	// Git Bash (bash.exe on Windows; plain bash elsewhere). Explicit LLH_GIT_BIN must be right.
	const bash = findGitBash(env);
	if (bash.folderError) push("error", `Git Bash: ${bash.folderError}`);
	else if (bash.path) push("ok", `Git Bash/bash found: ${bash.path}`);
	else if (process.platform === "win32") push("error", "Git Bash not found in ProgramFiles\\Git\\bin or LOCALAPPDATA\\Programs\\Git\\bin; set LLH_GIT_BIN to your Git bin folder or install Git for Windows");
	else push("warn", "bash not found on PATH (Git Bash only applies on Windows)");

	// Config files in the agent directory.
	const modelsLoaded = loadConfig(join(dir, "models.json"), "models.json");
	const harnessLoaded = loadConfig(join(dir, "harness.json"), "harness.json");
	let tiny: TinyInfo = { errors: [], warnings: [] };
	for (const [label, loaded, validate] of [
		["models.json", modelsLoaded, validateModelsConfig],
		["harness.json", harnessLoaded, validateHarnessConfig],
	] as const) {
		if (!loaded.exists) {
			push("error", `${loaded.issues[0] as string}; run bin/setup.cmd first`);
		} else if (loaded.issues.length > 0) {
			for (const issue of loaded.issues) push("error", issue);
		} else {
			const issues = validate(loaded.data);
			if (issues.length > 0) for (const issue of issues) push("error", issue);
			else push("ok", `${label} is valid JSON at ${loaded.path}${loaded.bom ? " (leading BOM tolerated)" : ""}`);
		}
	}
	if (modelsLoaded.data !== undefined && harnessLoaded.data !== undefined) {
		tiny = checkTiny(modelsLoaded.data, harnessLoaded.data);
		for (const message of tiny.errors) push("error", message);
		for (const message of tiny.warnings) push("warn", message);
		if (tiny.errors.length === 0 && tiny.provider && tiny.model) push("ok", `roles.tiny matches models.json (${tiny.provider}/${tiny.model})`);
	}

	// Pi, through the llh launcher: --profiles first (read-only), then small --list-models in an isolated temp dir.
	const profiles = runLlh(["--profiles"], env);
	if (profiles.failed) {
		push("error", `Pi launcher check failed: bin/llh.ts --profiles exited ${profiles.status ?? "without a status"}${shortDetail(profiles.stderr) ? ` (${shortDetail(profiles.stderr)})` : ""}`);
	} else {
		push("ok", "Pi launcher: bin/llh.ts --profiles ok");
		const listsSmall = profiles.stdout.split("\n").some((line) => line.replace(/^\*/, "").trim().split(/\s+/)[0] === "small");
		if (listsSmall) {
			const tempAgentDir = mkdtempSync(join(tmpdir(), "llh-doctor-pi-"));
			let listModels: LlhRun;
			try {
				// Never copy credentials or user config into the throwaway dir; only carry llh-profiles.json if small is not in shipped profiles.json.
				const userProfiles = join(dir, "llh-profiles.json");
				if (!shippedHasProfile("small") && isFile(userProfiles)) copyFileSync(userProfiles, join(tempAgentDir, "llh-profiles.json"));
				listModels = runLlh(["small", "-nc", "-ns", "--list-models"], { ...env, PI_CODING_AGENT_DIR: tempAgentDir });
			} finally {
				rmSync(tempAgentDir, { recursive: true, force: true });
			}
			if (listModels.failed) {
				const installHint = env.LLH_PI_ENTRY?.trim() ? "" : "; install Pi with: npm install -g @earendil-works/pi-coding-agent@1.10.0";
				push("error", `Pi check failed: bin/llh.ts small -nc -ns --list-models exited ${listModels.status ?? "without a status"}${shortDetail(listModels.stderr) ? ` (${shortDetail(listModels.stderr)})` : ""}${installHint}`);
			} else {
				push("ok", "Pi check: bin/llh.ts small -nc -ns --list-models ok");
			}
		} else {
			push("warn", "Pi small profile is not listed by bin/llh.ts --profiles yet (bin/llh.cmd small)");
		}
	}

	// Optional loopback-only probe of the tiny provider endpoint. No credentials are ever sent.
	if (parsed.flags.has("--probe")) {
		if (!tiny.baseUrl || tiny.loopback === undefined || !tiny.model) {
			push("error", "probe skipped: no valid baseUrl and model for roles.tiny in models.json");
		} else if (!tiny.loopback) {
			push("error", `probe refused: providers.${tiny.provider as string}.baseUrl is not loopback (--probe only probes loopback endpoints)`);
		} else {
			const target = `${tiny.baseUrl}/models`;
			try {
				const response = await fetch(target, { method: "GET", redirect: "manual", signal: AbortSignal.timeout(2_500) });
				if (response.status >= 300 && response.status < 400) {
					try {
						await response.body?.cancel();
					} catch {
						// Ignore cancel failures on redirects.
					}
					push("error", `probe failed: GET ${target} -> HTTP ${response.status} redirect (redirects are not followed)`);
				} else if (response.status < 200 || response.status >= 300) {
					try {
						await response.body?.cancel();
					} catch {
						// Ignore cancel failures on error responses.
					}
					push("error", `probe failed: GET ${target} -> HTTP ${response.status}`);
				} else {
					const raw = await response.text();
					let body: unknown;
					try {
						body = JSON.parse(stripBom(raw)) as unknown;
					} catch {
						body = undefined;
					}
					if (!isRecord(body) || !Array.isArray(body.data)) {
						push("error", `probe failed: GET ${target} -> HTTP ${response.status}, response JSON missing data array`);
					} else if (body.data.some((entry) => isRecord(entry) && entry.id === tiny.model)) {
						push("ok", `probe ok: GET ${target} -> HTTP ${response.status}, model "${tiny.model}" listed (no credentials sent)`);
					} else {
						push("error", `probe failed: GET ${target} -> HTTP ${response.status}, model "${tiny.model}" not listed in data`);
					}
				}
			} catch (err) {
				const name = (err as Error).name;
				push("error", `probe failed: GET ${target} ${name === "TimeoutError" || name === "AbortError" ? "timed out" : "could not connect"}`);
			}
		}
	}

	for (const check of checks) console.log(`[${check.level}] ${check.message}`);
	const errors = checks.filter((c) => c.level === "error").length;
	const warnings = checks.filter((c) => c.level === "warn").length;
	console.log(errors > 0 ? `office doctor: FAIL (${errors} error${errors === 1 ? "" : "s"}, ${warnings} warning${warnings === 1 ? "" : "s"})` : `office doctor: PASS (${warnings} warning${warnings === 1 ? "" : "s"})`);
	return errors > 0 ? 1 : 0;
}

const metaMain = (import.meta as { main?: unknown }).main;
let isMain = typeof metaMain === "boolean" ? metaMain : false;
if (typeof metaMain !== "boolean") {
	const entry = process.argv[1];
	if (entry) {
		try {
			const selfPath = fileURLToPath(import.meta.url);
			const resolvedEntry = realpathSync(resolve(entry));
			const resolvedSelf = realpathSync(selfPath);
			isMain = process.platform === "win32" ? resolvedEntry.toLowerCase() === resolvedSelf.toLowerCase() : resolvedEntry === resolvedSelf;
		} catch {
			try {
				isMain = resolve(entry) === fileURLToPath(import.meta.url);
			} catch {
				isMain = false;
			}
		}
	}
}
if (isMain) {
	const [command, ...rest] = process.argv.slice(2);
	if (command === "setup") process.exitCode = runSetup(rest);
	else if (command === "doctor") process.exitCode = await runDoctor(rest);
	else if (command === "--help" || command === "-h") console.log(USAGE);
	else if (command === undefined) {
		console.error(USAGE);
		process.exitCode = 2;
	} else {
		console.error(`office: unknown command "${command}"`);
		console.error(USAGE);
		process.exitCode = 2;
	}
}
