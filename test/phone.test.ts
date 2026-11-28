import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Duplex } from "node:stream";
import test from "node:test";
import { applyNames, parseNames } from "../lib/names.ts";
import { bindPhonePort, HEARTBEAT_MS, PhoneFeed, phoneApp, phoneHttpServer, startPhoneServer, tokenFile } from "../lib/phone.ts";

function fixture() {
	const facts = { now: 1000, token: "private", idle: true, aborts: 0, connects: 0 };
	const sends: { text: string; mode?: string }[] = [];
	const delays: number[] = [];
	const feed = new PhoneFeed(() => facts.now);
	const names = parseNames("| vexill | Vexel |", () => false).rules;
	const app = phoneApp({
		feed, page: "<title>Phone</title>", tailnet: () => "mac.example.ts.net", token: () => facts.token,
		info: () => ({ project: "demo", profile: "code", model: "local" }),
		idle: () => facts.idle, abort: () => { facts.aborts++; }, send: (text, mode) => sends.push({ text, mode }),
		fixNames: text => applyNames(text, names).text, connected: () => { facts.connects++; },
		wait: async ms => { delays.push(ms); },
	});
	const base = { host: "127.0.0.1:8787", method: "GET", target: "/api/state", authorization: "Bearer private" };
	const request = (opts: Partial<Parameters<typeof app.handle>[0]> = {}) => app.handle({ ...base, ...opts });
	const send = (text: string, mode = "steer") => request({
		target: "/api/send", method: "POST", body: async () => JSON.stringify({ text, mode }),
	});
	function subscribe() {
		const frames: string[] = [];
		let finish = () => {};
		const sink = { write: (s: string) => frames.push(s), close: () => finish(), onClose: (fn: () => void) => { finish = fn; } };
		const reply = request({ target: "/api/events?t=" + facts.token, authorization: undefined, stream: () => sink });
		return { frames, reply, close: sink.close };
	}
	return { facts, feed, app, sends, delays, request, send, subscribe };
}

