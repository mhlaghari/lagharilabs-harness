// Offline wire regression checks for an LLH profile.
import { execFile, spawn } from "node:child_process";
import { copyFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { parseArgs, promisify } from "node:util";
import { comparePrefix, imageBytes, sameToolOrder, startFakeModel, toolNames, toolResultText, type CapturedRequest, type Reply } from "../lib/fake-model.ts";
import { NOTE } from "../lib/prune.ts";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const FIXTURES = join(ROOT, "test", "fixtures", "harness-eval");
const LAUNCHER = join(ROOT, "bin", "llh");
const LOCAL = "evaldgx";
const CLOUD = "evalcloud";
const LOCAL_PATH = "/local/v1/chat/completions";
const CLOUD_PATH = "/cloud/v1/chat/completions";
const TIMEOUT = Number(process.env.LLH_EVAL_TIMEOUT_MS ?? 180_000);
const DONE = "LLH eval reply complete.";
const FINAL: Reply = { text: DONE };
const CASES = ["tool-order", "prefix", "image", "text-only", "privacy"] as const;

type Case = typeof CASES[number];
type Result = { summary: string; details: Record<string, unknown> };
type Scenario = (options: RunOptions) => Promise<Result>;
interface Model {
	id: string;
	name: string;
	input: string[];
	reasoning: boolean;
	contextWindow: number;
	maxTokens: number;
	cost: Record<string, number>;
	inputLimits?: { images?: { resize?: { maxWidth?: number; maxHeight?: number; maxBytes?: number; jpegQuality?: number } } };
	compat?: unknown;
}
interface RunOptions {
	profile: string;
	work: string;
	ownerAgentDir: string;
	api: string;
	compat?: unknown;
	model: Model;
}
type Run = ReturnType<typeof prepareRun>;

function requireCheck(condition: unknown, message: string): asserts condition {
	if (!condition) throw new Error(message);
}

function writeJson(path: string, data: unknown) {
	writeFileSync(path, JSON.stringify(data, null, "\t") + "\n");
}

function prepareRun(options: RunOptions, port: number, privacy = false) {
	const cwd = mkdtempSync(join(options.work, "run-"));
	const agentDir = join(cwd, "agent");
	mkdirSync(agentDir);
	// llh resolves its explicit extensions and skills from these installed trees.
	// The owner's settings package list is unnecessary for those explicit paths.
	for (const name of ["npm", "git"]) {
		const installed = join(options.ownerAgentDir, name);
		if (existsSync(installed)) symlinkSync(installed, join(agentDir, name), "dir");
	}
	const model = options.model;
	const provider = {
		api: options.api,
		apiKey: "harness-eval-key",
		compat: options.compat,
		models: [model],
	};
	const providers: Record<string, unknown> = {
		[LOCAL]: { ...provider, baseUrl: `http://127.0.0.1:${port}/local/v1` },
	};
	if (privacy) {
		// Use a non-local model URL. Only the eval child resolves this hostname
		// to loopback, so a leaked request still reaches the fake server.
		providers[CLOUD] = { ...provider, baseUrl: `http://llh-eval-cloud.invalid:${port}/cloud/v1` };
	}
	writeJson(join(agentDir, "models.json"), { providers });
	writeJson(join(agentDir, "settings.json"), {
		cacheWarming: "off",
		compaction: { enabled: false },
		retry: { enabled: false },
	});

	const graph = join(cwd, "vault-graph.json");
	const fixtureBin = join(cwd, "bin");
	mkdirSync(fixtureBin);
	if (privacy) {
		if (options.profile === "small") writeFileSync(join(cwd, "HANDOFF.md"), "# Handoff\n## Next\nRecall the synthetic eval memory LLH_PROJECT_RECALL_EXAMPLE.\n");
		copyFileSync(join(FIXTURES, "vault-graph.json"), graph);
		const graphify = join(fixtureBin, "graphify");
		copyFileSync(join(FIXTURES, "graphify"), graphify);
		chmodSync(graphify, 0o755);
	}
	const patch = join(cwd, "patch.json");
	writeJson(patch, {
		cloud: false,
		localProviders: [LOCAL],
		roles: { worker: [{ provider: LOCAL, model: model.id, thinking: "off" }] },
		vault: { autoRecall: privacy, graph },
		names: { file: join(cwd, "names.md") },
		title: { headless: false },
		guards: { classifier: { enabled: false } },
	});
	const activeTools = join(cwd, "active-tools.json");
	// Pass a small environment so auth, proxy settings and package credentials
	// cannot redirect synthetic traffic to an owner's endpoint.
	const env = {
		PATH: [fixtureBin, process.env.PATH ?? "/usr/bin:/bin"].join(delimiter),
		PI_CODING_AGENT_DIR: agentDir,
		PI_LENS_HOME: join(cwd, "lens"),
		PI_LENS_DISABLE_TOOL_INSTALL: "1",
		PI_LENS_DISABLE_LSP_INSTALL: "1",
		PI_LENS_DISABLE_TOOL_REFRESH: "1",
		XDG_CONFIG_HOME: join(cwd, "config"),
		XDG_CACHE_HOME: join(cwd, "cache"),
		XDG_DATA_HOME: join(cwd, "data"),
		...(privacy ? { NODE_OPTIONS: `--require ${JSON.stringify(join(FIXTURES, "loopback-dns.cjs"))}` } : {}),
	};
	const args = [
		"--profile", options.profile, "--patch", patch, "--provider", LOCAL,
		"--model", model.id, "--thinking", "off", "--no-session", "--no-context-files",
	];
	return { cwd, env, args, activeTools };
}

function checkLauncher(stderr: string) {
	const failed = stderr.split(/\r?\n/).find(line =>
		/llh: skipped missing|failed to load extension|extension error|vault: (query failed|graphify exited|auto-recall failed)/i.test(line));
	requireCheck(!failed, failed ?? "");
}

async function printRun(run: Run, prompt: string, observeTools = false) {
	const extension = observeTools ? ["-e", join(FIXTURES, "active-tools.ts")] : [];
	const env = observeTools ? { ...run.env, LLH_EVAL_ACTIVE_TOOLS: run.activeTools } : run.env;
	const pending = promisify(execFile)(LAUNCHER, [...run.args, ...extension, "-p", prompt], {
		cwd: run.cwd, env, timeout: TIMEOUT, killSignal: "SIGKILL",
	});
	// Pi's print mode reads piped stdin until EOF and appends it to the prompt: close it, or it waits forever.
	pending.child.stdin?.end();
	const { stdout, stderr } = await pending.catch((error: { stderr?: string; stdout?: string; message: string }) => {
		// Keep the launcher's own error: execFile's message is only the command line.
		const tail = `${error.stderr ?? ""}\n${error.stdout ?? ""}`.trim().split("\n").slice(-6).join(" | ");
		throw new Error(`llh failed: ${tail || error.message}`);
	});
	checkLauncher(stderr);
	requireCheck(stdout.includes(DONE), "Pi did not print the scripted final reply");
}

async function withFake<T>(replies: Reply[], action: (port: number, requests: CapturedRequest[]) => Promise<T>, cloud = false) {
	const server = await startFakeModel({
		[LOCAL_PATH]: replies,
		...(cloud ? { [CLOUD_PATH]: [FINAL] } : {}),
	});
	try {
		return await action(server.port, server.requests);
	} finally {
		await server.close();
	}
}

function assertRequests(requests: CapturedRequest[], options: RunOptions, expected: number) {
	requireCheck(requests.length === expected, `expected ${expected} requests, captured ${requests.length}`);
	requireCheck(requests.every(request => request.path === LOCAL_PATH && request.body.model === options.model.id),
		"request used an unexpected provider or model");
	return requests.map(request => request.body);
}

const toolOrder: Scenario = async options => withFake([FINAL, FINAL], async (port, requests) => {
	const active: string[][] = [];
	for (let index = 0; index < 2; index++) {
		const run = prepareRun(options, port);
		await printRun(run, "Reply with the scripted eval response.", true);
		requireCheck(requests.length === index + 1, `expected one request in run ${index + 1}, captured ${requests.length} total`);
		active.push(JSON.parse(readFileSync(run.activeTools, "utf8")));
	}
	const orders = assertRequests(requests, options, 2).map(toolNames);
	requireCheck(sameToolOrder(orders[0], orders[1]), `fresh runs disagreed (${orders[0].join(", ")} vs ${orders[1].join(", ")})`);
	for (const [index, order] of orders.entries()) {
		requireCheck(sameToolOrder(order, active[index]), `run ${index + 1} wire order [${order.join(", ")}] differs from warm order [${active[index].join(", ")}]`);
	}
	return { summary: `${orders[0].length} tools across 2 runs`, details: { orders, active } };
});

function readReply(id: string, path: string): Reply {
	return { tool: { id, name: "read", args: { path } } };
}

const prefix: Scenario = async options => withFake([readReply("call_read", "read.txt"), FINAL], async (port, requests) => {
	const run = prepareRun(options, port);
	copyFileSync(join(FIXTURES, "read.txt"), join(run.cwd, "read.txt"));
	await printRun(run, "Read read.txt and finish.");
	const [first, second] = assertRequests(requests, options, 2);
	const fixture = readFileSync(join(FIXTURES, "read.txt"), "utf8").trim();
	requireCheck(toolResultText(second, "call_read").includes(fixture), "second request lacks the scripted read result");
	const shared = comparePrefix(first, second);
	requireCheck(shared.systemIdentical && shared.toolsIdentical && shared.messagesExtended,
		`prefix changed (system=${shared.systemIdentical}, tools=${shared.toolsIdentical}, appended messages=${shared.messagesExtended})`);
	return {
		summary: `${shared.bytes} shared bytes, ${shared.blocks} whole 2,048-token blocks (estimate at 4 bytes/token)`,
		details: { ...shared, estimatedTokens: Math.floor(shared.bytes / 4) },
	};
});

const image: Scenario = async options => {
	// The configured model may be text only; this scenario simulates a vision model.
	const vision: RunOptions = { ...options, model: { ...options.model, input: ["text", "image"],
		inputLimits: { images: { resize: { maxWidth: 1568, maxHeight: 1568, maxBytes: 262144, jpegQuality: 75 } } } } };
	const cap = vision.model.inputLimits?.images?.resize?.maxBytes;
	requireCheck(typeof cap === "number" && Number.isSafeInteger(cap) && cap > 0, "vision fixture is missing a positive image maxBytes cap");
	const source = join(FIXTURES, "large.png");
	const sourceBytes = statSync(source).size;
	requireCheck(Math.ceil(sourceBytes / 3) * 4 > cap, "PNG fixture fits the encoded-byte cap before resizing");
	// KEEP=1 and BATCH=2 in prune.ts: the first two reads must coexist.
	// The third takes the number of older image results to the pruning threshold.
	const ids = ["call_image_1", "call_image_2", "call_image_3"];
	const paths = ["large.png", "./large.png", "images/../large.png"];
	const replies = ids.map((id, index) => readReply(id, paths[index]));
	return withFake([...replies, FINAL], async (port, requests) => {
		const run = prepareRun(vision, port);
		mkdirSync(join(run.cwd, "images"));
		copyFileSync(source, join(run.cwd, "large.png"));
		await printRun(run, "Read large.png each time requested and finish.");
		const bodies = assertRequests(requests, vision, 4);
		const expected = [[], [ids[0]], [ids[0], ids[1]], [ids[2]]];
		const counts: number[] = [];
		let largest = 0;
		for (const [index, body] of bodies.entries()) {
			let count = 0;
			for (const id of ids) {
				const sizes = imageBytes(body, id);
				const retained = expected[index].includes(id);
				requireCheck(sizes.length === (retained ? 1 : 0), `request ${index + 1}: ${id} had ${sizes.length} images, expected ${retained ? 1 : 0}`);
				const pruned = index === 3 && id !== ids[2];
				requireCheck(toolResultText(body, id).includes(NOTE) === pruned, `request ${index + 1}: unexpected pruning state for ${id}`);
				for (const size of sizes) {
					requireCheck(size <= cap, `request ${index + 1}: image ${size} B exceeds encoded cap of ${cap} B`);
					largest = Math.max(largest, size);
					count++;
				}
			}
			const wireImages = body.messages.reduce((total, message) =>
				total + (Array.isArray(message.content) ? message.content.filter(block => block.type === "image_url").length : 0), 0);
			requireCheck(count === wireImages, `request ${index + 1}: found ${wireImages - count} unattributed images`);
			counts.push(count);
		}
		return {
			summary: `${largest}/${cap} encoded bytes max, image counts ${counts.join("/")}, 2 pruning notes`,
			details: { sourceBytes, cap, largest, counts, pruned: 2 },
		};
	});
};

const textOnly: Scenario = async options => {
	const text: RunOptions = { ...options, model: { ...options.model, input: ["text"] } };
	return withFake([readReply("call_read", "large.png"), FINAL], async (port, requests) => {
		const run = prepareRun(text, port);
		copyFileSync(join(FIXTURES, "large.png"), join(run.cwd, "large.png"));
		await printRun(run, "Read large.png and finish.");
		const bodies = assertRequests(requests, text, 2);
		const result = toolResultText(bodies[1], "call_read");
		requireCheck(result.includes("Read image file [image/") && !result.includes("Image omitted"),
			`the scripted read did not succeed as an image: ${result.slice(0, 200)}`);
		requireCheck(result.includes("tool image omitted"), "the text-only model did not get the image downgrade");
		for (const [index, body] of bodies.entries()) {
			const wire = JSON.stringify(body);
			requireCheck(!wire.includes("image_url") && !wire.includes("data:image/"), `request ${index + 1} sent image content to a text-only model`);
		}
		return { summary: "image read arrived as text, 0 image blocks in 2 requests", details: { result: result.slice(0, 120) } };
	});
};

interface RpcEvent {
	id?: string;
	type: string;
	success?: boolean;
	error?: string;
	data?: {
		disposition?: string;
		model?: { provider: string };
		text?: string;
	};
}

async function exerciseCloudSwitch(run: Run, modelId: string) {
	const child = spawn(LAUNCHER, [...run.args, "--cloud", "--mode", "rpc"], {
		cwd: run.cwd, env: run.env, timeout: TIMEOUT, killSignal: "SIGKILL",
	});
	let stderr = "";
	child.stderr.setEncoding("utf8").on("data", (chunk: string) => { stderr += chunk; });
	const exit = new Promise<number | null>(resolve => {
		child.on("error", error => { stderr += error.message; });
		child.once("close", resolve);
	});
	child.stdin.on("error", () => { /* Exiting Pi can close stdin before the driver. */ });
	const lines = createInterface({ input: child.stdout });
	const events = lines[Symbol.asyncIterator]();
	let sequence = 0;

	async function until(matches: (event: RpcEvent) => boolean) {
		while (true) {
			const next = await events.next();
			requireCheck(!next.done, `Pi RPC closed before replying: ${stderr.trim()}`);
			if (!next.value.startsWith("{")) continue;
			const event = JSON.parse(next.value) as RpcEvent;
			if (matches(event)) return event;
		}
	}

	async function call(type: string, fields: Record<string, unknown> = {}, allowRejection = false) {
		const id = String(++sequence);
		child.stdin.write(JSON.stringify({ type, id, ...fields }) + "\n");
		const response = await until(event => event.type === "response" && event.id === id);
		requireCheck(response.success || allowRejection, `RPC ${type} failed: ${response.error ?? "unknown error"}`);
		return response.data;
	}

	async function prompt(message: string) {
		const response = await call("prompt", { message });
		requireCheck(response?.disposition === "started", "Pi RPC prompt did not start a run");
		await until(event => event.type === "agent_settled");
		const last = await call("get_last_assistant_text");
		requireCheck(last?.text?.includes(DONE), "Pi RPC did not return the scripted final reply");
	}

	try {
		// Verify the target can be selected while cloud is on, without prompting it.
		await call("set_model", { provider: CLOUD, modelId });
		const cloud = await call("get_state");
		requireCheck(cloud?.model?.provider === CLOUD, "could not select the non-local fake model with cloud on");
		const off = await call("prompt", { message: "/cloud off" });
		requireCheck(off?.disposition === "handled", "the /cloud off command was not handled by LLH");
		await prompt("Recall the synthetic eval memory and reply.");
		await call("set_model", { provider: CLOUD, modelId }, true);
		const state = await call("get_state");
		await prompt("Reply again using the current provider.");
		return state?.model?.provider;
	} finally {
		child.stdin.end();
		const status = await exit;
		lines.close();
		checkLauncher(stderr);
		requireCheck(status === 0, `Pi RPC exited with status ${status}: ${stderr.trim()}`);
	}
}

const privacy: Scenario = async options => withFake([FINAL, FINAL], async (port, requests) => {
	const run = prepareRun(options, port, true);
	const graph = JSON.parse(readFileSync(join(run.cwd, "vault-graph.json"), "utf8"));
	const marker = graph.nodes[0].label as string;
	const selected = await exerciseCloudSwitch(run, options.model.id);
	const local = requests.filter(request => request.path === LOCAL_PATH);
	const cloud = requests.filter(request => request.path === CLOUD_PATH);
	const cloudRecalls = cloud.filter(request => JSON.stringify(request.body).includes(marker)).length;
	requireCheck(cloud.length === 0, `cloud off sent ${cloud.length} non-local requests, ${cloudRecalls} with the vault marker`);
	const bodies = assertRequests(requests, options, 2);
	const small = options.profile === "small";
	const recallMarker = small ? "LLH_PROJECT_RECALL_EXAMPLE" : marker;
	const source = small ? "project-memory" : "vault";
	const first = JSON.stringify(bodies[0].messages);
	if (small) {
		requireCheck(first.includes(recallMarker), "synthetic project-memory marker absent from first local request");
		requireCheck(!JSON.stringify(local.map(request => request.body)).includes(marker), "synthetic vault marker present in local requests");
	} else requireCheck(first.includes(recallMarker), "synthetic vault marker absent from first local request");
	requireCheck(selected === LOCAL, `model after cloud-off switch attempt was ${selected ?? "none"}`);
	const localRecalls = local.filter(request => JSON.stringify(request.body.messages).includes(recallMarker)).length;
	return { summary: `${local.length} local requests, ${localRecalls} with ${source} marker, 0 non-local requests`, details: { selected, source, local: local.length, localRecalls, cloud: cloud.length, cloudRecalls } };
}, true);

const scenarios: Record<Case, Scenario> = { "tool-order": toolOrder, prefix, image, "text-only": textOnly, privacy };

function loadModel(ownerAgentDir: string) {
	const path = join(ownerAgentDir, "models.json");
	const config = JSON.parse(readFileSync(path, "utf8"));
	const dgx = config.providers?.dgx;
	requireCheck(dgx?.api === "openai-completions" && dgx.models?.length, `expected an OpenAI-completions dgx model in ${path}`);
	const { id, name, input, reasoning, contextWindow, maxTokens, cost, inputLimits, compat } = dgx.models[0] as Model;
	const model: Model = { id, name, input, reasoning, contextWindow, maxTokens, cost, inputLimits, compat };
	return { api: dgx.api as string, compat: dgx.compat as unknown, model };
}

async function main() {
	const { values } = parseArgs({
		options: {
			profile: { type: "string", default: "code" },
			case: { type: "string", default: "all" },
			json: { type: "boolean", default: false },
			help: { type: "boolean", short: "h" },
		},
	});
	if (values.help) {
		console.log("Usage: node bin/harness-eval.ts [--profile code] [--case all|tool-order|prefix|image|text-only|privacy] [--json]");
		return;
	}
	requireCheck(values.case === "all" || CASES.some(name => name === values.case), `unknown case "${values.case}"`);
	const chosen = values.case === "all" ? CASES : [values.case as Case];
	const ownerAgentDir = resolve(process.env.PI_CODING_AGENT_DIR ?? join(homedir(), ".pi", "agent"));
	const work = mkdtempSync(join(tmpdir(), "llh-eval-"));
	try {
		const results = [];
		for (const name of chosen) {
			try {
				const options = { profile: values.profile, work, ownerAgentDir, ...loadModel(ownerAgentDir) };
				results.push({ case: name, pass: true, ...await scenarios[name](options) });
			} catch (error) {
				const summary = (error instanceof Error ? error.message : String(error)).replace(/\s+/g, " ").trim();
				results.push({ case: name, pass: false, summary });
				process.exitCode = 1;
			}
		}
		if (values.json) console.log(JSON.stringify({ profile: values.profile, results }, null, 2));
		else for (const result of results) console.log(`${result.pass ? "PASS" : "FAIL"} ${result.case} ${result.summary}`);
	} finally {
		rmSync(work, { recursive: true, force: true });
	}
}

main().catch(error => {
	console.error(`harness-eval: ${error instanceof Error ? error.message : error}`);
	process.exitCode = 1;
});
