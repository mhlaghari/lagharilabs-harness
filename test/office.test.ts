import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { isLoopbackUrl } from "../bin/office.ts";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const office = join(root, "bin", "office.ts");

// A throwaway agent dir under a path with spaces, like a real Windows profile folder.
function tempAgent(t: { after(fn: () => void): void }): string {
	const dir = mkdtempSync(join(tmpdir(), "llh office test-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	return join(dir, "agent dir");
}

function runOffice(args: string[], agent: string, extraEnv: Record<string, string> = {}): { status: number | null; out: string } {
	const result = spawnSync(process.execPath, ["--disable-warning=ExperimentalWarning", office, ...args], {
		encoding: "utf8",
		shell: false,
		env: { ...process.env, PI_CODING_AGENT_DIR: agent, ...extraEnv },
	});
	return { status: result.status, out: `${result.stdout ?? ""}\n${result.stderr ?? ""}` };
}

function runOfficeAsync(args: string[], agent: string, extraEnv: Record<string, string> = {}): Promise<{ status: number | null; out: string }> {
	return new Promise((resolveDone, rejectDone) => {
		const child = spawn(process.execPath, ["--disable-warning=ExperimentalWarning", office, ...args], {
			shell: false,
			env: { ...process.env, PI_CODING_AGENT_DIR: agent, ...extraEnv },
		});
		let out = "";
		child.stdout.setEncoding("utf8");
		child.stderr.setEncoding("utf8");
		child.stdout.on("data", (chunk: string) => {
			out += chunk;
		});
		child.stderr.on("data", (chunk: string) => {
			out += chunk;
		});
		child.on("error", rejectDone);
		child.on("close", (code) => resolveDone({ status: code, out }));
	});
}

function readJson(path: string): Record<string, any> {
	const raw = readFileSync(path, "utf-8");
	return JSON.parse(raw.startsWith("\uFEFF") ? raw.slice(1) : raw) as Record<string, any>;
}

test("loopback detection covers localhost, 127/8 and ::1 but not remote hosts", () => {
	assert.equal(isLoopbackUrl("http://127.0.0.1:11434/v1"), true);
	assert.equal(isLoopbackUrl("http://127.0.0.2:11434/v1"), true);
	assert.equal(isLoopbackUrl("http://localhost:11434/v1"), true);
	assert.equal(isLoopbackUrl("http://[::1]:11434/v1"), true);
	assert.equal(isLoopbackUrl("https://office.example.com/v1"), false);
	assert.equal(isLoopbackUrl("not-a-url"), false);
});

test("setup writes the default Ollama config only when absent and prints install steps", (t) => {
	const agent = tempAgent(t);
	const first = runOffice(["setup"], agent);
	assert.equal(first.status, 0, first.out);
	assert.match(first.out, /npm install -g @earendil-works\/pi-coding-agent@1\.10\.0/);
	assert.match(first.out, /Git for Windows/);
	assert.match(first.out, /ollama pull qwen3\.5:4b/);
	assert.match(first.out, /llh\.cmd small/);

	const modelsPath = join(agent, "models.json");
	const harnessPath = join(agent, "harness.json");
	const settingsPath = join(agent, "settings.json");
	const modelsText = readFileSync(modelsPath, "utf-8");
	const harnessText = readFileSync(harnessPath, "utf-8");
	const settingsText = readFileSync(settingsPath, "utf-8");
	const models = readJson(modelsPath);
	assert.deepEqual(Object.keys(models.providers), ["ollama"]);
	const ollama = models.providers.ollama;
	assert.equal(ollama.baseUrl, "http://127.0.0.1:11434/v1");
	assert.equal(ollama.api, "openai-completions");
	assert.equal(ollama.apiKey, "ollama");
	assert.equal(ollama.compat.supportsDeveloperRole, false);
	assert.equal(ollama.models.length, 1);
	const model = ollama.models[0];
	assert.equal(model.id, "qwen3.5:4b");
	assert.equal(model.contextWindow, 16384);
	assert.equal(model.maxTokens, 2048);
	assert.equal(model.reasoning, false);
	assert.deepEqual(model.input, ["text"]);
	assert.deepEqual(model.cost, { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 });

	const harness = readJson(harnessPath);
	assert.equal(harness.cloud, false);
	assert.deepEqual(harness.localProviders, ["ollama"]);
	assert.deepEqual(harness.roles.worker, [{ provider: "ollama", model: "qwen3.5:4b", thinking: "off" }]);
	assert.deepEqual(harness.roles.tiny, [{ provider: "ollama", model: "qwen3.5:4b", thinking: "off" }]);

	const settings = readJson(settingsPath);
	assert.deepEqual(settings, {
		compaction: { enabled: true, reserveTokens: 3276, keepRecentTokens: 2048 },
		retry: { enabled: false },
	});

	// A second run, even with different flags, overwrites nothing.
	const second = runOffice(["setup", "--model", "something-else"], agent);
	assert.equal(second.status, 0, second.out);
	assert.match(second.out, /already exists/);
	assert.match(second.out, /merge guidance/);
	assert.equal(readFileSync(modelsPath, "utf-8"), modelsText);
	assert.equal(readFileSync(harnessPath, "utf-8"), harnessText);
	assert.equal(readFileSync(settingsPath, "utf-8"), settingsText);
});

test("setup creates settings.json only on new installs without touching existing settings, and adapts instructions", (t) => {
	// Existing settings.json on a new install is preserved untouched.
	const agentWithSettings = tempAgent(t);
	mkdirSync(agentWithSettings, { recursive: true });
	const customSettings = "{\"theme\":\"custom\"}\n";
	writeFileSync(join(agentWithSettings, "settings.json"), customSettings);
	const runExistingSettings = runOffice(["setup", "--model", "llama3.2:3b", "--context", "4096"], agentWithSettings, {
		LLH_PI_ENTRY: "/bundled/pi/cli.js",
	});
	assert.equal(runExistingSettings.status, 0, runExistingSettings.out);
	assert.equal(readFileSync(join(agentWithSettings, "settings.json"), "utf-8"), customSettings);
	assert.match(runExistingSettings.out, /ollama pull llama3\.2:3b/);
	assert.doesNotMatch(runExistingSettings.out, /ollama pull qwen3\.5:4b/);
	assert.doesNotMatch(runExistingSettings.out, /npm install -g @earendil-works\/pi-coding-agent/);

	// Minimum context 4096 writes matching compaction thresholds on a clean new install.
	const cleanMin = tempAgent(t);
	const runMin = runOffice(["setup", "--context", "4096"], cleanMin);
	assert.equal(runMin.status, 0, runMin.out);
	assert.deepEqual(readJson(join(cleanMin, "settings.json")), {
		compaction: { enabled: true, reserveTokens: 819, keepRecentTokens: 512 },
		retry: { enabled: false },
	});
});

test("setup validates combined existing/proposed pair and never trusts an existing remote ollama URL", (t) => {
	// Existing models.json with a remote 'ollama' URL: must refuse to create harness.json trusting it.
	const remoteOllamaAgent = tempAgent(t);
	mkdirSync(remoteOllamaAgent, { recursive: true });
	const remoteOllamaModels = `${JSON.stringify({
		providers: {
			ollama: {
				baseUrl: "https://remote-ollama.example.com/v1",
				api: "openai-completions",
				apiKey: "ollama",
				models: [{ id: "qwen3.5:4b", reasoning: false, input: ["text"], contextWindow: 16384, maxTokens: 2048 }],
			},
		},
	}, null, 2)}\n`;
	writeFileSync(join(remoteOllamaAgent, "models.json"), remoteOllamaModels);
	const blockedRemote = runOffice(["setup"], remoteOllamaAgent);
	assert.notEqual(blockedRemote.status, 0, blockedRemote.out);
	assert.match(blockedRemote.out, /refusing to create harness\.json trusting it as local/);
	assert.equal(existsSync(join(remoteOllamaAgent, "harness.json")), false);
	assert.equal(existsSync(join(remoteOllamaAgent, "settings.json")), false);
	assert.equal(readFileSync(join(remoteOllamaAgent, "models.json"), "utf-8"), remoteOllamaModels);

	// Existing models.json with mismatched model: refuses to write incompatible harness.json.
	const mismatchModelsAgent = tempAgent(t);
	mkdirSync(mismatchModelsAgent, { recursive: true });
	writeFileSync(join(mismatchModelsAgent, "models.json"), JSON.stringify({
		providers: {
			ollama: {
				baseUrl: "http://127.0.0.1:11434/v1",
				api: "openai-completions",
				apiKey: "ollama",
				models: [{ id: "different-model:7b", reasoning: false, input: ["text"], contextWindow: 16384, maxTokens: 2048 }],
			},
		},
	}, null, 2));
	const blockedMismatch = runOffice(["setup"], mismatchModelsAgent);
	assert.notEqual(blockedMismatch.status, 0, blockedMismatch.out);
	assert.match(blockedMismatch.out, /roles\.tiny model "qwen3\.5:4b" is not listed/);
	assert.equal(existsSync(join(mismatchModelsAgent, "harness.json")), false);
	assert.equal(existsSync(join(mismatchModelsAgent, "settings.json")), false);

	// Matching --model against compatible existing loopback models.json creates harness.json only (not settings.json).
	const compatPartial = runOffice(["setup", "--model", "different-model:7b"], mismatchModelsAgent);
	assert.equal(compatPartial.status, 0, compatPartial.out);
	assert.equal(existsSync(join(mismatchModelsAgent, "harness.json")), true);
	assert.equal(existsSync(join(mismatchModelsAgent, "settings.json")), false);

	// Existing harness.json incompatible with proposed models.json: refuses to write models.json.
	const mismatchHarnessAgent = tempAgent(t);
	mkdirSync(mismatchHarnessAgent, { recursive: true });
	writeFileSync(join(mismatchHarnessAgent, "harness.json"), JSON.stringify({
		cloud: false,
		localProviders: ["ollama"],
		defaultRole: "worker",
		roles: { tiny: [{ provider: "ollama", model: "other-tiny:1b", thinking: "off" }] },
	}, null, 2));
	const blockedHarness = runOffice(["setup"], mismatchHarnessAgent);
	assert.notEqual(blockedHarness.status, 0, blockedHarness.out);
	assert.match(blockedHarness.out, /roles\.tiny model "other-tiny:1b" is not listed/);
	assert.equal(existsSync(join(mismatchHarnessAgent, "models.json")), false);
	assert.equal(existsSync(join(mismatchHarnessAgent, "settings.json")), false);
});

test("setup rejects invalid input without writing files or leaking URL credentials", (t) => {
	const cases: Array<[string, string[]]> = [
		["empty model", ["setup", "--model", ""]],
		["spaced model", ["setup", "--model", "two words"]],
		["non-numeric context", ["setup", "--context", "lots"]],
		["zero context", ["setup", "--context", "0"]],
		["too-small context", ["setup", "--context", "4095"]],
		["negative context", ["setup", "--context", "-5"]],
		["fractional context", ["setup", "--context", "16384.5"]],
		["missing value", ["setup", "--model"]],
		["unknown flag", ["setup", "--frobnicate"]],
		["non-http base-url", ["setup", "--base-url", "ftp://127.0.0.1:11434/v1"]],
		["query base-url", ["setup", "--base-url", "http://127.0.0.1:11434/v1?key=abc"]],
		["fragment base-url", ["setup", "--base-url", "http://127.0.0.1:11434/v1#frag"]],
		["bad key-env", ["setup", "--key-env", "1NOT_A_NAME"]],
	];
	for (const [label, args] of cases) {
		const agent = tempAgent(t);
		const run = runOffice(args, agent);
		assert.notEqual(run.status, 0, `${label} should fail: ${run.out}`);
		assert.equal(existsSync(join(agent, "models.json")), false, `${label} wrote models.json`);
		assert.equal(existsSync(join(agent, "harness.json")), false, `${label} wrote harness.json`);
	}
	const agent = tempAgent(t);
	const credentialed = runOffice(["setup", "--base-url", "http://user:s3cr3t-value@127.0.0.1:11434/v1"], agent);
	assert.notEqual(credentialed.status, 0, credentialed.out);
	assert.doesNotMatch(credentialed.out, /s3cr3t-value/);
	assert.equal(existsSync(join(agent, "models.json")), false);
});

test("remote base-url needs --trust-endpoint, then becomes the local office provider", (t) => {
	const refusedAgent = tempAgent(t);
	const refused = runOffice(["setup", "--base-url", "https://office.example.com/v1"], refusedAgent);
	assert.notEqual(refused.status, 0, refused.out);
	assert.match(refused.out, /--trust-endpoint/);
	assert.equal(existsSync(join(refusedAgent, "models.json")), false);

	const agent = tempAgent(t);
	const trusted = runOffice(
		["setup", "--base-url", "https://office.example.com/v1", "--trust-endpoint", "--key-env", "OFFICE_API_KEY", "--model", "office-model:8b", "--context", "32768"],
		agent,
		{ OFFICE_API_KEY: "real-secret-value" },
	);
	assert.equal(trusted.status, 0, trusted.out);
	assert.match(trusted.out, /trusted as local/);
	assert.doesNotMatch(trusted.out, /ollama pull/);
	assert.doesNotMatch(trusted.out, /real-secret-value/);
	const models = readJson(join(agent, "models.json"));
	assert.deepEqual(Object.keys(models.providers), ["office"]);
	assert.equal(models.providers.office.baseUrl, "https://office.example.com/v1");
	assert.equal(models.providers.office.apiKey, "$OFFICE_API_KEY");
	assert.equal(models.providers.office.models[0].id, "office-model:8b");
	assert.equal(models.providers.office.models[0].contextWindow, 32768);
	assert.equal(models.providers.office.models[0].maxTokens, 2048);
	const harness = readJson(join(agent, "harness.json"));
	assert.deepEqual(harness.localProviders, ["office"]);
	assert.deepEqual(harness.roles.tiny, [{ provider: "office", model: "office-model:8b", thinking: "off" }]);
});

test("doctor accepts BOM-prefixed config, reports tiny mismatches and writes nothing", (t) => {
	const agent = tempAgent(t);
	assert.equal(runOffice(["setup"], agent).status, 0);
	const modelsPath = join(agent, "models.json");
	const harnessPath = join(agent, "harness.json");
	writeFileSync(modelsPath, `\uFEFF${readFileSync(modelsPath, "utf-8")}`);
	writeFileSync(harnessPath, `\uFEFF${readFileSync(harnessPath, "utf-8")}`);
	const before = [readFileSync(modelsPath, "utf-8"), readFileSync(harnessPath, "utf-8")];

	const ok = runOffice(["doctor"], agent);
	assert.match(ok.out, /models\.json is valid JSON/);
	assert.match(ok.out, /harness\.json is valid JSON/);
	assert.match(ok.out, /roles\.tiny matches models\.json \(ollama\/qwen3\.5:4b\)/);
	assert.equal(ok.status, 0, ok.out);
	assert.deepEqual([readFileSync(modelsPath, "utf-8"), readFileSync(harnessPath, "utf-8")], before);

	// Break the tiny role: doctor must fail, still without touching the files.
	const harness = readJson(harnessPath);
	harness.roles.tiny = [{ provider: "ollama", model: "not-the-model", thinking: "off" }];
	writeFileSync(harnessPath, `\uFEFF${JSON.stringify(harness, null, 2)}\n`);
	const broken = runOffice(["doctor"], agent);
	assert.notEqual(broken.status, 0, broken.out);
	assert.match(broken.out, /roles\.tiny model "not-the-model" is not listed/);
	assert.equal(readFileSync(harnessPath, "utf-8"), `\uFEFF${JSON.stringify(harness, null, 2)}\n`);
	assert.equal(readFileSync(modelsPath, "utf-8"), before[0]);
});

test("doctor fails on missing or invalid-JSON config", (t) => {
	const agent = tempAgent(t);
	const missing = runOffice(["doctor"], agent);
	assert.notEqual(missing.status, 0, missing.out);
	assert.match(missing.out, /models\.json is missing/);
	assert.match(missing.out, /harness\.json is missing/);
	assert.equal(existsSync(join(agent, "models.json")), false);

	assert.equal(runOffice(["setup"], agent).status, 0);
	writeFileSync(join(agent, "harness.json"), "{not json");
	const invalid = runOffice(["doctor"], agent);
	assert.notEqual(invalid.status, 0, invalid.out);
	assert.match(invalid.out, /harness\.json is not valid JSON/);
});

test("setup validates existing files, refuses to overwrite invalid JSON and hides secrets", (t) => {
	const agent = tempAgent(t);
	mkdirSync(agent, { recursive: true });
	const badContent = "{\"providers\": {\"x\": {\"apiKey\": \"top-secret-token\"";
	writeFileSync(join(agent, "models.json"), badContent);
	const run = runOffice(["setup"], agent);
	assert.notEqual(run.status, 0, run.out);
	assert.match(run.out, /models\.json is not valid JSON/);
	assert.doesNotMatch(run.out, /top-secret-token/);
	assert.equal(readFileSync(join(agent, "models.json"), "utf-8"), badContent);
	assert.equal(existsSync(join(agent, "harness.json")), false);
});

test("doctor checks LLH_GIT_BIN folder for Git Bash without writing files", (t) => {
	const agent = tempAgent(t);
	assert.equal(runOffice(["setup"], agent).status, 0);
	const emptyBin = join(agent, "empty git bin");
	mkdirSync(emptyBin, { recursive: true });
	const missingBash = runOffice(["doctor"], agent, { LLH_GIT_BIN: emptyBin });
	assert.notEqual(missingBash.status, 0, missingBash.out);
	assert.match(missingBash.out, /Git Bash not found in LLH_GIT_BIN/);

	writeFileSync(join(emptyBin, process.platform === "win32" ? "bash.exe" : "bash"), "");
	const withBash = runOffice(["doctor"], agent, { LLH_GIT_BIN: emptyBin });
	assert.equal(withBash.status, 0, withBash.out);
	assert.match(withBash.out, /Git Bash\/bash found:/);
});

test("doctor isolates small --list-models in a throwaway agent dir so user config gets zero writes", (t) => {
	if (process.platform === "win32") return;
	const agent = tempAgent(t);
	assert.equal(runOffice(["setup"], agent).status, 0);
	writeFileSync(join(agent, "llh-profiles.json"), JSON.stringify({
		profiles: { small: { about: "test small", bundles: ["headless"] } },
	}));

	const stubDir = mkdtempSync(join(tmpdir(), "llh-pi-stub-"));
	t.after(() => rmSync(stubDir, { recursive: true, force: true }));
	const recordFile = join(stubDir, "pi-call.json");
	const stubPi = join(stubDir, "pi");
	writeFileSync(stubPi, [
		`#!${process.execPath}`,
		"const fs = require('node:fs');",
		"const path = require('node:path');",
		"const dir = process.env.PI_CODING_AGENT_DIR || '';",
		"if (dir) {",
		"  fs.writeFileSync(path.join(dir, 'auth.json'), '{}');",
		"  fs.writeFileSync(path.join(dir, 'models-store.json'), '{}');",
		"}",
		`fs.writeFileSync(${JSON.stringify(recordFile)}, JSON.stringify({`,
		"  agentDir: dir,",
		"  offline: process.env.PI_OFFLINE,",
		"  args: process.argv.slice(2),",
		"}));",
		"console.log('ollama/qwen3.5:4b');",
	].join("\n"));
	chmodSync(stubPi, 0o755);

	const run = runOffice(["doctor"], agent, {
		PATH: `${stubDir}${delimiter}${process.env.PATH ?? ""}`,
	});
	assert.equal(run.status, 0, run.out);
	assert.match(run.out, /Pi check: bin\/llh\.ts small -nc -ns --list-models ok/);
	const recorded = readJson(recordFile);
	assert.equal(recorded.offline, "1");
	assert.notEqual(recorded.agentDir, agent);
	assert.equal(existsSync(recorded.agentDir), false, "temp PI_CODING_AGENT_DIR must be removed");
	assert.ok((recorded.args as string[]).includes("-nc"));
	assert.ok((recorded.args as string[]).includes("-ns"));
	assert.ok((recorded.args as string[]).includes("--list-models"));
	assert.equal(existsSync(join(agent, "auth.json")), false);
	assert.equal(existsSync(join(agent, "models-store.json")), false);
});

test("doctor --probe talks only to loopback, verifies tiny model in data, sends no credentials, rejects redirects and refuses remote endpoints", async (t) => {
	const seen: Array<{ method?: string; url?: string; auth?: string | string[] | undefined }> = [];
	let mode: "ok" | "missing" | "redirect" = "ok";
	const server = createServer((req, res) => {
		seen.push({ method: req.method, url: req.url, auth: req.headers.authorization });
		if (mode === "redirect") {
			res.writeHead(302, { location: "https://example.com/v1/models" });
			res.end();
			return;
		}
		res.writeHead(200, { "content-type": "application/json" });
		if (mode === "missing") {
			res.end(JSON.stringify({ data: [{ id: "other-model:1b" }] }));
			return;
		}
		res.end(JSON.stringify({ data: [{ id: "qwen3.5:4b" }] }));
	});
	await new Promise<void>((resolveReady) => server.listen(0, "127.0.0.1", resolveReady));
	t.after(() => server.close());
	const address = server.address();
	assert.ok(address !== null && typeof address === "object");

	const agent = tempAgent(t);
	const baseUrl = `http://127.0.0.1:${address.port}/v1`;
	assert.equal(runOffice(["setup", "--base-url", baseUrl], agent).status, 0);
	const probed = await runOfficeAsync(["doctor", "--probe"], agent);
	assert.equal(probed.status, 0, probed.out);
	assert.match(probed.out, /probe ok: GET .*\/v1\/models -> HTTP 200, model "qwen3\.5:4b" listed/);
	assert.deepEqual(seen.map((s) => `${s.method} ${s.url}`), ["GET /v1/models"]);
	assert.equal(seen[0]?.auth, undefined);

	mode = "missing";
	const missingModel = await runOfficeAsync(["doctor", "--probe"], agent);
	assert.notEqual(missingModel.status, 0, missingModel.out);
	assert.match(missingModel.out, /model "qwen3\.5:4b" not listed in data/);

	mode = "redirect";
	const redirected = await runOfficeAsync(["doctor", "--probe"], agent);
	assert.notEqual(redirected.status, 0, redirected.out);
	assert.match(redirected.out, /HTTP 302 redirect \(redirects are not followed\)/);

	const remoteAgent = tempAgent(t);
	assert.equal(runOffice(["setup", "--base-url", "https://office.example.com/v1", "--trust-endpoint"], remoteAgent).status, 0);
	const refused = await runOfficeAsync(["doctor", "--probe"], remoteAgent);
	assert.notEqual(refused.status, 0, refused.out);
	assert.match(refused.out, /probe refused: .* is not loopback/);
	assert.equal(seen.length, 3);
});

test("cmd wrappers are CRLF, detect bundled runtime with absolute path, fallback to PATH, preserve exit codes and pause for Explorer", () => {
	for (const [file, command] of [
		["setup.cmd", "setup"],
		["doctor.cmd", "doctor"],
	] as const) {
		const bytes = readFileSync(join(root, "bin", file));
		const text = bytes.toString("utf-8");
		assert.ok(text.includes("\r\n"), `${file} must use CRLF`);
		assert.ok(!/(?<!\r)\n/.test(text), `${file} must not contain bare LF`);
		assert.ok(text.includes('for %%I in ("%~dp0..\\runtime") do set "LLH_RUNTIME=%%~fI"'), `${file} resolves absolute runtime dir`);
		assert.ok(text.includes('if exist "%LLH_RUNTIME%\\node.exe" goto :bundled'), `${file} detects bundled node.exe`);
		assert.ok(text.includes('set "LLH_NODE=%LLH_RUNTIME%\\node.exe"'), `${file} uses absolute bundled node.exe`);
		assert.ok(text.includes('set "PATH=%LLH_RUNTIME%;%PATH%"'), `${file} prepends runtime to PATH`);
		assert.ok(
			text.includes('if not defined LLH_PI_ENTRY set "LLH_PI_ENTRY=%~dp0..\\runtime\\node_modules\\@earendil-works\\pi-coding-agent\\dist\\bundle\\cli.js"'),
			`${file} sets default LLH_PI_ENTRY when bundled`,
		);
		assert.ok(
			text.includes('if not defined PI_CODING_AGENT_DIR set "PI_CODING_AGENT_DIR=%LOCALAPPDATA%\\LaghariLabs\\LLH\\agent"'),
			`${file} sets default PI_CODING_AGENT_DIR when bundled`,
		);
		assert.ok(text.includes(`"%LLH_NODE%" --disable-warning=ExperimentalWarning "%~dp0office.ts" ${command} %*`), `${file} bundled node line`);
		assert.ok(text.includes(`node --disable-warning=ExperimentalWarning "%~dp0office.ts" ${command} %*`), `${file} fallback node line`);
		assert.match(text, /where node/);
		assert.match(text, /Node\.js 24 or newer/);
		assert.match(text, /pause/);
		assert.match(text, /exit \/b %LLH_EXIT%/);
		assert.doesNotMatch(text, /powershell/i);
	}
});
