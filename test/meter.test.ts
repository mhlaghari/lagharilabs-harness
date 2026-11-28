import assert from "node:assert/strict";
import { test } from "node:test";
import { httpErrorText, requestBytes } from "../lib/meter.ts";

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
