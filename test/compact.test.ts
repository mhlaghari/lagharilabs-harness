import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { ContextUsage, ExtensionAPI } from "@earendil-works/pi-coding-agent";
import {
	carryOverNote, carryOverState, compactConfig, ContextRelief, injectCarryOver,
	type BranchEntryLike, MAX_CARRY_OVER_CHARS,
} from "../lib/compact.ts";

const root = mkdtempSync(join(tmpdir(), "llh-compact-"));
const agentDir = join(root, "agent");
const project = join(root, "project");
mkdirSync(agentDir, { recursive: true });
mkdirSync(project, { recursive: true });
const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
process.env.PI_CODING_AGENT_DIR = agentDir;
const { default: compactExtension } = await import("../extensions/compact.ts");

test.after(() => {
	if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
	else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
	rmSync(root, { recursive: true, force: true });
});

interface TestMessage {
	role: string;
	content?: unknown;
	toolCallId?: string;
	toolName?: string;
	isError?: boolean;
	timestamp?: number;
	summary?: string;
	[key: string]: unknown;
}

const text = (value: string) => ({ type: "text" as const, text: value });

function toolResult(id: string, toolName: string, body: string, extra: Partial<TestMessage> = {}): TestMessage {
	return { role: "toolResult", toolCallId: id, toolName, content: [text(body)], isError: false, timestamp: 1, ...extra };
}

function imageResult(id: string): TestMessage {
	return { role: "toolResult", toolCallId: id, toolName: "read", content: [{ type: "image", data: "AAAA", mimeType: "image/png" }], isError: false, timestamp: 1 };
}

function big(id: string, bytes: number): TestMessage {
	return toolResult(id, "read", "x".repeat(bytes));
}

function sentText(message: unknown): string {
	const content = (message as TestMessage).content as { type: string; text: string }[];
	return content.map(block => block.text).join("");
}

function count(haystack: string, needle: string): number {
	return haystack.split(needle).length - 1;
}

test("config fills defaults and clamps every number", () => {
	assert.deepEqual(compactConfig(undefined), { enabled: true, toolBudgetBytes: 64000, keepRecent: 6 });
	assert.deepEqual(compactConfig({ enabled: false, toolBudgetBytes: 1, keepRecent: -3 }), { enabled: false, toolBudgetBytes: 2048, keepRecent: 0 });
	assert.deepEqual(compactConfig({ toolBudgetBytes: 999_999_999, keepRecent: 1e9 }), { enabled: true, toolBudgetBytes: 8 * 1024 * 1024, keepRecent: 100 });
	assert.deepEqual(compactConfig({ toolBudgetBytes: Number.POSITIVE_INFINITY, keepRecent: 2.9 }), { enabled: true, toolBudgetBytes: 64000, keepRecent: 2 });
});

test("relief starts only above the byte budget", () => {
	const relief = new ContextRelief();
	relief.configure(compactConfig({ toolBudgetBytes: 64000, keepRecent: 0 }));
	assert.equal(relief.relieve([big("a", 64000)]).changed, false);
	const over = relief.relieve([big("a", 64001)]);
	assert.equal(over.changed, true);
	assert.ok(Buffer.byteLength(sentText(over.messages[0])) <= 32000);
});

test("condenses the oldest large outputs down to half the budget", () => {
	const relief = new ContextRelief();
	relief.configure(compactConfig({ toolBudgetBytes: 64000, keepRecent: 0 }));
	const messages = [1, 2, 3, 4].map(n => big(`t${n}`, 20000));
	const result = relief.relieve(messages);
	const trimmed = result.messages.filter(message => sentText(message).includes("bytes omitted"));
	assert.equal(trimmed.length, 3);
	const remaining = result.messages.reduce((sum, message) => sum + Buffer.byteLength(sentText(message)), 0);
	assert.ok(remaining <= 32000, String(remaining));
});

