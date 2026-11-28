import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { checkDraft, extractDrafts } from "../lib/voice-check.ts";

const rules = JSON.parse(readFileSync(new URL("../personas/marketing/persona.json", import.meta.url), "utf-8")).voiceCheck;

test("a brand-style draft passes", () => {
	const draft = "OpenAI loses $1.22 for every $1 it earns.\n\nRoute by task class.\n\nSource: https://example.com/report\n\nWhat share of your tokens could move local this week?\n\n#LocalAI #SovereignAI #LLMOps";
	assert.deepEqual(checkDraft(draft, rules), []);
});

test("hype, a private name and a question hook fail", () => {
	const issues = checkDraft("Is the moat gone?\n\nThis game-changer at Acme is much cheaper!", { ...rules, privateNames: ["Acme"] });
	assert.ok(issues.some((s) => s.includes("game-changer")));
	assert.ok(issues.some((s) => s.includes("Acme")));
	assert.ok(issues.some((s) => s.includes("hook is a question")));
	assert.ok(issues.some((s) => s.includes("exclamation")));
});

test("extractDrafts finds fenced draft blocks only", () => {
	assert.deepEqual(extractDrafts("x\n```draft\nhello\n```\n```ts\ncode\n```"), ["hello"]);
});
