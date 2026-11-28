import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, mkdtempSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { openIndex, refreshIndex, searchIndex } from "../lib/session-index.ts";

const current = { id: "active" };
const one = "11111111-a";
const two = "22222222-b";
const ts = (n: number) => new Date(Date.UTC(2026, 0, 1, 0, n)).toISOString();
const jsonl = (...entries: unknown[]) => entries.map(entry => JSON.stringify(entry)).join("\n") + "\n";
const header = (id: string) => ({ type: "session", version: 3, id, cwd: "/projects/" + id, timestamp: ts(0) });
function msg(n: number, role: string, content: unknown, stopReason?: string) {
	return { type: "message", id: String(n), parentId: n === 1 ? null : String(n - 1),
		timestamp: ts(n), message: { role, content, timestamp: Date.parse(ts(n)), stopReason } };
}
const block = (text: string) => ({ type: "text", text });

async function fixture(t: TestContext) {
	const dir = mkdtempSync(join(tmpdir(), "session-index-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const logs = join(dir, "sessions", "--project--");
	mkdirSync(logs, { recursive: true });
	const db = await openIndex(dir);
	t.after(() => db.close());
	const first = join(logs, "first.jsonl");
	const second = join(logs, "second.jsonl");
	return { db, dir, first, second,
		refresh: () => refreshIndex(db, dir, current),
		search: (query: string) => searchIndex(db, current, { query }).text,
		read: (session: string) => searchIndex(db, current, { session }).text };
}

test("searches prompts, assistant text and tool previews while omitting private blocks and tool output", async t => {
	const f = await fixture(t);
	writeFileSync(f.first, jsonl(header(one),
		msg(1, "user", [block("Café build"), { type: "image", data: "imagepayload" }]),
		msg(2, "assistant", [block("Inspecting"), { type: "thinking", thinking: "secretthought" },
			{ type: "toolCall", name: "read", arguments: { path: "needle", padding: "x".repeat(210), after: "latearg" } }], "toolUse"),
		msg(3, "toolResult", [block("toolpayload")]), msg(4, "assistant", [block("Compiled")], "stop")));
	writeFileSync(f.second, jsonl(header(two), msg(5, "user", "Build again"), msg(6, "assistant", [block("Rebuilt")])));
	await f.refresh();
	assert.match(f.search("cafe"), /11111111 · 2026-01-01 · 11111111-a · user · \[Café\]/);
	assert.match(f.search("compiled"), /assistant · \[Compiled\]/);
	assert.match(f.search("read needle"), /tool · \[read\]/);
	assert.match(f.search("inspecting"), /Inspecting/i);
	for (const secret of ["imagepayload", "secretthought", "toolpayload", "latearg"]) assert.equal(f.search(secret), "No matches.");
	assert.match(f.search("build").split("\n")[0], /^22222222/);
	assert.equal(f.read("1111"), "user: Café build\n\nassistant: Compiled");
	assert.equal(statSync(join(f.dir, "llh-sessions.sqlite")).mode & 0o777, 0o600);
});

test("skips unchanged files and resumes at the committed UTF-8 byte offset after a partial write", async t => {
	const f = await fixture(t);
	const before = jsonl(header(one), msg(1, "user", "Résumé 東京"));
	writeFileSync(f.first, before);
	writeFileSync(f.second, jsonl(header(two)));
	await f.refresh();
	assert.deepEqual(await f.refresh(), { filesRead: 0, bytesParsed: 0 });
	const offset = () => f.db.prepare("SELECT offset FROM files WHERE path=?").get(f.first)?.offset;
	assert.equal(offset(), Buffer.byteLength(before));
	const after = Buffer.from(jsonl(msg(2, "assistant", [block("Résumé 🎹 coda")])));
	const split = after.indexOf("🎹") + 2;
	appendFileSync(f.first, after.subarray(0, split));
	await f.refresh();
	assert.equal(offset(), Buffer.byteLength(before));
	appendFileSync(f.first, after.subarray(split));
	assert.deepEqual(await f.refresh(), { filesRead: 1, bytesParsed: after.length });
	assert.equal(offset(), statSync(f.first).size);
	assert.match(f.search("coda"), /🎹 \[coda\]/);
	assert.equal(f.db.prepare("SELECT count(*) AS n FROM msgs").get()?.n, 2);
});

test("replaces smaller, same-size, larger, and atomically replaced files, then prunes deleted logs", async t => {
	const f = await fixture(t);
	writeFileSync(f.first, jsonl(header(one), msg(1, "user", "old ".repeat(60))));
	await f.refresh();
	for (const word of ["short", "equal", "longer".repeat(60)]) {
		writeFileSync(f.first, jsonl(header(one), msg(1, "user", word)));
		await f.refresh();
		assert.equal(f.db.prepare("SELECT text FROM msgs").all().map(r => r.text).join(), word);
	}
	writeFileSync(f.second, jsonl(header(two), msg(2, "user", "replacement")));
	renameSync(f.second, f.first);
	await f.refresh();
	assert.equal(f.read(one), "Session not found.");
	assert.equal(f.read(two), "user: replacement");
	rmSync(f.first);
	await f.refresh();
	assert.equal(f.search("replacement"), "No matches.");
});

test("excludes active ID and file, including a resumed session already in the shared index", async t => {
	const f = await fixture(t);
	writeFileSync(f.first, jsonl(header(one), msg(1, "user", "indexed")));
	writeFileSync(f.second, jsonl(header(two), msg(2, "user", "hidden")));
	const resumed = { id: two, path: f.first };
	await refreshIndex(f.db, f.dir, resumed);
	assert.equal(f.db.prepare("SELECT count(*) AS n FROM msgs").get()?.n, 0);
	await f.refresh();
	for (const params of [{}, { session: two }, { query: "hidden" }, { session: one }]) {
		assert.doesNotMatch(searchIndex(f.db, resumed, params).text, /hidden|indexed|22222222|11111111/);
	}
});

test("quotes literal query words, resolves prefixes and lists recent sessions by name or first prompt", async t => {
	const f = await fixture(t);
	writeFileSync(f.first, jsonl(header(one), msg(1, "user", "NEAR bat code"), msg(2, "assistant", [block("Done")]),
		msg(3, "user", "Second prompt"), msg(4, "assistant", [block("Second answer")])));
	writeFileSync(f.second, jsonl(header(two), { type: "session_info", timestamp: ts(5), name: "Named run" }));
	await f.refresh();
	assert.match(f.search('"NEAR* -(bat "code'), /11111111/);
	assert.equal(f.search('"* -('), "Enter a word to search for.");
	assert.equal(f.read("111"), "user: NEAR bat code\n\nassistant: Done\n\nuser: Second prompt\n\nassistant: Second answer");
	assert.equal(f.read("%"), "Session not found.");
	const recent = searchIndex(f.db, current);
	assert.deepEqual(recent.rows.map(r => r.id), [two, one]);
	assert.match(recent.rows[0].label, /Named run/);
	assert.match(recent.rows[1].label, /NEAR bat code/);
});

test("shared short IDs report ambiguity and accept the full ID from a picker", async t => {
	const f = await fixture(t);
	writeFileSync(f.first, jsonl(header("12345678-a"), msg(1, "user", "first")));
	writeFileSync(f.second, jsonl(header("12345678-b"), msg(1, "user", "second")));
	await f.refresh();
	assert.match(f.read("12345678"), /Ambiguous.*12345678-a.*12345678-b/);
	assert.equal(f.read("12345678-b"), "user: second");
});

test("caps row text, summaries, result counts, transcript length and UTF-8 output", async t => {
	const f = await fixture(t);
	const text = "sample " + "猫".repeat(6200);
	writeFileSync(f.first, jsonl(header(one), ...Array.from({ length: 30 }, (_, i) => msg(i + 1, "user", text))));
	await f.refresh();
	const query = { query: "sample", limit: 100 };
	assert.equal(searchIndex(f.db, current, { query: "sample" }).rows.length, 8);
	const hits = searchIndex(f.db, current, query);
	assert.equal(hits.rows.length, 25);
	assert.ok(Buffer.byteLength(hits.text) <= 8192);
	assert.ok(!hits.text.includes("�"));
	assert.ok(Buffer.byteLength(f.read(one)) <= 8192);
	assert.ok(f.read(one).length <= 6000);
	assert.equal(f.db.prepare("SELECT max(length(text)) AS n FROM msgs").get()?.n, 4000);
	assert.equal(searchIndex(f.db, current).text.split(" · ").at(-1)?.length, 80);
	await refreshIndex(f.db, f.dir, current, true);
	assert.equal(f.db.prepare("SELECT count(*) AS n FROM msgs").get()?.n, 30);
});

test("copies with the same Pi ID stay separate and deleting one keeps the other searchable", async t => {
	const f = await fixture(t);
	writeFileSync(f.first, jsonl(header(one), msg(1, "user", "Earlier copy")));
	writeFileSync(f.second, jsonl(header(one), msg(2, "user", "Later copy")));
	await f.refresh();
	assert.equal(f.read(one), "user: Later copy");
	assert.equal(searchIndex(f.db, current, { session: one }, f.first).text, "user: Earlier copy");
	assert.equal(searchIndex(f.db, current, { query: "copy" }).rows.length, 2);
	rmSync(f.second);
	await f.refresh();
	assert.equal(f.read(one), "user: Earlier copy");
});

test("an interrupted rebuild rolls back the cursor and messages together", async t => {
	const f = await fixture(t);
	writeFileSync(f.first, jsonl(header(one), msg(1, "user", "Original")));
	await f.refresh();
	const originalSize = statSync(f.first).size;
	appendFileSync(f.first, jsonl(msg(2, "user", "Added")));
	await assert.rejects(refreshIndex(f.db, f.dir, current, true, AbortSignal.abort()), { name: "AbortError" });
	assert.equal(f.read(one), "user: Original");
	assert.equal(f.db.prepare("SELECT offset FROM files").get()?.offset, originalSize);
	await f.refresh();
	assert.equal(f.read(one), "user: Original\n\nuser: Added");
});