test("token files are private, reusable and atomically rotated across Pi sessions", t => {
	const dir = mkdtempSync(join(tmpdir(), "llh-phone-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const path = join(dir, "llh-phone-token");
	let sequence = 0;
	const file = tokenFile(path, n => Buffer.alloc(n, ++sequence));
	const token = file.ensure();
	assert.equal(token.length, 64);
	assert.equal(statSync(path).mode & 0o777, 0o600);
	const other = tokenFile(path);
	assert.equal(other.ensure(), token);
	assert.notEqual(file.rotate(), token);
	assert.equal(other.read(), file.read());
	assert.equal(statSync(path).mode & 0o777, 0o600);
});

test("page is public, API authenticates bearer tokens and delays every 401", async () => {
	const { facts, request, delays } = fixture();
	assert.equal((await request({ target: "/", authorization: undefined })).status, 200);
	assert.equal((await request()).status, 200);
	for (const authorization of [undefined, "Bearer wrong", "Basic private"]) {
		assert.equal((await request({ authorization })).status, 401);
	}
	assert.equal((await request({ target: "/api/state?t=private", authorization: undefined })).status, 401);
	facts.token = "rotated";
	assert.equal((await request()).status, 401);
	assert.equal((await request({ authorization: "Bearer rotated" })).status, 200);
	assert.deepEqual(delays, Array(5).fill(500));
});

test("host and same-origin checks apply even to the public page", async () => {
	const { request } = fixture();
	for (const host of ["", "evil.test", "localhost.evil.test", "localhost@evil.test", "localhost:80/path", "mac.example.ts.net.evil"]) {
		assert.equal((await request({ host, target: "/" })).status, 403);
	}
	for (const origin of ["null", "http://evil.test", "http://127.0.0.1:8788", "https://127.0.0.1:8787"]) {
		assert.equal((await request({ origin })).status, 403);
	}
	assert.equal((await request({ origin: "http://127.0.0.1:8787" })).status, 200);
	assert.equal((await request({ host: "mac.example.ts.net:8788", origin: "https://mac.example.ts.net:8788" })).status, 200);
});

test("send fixes dictation, starts idle runs and honors steer and followUp during runs", async () => {
	const { facts, send, sends, request } = fixture();
	assert.equal((await send("ask vexill", "followUp")).status, 204);
	facts.idle = false;
	assert.equal((await send("now")).status, 204);
	assert.equal((await send("later", "followUp")).status, 204);
	for (const [text, mode] of [["   ", "steer"], ["x", "confirm"]]) assert.equal((await send(text, mode)).status, 400);
	assert.equal((await request({ target: "/api/send", method: "POST", body: async () => "null" })).status, 400);
	assert.deepEqual(sends, [{ text: "ask Vexel", mode: undefined }, { text: "now", mode: "steer" }, { text: "later", mode: "followUp" }]);
});

test("send enforces the byte limit and a rolling ten-send window", async () => {
	const { facts, send, sends } = fixture();
	assert.equal((await send("📱".repeat(4096))).status, 413);
	for (let i = 0; i < 10; i++) assert.equal((await send("hello")).status, 204);
	facts.now += 59_999;
	assert.equal((await send("limit")).status, 429);
	facts.now++;
	assert.equal((await send("next")).status, 204);
	assert.equal(sends.length, 11);
});

test("slow uploads lose authorization on rotation or shutdown", async () => {
	for (const rotate of [false, true]) {
		const { facts, app, sends, request } = fixture();
		const reply = request({ method: "POST", target: "/api/send", body: async () => {
			if (rotate) facts.token = "rotated";
			else app.close();
			return '{"text":"late","mode":"steer"}';
		} });
		assert.equal((await reply).status, rotate ? 401 : 503);
		assert.equal(sends.length, 0);
	}
});

test("stop aborts an active run only, and dialog events expose only a waiting flag", async () => {
	const { facts, feed, request } = fixture();
	const stop = () => request({ target: "/api/stop", method: "POST" });
	assert.equal((await stop()).status, 204);
	assert.equal(facts.aborts, 0);
	facts.idle = false;
	feed.start();
	feed.prompt(true);
	assert.equal(feed.snapshot().waiting, true);
	assert.equal((await request({ target: "/api/confirm", method: "POST" })).status, 404);
	assert.equal((await stop()).status, 204);
	assert.equal(facts.aborts, 1);
	feed.prompt(false);
	feed.settle(true);
	assert.equal(feed.snapshot().waiting, false);
	assert.equal(feed.snapshot().phase, "stopped");
});

test("SSE preserves history and live order, UTF-8 bounds, compact tool previews and run metrics", async () => {
	const { facts, app, feed, subscribe } = fixture();
	for (let n = 0; n < 55; n++) feed.message("user", "turn " + n);
	const { frames, reply } = subscribe();
	assert.equal((await reply).status, 200);
	assert.match(frames[0], /^event: snapshot/);
	assert.equal(feed.snapshot().events.length, 50);
	assert.equal(feed.snapshot().events[0].data.text, "turn 5");
	feed.start();
	feed.message("user", [{ type: "text", text: "from the Mac" }]);
	const code = "\n```js\n1 + 1\n```\n";
	feed.message("assistant", [{ type: "thinking", thinking: "hidden thought" }, { type: "text", text: code + "📱".repeat(6000) }]);
	feed.toolStart("id", "edit", { path: "a".repeat(121), newText: "unpublished edit" });
	feed.message("toolResult", "secret output");
	feed.toolEnd("id", "edit", true);
	feed.meter(2048, 0.75);
	facts.now += 3200;
	feed.settle(false);
	const events = feed.snapshot().events.slice(-9);
	assert.deepEqual(events.map(e => e.type), ["state", "user", "assistant", "tool", "state", "state", "meter", "state", "settled"]);
	assert.deepEqual(events.map(e => e.id), frames.slice(1).map(frame => Number(/^id: (\d+)/.exec(frame)?.[1])));
	assert.equal(events[1].data.text, "from the Mac");
	const text = String(events[2].data.text);
	assert.ok(text.startsWith(code) && Buffer.byteLength(text) <= 20480 && !text.includes("�"));
	assert.equal(events[3].data.preview, "a".repeat(120));
	assert.equal(events[5].data.phase, "error");
	assert.deepEqual(events[6].data, { kb: 2, cachePercent: 75 });
	assert.deepEqual(events.at(-1)?.data, { durationMs: 3200, tools: 1 });
	assert.doesNotMatch(frames.join(""), /unpublished edit|secret output|hidden thought/);
	app.heartbeat();
	assert.equal(HEARTBEAT_MS, 20000);
	assert.equal(frames.at(-1), ": keep-alive\n\n");
});

test("stream limit releases disconnected clients and rotation revokes existing subscribers", async () => {
	const { facts, feed, subscribe, app } = fixture();
	const first = subscribe(), second = subscribe(), third = subscribe();
	for (const connection of [first, second, third]) assert.equal((await connection.reply).status, 200);
	assert.equal((await subscribe().reply).status, 429);
	first.close();
	assert.equal((await subscribe().reply).status, 200);
	facts.token = "new";
	feed.message("user", "after rotation");
	assert.equal(second.frames.length, 1);
	assert.equal((await subscribe().reply).status, 200);
	app.close();
	assert.equal((await subscribe().reply).status, 503);
});

test("binding tries loopback only and falls back at most five ports on address-in-use", async () => {
	const seen: number[] = [];
	const occupied = Object.assign(new Error("busy"), { code: "EADDRINUSE" });
	await bindPhonePort(8787, async (port, host) => {
		assert.equal(host, "127.0.0.1");
		seen.push(port);
		if (seen.length === 1) throw occupied;
	});
	assert.deepEqual(seen, [8787, 8788]);
	seen.length = 0;
	await assert.rejects(bindPhonePort(8787, async port => { seen.push(port); throw occupied; }), occupied);
	assert.deepEqual(seen, [8787, 8788, 8789, 8790, 8791, 8792]);
});

test("HTTP adapter serves HTML and validates chunked sends before dispatch", async () => {
	const { app, sends } = fixture();
	const server = phoneHttpServer(app);
	function exchange(request: string): Promise<string> {
		return new Promise((resolve, reject) => {
			let response = "";
			const wire = new Duplex({
				read() {},
				write(chunk, _encoding, callback) {
					response += chunk.toString();
					callback();
				},
			});
			wire.once("error", reject);
			wire.once("finish", () => { resolve(response); wire.destroy(); });
			server.emit("connection", wire);
			wire.push(request);
		});
	}
	const page = await exchange("GET / HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n");
	assert.match(page, /^HTTP\/1.1 200/);
	assert.match(page, /Content-Type: text\/html/);
	assert.match(page, /no-store/);
	assert.match(page, /<title>Phone<\/title>/);
	function chunked(data: string) {
		return exchange("POST /api/send HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n" +
			"Authorization: Bearer private\r\nTransfer-Encoding: chunked\r\n\r\n" +
			Buffer.byteLength(data).toString(16) + "\r\n" + data + "\r\n0\r\n\r\n");
	}
	assert.match(await chunked('{"text":"vexill","mode":"steer"}'), /^HTTP\/1.1 204/);
	assert.match(await chunked("x".repeat(16385)), /^HTTP\/1.1 413/);
	assert.deepEqual(sends, [{ text: "Vexel", mode: undefined }]);
	app.close();
});

test("real HTTP listener serves the page and bearer API on loopback and falls back around an occupied port", async t => {
	const { app, sends } = fixture();
	const server = await startPhoneServer(app, 0);
	t.after(() => server.close());
	assert.equal(server.address.address, "127.0.0.1");
	const base = "http://127.0.0.1:" + server.address.port;
	const headers = { Authorization: "Bearer private" };
	assert.match(await (await fetch(base)).text(), /Phone/);
	assert.equal((await fetch(base + "/api/state")).status, 401);
	assert.equal((await (await fetch(base + "/api/state", { headers })).json()).project, "demo");
	const send = (text: string) => fetch(base + "/api/send", {
		method: "POST", headers, body: JSON.stringify({ text, mode: "steer" }),
	});
	assert.equal((await send("vexill")).status, 204);
	assert.equal(sends[0].text, "Vexel");
	assert.equal((await send("x".repeat(16384))).status, 413);
	const stream = await fetch(base + "/api/events?t=private");
	assert.equal(stream.headers.get("content-type"), "text/event-stream");
	const reader = stream.body!.getReader();
	assert.match(new TextDecoder().decode((await reader.read()).value), /event: snapshot/);
	await reader.cancel();
	const second = await startPhoneServer(fixture().app, server.address.port);
	t.after(() => second.close());
	assert.ok(second.address.port > server.address.port && second.address.port <= server.address.port + 5);
});

test("phone page ships a standalone script that parses", () => {
	const html = readFileSync(new URL("../phone/index.html", import.meta.url), "utf8");
	const script = html.match(/<script>([\s\S]+?)<\/script>/)?.[1];
	assert.ok(script);
	assert.doesNotThrow(() => new Function(script));
	assert.doesNotMatch(html, /<(script|link|img)[^>]+(?:src|href)=["']https?:/i);
});
