import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { pruneSpills, spillResult } from "../lib/spill.ts";

const text = (text: string) => ({ type: "text" as const, text });
const image = { type: "image" as const, mimeType: "image/png", data: "AAAA" };
const event = { toolName: "lookup", toolCallId: "call", content: [text("abc")], isError: false };

function temp(t: TestContext) {
	const dir = mkdtempSync(join(tmpdir(), "llh-spill-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	return dir;
}

test("under or exactly at the byte threshold leaves the result alone", t => {
	const dir = temp(t);
	for (const thresholdBytes of [3, 4]) assert.equal(spillResult(dir, "s", event, { thresholdBytes }), undefined);
	assert.deepEqual(readdirSync(dir), []);
});

test("built-ins and exempt tools keep the complete result", t => {
	const dir = temp(t);
	for (const toolName of ["read", "bash", "edit", "write", "grep", "find", "ls", "powershell", "lookup"]) {
		assert.equal(spillResult(dir, "s", { ...event, toolName }, { thresholdBytes: 0, exempt: ["lookup"] }), undefined);
	}
	assert.deepEqual(readdirSync(dir), []);
});

test("writes full private text and shows just the preview, preserving images, error and structured output", t => {
	const dir = temp(t);
	const first = "abc" + "x".repeat(16384);
	const last = "xyz";
	const content = [image, text(first), image, text(last), image];
	const structuredContent = { count: 5 };
	const result = spillResult(dir, "s", { ...event, content, isError: true, structuredContent }, { headChars: 3, tailChars: 3 });
	const path = join(dir, "s", "lookup-call.txt");
	assert.equal(readFileSync(path, "utf8"), first + "\n" + last);
	assert.equal(statSync(path).mode & 0o777, 0o600);
	assert.equal(result?.isError, true);
	assert.equal(result.structuredContent, structuredContent);
	assert.deepEqual(result.content, [
		image, text(`abc\n[… 17 KB cut. Full output: ${path}. Read it with the read tool and offset/limit if you need more.]\n`),
		image, text("xyz"), image,
	]);
	assert.deepEqual(content, [image, text(first), image, text(last), image]);
});

test("UTF-8 bytes trigger a spill and emoji preview boundaries stay intact", t => {
	const dir = temp(t);
	const full = "🚀مرحبا🚀";
	const result = spillResult(dir, "s", { ...event, content: [text(full)] }, { thresholdBytes: 10, headChars: 1, tailChars: 1 });
	assert.equal(readFileSync(join(dir, "s", "lookup-call.txt"), "utf8"), full);
	const preview = result?.content?.[0];
	assert.ok(preview?.type === "text" && preview.text.startsWith("🚀\n") && preview.text.endsWith("\n🚀"));
});

test("nested and reused call IDs keep both files readable", t => {
	const dir = temp(t);
	const nested = { ...event, toolCallId: "parent/0" };
	for (const value of ["first", "second"]) {
		spillResult(dir, "s", { ...nested, content: [text(value)] }, { thresholdBytes: 1 });
	}
	const session = join(dir, "s");
	assert.deepEqual(readdirSync(session).map(name => readFileSync(join(session, name), "utf8")).sort(), ["first", "second"]);
	assert.equal(readFileSync(join(session, "lookup-parent%2F0.txt"), "utf8"), "first");
});

test("retention removes only old session directories", t => {
	const dir = temp(t);
	for (const name of ["old", "current"]) {
		mkdirSync(join(dir, name));
		writeFileSync(join(dir, name, "out.txt"), "text");
	}
	writeFileSync(join(dir, "unrelated"), "");
	utimesSync(join(dir, "old"), 0, 0);
	pruneSpills(dir);
	assert.equal(existsSync(join(dir, "old")), false);
	assert.deepEqual(readdirSync(dir).sort(), ["current", "unrelated"]);
});
