import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import roles from "../extensions/roles.ts";
import vault from "../extensions/vault.ts";

const cloudModel = { provider: "openai", id: "gpt", baseUrl: "https://api.openai.com/v1" };
const bridgeModel = { provider: "claude-bridge", id: "opus", baseUrl: "claude-bridge" };
const localModel = { provider: "ollama", id: "qwen", baseUrl: "http://localhost:11434/v1" };
type Model = typeof cloudModel;

/** Loads one extension into a fake Pi. `harness` is the global harness.json. */
function load(t: TestContext, extension: (pi: ExtensionAPI) => void, options: { harness: object; model?: Model; models?: Model[]; flags?: Record<string, unknown> }) {
	const dir = mkdtempSync(join(tmpdir(), "llh-cloud-"));
	const before = process.env.PI_CODING_AGENT_DIR;
	process.env.PI_CODING_AGENT_DIR = dir;
	t.after(() => {
		if (before === undefined) delete process.env.PI_CODING_AGENT_DIR;
		else process.env.PI_CODING_AGENT_DIR = before;
		rmSync(dir, { recursive: true, force: true });
	});
	writeFileSync(join(dir, "harness.json"), JSON.stringify(options.harness));
	const handlers: Record<string, ((event: any, ctx: any) => any)[]> = {};
	const commands: Record<string, { handler: (args: string, ctx: any) => any }> = {};
	const state = { aborted: 0, notices: [] as string[], model: options.model };
	const models = options.models ?? [cloudModel, bridgeModel, localModel];
	const ctx = {
		cwd: dir,
		hasUI: true,
		get model() { return state.model; },
		modelRegistry: {
			find: (provider: string, id: string) => models.find(m => m.provider === provider && m.id === id),
			getAvailable: () => models,
		},
		ui: {
			notify: (text: string) => state.notices.push(text),
			setStatus() {},
			theme: { getColorMode: () => "truecolor" },
		},
		sessionManager: { getBranch: () => [] },
		isProjectTrusted: () => true,
		abort: () => { state.aborted++; },
	};
	const pi = {
		on: (name: string, handler: any) => { (handlers[name] ??= []).push(handler); },
		registerFlag() {},
		registerCommand: (name: string, command: any) => { commands[name] = command; },
		getFlag: (name: string) => options.flags?.[name],
		appendEntry() {},
		setThinkingLevel() {},
		async setModel(model: Model) {
			const previousModel = state.model;
			state.model = model;
			await emit("model_select", { source: "set", model, previousModel });
			return true;
		},
		exec: async () => ({ code: 0, stdout: "NODE secret page", stderr: "" }),
	};
	async function emit(name: string, event: object = {}) {
		let result: any;
		for (const handler of handlers[name] ?? []) result = (await handler({ type: name, ...event }, ctx)) ?? result;
		return result;
	}
	extension(pi as unknown as ExtensionAPI);
	return { emit, state, dir, command: (name: string, args: string) => commands[name].handler(args, ctx) };
}

const onlyCloud = { worker: [{ provider: "openai", model: "gpt" }] };

for (const model of [cloudModel, bridgeModel]) {
	test(`cloud off with no local model: nothing reaches ${model.provider}`, async t => {
		const h = load(t, roles, { harness: { cloud: false, roles: onlyCloud }, model, models: [cloudModel, bridgeModel], flags: { role: "worker" } });
		await h.emit("session_start", { reason: "startup" });
		assert.deepEqual(await h.emit("input", { text: "private", source: "rpc" }), { action: "handled" });
		// Extension-started runs skip `input`, and the bridge never fires before_provider_request.
		const sent = await h.emit("context_with_system", { messages: [{ role: "user", content: "private" }] });
		assert.deepEqual(sent, { messages: [] });
		assert.equal(h.state.aborted, 1);
		assert.deepEqual(await h.emit("before_provider_request", { payload: { messages: ["private"] } }), {});
		assert.deepEqual(await h.emit("session_before_compact"), { cancel: true });
		assert.deepEqual(await h.emit("session_before_tree", { preparation: { userWantsSummary: true } }), { cancel: true });
		assert.equal(await h.emit("session_before_tree", { preparation: { userWantsSummary: false } }), undefined);
		assert.match(h.state.notices.join("\n"), /Cloud is OFF/);
	});
}

