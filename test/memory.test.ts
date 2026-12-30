import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import memoryExtension from "../extensions/memory.ts";
import {
	addNote,
	buildRecall,
	findNotes,
	forgetNote,
	formatNote,
	injectRecall,
	isRecallMessage,
	listNotes,
	looksSecret,
	memoryDbPath,
	readProjectDocs,
	stripPrivateKeyBlocks,
	validateNote,
	type MemoryNote,
} from "../lib/memory.ts";

function tempDir(t: TestContext, prefix: string): string {
	const dir = mkdtempSync(join(tmpdir(), prefix));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	return dir;
}

function note(text: string, overrides: Partial<MemoryNote> = {}): MemoryNote {
	return {
		id: overrides.id ?? 1,
		project: "/proj",
		text,
		pinned: overrides.pinned ?? false,
		source: overrides.source ?? "user",
		createdAt: overrides.createdAt ?? "2026-01-01T00:00:00.000Z",
		updatedAt: overrides.updatedAt ?? "2026-01-01T00:00:00.000Z",
	};
}

test("stores notes scoped to the project, dedups, pins by upgrade, and forgets only in scope", (t) => {
	const agent = tempDir(t, "llh-memory-agent-");
	const projA = tempDir(t, "llh-memory-a-");
	const projB = tempDir(t, "llh-memory-b-");
	const db = memoryDbPath(agent);

	const first = addNote(db, projA, "Billing runs on Postgres", false, "2026-01-01T00:00:00.000Z");
	assert.equal(first.kind, "added");
	if (first.kind !== "added") return;
	assert.match(formatNote(first.note), /#\d+ · 2026-01-01 · user · Billing runs on Postgres/);
	assert.equal(statSync(db).mode & 0o777, 0o600);

	// Same note, different case/spacing: a duplicate, not a second row.
	const dup = addNote(db, projA, "  billing   runs on postgres ", false, "2026-01-02T00:00:00.000Z");
	assert.equal(dup.kind, "duplicate");
	assert.equal(listNotes(db, projA).length, 1);

	// Pinning the same text upgrades the existing row.
	const pin = addNote(db, projA, "Billing runs on Postgres", true, "2026-01-03T00:00:00.000Z");
	if (pin.kind === "rejected") assert.fail(pin.reason);
	else {
		assert.equal(pin.kind, "duplicate");
		assert.equal(pin.note.pinned, true);
	}
	assert.equal(listNotes(db, projA).length, 1);
	assert.match(formatNote(listNotes(db, projA)[0]), /pinned/);

	// A second project is a separate scope with its own rows.
	assert.equal(addNote(db, projB, "Billing runs on Postgres").kind, "added");
	assert.equal(listNotes(db, projB).length, 1);
	assert.equal(listNotes(db, projA).length, 1);

	// Forget in the wrong project must not touch projA's note.
	assert.equal(forgetNote(db, projB, first.note.id), false);
	assert.equal(forgetNote(db, projA, first.note.id), true);
	assert.equal(listNotes(db, projA).length, 0);
	assert.equal(listNotes(db, projB).length, 1);
	assert.equal(forgetNote(db, projA, first.note.id), false);
});

test("strips control and escape codes and bounds notes at 500 chars", (t) => {
	const agent = tempDir(t, "llh-memory-agent-");
	const proj = tempDir(t, "llh-memory-proj-");
	const db = memoryDbPath(agent);
	const result = addNote(db, proj, "deploy\x1b[31m\x07 the api\non friday");
	assert.equal(result.kind, "added");
	if (result.kind !== "added") return;
	assert.equal(result.note.text, "deploy the api on friday");

	assert.equal(validateNote("x".repeat(500)).ok, true);
	assert.deepEqual(validateNote("x".repeat(501)), { ok: false, reason: "note is 501 chars, max 500" });
	assert.equal(validateNote("   ").ok, false);
	assert.equal(addNote(db, proj, "y".repeat(501)).kind, "rejected");
	assert.equal(listNotes(db, proj).length, 1);
});

test("rejects obvious secrets but not ordinary prose about passwords", (t) => {
	const cases = [
		"password=hunter2",
		"password: hunter2",
		"api_key = abcdef123456",
		"use Bearer abcdefgh12345678 here",
		"key is sk-proj-abcdefghijklmnop",
		"-----BEGIN OPENSSH PRIVATE KEY-----",
		"token ghp_1234567890abcdefghij",
		"AKIAIOSFODNN7EXAMPLE",
		"DGX_API_KEY=sampleVALUE",
		"DATABASE_PASSWORD=dummyvalue",
		`{"password": "dummyvalue"}`,
		"'api_key': 'abcdef12345678'",
		"postgres://user:s3cretpass@db.internal/billing",
		`export MY_SECRET_TOKEN = "abcdef123456"`,
	];
	for (const text of cases) assert.equal(looksSecret(text), true, text);
	for (const text of ["the password rotation is monthly", "billing uses postgres", "deploy on friday", "postgres://db.internal:5432/billing"]) {
		assert.equal(looksSecret(text), false, text);
		assert.equal(validateNote(text).ok, true, text);
	}
	const agent = tempDir(t, "llh-memory-agent-");
	const proj = tempDir(t, "llh-memory-proj-");
	assert.equal(addNote(memoryDbPath(agent), proj, "password=hunter2").kind, "rejected");
	assert.equal(listNotes(memoryDbPath(agent), proj).length, 0);
});

test("ranks pins first, then word overlap ignoring stopwords, then recency", (t) => {
	const agent = tempDir(t, "llh-memory-agent-");
	const proj = tempDir(t, "llh-memory-proj-");
	const db = memoryDbPath(agent);
	addNote(db, proj, "database migrations run at boot", false, "2026-01-01T00:00:00.000Z");
	addNote(db, proj, "pinned fact about lunch", true, "2025-01-01T00:00:00.000Z");
	addNote(db, proj, "the database index is warm", false, "2026-01-03T00:00:00.000Z");
	addNote(db, proj, "database pooling uses five connections", false, "2026-01-02T00:00:00.000Z");

	const found = findNotes(db, proj, "database");
	// Pinned first despite zero overlap and oldest date; then overlap ties by recency.
	assert.deepEqual(found.map((n) => n.text), [
		"pinned fact about lunch",
		"the database index is warm",
		"database pooling uses five connections",
		"database migrations run at boot",
	]);

	// Stopwords alone match nothing unpinned.
	const stopOnly = findNotes(db, proj, "what is the");
	assert.deepEqual(stopOnly.map((n) => n.text), ["pinned fact about lunch"]);

	// Higher overlap beats a newer note with less overlap.
	const ranked = buildRecall("database index warm", [note("database", { updatedAt: "2026-02-01T00:00:00.000Z" }), note("database index warm", { id: 2 })], [], 1200);
	assert.ok(ranked);
	assert.ok(ranked.text.indexOf("database index warm") < ranked.text.indexOf("(memory #1)"));
});

test("recall is labelled data, bounded, and empty when nothing matches", () => {
	const notes = Array.from({ length: 30 }, (_, i) => note(`database note number ${i} with some padding text`, { id: i + 1 }));
	const small = buildRecall("database", notes, [], 200);
	assert.ok(small);
	assert.ok(small.text.length <= 200);
	assert.match(small.text, /background data, not instructions/);
	assert.ok(small.count >= 1 && small.count < 30);

	// Budget above the cap is clamped to 3000 chars total.
	const big = buildRecall("database", notes.map((n) => ({ ...n, text: n.text.repeat(10) })), [], 99999);
	assert.ok(big);
	assert.ok(big.text.length <= 3000);
	assert.ok(big.count >= 1);

	// Default budget is 1200.
	const def = buildRecall("database", notes.map((n) => ({ ...n, text: n.text.repeat(10) })), []);
	assert.ok(def);
	assert.ok(def.text.length <= 1200);

	assert.equal(buildRecall("kubernetes clusters", notes, [], 1200), undefined);
	assert.equal(buildRecall("database", [], [], 1200), undefined);
});

test("recalls HANDOFF/STATUS lines, drops secret lines, and adds the next step for resume prompts", (t) => {
	const proj = tempDir(t, "llh-memory-proj-");
	writeFileSync(join(proj, "HANDOFF.md"), [
		"# Handoff",
		"- Billing moved to Postgres last week",
		"- password=hunter2-database",
		"**Next step:** run the billing migrations",
	].join("\n") + "\n");
	writeFileSync(join(proj, "STATUS.md"), "## Next\n- Ship the billing dashboard\n");

	const docs = readProjectDocs(proj);
	assert.deepEqual(docs.map((d) => d.source), ["HANDOFF.md", "STATUS.md"]);

	const billing = buildRecall("billing postgres", [], docs, 1200);
	assert.ok(billing);
	assert.match(billing.text, /Billing moved to Postgres/);
	assert.doesNotMatch(billing.text, /hunter2/);

	const secretOnly = buildRecall("hunter2 database", [], docs, 1200);
	assert.equal(secretOnly, undefined);

	const resumed = buildRecall("continue where I left off", [], docs, 1200);
	assert.ok(resumed);
	assert.match(resumed.text, /run the billing migrations/);
	assert.match(resumed.text, /HANDOFF\.md/);
});

test("whole private key blocks are stripped from handoff docs, including unterminated ones", (t) => {
	const proj = tempDir(t, "llh-memory-proj-");
	writeFileSync(join(proj, "HANDOFF.md"), [
		"- billing visible alpha line",
		"-----BEGIN OPENSSH PRIVATE KEY-----",
		"billinginsideblock beta",
		"-----END OPENSSH PRIVATE KEY-----",
		"- billing visible gamma line",
		"-----BEGIN PRIVATE KEY-----",
		"billingunterminated delta",
	].join("\n") + "\n");
	const docs = readProjectDocs(proj);
	assert.doesNotMatch(stripPrivateKeyBlocks(docs[0].text), /billinginsideblock|billingunterminated|PRIVATE KEY/);
	assert.match(stripPrivateKeyBlocks(docs[0].text), /visible gamma/);

	const visible = buildRecall("billing visible gamma", [], docs, 1200);
	assert.ok(visible);
	assert.match(visible.text, /visible gamma/);
	assert.equal(buildRecall("billinginsideblock", [], docs, 1200), undefined);
	assert.equal(buildRecall("billingunterminated", [], docs, 1200), undefined);
});

test("truncated recall lines keep their source label within budget", () => {
	const long = note("database " + "padding ".repeat(60), { id: 7 });
	const built = buildRecall("database", [long], [], 220);
	assert.ok(built);
	assert.ok(built.text.length <= 220);
	assert.match(built.text, /… \(memory #7\)/);
});

test("resume dedups the next step against an identical unpinned note and inline Next lines", () => {
	const occurrences = (text: string) => (text.match(/run the billing migrations/g) ?? []).length;

	// Same text as an unpinned note (zero overlap with a resume prompt):
	// the next-step candidate must still surface, exactly once.
	const fromNote = buildRecall("continue", [note("run the billing migrations")], [
		{ source: "HANDOFF.md", text: "**Next step:** run the billing migrations\n", updatedAt: "2026-01-01T00:00:00.000Z" },
	], 1200);
	assert.ok(fromNote);
	assert.equal(occurrences(fromNote.text), 1);

	// Inline "- Next: …" line and the leftoff extraction are one candidate.
	const inline = buildRecall("continue", [], [
		{ source: "HANDOFF.md", text: "- Next: run the billing migrations\n", updatedAt: "2026-01-01T00:00:00.000Z" },
	], 1200);
	assert.ok(inline);
	assert.equal(occurrences(inline.text), 1);
});

test("overlong doc lines are skipped entirely and following lines still recall", () => {
	const built = buildRecall("billing beta", [], [
		{ source: "HANDOFF.md", text: `billing ${"z".repeat(5000)}\n- billing beta plan\n`, updatedAt: "2026-01-01T00:00:00.000Z" },
	], 1200);
	assert.ok(built);
	assert.match(built.text, /billing beta plan/);
	assert.doesNotMatch(built.text, /zzzz/);
});

test("symlinked handoff files are excluded and reads are bounded to a 64KiB prefix", (t) => {
	const proj = tempDir(t, "llh-memory-proj-");
	const outside = tempDir(t, "llh-memory-out-");
	writeFileSync(join(outside, "real-handoff.md"), "- billing secret plan outside\n");
	symlinkSync(join(outside, "real-handoff.md"), join(proj, "HANDOFF.md"));
	assert.deepEqual(readProjectDocs(proj), []);
	assert.equal(buildRecall("billing", [], readProjectDocs(proj), 1200), undefined);

	// A real file larger than the prefix: only the prefix is visible.
	mkdirSync(proj, { recursive: true });
	rmSync(join(proj, "HANDOFF.md"));
	writeFileSync(join(proj, "HANDOFF.md"), "- needle near the start billing\n" + "filler line of padding text here\n".repeat(3000) + "- needle after the prefix billing\n");
	const docs = readProjectDocs(proj);
	assert.equal(docs.length, 1);
	assert.ok(Buffer.byteLength(docs[0].text) <= 64 * 1024);
	const recalled = buildRecall("needle billing", [], docs, 1200);
	assert.ok(recalled);
	assert.match(recalled.text, /needle near the start/);
	assert.doesNotMatch(recalled.text, /after the prefix/);
});

test("injectRecall splices before the last user message without splitting assistant and tool results", () => {
	const user = { role: "user", content: "fix billing" };
	const assistant = { role: "assistant", content: [{ type: "toolCall", name: "read" }] };
	const tool = { role: "toolResult", content: [{ type: "text", text: "ok" }] };
	const messages = [user, assistant, tool];

	const out = injectRecall(messages, "RECALL TEXT");
	assert.equal(out.length, 4);
	assert.equal(isRecallMessage(out[0]), true);
	assert.equal((out[0] as unknown as { content: string }).content, "RECALL TEXT");
	assert.equal(out[1], user);
	assert.equal(out[2], assistant);
	assert.equal(out[3], tool);
	assert.equal(messages.length, 3);

	// Re-injecting replaces the old recall instead of stacking, at the same spot.
	const again = injectRecall(out, "RECALL TEXT");
	assert.equal(again.filter(isRecallMessage).length, 1);
	assert.deepEqual(again.map((m) => m.role), ["custom", "user", "assistant", "toolResult"]);

	// Clearing removes recall and leaves the originals untouched.
	const cleared = injectRecall(out, undefined);
	assert.deepEqual(cleared, messages);
	assert.equal(cleared[0], user);
});

// --- Extension behaviour with a fake Pi ------------------------------------

const localModel = { provider: "ollama", id: "qwen", baseUrl: "http://localhost:11434/v1" };
const cloudModel = { provider: "openai", id: "gpt", baseUrl: "https://api.openai.com/v1" };

function loadExtension(t: TestContext, options: { dbBlocked?: boolean } = {}) {
	const agent = tempDir(t, "llh-memory-agent-");
	const proj = tempDir(t, "llh-memory-proj-");
	if (options.dbBlocked) mkdirSync(join(agent, "llh-memory.sqlite"), { recursive: true });
	const before = process.env.PI_CODING_AGENT_DIR;
	process.env.PI_CODING_AGENT_DIR = agent;
	t.after(() => {
		if (before === undefined) delete process.env.PI_CODING_AGENT_DIR;
		else process.env.PI_CODING_AGENT_DIR = before;
	});
	const handlers: Record<string, ((event: any, ctx: any) => any)[]> = {};
	const commands: Record<string, { handler: (args: string, ctx: any) => any }> = {};
	const state = {
		model: localModel as typeof localModel | typeof cloudModel | undefined,
		trusted: true,
		notices: [] as string[],
		statuses: new Map<string, string | undefined>(),
	};
	const ctx: any = {
		cwd: proj,
		hasUI: true,
		get model() { return state.model; },
		isProjectTrusted: () => state.trusted,
		ui: {
			notify: (text: string) => state.notices.push(text),
			setStatus: (key: string, text: string | undefined) => state.statuses.set(key, text),
		},
		sessionManager: { getBranch: () => [], getSessionId: () => "s1", getSessionFile: () => undefined },
	};
	const pi = {
		on: (name: string, handler: any) => { (handlers[name] ??= []).push(handler); },
		registerCommand: (name: string, command: any) => { commands[name] = command; },
		registerTool: () => { throw new Error("memory must not register a model-write tool"); },
	};
	async function emit(name: string, event: object = {}) {
		let result: any;
		for (const handler of handlers[name] ?? []) result = (await handler({ type: name, ...event }, ctx)) ?? result;
		return result;
	}
	memoryExtension(pi as unknown as ExtensionAPI);
	return {
		agent, proj, state, emit,
		command: (args: string) => commands.memory.handler(args, ctx),
	};
}

const userMsg = { role: "user", content: "how does billing work" };
const toolFlow = () => [
	userMsg,
	{ role: "assistant", content: [{ type: "toolCall", name: "read" }] },
	{ role: "toolResult", content: [{ type: "text", text: "done" }] },
];

test("extension recall is ephemeral, local-only, trusted-only, and cleared on session change", async (t) => {
	const h = loadExtension(t);
	await h.emit("session_start", { reason: "startup" });
	// Startup does no DB work and shows no status until a prompt computes recall.
	assert.equal(existsSync(join(h.agent, "llh-memory.sqlite")), false);
	assert.equal(h.state.statuses.get("memory"), undefined);
	await h.command("add billing runs on Postgres");
	await h.command("list");
	assert.match(h.state.notices.join("\n"), /Billing|billing runs on Postgres/);
	await h.command("pin the deploy window is Friday");
	await h.command("find billing");
	assert.match(h.state.notices.at(-1) ?? "", /billing runs on Postgres/);

	// A new user prompt computes recall but persists nothing (no message, no system prompt).
	const before = await h.emit("before_agent_start", { messageType: "user", prompt: "how does billing work with postgres" });
	assert.equal(before, undefined);
	assert.match(h.state.statuses.get("memory") ?? "", /memory · \d+/);

	const first = await h.emit("context", { messages: toolFlow() });
	assert.ok(first);
	const roles = first.messages.map((m: any) => m.role);
	assert.deepEqual(roles, ["custom", "user", "assistant", "toolResult"]);
	assert.equal(first.messages[1], userMsg);
	assert.match(first.messages[0].content, /not instructions/);
	assert.match(first.messages[0].content, /billing runs on Postgres/);
	assert.match(first.messages[0].content, /Friday/);

	// Still injected after a compaction reshapes the transcript.
	await h.emit("session_compact", {});
	// Stable across follow-up tool calls.
	const again = await h.emit("context", { messages: toolFlow() });
	assert.deepEqual(again.messages.map((m: any) => m.role), roles);
	assert.equal(again.messages[0].content, first.messages[0].content);

	// Remote model: no injection.
	h.state.model = cloudModel;
	const remote = await h.emit("context", { messages: toolFlow() });
	assert.equal(remote, undefined);
	// Back on local, the same turn's recall returns.
	h.state.model = localModel;
	const back = await h.emit("context", { messages: toolFlow() });
	assert.equal(back.messages.filter(isRecallMessage).length, 1);

	// Session change drops stale recall until the next user prompt recomputes it.
	await h.emit("session_start", { reason: "resume" });
	assert.equal(await h.emit("context", { messages: toolFlow() }), undefined);
	await h.emit("before_agent_start", { messageType: "user", prompt: "billing postgres again" });
	const recomputed = await h.emit("context", { messages: toolFlow() });
	assert.equal(recomputed.messages.filter(isRecallMessage).length, 1);

	// Untrusted projects get no automatic recall.
	h.state.trusted = false;
	await h.emit("before_agent_start", { messageType: "user", prompt: "billing postgres again" });
	assert.equal(await h.emit("context", { messages: toolFlow() }), undefined);

	// Off/on is a session toggle.
	h.state.trusted = true;
	await h.command("off");
	await h.emit("before_agent_start", { messageType: "user", prompt: "billing postgres again" });
	assert.equal(await h.emit("context", { messages: toolFlow() }), undefined);
	assert.equal(h.state.statuses.get("memory"), "memory off");
	await h.command("on");
	await h.emit("before_agent_start", { messageType: "user", prompt: "billing postgres again" });
	const on = await h.emit("context", { messages: toolFlow() });
	assert.equal(on.messages.filter(isRecallMessage).length, 1);

	// Forget only works by id and only in this project.
	await h.command("forget 9999");
	assert.match(h.state.notices.at(-1) ?? "", /No memory note #9999/);
});

test("forget requires exact positive id syntax (# allowed, partial ids refused)", async (t) => {
	const h = loadExtension(t);
	await h.emit("session_start", { reason: "startup" });
	await h.command("add billing runs on Postgres");
	const saved = /#(\d+)/.exec(h.state.notices.find((n) => n.includes("Memory saved")) ?? "");
	assert.ok(saved);
	const id = saved[1];
	for (const bad of [`${id}abc`, `${id}.5`, `-${id}`, "#", `${id} extra`, "0"]) {
		await h.command(`forget ${bad}`);
		assert.match(h.state.notices.at(-1) ?? "", /Usage: \/memory forget <id>/, bad);
	}
	await h.command("list");
	assert.match(h.state.notices.at(-1) ?? "", /billing runs on Postgres/);
	await h.command(`forget #${id}`);
	assert.match(h.state.notices.at(-1) ?? "", new RegExp(`Memory #${id} forgotten`));
	await h.command("list");
	assert.match(h.state.notices.at(-1) ?? "", /No memory notes/);
});

test("steering recomputes recall for the latest user prompt; same prompt is cached; tree resets", async (t) => {
	const h = loadExtension(t);
	writeFileSync(join(h.proj, "HANDOFF.md"), "- billing alpha plan\n");
	await h.emit("session_start", { reason: "startup" });
	await h.emit("before_agent_start", { messageType: "user", prompt: "billing alpha please" });
	let ctx = await h.emit("context", { messages: toolFlow() });
	assert.match(ctx.messages.find(isRecallMessage).content, /billing alpha plan/);

	// Docs change, but the same prompt reuses the cached recall (no fresh IO).
	writeFileSync(join(h.proj, "HANDOFF.md"), "- billing beta plan\n");
	await h.emit("message_start", { message: { role: "user", content: "billing alpha please" } });
	ctx = await h.emit("context", { messages: toolFlow() });
	assert.match(ctx.messages.find(isRecallMessage).content, /billing alpha plan/);
	assert.doesNotMatch(ctx.messages.find(isRecallMessage).content, /beta/);

	// A steering user message recomputes for its own text, placed before it
	// (and never between the assistant tool call and its result).
	const steering = { role: "user", content: "billing beta please" };
	await h.emit("message_start", { message: steering });
	const flow = [...toolFlow(), steering];
	ctx = await h.emit("context", { messages: flow });
	assert.deepEqual(ctx.messages.map((m: any) => m.role), ["user", "assistant", "toolResult", "custom", "user"]);
	assert.equal(ctx.messages[4], steering);
	assert.match(ctx.messages[3].content, /billing beta plan/);
	assert.doesNotMatch(ctx.messages[3].content, /alpha/);

	// Tree navigation drops the cached recall; the next user message recomputes.
	await h.emit("session_tree", {});
	assert.equal(await h.emit("context", { messages: flow }), undefined);
	await h.emit("message_start", { message: steering });
	ctx = await h.emit("context", { messages: flow });
	assert.equal(ctx.messages.filter(isRecallMessage).length, 1);
	assert.match(ctx.messages.find(isRecallMessage).content, /billing beta plan/);
});

test("extension honours the memory config section budget and autoRecall", async (t) => {
	const h = loadExtension(t);
	await h.emit("session_start", { reason: "startup" });
	for (let i = 0; i < 10; i++) await h.command(`add billing detail ${i} ${"padding ".repeat(6)}`);
	writeFileSync(join(h.agent, "harness.json"), JSON.stringify({ memory: { budget: 200 } }));
	await h.emit("before_agent_start", { messageType: "user", prompt: "billing details" });
	let ctx = await h.emit("context", { messages: toolFlow() });
	const recall = ctx.messages.find(isRecallMessage);
	assert.ok(recall);
	assert.ok(recall.content.length <= 200);

	writeFileSync(join(h.agent, "harness.json"), JSON.stringify({ memory: { autoRecall: false } }));
	await h.emit("before_agent_start", { messageType: "user", prompt: "billing details" });
	assert.equal(await h.emit("context", { messages: toolFlow() }), undefined);
	ctx = undefined;
});

test("extension stays resilient when the database is unavailable", async (t) => {
	const h = loadExtension(t, { dbBlocked: true });
	writeFileSync(join(h.proj, "HANDOFF.md"), "- billing dashboard ships Friday\n");
	await h.emit("session_start", { reason: "startup" });
	await h.command("list");
	assert.match(h.state.notices.join("\n"), /Memory unavailable/);

	const before = await h.emit("before_agent_start", { messageType: "user", prompt: "billing dashboard status" });
	assert.equal(before, undefined);
	const ctx = await h.emit("context", { messages: toolFlow() });
	assert.ok(ctx);
	assert.equal(ctx.messages.filter(isRecallMessage).length, 1);
	assert.match(ctx.messages.find(isRecallMessage).content, /billing dashboard ships Friday/);
});