test("small outputs are not condensed when none is large", () => {
	const relief = new ContextRelief();
	relief.configure(compactConfig({ toolBudgetBytes: 2048, keepRecent: 0 }));
	const messages = Array.from({ length: 20 }, (_, i) => toolResult(`s${i}`, "bash", "y".repeat(200)));
	assert.equal(relief.relieve(messages).changed, false);
});

test("keeps ids, errors, images, other messages and the newest tool results", () => {
	const relief = new ContextRelief();
	relief.configure(compactConfig({ toolBudgetBytes: 64000, keepRecent: 6 }));
	const system: TestMessage = { role: "system", content: "prompt", timestamp: 1 };
	const user: TestMessage = { role: "user", content: "do it", timestamp: 2 };
	const assistant: TestMessage = { role: "assistant", content: [{ type: "toolCall", id: "call-1", name: "read", arguments: {} }], timestamp: 3 };
	const oldText = Array.from({ length: 6 }, (_, i) => big(`old-${i}`, 12000));
	const image = imageResult("image-1");
	const failure = toolResult("error-1", "bash", "boom", { isError: true });
	const recent = [
		toolResult("new-1", "read", "z".repeat(100000)),
		...Array.from({ length: 5 }, (_, i) => toolResult(`new-${i + 2}`, "grep", "small")),
	];
	const messages = [system, user, assistant, ...oldText, image, failure, ...recent];
	const result = relief.relieve(messages);

	const ids = result.messages.filter(message => message.role === "toolResult").map(message => message.toolCallId);
	assert.deepEqual(ids, ["old-0", "old-1", "old-2", "old-3", "old-4", "old-5", "image-1", "error-1", "new-1", "new-2", "new-3", "new-4", "new-5", "new-6"]);
	assert.equal(result.messages[0], system);
	assert.equal(result.messages[1], user);
	assert.equal(result.messages[2], assistant);
	assert.equal(result.messages.find(message => message.toolCallId === "image-1"), image);
	assert.equal(result.messages.find(message => message.toolCallId === "error-1"), failure);
	for (const message of recent) assert.equal(result.messages.find(candidate => candidate.toolCallId === message.toolCallId), message);
	// The image block is still there, untouched.
	assert.deepEqual((result.messages.find(message => message.toolCallId === "image-1") as TestMessage).content, image.content);
});

