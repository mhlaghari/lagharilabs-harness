import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import test from "node:test";
import { inflateSync } from "node:zlib";
import { escalationModel, localModel, probeModel, STRIPE_PALETTE } from "../lib/team-model.ts";
import type { Env } from "../lib/team-model.ts";

type Captured = { method: string; url: string; authorization?: string; body: unknown };
type FakeState = {
	requests: Captured[];
	toolMode: "ok" | "malformed" | "wrong";
	delayMs: number;
	status: number;
	malformed: boolean;
	oversized: boolean;
	redirect: boolean;
	models404: boolean;
	redirectHits: number;
};

const COLOR_BY_RGB = new Map(STRIPE_PALETTE.map((c) => [c.rgb.join(","), c.name]));

function stripeNames(png: Buffer): string[] {
	const idat: Buffer[] = [];
	let offset = 8;
	let width = 0;
	while (offset < png.length) {
		const length = png.readUInt32BE(offset);
		const type = png.subarray(offset + 4, offset + 8).toString("ascii");
		const data = png.subarray(offset + 8, offset + 8 + length);
		if (type === "IHDR") width = data.readUInt32BE(0);
		if (type === "IDAT") idat.push(Buffer.from(data));
		offset += 12 + length;
	}
	const raw = inflateSync(Buffer.concat(idat));
	const rowBytes = 1 + width * 3;
	const names: string[] = [];
	for (let stripe = 0; stripe < width / 32; stripe++) {
		const x = stripe * 32 + 16;
		const at = 24 * rowBytes + 1 + x * 3;
		const key = `${raw[at]},${raw[at + 1]},${raw[at + 2]}`;
		names.push(COLOR_BY_RGB.get(key) ?? "unknown");
	}
	return names;
}

function sendJson(res: ServerResponse, status: number, value: unknown): void {
	if (res.destroyed || res.writableEnded) return;
	res.writeHead(status, { "content-type": "application/json" });
	res.end(JSON.stringify(value));
}

