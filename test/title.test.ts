import assert from "node:assert/strict";
import { test } from "node:test";
import { cleanTitle, fallbackTitle, generateTitle } from "../lib/title.ts";

const local = { provider: "ollama", model: "tiny" };
const providers = ["ollama"];

test("cleans first line, quotes, markdown, terminal controls and trailing period", () => {
	assert.equal(cleanTitle('## “**Fix login redirect.**”\nA second line'), "Fix login redirect");
	assert.equal(cleanTitle('Fix [login](https://example.com) **redirect**.'), "Fix login redirect");
	assert.equal(cleanTitle('\x1b[31mFix login redirect\x1b[0m'), "Fix login redirect");
	assert.equal(cleanTitle("Fix the " + "x".repeat(80)), "Fix the " + "x".repeat(52));
});

test("empty answers, punctuation and preambles use the fallback", () => {
	for (const reply of ["", '""', "...", "Here is the title", "Title: Fix broken cache", "!!! --- ???"]) {
		assert.equal(cleanTitle(reply), "");
	}
});

test("fallback takes the first six prompt words after removing code, paths and URLs", () => {
	const prompt = "Fix `lookup()` ./src/a.ts the https://example.com broken\n```ts\nconst x = 3;\n```\ncache refresh after startup";
	assert.equal(fallbackTitle(prompt), "Fix the broken cache refresh after");
	assert.equal(fallbackTitle("src/a.ts \n`abc`"), "Untitled coding task");
	assert.equal(fallbackTitle("تحسين سرعة البحث"), "تحسين سرعة البحث");
});

test("a cloud or absent first candidate makes zero calls, even with a local second candidate", async () => {
	let calls = 0;
	const complete = async () => { calls++; return "Unexpected model title"; };
	for (const candidates of [[], [{ provider: "cloud", model: "tiny" }, local]]) {
		assert.equal(await generateTitle("Fix the cache", candidates, providers, complete), "Fix the cache");
	}
	assert.equal(calls, 0);
});

test("sends the first 1500 characters to the first local model once", async () => {
	let calls = 0;
	const prompt = "😀".repeat(1600);
	const title = await generateTitle(prompt, [local, local], providers, async (candidate, input) => {
		calls++;
		assert.equal(candidate, local);
		assert.equal(input, "😀".repeat(1500));
		return '"Fix the cache."\nExtra text';
	});
	assert.equal(calls, 1);
	assert.equal(title, "Fix the cache");
});

test("model errors, junk, and a stalled response fall back locally", async () => {
	const prompt = "Fix the cache";
	assert.equal(await generateTitle(prompt, [local], providers, async () => { throw new Error("offline"); }), prompt);
	assert.equal(await generateTitle(prompt, [local], providers, async () => "???"), prompt);
	let requestSignal: AbortSignal | undefined;
	assert.equal(await generateTitle(prompt, [local], providers, async (_candidate, _input, signal) => {
		requestSignal = signal;
		return new Promise(() => {});
	}, 5), prompt);
	assert.equal(requestSignal?.aborted, true);
});
