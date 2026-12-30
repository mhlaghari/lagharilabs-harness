import assert from "node:assert/strict";
import { test } from "node:test";
import meter from "../extensions/meter.ts";
import { httpErrorText, requestBytes } from "../lib/meter.ts";

test("a model address that is not a URL (claude-bridge) does not crash the link probe", async () => {
	const handlers = new Map<string, (event: unknown, ctx: unknown) => Promise<void>>();
	const readings: { link?: unknown }[] = [];
	meter({
		on: (name: string, handler: (event: unknown, ctx: unknown) => Promise<void>) => handlers.set(name, handler),
		events: { emit: (_name: string, reading: { link?: unknown }) => readings.push(reading) },
	} as unknown as Parameters<typeof meter>[0]);
	await handlers.get("model_select")!({}, { mode: "tui", hasUI: false, model: { baseUrl: "claude-bridge" } });
	await new Promise((resolve) => setImmediate(resolve));
	assert.equal(readings.length, 1);
	assert.equal(readings[0].link, undefined);
});

test("error chips include the retry and describe slow uploads and busy queues", () => {
	assert.equal(httpErrorText(408, 2), "HTTP 408 · retry 2 · slow upload");
	assert.equal(httpErrorText(429, 1), "HTTP 429 · retry 1 · busy");
	for (const status of [400, 403, 503]) assert.equal(httpErrorText(status, 3), `HTTP ${status} · retry 3`);
	assert.equal(httpErrorText(200, 0), undefined);
	assert.equal(httpErrorText(undefined, 0), undefined);
});

test("counts serialized UTF-8 bytes with Arabic, emoji and JSON escapes", () => {
	assert.equal(requestBytes({ input: "مرحبا🚀" }), 26);
	assert.equal(requestBytes({ input: "a\nb" }), 16);
});