async function startFake(initial: Partial<FakeState> = {}): Promise<{ url: string; state: FakeState; close: () => Promise<void> }> {
	const state: FakeState = {
		requests: [],
		toolMode: "ok",
		delayMs: 0,
		status: 200,
		malformed: false,
		oversized: false,
		redirect: false,
		models404: false,
		redirectHits: 0,
		...initial,
	};
	const server: Server = createServer((req: IncomingMessage, res: ServerResponse) => {
		const chunks: Buffer[] = [];
		req.on("data", (chunk: Buffer) => chunks.push(chunk));
		req.on("end", () => {
			const raw = Buffer.concat(chunks).toString("utf8");
			let body: unknown;
			try {
				body = raw === "" ? undefined : (JSON.parse(raw) as unknown);
			} catch {
				body = undefined;
			}
			state.requests.push({ method: req.method ?? "", url: req.url ?? "", authorization: req.headers.authorization, body });
			const respond = (): void => {
				try {
					if ((req.url ?? "").includes("redirect-target")) {
						state.redirectHits++;
						sendJson(res, 200, { ok: true });
						return;
					}
					if (state.redirect && req.url === "/v1/chat/completions") {
						if (!res.destroyed && !res.writableEnded) {
							const port = (server.address() as { port: number }).port;
							res.writeHead(302, { location: `http://127.0.0.1:${port}/redirect-target` });
							res.end();
						}
						return;
					}
					if (state.status !== 200) {
						sendJson(res, state.status, { error: "SERVERSECRET-do-not-leak" });
						return;
					}
					if (state.malformed) {
						if (!res.destroyed && !res.writableEnded) {
							res.writeHead(200, { "content-type": "application/json" });
							res.end("not-json{{{");
						}
						return;
					}
					if (req.method === "GET" && req.url === "/v1/models") {
						if (state.models404) sendJson(res, 404, { error: "nope" });
						else sendJson(res, 200, { data: [{ id: "test-model", context_length: 8192 }] });
						return;
					}
					const payload = body as { tools?: unknown; messages?: { content?: unknown }[] } | undefined;
					let content = "hello";
					if (payload?.tools) {
						const argumentsText =
							state.toolMode === "malformed"
								? "{oops"
								: state.toolMode === "wrong"
									? JSON.stringify({ city: "London", unit: "celsius" })
									: JSON.stringify({ city: "Paris", unit: "celsius" });
						sendJson(res, 200, {
							choices: [
								{
									message: {
										content: null,
										tool_calls: [{ type: "function", function: { name: "get_weather", arguments: argumentsText } }],
									},
								},
							],
						});
						return;
					}
					const joined = JSON.stringify(payload?.messages ?? []);
					if (joined.includes("image_url")) {
						const messages = payload?.messages ?? [];
						let names: string[] = [];
						for (const message of messages) {
							if (Array.isArray(message.content)) {
								for (const part of message.content as { type?: string; image_url?: { url?: string } }[]) {
									if (part.type === "image_url" && part.image_url?.url?.startsWith("data:image/png;base64,")) {
										names = stripeNames(Buffer.from(part.image_url.url.slice("data:image/png;base64,".length), "base64"));
									}
								}
							}
						}
						content = names.join(", ");
					} else if (joined.includes("pong")) {
						content = "pong";
					}
					if (state.oversized) content = "x".repeat(1200 * 1024);
					sendJson(res, 200, { choices: [{ message: { content } }] });
				} catch {
					// Client may have aborted (timeout tests).
				}
			};
			if (state.delayMs > 0) setTimeout(respond, state.delayMs).unref();
			else respond();
		});
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	const port = (server.address() as { port: number }).port;
	return {
		url: `http://127.0.0.1:${port}/v1`,
		state,
		close: async (): Promise<void> => {
			server.closeAllConnections();
			await new Promise<void>((resolve) => server.close(() => resolve()));
		},
	};
}

function envFor(url: string, extra: Env = {}): Env {
	return { LLH_MODEL_URL: url, LLH_MODEL_ID: "test-model", ...extra };
}

test("model id is mandatory and URLs are strictly local /v1", () => {
	assert.throws(() => localModel({}), /LLH_MODEL_ID/);
	assert.throws(() => localModel({ LLH_MODEL_ID: "  " }), /LLH_MODEL_ID/);
	const badUrls = [
		"http://8.8.8.8/v1",
		"http://example.com/v1",
		"http://user:secretpass@127.0.0.1:11434/v1",
		"http://127.0.0.1:11434/v1?key=secretpass",
		"http://127.0.0.1:11434/v1#frag",
		"http://127.0.0.1:11434/v2",
		"http://127.0.0.1:11434/v1/extra",
		"ftp://127.0.0.1/v1",
		"http://172.32.0.1/v1",
		"http://[::ffff:127.0.0.1]/v1",
		"not a url",
	];
	for (const url of badUrls) {
		assert.throws(
			() => localModel({ LLH_MODEL_URL: url, LLH_MODEL_ID: "m" }),
			(err: unknown) => err instanceof Error && !err.message.includes("secretpass"),
			url,
		);
	}
	const goodUrls = [
		"http://127.0.0.1:11434/v1",
		"http://127.5.0.1/v1/",
		"http://10.0.0.9:8080/v1",
		"http://172.20.1.2/v1",
		"http://192.168.1.9/v1",
		"http://[::1]:11434/v1",
		"https://localhost:8443/v1",
	];
	for (const url of goodUrls) assert.equal(localModel({ LLH_MODEL_URL: url, LLH_MODEL_ID: "m" }).id, "m", url);
	assert.equal(localModel({ LLH_MODEL_ID: "m" }).id, "m");
});

test("ask posts a bounded chat request and sends auth only when keyed", async () => {
	const fake = await startFake();
	try {
		const keyed = localModel(envFor(fake.url, { LLH_MODEL_KEY: "k-test" }));
		assert.equal(await keyed.ask("sys", "hello there"), "hello");
		const first = fake.state.requests[0]!;
		assert.equal(first.method, "POST");
		assert.equal(first.url, "/v1/chat/completions");
		assert.equal(first.authorization, "Bearer k-test");
		const body = first.body as { model: string; max_tokens: number; messages: { content: string }[] };
		assert.equal(body.model, "test-model");
		assert.equal(body.max_tokens, 4096);
		assert.deepEqual(body.messages.map((m) => m.content), ["sys", "hello there"]);

		const plain = localModel(envFor(fake.url));
		assert.equal(await plain.ask("sys", "again"), "hello");
		assert.equal(fake.state.requests[1]!.authorization, undefined);
	} finally {
		await fake.close();
	}
});

test("server failures are redacted", async () => {
	const fake = await startFake({ status: 401 });
	try {
		const model = localModel(envFor(fake.url, { LLH_MODEL_KEY: "topsecretkey" }));
		await assert.rejects(model.ask("sys", "PROMPTSECRET123"), (err: unknown) => {
			assert.ok(err instanceof Error);
			assert.match(err.message, /401/);
			assert.ok(!err.message.includes("SERVERSECRET"));
			assert.ok(!err.message.includes("PROMPTSECRET123"));
			assert.ok(!err.message.includes("topsecretkey"));
			return true;
		});
	} finally {
		await fake.close();
	}
});

test("malformed and oversized responses are rejected generically", async () => {
	const bad = await startFake({ malformed: true });
	try {
		await assert.rejects(localModel(envFor(bad.url)).ask("s", "p"), /malformed/);
	} finally {
		await bad.close();
	}
	const big = await startFake({ oversized: true });
	try {
		await assert.rejects(localModel(envFor(big.url)).ask("s", "p"), /too large/);
	} finally {
		await big.close();
	}
});

test("redirects are never followed", async () => {
	const fake = await startFake({ redirect: true });
	try {
		await assert.rejects(localModel(envFor(fake.url)).ask("s", "p"), /model request failed/);
		assert.equal(fake.state.redirectHits, 0);
	} finally {
		await fake.close();
	}
});

test("probe passes text, tool-call and vision; context is declared only", async () => {
	const fake = await startFake();
	try {
		const result = await probeModel({ env: envFor(fake.url) });
		assert.equal(result.ok, true);
		assert.deepEqual(result.observed, { text: true, toolCall: true, vision: true });
		assert.equal(result.declaredContext, 8192);
		assert.equal(result.acceptedFirstTry, true);
		assert.equal(result.attempts, 3);
		assert.equal(result.tests.text.passed, true);
		const visionReq = fake.state.requests.find((r) => JSON.stringify(r.body).includes("image_url"));
		assert.ok(visionReq);
		assert.ok(JSON.stringify(visionReq.body).includes("data:image/png;base64,"));
		const modelsReq = fake.state.requests.find((r) => r.method === "GET" && r.url === "/v1/models");
		assert.ok(modelsReq);
	} finally {
		await fake.close();
	}
});

test("probeModel uses env", async () => {
	const fake = await startFake();
	try {
		const result = await probeModel({ env: envFor(fake.url) });
		assert.deepEqual(result.observed, { text: true, toolCall: true, vision: true });
		assert.equal(result.ok, true);
		assert.equal(result.declaredContext, 8192);
	} finally {
		await fake.close();
	}
});

test("probe reports malformed tool arguments without throwing", async () => {
	const fake = await startFake({ toolMode: "malformed" });
	try {
		const result = await probeModel({ env: envFor(fake.url) });
		assert.equal(result.observed.text, true);
		assert.equal(result.observed.toolCall, false);
		assert.equal(result.observed.vision, true);
		assert.equal(result.ok, false);
		assert.equal(result.acceptedFirstTry, false);
	} finally {
		await fake.close();
	}
});

test("probe reports wrong tool arguments and missing declared context", async () => {
	const fake = await startFake({ toolMode: "wrong", models404: true });
	try {
		const result = await probeModel({ env: envFor(fake.url) });
		assert.equal(result.observed.toolCall, false);
		assert.equal(result.declaredContext, undefined);
	} finally {
		await fake.close();
	}
});

test("probe times out per section instead of hanging", async () => {
	const fake = await startFake({ delayMs: 250 });
	try {
		const result = await probeModel({ env: envFor(fake.url), timeoutMs: 40 });
		assert.deepEqual(result.observed, { text: false, toolCall: false, vision: false });
		assert.equal(result.attempts, 3);
		assert.equal(result.ok, false);
	} finally {
		await fake.close();
	}
});

test("probe reports endpoint failures per section", async () => {
	const fake = await startFake({ status: 503 });
	try {
		const result = await probeModel({ env: envFor(fake.url) });
		assert.deepEqual(result.observed, { text: false, toolCall: false, vision: false });
		assert.equal(result.tests.toolCall.attempts, 1);
	} finally {
		await fake.close();
	}
});

test("escalation model is opt-in and isolated from the primary env", async () => {
	assert.equal(escalationModel({ LLH_RETRY_MODEL_URL: "http://127.0.0.1:9999/v1", LLH_RETRY_MODEL_KEY: "k" }), undefined);
	assert.throws(
		() => escalationModel({ LLH_RETRY_MODEL_ID: "big", LLH_RETRY_MODEL_URL: "http://8.8.8.8/v1" }),
		/local/,
	);
	const fake = await startFake();
	try {
		const retry = escalationModel({
			LLH_MODEL_ID: "primary-model",
			LLH_MODEL_URL: "http://127.0.0.1:1/v1",
			LLH_MODEL_KEY: "primary-key",
			LLH_RETRY_MODEL_ID: "retry-model",
			LLH_RETRY_MODEL_URL: fake.url,
			LLH_RETRY_MODEL_KEY: "retry-key",
		});
		assert.ok(retry);
		assert.equal(retry.id, "retry-model");
		assert.equal(await retry.ask("s", "hello"), "hello");
		const body = fake.state.requests[0]!.body as { model: string };
		assert.equal(body.model, "retry-model");
		assert.equal(fake.state.requests[0]!.authorization, "Bearer retry-key");
	} finally {
		await fake.close();
	}
});