test("a role with no usable model falls to a local model, not to Pi's cloud default", async t => {
	const h = load(t, roles, { harness: { cloud: false, roles: onlyCloud }, model: cloudModel, flags: { role: "worker" } });
	await h.emit("session_start", { reason: "startup" });
	assert.equal(h.state.model, localModel);
	assert.equal(await h.emit("input", { text: "hi", source: "rpc" }), undefined);
});

test("/cloud off in a cloud-only session leaves the cloud model", async t => {
	const h = load(t, roles, { harness: { cloud: true, roles: onlyCloud }, flags: { role: "worker" } });
	await h.emit("session_start", { reason: "startup" });
	assert.equal(h.state.model, cloudModel);
	assert.equal(await h.emit("input", { text: "hi", source: "rpc" }), undefined);
	await h.command("cloud", "off");
	assert.equal(h.state.model, localModel);
});

test("/resume of a cloud session with cloud off leaves the cloud model", async t => {
	const h = load(t, roles, { harness: { cloud: false, roles: { worker: [{ provider: "ollama", model: "qwen" }] } }, model: bridgeModel });
	await h.emit("session_start", { reason: "resume" });
	assert.equal(h.state.model, localModel);
});

test("cloud on, or a local model, is not blocked", async t => {
	for (const [cloud, model] of [[true, cloudModel], [true, bridgeModel], [false, localModel]] as const) {
		const h = load(t, roles, { harness: { cloud }, model });
		await h.emit("session_start", { reason: "startup" });
		for (const name of ["input", "context_with_system", "before_provider_request", "session_before_compact"]) {
			assert.equal(await h.emit(name, { messages: [], payload: {} }), undefined, `${name} ${model.provider}`);
		}
		assert.equal(h.state.aborted, 0);
	}
});

test("a hostname that only contains localhost is cloud", async t => {
	const model = { provider: "other", id: "x", baseUrl: "https://localhost.example.com/v1" };
	const h = load(t, roles, { harness: { cloud: false, roles: { worker: [] } }, model, models: [model], flags: { role: "worker" } });
	await h.emit("session_start", { reason: "startup" });
	assert.deepEqual(await h.emit("input", { text: "hi", source: "rpc" }), { action: "handled" });
});

test("vault auto-recall runs on local models only", async t => {
	for (const [model, recalled] of [[localModel, true], [cloudModel, false], [bridgeModel, false], [undefined, false]] as const) {
		const h = load(t, vault, { harness: { vault: { graph: "" } }, model });
		writeFileSync(join(h.dir, "graph.json"), "{}");
		writeFileSync(join(h.dir, "harness.json"), JSON.stringify({ vault: { graph: join(h.dir, "graph.json") } }));
		const result = await h.emit("before_agent_start", { messageType: "user", prompt: "what did I build" });
		assert.equal(result?.message?.customType === "vault-recall", recalled, String(model?.provider));
	}
});

test("an earlier auto-recall is not sent after a switch to a cloud model; an asked-for /vault answer is", async t => {
	const auto = { role: "custom", customType: "vault-recall", display: false, content: "NODE secret page" };
	const asked = { role: "custom", customType: "vault-recall", display: true, content: "asked" };
	const user = { role: "user", content: "hi" };
	const cloud = load(t, vault, { harness: {}, model: bridgeModel });
	assert.deepEqual(await cloud.emit("context", { messages: [auto, asked, user] }), { messages: [asked, user] });
	const local = load(t, vault, { harness: {}, model: localModel });
	assert.equal(await local.emit("context", { messages: [auto, user] }), undefined);
});