test("UTF-8 byte counts are exact and surrogate pairs are never split", () => {
	const relief = new ContextRelief();
	relief.configure(compactConfig({ toolBudgetBytes: 2048, keepRecent: 0 }));
	const original = "🚀a".repeat(3000);
	const result = relief.relieve([toolResult("utf", "bash", original)]);
	const trimmed = sentText(result.messages[0]);
	assert.ok(!trimmed.includes("\uFFFD"));
	const marker = trimmed.indexOf("\n\n[…");
	const head = trimmed.slice(0, marker);
	const tailStart = trimmed.indexOf("]\n\n", marker) + 3;
	const tail = trimmed.slice(tailStart);
	assert.ok(original.startsWith(head));
	assert.ok(original.endsWith(tail));
	const omitted = Number(/\[… (\d+) bytes omitted\./.exec(trimmed)?.[1]);
	assert.equal(omitted, Buffer.byteLength(original) - Buffer.byteLength(head) - Buffer.byteLength(tail));
	const lastHead = head.charCodeAt(head.length - 1);
	assert.ok(!(lastHead >= 0xd800 && lastHead <= 0xdbff));
	const firstTail = tail.charCodeAt(0);
	assert.ok(!(firstTail >= 0xdc00 && firstTail <= 0xdfff));
});

test("the request is a copy: originals are not mutated", () => {
	const relief = new ContextRelief();
	relief.configure(compactConfig({ toolBudgetBytes: 64000, keepRecent: 0 }));
	const messages = [big("a", 40000), big("b", 40000)];
	for (const message of messages) {
		Object.freeze(message.content);
		Object.freeze(message);
	}
	const before = structuredClone(messages);
	const result = relief.relieve(messages);
	assert.notEqual(result.messages, messages);
	assert.deepEqual(messages, before);
	assert.notEqual(result.messages[0], messages[0]);
});

test("trimmed choices stay identical as the context grows", () => {
	const relief = new ContextRelief();
	relief.configure(compactConfig({ toolBudgetBytes: 64000, keepRecent: 0 }));
	const a = big("a", 40000);
	const b = big("b", 40000);
	const first = relief.relieve([a, b]);
	const second = relief.relieve([a, b, big("c", 40000), big("d", 40000)]);
	assert.equal(sentText(second.messages[0]), sentText(first.messages[0]));
	assert.equal(sentText(second.messages[1]), sentText(first.messages[1]));
	assert.equal((a.content as { text: string }[])[0].text, "x".repeat(40000));
});

test("changed same-length output or reused toolCallId never substitutes stale content", () => {
	const relief = new ContextRelief();
	relief.configure(compactConfig({ toolBudgetBytes: 64000, keepRecent: 0 }));
	const firstA = toolResult("same", "read", "a".repeat(40000));
	const firstB = toolResult("other", "read", "b".repeat(40000));
	const initial = relief.relieve([firstA, firstB]);
	assert.equal(initial.changed, true);
	assert.ok(sentText(initial.messages[0]).startsWith("aaaa"));

	// Same toolCallId and exact same byte length, but different content.
	const replacedSameLen = toolResult("same", "read", "z".repeat(40000));
	const afterReplace = relief.relieve([replacedSameLen, firstB]);
	assert.equal(sentText(afterReplace.messages[0]), "z".repeat(40000));
	assert.ok(sentText(afterReplace.messages[1]).startsWith("bbbb"));

	// Reused toolCallId in the same request with two distinct outputs.
	relief.reset();
	const dup1 = toolResult("dup", "read", "p".repeat(50000));
	const dup2 = toolResult("dup", "read", "q".repeat(25000));
	const dupFirst = relief.relieve([dup1, dup2]);
	assert.equal(dupFirst.changed, true);
	assert.ok(sentText(dupFirst.messages[0]).startsWith("pppp"));
	assert.ok(sentText(dupFirst.messages[0]).includes("bytes omitted"));
	assert.equal(sentText(dupFirst.messages[1]), "q".repeat(25000));
	const dupSecond = relief.relieve([dup1, dup2]);
	assert.equal(sentText(dupSecond.messages[0]), sentText(dupFirst.messages[0]));
	assert.equal(sentText(dupSecond.messages[1]), "q".repeat(25000));
});

test("reset forgets remembered choices", () => {
	const relief = new ContextRelief();
	relief.configure(compactConfig({ toolBudgetBytes: 64000, keepRecent: 0 }));
	const messages = [big("a", 40000), big("b", 40000)];
	const first = relief.relieve(messages);
	assert.ok(relief.status().savedBytes > 0);
	relief.reset();
	assert.deepEqual(relief.status(), { trimmed: 0, savedBytes: 0, budgetBytes: 64000, keepRecent: 0 });
	const second = relief.relieve(messages);
	assert.deepEqual(second.messages.map(sentText), first.messages.map(sentText));
});

const entry = (id: string, value: Record<string, unknown>): BranchEntryLike =>
	({ id, parentId: null, timestamp: new Date(0).toISOString(), ...value });

function assistantEntry(id: string, ...calls: { id: string; name: string; args?: Record<string, unknown> }[]): BranchEntryLike {
	return entry(id, {
		type: "message",
		message: { role: "assistant", content: calls.map(call => ({ type: "toolCall", id: call.id, name: call.name, arguments: call.args ?? {} })) },
	});
}

function resultEntry(id: string, toolCallId: string, toolName: string, isError = false): BranchEntryLike {
	return entry(id, { type: "message", message: { role: "toolResult", toolCallId, toolName, isError, content: [text("done")] } });
}

const verifyData = (ok: boolean, digest: string | null = "a".repeat(40)) => ({
	digest, ok, at: 1, commands: [{ command: "npm test -- --secret-token", exitCode: ok ? 0 : 1, ms: 5 }],
});

function verifyEntry(id: string, ok: boolean, digest: string | null = "a".repeat(40)): BranchEntryLike {
	return entry(id, { type: "custom", customType: "harness-verify", data: verifyData(ok, digest) });
}

function compactionEntry(id: string): BranchEntryLike {
	return entry(id, { type: "compaction", summary: "sum", firstKeptEntryId: "x", tokensBefore: 1 });
}

test("carry-over pairs calls with successful results, keeps 8 unique paths and stops at the latest compaction", () => {
	const branch: BranchEntryLike[] = [
		assistantEntry("a1", { id: "c1", name: "edit", args: { path: "src/one.ts" } }),
		resultEntry("r1", "c1", "edit"),
		assistantEntry("a2", { id: "c2", name: "write", args: { file_path: "src/two.ts" } }),
		resultEntry("r2", "c2", "write"),
		assistantEntry("a3", { id: "c3", name: "edit", args: { path: "src/failed.ts" } }),
		resultEntry("r3", "c3", "edit", true),
		assistantEntry("a4", { id: "c4", name: "read", args: { path: "src/read.ts" } }),
		resultEntry("r4", "c4", "read"),
		assistantEntry("a5", { id: "c5", name: "edit", args: { path: "src/one.ts" } }),
		resultEntry("r5", "c5", "edit"),
		verifyEntry("v1", false, "b".repeat(40)),
		compactionEntry("k1"),
		assistantEntry("a6", { id: "c6", name: "edit", args: { path: "src/after.ts" } }),
		resultEntry("r6", "c6", "edit"),
		verifyEntry("v2", true),
	];
	const state = carryOverState(branch);
	assert.deepEqual(state.paths, ["src/two.ts", "src/one.ts"]);
	assert.deepEqual(state.verify, { ok: false, digest: "b".repeat(40) });
});

test("carry-over keeps only the last 8 paths", () => {
	const branch: BranchEntryLike[] = [];
	for (let i = 0; i < 10; i++) {
		branch.push(assistantEntry(`a${i}`, { id: `c${i}`, name: "write", args: { path: `src/p${i}.ts` } }));
		branch.push(resultEntry(`r${i}`, `c${i}`, "write"));
	}
	assert.deepEqual(carryOverState(branch).paths, Array.from({ length: 8 }, (_, i) => `src/p${i + 2}.ts`));
});

test("carry-over matches duplicate toolCallIds to preceding calls in order", () => {
	const branch: BranchEntryLike[] = [
		// Result before any call is ignored.
		resultEntry("r0", "dup", "edit"),
		// First call succeeds -> first.ts.
		assistantEntry("a1", { id: "dup", name: "edit", args: { path: "src/first.ts" } }),
		resultEntry("r1", "dup", "edit"),
		// Second call with same id fails -> skipped, and consumes its call.
		assistantEntry("a2", { id: "dup", name: "edit", args: { path: "src/failed.ts" } }),
		resultEntry("r2", "dup", "edit", true),
		// Non-edit call with same id consumes its call so the later edit matches properly.
		assistantEntry("a3", { id: "dup", name: "read", args: { path: "src/read.ts" } }),
		resultEntry("r3", "dup", "read"),
		// Two calls with the same id in one turn match results in FIFO order.
		assistantEntry(
			"a4",
			{ id: "dup", name: "write", args: { path: "src/second.ts" } },
			{ id: "dup", name: "edit", args: { path: "src/third.ts" } },
		),
		resultEntry("r4", "dup", "write"),
		resultEntry("r5", "dup", "edit", true),
		compactionEntry("k1"),
	];
	assert.deepEqual(carryOverState(branch).paths, ["src/first.ts", "src/second.ts"]);
});

test("carry-over sanitizes control characters and bounds filenames", () => {
	const branch: BranchEntryLike[] = [
		assistantEntry("a1", { id: "c1", name: "edit", args: { path: "\u0000\n\t\r" } }),
		resultEntry("r1", "c1", "edit"),
		assistantEntry("a2", { id: "c2", name: "write", args: { path: "src/clean\n\r\t\u001b[31m\u007f.ts" } }),
		resultEntry("r2", "c2", "write"),
		assistantEntry("a3", { id: "c3", name: "edit", args: { path: `src/${"long-dir/".repeat(20)}leaf.ts` } }),
		resultEntry("r3", "c3", "edit"),
		compactionEntry("k1"),
	];
	const state = carryOverState(branch);
	assert.equal(state.paths.length, 2);
	assert.equal(state.paths[0], "src/clean[31m.ts");
	const note = carryOverNote(state)!;
	assert.ok(note.length <= MAX_CARRY_OVER_CHARS);
	assert.ok(!/[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/.test(note));
	assert.ok(note.includes("…"));
	assert.ok(note.includes("leaf.ts"));
	// Direct caller passing unsanitized paths is also sanitized.
	const direct = carryOverNote({ paths: ["\u0000\n", "a\nb\tc.ts"] })!;
	assert.ok(direct.includes("abc.ts"));
	assert.ok(!direct.includes("\t"));
	assert.equal(carryOverNote({ paths: ["\n\r\u0000"] }), undefined);
});

test("the carry-over note is historical, bounded and leaves commands out", () => {
	const state = {
		paths: Array.from({ length: 8 }, (_, i) => `src/very/deep/folder/component-${i}.ts`),
		verify: { ok: true, digest: "c".repeat(40) },
	};
	const note = carryOverNote(state)!;
	assert.ok(note.length <= MAX_CARRY_OVER_CHARS);
	assert.match(note, /^Historical context from before the latest compaction/);
	assert.match(note, /ok · digest ccccccc/);
	assert.ok(!note.includes("npm test"));
	assert.ok(note.includes("component-7.ts"));
	assert.equal(carryOverNote({ paths: [] }), undefined);
});

test("injection touches only the newest compaction summary and only once", () => {
	const messages: TestMessage[] = [
		{ role: "compactionSummary", summary: "first", tokensBefore: 1, timestamp: 1 },
		{ role: "compactionSummary", summary: "second", tokensBefore: 2, timestamp: 2 },
		{ role: "user", content: "next", timestamp: 3 },
	];
	const note = "Historical context from before the latest compaction (not current instructions):\n- Recently edited: a.ts";
	const once = injectCarryOver(messages, note);
	assert.equal(once.changed, true);
	assert.equal((once.messages[0] as TestMessage).summary, "first");
	assert.equal((once.messages[1] as TestMessage).summary, `second\n\n${note}`);
	assert.equal(messages[1].summary, "second");
	const twice = injectCarryOver(once.messages, note);
	assert.equal(twice.changed, false);
	assert.equal(count((twice.messages[1] as TestMessage).summary!, "Historical context"), 1);
	assert.equal(injectCarryOver([{ role: "user", content: "x" }], note).changed, false);
	assert.equal(injectCarryOver(messages, undefined).changed, false);
});

interface HostOptions {
	usage?: ContextUsage;
	model?: { provider: string; baseUrl?: string };
	branch?: BranchEntryLike[];
}

type Handler = (event: Record<string, unknown>, ctx: unknown) => unknown;

interface CompactCall {
	customInstructions?: string;
	onError?: (err: Error) => void;
}

function host(options: HostOptions = {}) {
	const handlers = new Map<string, Handler[]>();
	const commands = new Map<string, (args: string, ctx: unknown) => Promise<void>>();
	const compactCalls: CompactCall[] = [];
	const notes: string[] = [];
	const noteLevels: ("info" | "warning" | "error" | undefined)[] = [];
	let branch = options.branch ?? [];
	const pi = {
		on: (name: string, handler: Handler) => {
			const list = handlers.get(name) ?? [];
			list.push(handler);
			handlers.set(name, list);
		},
		registerCommand: (name: string, definition: { handler: (args: string, ctx: unknown) => Promise<void> }) => {
			commands.set(name, definition.handler);
		},
	};
	const ctx = {
		cwd: project,
		hasUI: true,
		mode: "tui",
		model: options.model ?? { provider: "ollama", id: "m" },
		sessionManager: { getBranch: () => branch },
		ui: {
			notify: (message: string, level?: "info" | "warning" | "error") => {
				notes.push(message);
				noteLevels.push(level);
			},
			setStatus: () => {},
		},
		getContextUsage: () => options.usage,
		compact: (value: CompactCall) => compactCalls.push(value),
	};
	compactExtension(pi as unknown as ExtensionAPI);
	const fire = async (name: string, event: Record<string, unknown> = {}) => {
		let result: unknown;
		for (const handler of handlers.get(name) ?? []) {
			const value = await handler(event, ctx);
			if (value !== undefined) result = value;
		}
		return result;
	};
	return {
		fire,
		run: (name: string, args = "") => commands.get(name)!(args, ctx),
		compactCalls,
		notes,
		noteLevels,
		setBranch: (next: BranchEntryLike[]) => { branch = next; },
	};
}

const summaryMessage = (summary = "Earlier work."): TestMessage => ({ role: "compactionSummary", summary, tokensBefore: 100, timestamp: 1 });

test("carry-over is injected for a local model, not a remote one, and resets with the branch", async () => {
	const branch: BranchEntryLike[] = [
		assistantEntry("a1", { id: "c1", name: "edit", args: { path: "src/local.ts" } }),
		resultEntry("r1", "c1", "edit"),
		verifyEntry("v1", true),
		compactionEntry("k1"),
	];
	const local = host({ branch });
	await local.fire("session_start", { type: "session_start", reason: "startup" });
	const injected = await local.fire("context_with_system", { type: "context_with_system", messages: [summaryMessage(), { role: "user", content: "go", timestamp: 2 }] }) as { messages: TestMessage[] };
	const summary = injected.messages[0].summary!;
	assert.match(summary, /Historical context from before the latest compaction/);
	assert.match(summary, /src\/local\.ts/);
	assert.match(summary, /ok · digest aaaaaaa/);
	assert.ok(!summary.includes("npm test"));
	assert.equal(count(summary, "Historical context"), 1);
	// A second request in the same session produces the same single note.
	const again = await local.fire("context_with_system", { type: "context_with_system", messages: [summaryMessage(), { role: "user", content: "go", timestamp: 2 }] }) as { messages: TestMessage[] };
	assert.equal(count(again.messages[0].summary!, "Historical context"), 1);

	const remote = host({ branch, model: { provider: "openai" } });
	await remote.fire("session_start", { type: "session_start", reason: "startup" });
	assert.equal(await remote.fire("context_with_system", { type: "context_with_system", messages: [summaryMessage()] }), undefined);

	local.setBranch([]);
	await local.fire("session_tree", { type: "session_tree", newLeafId: null, oldLeafId: "k1" });
	assert.equal(await local.fire("context_with_system", { type: "context_with_system", messages: [summaryMessage()] }), undefined);
});

test("pressure relief and carry-over stay quiet below budget and when disabled", async () => {
	const branch: BranchEntryLike[] = [
		assistantEntry("a1", { id: "c1", name: "edit", args: { path: "src/local.ts" } }),
		resultEntry("r1", "c1", "edit"),
		verifyEntry("v1", true),
		compactionEntry("k1"),
	];
	const h = host({ branch });
	await h.fire("session_start", { type: "session_start", reason: "startup" });
	const small = Array.from({ length: 7 }, (_, i) => toolResult(`s${i}`, "read", "short"));
	assert.equal(await h.fire("context_with_system", { type: "context_with_system", messages: small }), undefined);

	writeFileSync(join(agentDir, "harness.json"), JSON.stringify({ compact: { enabled: false } }));
	try {
		await h.fire("session_start", { type: "session_start", reason: "startup" });
		const large = [summaryMessage(), ...Array.from({ length: 7 }, (_, i) => big(`l${i}`, 20000))];
		assert.equal(await h.fire("context_with_system", { type: "context_with_system", messages: large }), undefined);
		await h.run("compact-status");
		assert.match(h.notes.at(-1)!, /\(disabled\)/);
	} finally {
		rmSync(join(agentDir, "harness.json"), { force: true });
	}
});

test("compact-now asks for the work state, best-effort focus, and surfaces onError", async () => {
	const h = host();
	await h.run("compact-now", "the auth bug in login.ts");
	const call = h.compactCalls[0];
	const instructions = call.customInstructions!;
	for (const word of ["goals", "constraints", "decisions", "pending steps", "paths touched", "checks run", "failures"]) {
		assert.match(instructions, new RegExp(word));
	}
	assert.match(instructions, /auth bug in login\.ts/);
	assert.match(h.notes.at(-1)!, /Compaction requested · focus \(best-effort\): the auth bug/);
	assert.equal(typeof call.onError, "function");
	call.onError!(new Error("model offline"));
	assert.equal(h.notes.at(-1), "Compaction failed: model offline");
	assert.equal(h.noteLevels.at(-1), "error");
});

test("compact-status shows usage, saved bytes and derives last compaction across session and tree changes", async () => {
	const h = host({ usage: { tokens: 12345, contextWindow: 100000, percent: 12.345 } });
	await h.fire("session_start", { type: "session_start", reason: "startup" });
	await h.fire("session_compact", {
		type: "session_compact",
		compactionEntry: { summary: "s".repeat(50), tokensBefore: 90000, usage: { input: 100, output: 20 } },
		fromExtension: false,
		reason: "threshold",
		willRetry: false,
	});
	await h.fire("context_with_system", {
		type: "context_with_system",
		messages: [big("first", 64001), ...Array.from({ length: 6 }, (_, i) => toolResult(`recent-${i}`, "read", "small"))],
	});
	await h.run("compact-status");
	const status = h.notes.at(-1)!;
	assert.match(status, /12% of 100000/);
	assert.match(status, /12345 tokens/);
	assert.match(status, /Relief: \d+ bytes saved/);
	assert.match(status, /90000 tokens before/);
	assert.match(status, /summary 50 chars/);
	assert.match(status, /100 in \/ 20 out/);

	// Switching to a branch with its own compaction entry derives that entry's stats.
	h.setBranch([
		entry("k-old", { type: "compaction", summary: "earlier summary", firstKeptEntryId: "x", tokensBefore: 42000, usage: { input: 55, output: 11 } }),
	]);
	await h.fire("session_tree", { type: "session_tree", newLeafId: "k-old", oldLeafId: "k1" });
	await h.run("compact-status");
	assert.match(h.notes.at(-1)!, /Relief: 0 bytes saved/);
	assert.match(h.notes.at(-1)!, /42000 tokens before · summary 15 chars · 55 in \/ 11 out/);

	// Switching to a branch without a compaction entry resets last compaction to none.
	h.setBranch([]);
	await h.fire("session_start", { type: "session_start", reason: "resume" });
	await h.run("compact-status");
	assert.match(h.notes.at(-1)!, /Relief: 0 bytes saved/);
	assert.match(h.notes.at(-1)!, /Last compaction: none in this session/);
});
