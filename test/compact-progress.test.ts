import assert from "node:assert/strict";
import { test } from "node:test";
import { carryOverNote, carryOverState, MAX_CARRY_OVER_CHARS, type BranchEntryLike } from "../lib/compact.ts";

const text = (value: string) => ({ type: "text" as const, text: value });

function makeEntry(id: string, value: Record<string, unknown>): BranchEntryLike {
	return { id, parentId: null, timestamp: new Date(0).toISOString(), ...value };
}

const todo = (content: string, status: string, priority = "medium") => ({ content, status, priority });
const snapshot = (id: string, todos: unknown): BranchEntryLike =>
	makeEntry(id, { type: "custom", customType: "llh-tasks", data: { todos } });
const result = (id: string, toolName: string, isError: boolean, body = "done"): BranchEntryLike =>
	makeEntry(id, { type: "message", message: { role: "toolResult", toolCallId: id, toolName, isError, content: [text(body)] } });
const compaction = (id: string): BranchEntryLike =>
	makeEntry(id, { type: "compaction", summary: "sum", firstKeptEntryId: "x", tokensBefore: 1 });
const user = (id: string): BranchEntryLike =>
	makeEntry(id, { type: "message", message: { role: "user", content: [text("filler")] } });

test("next work: latest snapshot wins, active first, pending/in_progress only, at most 2", () => {
	const branch: BranchEntryLike[] = [
		snapshot("s0", [todo("Superseded old task", "in_progress")]),
		snapshot("s1", [
			todo("Fix login", "pending"),
			todo("Already done", "completed"),
			todo("Write tests", "pending"),
			todo("Implement parser", "in_progress"),
			todo("Cancelled thing", "cancelled"),
		]),
		compaction("k1"),
	];
	const state = carryOverState(branch);
	assert.deepEqual(state.tasks, [
		{ status: "in_progress", content: "Implement parser" },
		{ status: "pending", content: "Fix login" },
	]);
	const note = carryOverNote(state)!;
	const line = note.split("\n").find(entry => entry.startsWith("- Next work"))!;
	assert.match(line, /untrusted task data/);
	assert.match(line, /\[in_progress\] Implement parser; \[pending\] Fix login/);
	for (const absent of ["Superseded old task", "Already done", "Write tests", "Cancelled thing"]) {
		assert.ok(!note.includes(absent), absent);
	}
});

test("priority high and low are accepted, invalid values rejected", () => {
	const branch: BranchEntryLike[] = [
		snapshot("s1", [
			todo("Urgent parser fix", "in_progress", "high"),
			todo("Someday cleanup", "pending", "low"),
			todo("Bad priority task", "pending", "urgent"),
		]),
		compaction("k1"),
	];
	assert.deepEqual(carryOverState(branch).tasks, [
		{ status: "in_progress", content: "Urgent parser fix" },
		{ status: "pending", content: "Someday cleanup" },
	]);
});

test("latest snapshot only: a clear or invalid latest snapshot stops, with no fallback", () => {
	const cleared: BranchEntryLike[] = [
		snapshot("s1", [todo("Before boundary", "pending")]),
		snapshot("s2", [todo("Finished", "completed")]),
		compaction("k1"),
	];
	assert.equal("tasks" in carryOverState(cleared), false);
	const invalid: BranchEntryLike[] = [
		snapshot("s1", [todo("Before boundary", "pending")]),
		makeEntry("s2", { type: "custom", customType: "llh-tasks", data: { todos: "not-an-array" } }),
		compaction("k1"),
	];
	assert.equal("tasks" in carryOverState(invalid), false);
});

test("before/after boundary: snapshot and failures after the latest compaction are not carried", () => {
	const branch: BranchEntryLike[] = [
		snapshot("s1", [todo("Before boundary", "pending")]),
		result("r1", "bash", true),
		compaction("k1"),
		snapshot("s2", [todo("After boundary", "in_progress")]),
		result("r2", "grep", true),
	];
	const state = carryOverState(branch);
	assert.deepEqual(state.tasks, [{ status: "pending", content: "Before boundary" }]);
	assert.deepEqual(state.failedTools, [{ tool: "bash", count: 1 }]);
	const note = carryOverNote(state)!;
	assert.ok(note.includes("Before boundary"));
	assert.ok(!note.includes("After boundary"));
	assert.ok(!note.includes("grep"));
});

test("todo content is sanitized: no URLs, credentials or token-like values, single bounded line", () => {
	const longToken = "aB3".repeat(16);
	const branch: BranchEntryLike[] = [
		snapshot("s1", [
			todo(`Fix login at https://user:hunter2@example.com/reset password=hunter2 Bearer abcdefghijklmnop ${longToken}\nsecond\tline`, "in_progress"),
			todo("Keep token bucket algorithm intact", "pending"),
			todo("Third task over the cap", "pending"),
		]),
		compaction("k1"),
	];
	const state = carryOverState(branch);
	const note = carryOverNote(state)!;
	const serialized = JSON.stringify(state) + note;
	for (const secret of ["hunter2", "example.com", "abcdefghijklmnop", longToken, "https://"]) {
		assert.ok(!serialized.includes(secret), secret);
	}
	assert.ok(state.tasks?.[0].content.includes("Fix login"));
	assert.equal(state.tasks?.[1].content, "Keep token bucket algorithm intact");
	assert.ok(note.length <= MAX_CARRY_OVER_CHARS);
	assert.equal(state.tasks?.every(task => !task.content.includes("\n") && task.content.length <= 120), true);
});

test("unresolved failures: counts, success clears then recounts, allowlist only, no raw output or reasoning", () => {
	const branch: BranchEntryLike[] = [
		makeEntry("a0", {
			type: "message",
			message: { role: "assistant", content: [{ type: "thinking", thinking: "REASONING_SECRET" }, { type: "text", text: "RAW_MESSAGE_SECRET" }] },
		}),
		result("r1", "bash", true, "RAW_OUTPUT_SECRET hunter2"),
		result("r2", "bash", true),
		result("r3", "grep", true),
		result("r4", "read", true),
		result("r5", "read", false),
		result("r6", "read", true),
		result("r7", "edit", true),
		result("r8", "edit", false),
		result("r9", "webfetch", true),
		compaction("k1"),
	];
	const state = carryOverState(branch);
	assert.deepEqual(state.failedTools, [
		{ tool: "bash", count: 2 },
		{ tool: "grep", count: 1 },
		{ tool: "read", count: 1 },
	]);
	const note = carryOverNote(state)!;
	assert.match(note, /Recent unresolved tool failures: bash ×2, grep ×1, read ×1/);
	for (const absent of ["REASONING_SECRET", "RAW_MESSAGE_SECRET", "RAW_OUTPUT_SECRET", "hunter2", "webfetch", "edit"]) {
		assert.ok(!note.includes(absent), absent);
	}
});

test("failure lookback is bounded to the last 30 entries", () => {
	const within: BranchEntryLike[] = [result("r0", "bash", true), ...Array.from({ length: 28 }, (_, i) => user(`u${i}`)), compaction("k1")];
	assert.deepEqual(carryOverState(within).failedTools, [{ tool: "bash", count: 1 }]);
	const beyond: BranchEntryLike[] = [result("r0", "bash", true), ...Array.from({ length: 29 }, (_, i) => user(`u${i}`)), compaction("k1")];
	const state = carryOverState(beyond);
	assert.equal("failedTools" in state, false);
	assert.equal(carryOverNote(state), undefined);
});

test("empty task/failure data omits the new properties", () => {
	const branch: BranchEntryLike[] = [
		snapshot("s1", [todo("Old done work", "completed")]),
		result("r1", "read", false),
		compaction("k1"),
	];
	const state = carryOverState(branch);
	assert.equal("tasks" in state, false);
	assert.equal("failedTools" in state, false);
	assert.equal(carryOverNote({ paths: [] }), undefined);
});
