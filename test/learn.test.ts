import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import learn from "../extensions/learn.ts";
import { extractSkill, LEARN_PROMPT, localLearnEndpoint, RunTools, safetyIssues, SkillStore, staleSkills, validateSkill } from "../lib/learn.ts";

const name = "rebuild-index";
const description = "Use when the index and its source disagree.";
const body = "Rebuild from the source. Check the entry count before swapping the index.";
const skill = (n = name, d = description, b = body) => `---\nname: ${n}\ndescription: ${d}\n---\n${b}\n`;
const fence = (s: string) => "```skill\n" + s + "```";
function temp(t: TestContext) {
	const dir = mkdtempSync(join(tmpdir(), "llh-learn-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	return dir;
}
function dialogs(action = "Approve") {
	return {
		editor: async (_title: string, text: string) => text,
		select: async (_title: string, options: string[]) => options.includes(action) ? action : undefined,
	};
}
const learned = (root: string, n = name) => join(root, "skills", "llh-learned", n, "SKILL.md");
const metadata = (root: string) => JSON.parse(readFileSync(join(root, "llh-skill-usage.json"), "utf8"));

test("learning uses a loopback or tailnet model, including named endpoints", async () => {
	const mixed = async () => [{ address: "127.0.0.1", family: 4 }, { address: "192.0.2.1", family: 4 }];
	assert.equal(await localLearnEndpoint("https://service.example", mixed), false);
	assert.equal(await localLearnEndpoint("http://dgx/v1", async () => [{ address: "100.64.2.1", family: 4 }]), true);
	for (const url of ["http://localhost", "http://127.0.0.2", "http://[::1]", "https://100.127.1.1"]) {
		assert.equal(await localLearnEndpoint(url), true);
	}
	for (const url of [undefined, "file:///tmp/model", "http://100.128.1.1"]) assert.equal(await localLearnEndpoint(url), false);
});

test("extracts a single skill, preserves Markdown and handles NO_SKILL", () => {
	assert.deepEqual(validateSkill(extractSkill(fence(skill()).replaceAll("\n", "\r\n"))!), { name, text: skill() });
	const example = skill(name, description, "Run this:\n```sh\nls\n```");
	assert.equal(extractSkill("````skill\n" + example + "````"), example);
	assert.throws(() => extractSkill(fence(example)), /longer outer/);
	assert.equal(extractSkill(" NO_SKILL\n"), undefined);
	for (const reply of ["", "NO_SKILL or maybe", "```skill\nunfinished", fence(skill()) + "\n" + fence(skill())]) {
		assert.throws(() => extractSkill(reply), /one closed/);
	}
});

test("validates YAML, name, description and body with specific feedback", () => {
	assert.throws(() => validateSkill("hello"), /frontmatter/);
	assert.throws(() => validateSkill(skill().replace("name: ", "name: [")), /malformed YAML/);
	for (const n of ["../outside", "/outside", "Bad_name", "bad--name", "-bad", "x".repeat(41)]) {
		assert.throws(() => validateSkill(skill(n)), /kebab-case/);
	}
	assert.throws(() => validateSkill(skill(name, "Run when needed")), /Use when/);
	assert.throws(() => validateSkill(skill(name, "Use when " + "x ".repeat(100))), /200 characters/);
	assert.throws(() => validateSkill(skill(name, description, Array(121).fill("Step").join("\n"))), /120 lines/);
	assert.throws(() => validateSkill(skill(name, description, "")), /body/);
	assert.equal(validateSkill(skill(name, JSON.stringify(description), Array(120).fill("Step").join("\n"))).name, name);
});

test("privacy and capture checks report the category without repeating matched content", () => {
	const samples: [string, RegExp][] = [
		["sk-proj-" + "k".repeat(12), /API key/], ["ghp_" + "t".repeat(12), /API key/],
		["xoxb-123456-token", /API key/], ["AKIA" + "A".repeat(16), /API key/], ["ASIA" + "A".repeat(16), /API key/],
		["ab".repeat(16), /long token/], ["aB9+".repeat(12) + "==", /long token/],
		["-----BEGIN OPENSSH PRIVATE KEY-----", /private key/], ["https://dev:secret@host.example", /URL password/],
		["owner@example.test", /email/], ["+1 (202) 555-0123", /phone/], ["+971 50 123 4567", /phone/],
		["192.0.2.15", /IP address/], ["100.70.1.8", /IP address/], ["[2001:db8::1]", /IP address/],
		[join(homedir(), "project"), /home path/], ["Sample Private Client", /private name/],
		["Browser tools do not work.", /reusable procedure/], ["Nothing worked.", /reusable procedure/],
	];
	for (const [sample, category] of samples) {
		const issue = safetyIssues(sample, ["sample private client"]).join("\n");
		assert.match(issue, category, category.source);
		assert.ok(!issue.includes(sample));
	}
	assert.deepEqual(safetyIssues("Use 100.x.y.z, 100.x.x.x, 127.0.0.1 or [::1] and ~/project."), []);
	assert.throws(() => validateSkill(skill(name, '"Use when Sample\\x20Private Client replies"'), ["Sample Private Client"]), /private name/);
});

test("staging, edited approval, explicit replacement and discard", async (t) => {
	const root = temp(t);
	const store = new SkillStore(root);
	const staged = join(root, "llh-skills-staging", name);
	const draft = validateSkill(skill());
	await store.review(draft, [], "session-a", {
		async editor(_title, text) {
			assert.equal(readFileSync(join(staged, "SKILL.md"), "utf8"), text);
			assert.ok(!existsSync(learned(root)));
			return text + "Compare both counts.\n";
		},
		select: dialogs().select,
	});
	assert.ok(!existsSync(staged));
	const saved = readFileSync(learned(root), "utf8");
	assert.equal(saved, skill() + "Compare both counts.\n");
	const [row] = metadata(root);
	assert.deepEqual(row, { name, created: row.created, sourceSessionId: "session-a", uses: 0, lastUsed: null });
	assert.ok(Number.isFinite(Date.parse(row.created)));

	await store.review(draft, [], "session-b", {
		editor: dialogs().editor,
		async select(_title, options) {
			assert.ok(options.includes("Replace") && !options.includes("Approve"));
			return "Discard";
		},
	});
	assert.equal(readFileSync(learned(root), "utf8"), saved);
	assert.ok(!existsSync(staged));
	await store.review(draft, [], "session-b", dialogs("Replace"));
	assert.equal(readFileSync(learned(root), "utf8"), skill());
	assert.equal(metadata(root)[0].sourceSessionId, "session-b");

	const other = validateSkill(skill("other"));
	await store.review(other, [], "discarded", dialogs("Discard"));
	await store.review(other, [], "cancelled", { ...dialogs(), editor: async () => undefined });
	await assert.rejects(store.review(other, ["Private Client"], "bad-edit", {
		...dialogs(), editor: async () => skill("other", description, "Private Client"),
	}), /private name/);
	assert.deepEqual(readdirSync(join(root, "llh-skills-staging")), []);
	assert.ok(!existsSync(learned(root, "other")));
	assert.equal(metadata(root).length, 1);
});

test("a review cannot follow storage symlinks or discard another review", async (t) => {
	const root = temp(t);
	const outside = temp(t);
	const store = new SkillStore(root);
	symlinkSync(outside, join(root, "skills"));
	await assert.rejects(store.review(validateSkill(skill()), [], "session", dialogs()), /symlink/);
	assert.deepEqual(readdirSync(outside), []);
	const stage = join(root, "llh-skills-staging", name);
	mkdirSync(stage);
	writeFileSync(join(stage, "SKILL.md"), "Other session");
	await assert.rejects(store.review(validateSkill(skill()), [], "session", dialogs()), /EEXIST/);
	assert.equal(readFileSync(join(stage, "SKILL.md"), "utf8"), "Other session");
});

test("only successful reads inside approved skills count, and archive rechecks stale dates", async (t) => {
	const root = temp(t);
	const store = new SkillStore(root);
	for (const n of [name, "unused"]) await store.review(validateSkill(skill(n)), [], "session", dialogs());
	const read = (path: string, toolName = "read", isError = false) => store.recordRead({ toolName, isError, input: { path } }, root);
	await read(learned(root), "edit");
	await read(learned(root), "read", true);
	await read(join(root, "some", "skills", "llh-learned", name, "SKILL.md"));
	await read(join(root, "llh-skill-usage.json"));
	assert.equal(store.list()[0].uses, 0);
	await read("skills/llh-learned/rebuild-index/SKILL.md");
	writeFileSync(join(root, "skills", "llh-learned", name, "steps.md"), "Steps");
	await read(join(root, "skills", "llh-learned", name, "steps.md"));
	const rows = store.list();
	assert.equal(rows[0].uses, 2);
	const last = Date.parse(rows[0].lastUsed!);
	assert.ok(Number.isFinite(last));
	assert.deepEqual(staleSkills(rows, 30, last + 30 * 86_400_000 - 1), [rows[1]]);
	assert.deepEqual(staleSkills(rows, 30, last + 30 * 86_400_000), rows);
	await store.archive(rows.map((s) => s.name), 30);
	assert.deepEqual(store.list(), [rows[0]]);
	assert.equal(readFileSync(join(root, "llh-skills-archive", "unused", "SKILL.md"), "utf8"), skill("unused"));
	await store.review(validateSkill(skill("unused")), [], "new-session", dialogs());
	await store.archive(["unused"], 30);
	assert.ok(existsSync(join(root, "llh-skills-archive", "unused-2", "SKILL.md")));
});

test("suggestion needs eight calls and a success after a failure", () => {
	for (const [count, outcomes, expected] of [
		[8, [true, false], true], [9, [false, true, false], true], [7, [true, false], false],
		[12, [false, true], false], [8, [false], false], [8, [true], false],
	] as const) {
		const run = new RunTools();
		run.calls = count;
		for (const error of outcomes) run.result(error);
		assert.equal(run.suggest, expected);
	}
});

test("Pi command, settlement retry, UI, suggestion and archive through registered handlers", async (t) => {
	const root = temp(t);
	const previous = process.env.PI_CODING_AGENT_DIR;
	process.env.PI_CODING_AGENT_DIR = root;
	t.after(() => {
		if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR;
		else process.env.PI_CODING_AGENT_DIR = previous;
	});
	const handlers = new Map<string, Function>();
	const commands = new Map<string, Function>();
	const sent: string[] = [];
	const notices: string[] = [];
	const statuses: (string | undefined)[] = [];
	const selections: string[][] = [];
	let response = "Approve";
	const ctx = {
		hasUI: true, mode: "tui", cwd: root, isIdle: () => true, model: { baseUrl: "http://localhost" },
		sessionManager: { getSessionId: () => "source-session" },
		ui: {
			editor: dialogs().editor,
			select: async (_title: string, options: string[]) => { selections.push(options); return response; },
			notify: (msg: string) => notices.push(msg),
			theme: { getColorMode: () => "truecolor" },
			setStatus: (_key: string, value?: string) => statuses.push(value),
		},
	};
	learn({
		on: (event: string, handler: Function) => handlers.set(event, handler),
		registerCommand: (command: string, def: { handler: Function }) => commands.set(command, def.handler),
		sendUserMessage: (msg: string) => sent.push(msg),
	} as unknown as ExtensionAPI);
	const emit = (event: string, data = {}) => handlers.get(event)!(data, ctx);
	const command = (args: string) => commands.get("learn")!(args, ctx);
	const reply = async (text: string) => {
		await emit("message_end", { message: { role: "assistant", content: [{ type: "text", text }] } });
		return emit("agent_before_settle", { entries: [], outcome: "completed", context: { canContinue: false } });
	};
	await emit("session_start");
	await reply(fence(skill()));
	assert.deepEqual(selections, []);
	ctx.mode = "rpc";
	await command("hint");
	ctx.mode = "tui";
	ctx.hasUI = false;
	await command("hint");
	assert.deepEqual(sent, []);
	ctx.hasUI = true;
	await command("the index count");
	assert.deepEqual(sent, [LEARN_PROMPT + "\n\nHint: the index count"]);
	await emit("input", { source: "extension" });
	await emit("before_agent_start", { messageType: "user", prompt: sent.at(-1) });
	assert.equal((await emit("tool_call")).block, true);
	const retry = await reply(fence(skill("Bad_name")));
	assert.equal(retry.continue, true);
	assert.match(retry.entries[0].content, /kebab-case/);
	assert.equal(await reply("still invalid"), undefined);
	assert.match(notices.pop()!, /discarded/);
	assert.deepEqual(selections, []);
	await command("");
	await reply("NO_SKILL");
	assert.deepEqual(selections, []);
	mkdirSync(join(root, ".pi"));
	writeFileSync(join(root, ".pi", "harness.json"), JSON.stringify({ learn: { privateNames: ["Private Client"] } }));
	await command("");
	const privateRetry = await reply(fence(skill(name, description, "Consult Private Client.")));
	assert.equal(privateRetry.continue, true);
	assert.match(privateRetry.entries[0].content, /private name/);
	assert.ok(!privateRetry.entries[0].content.includes("Private Client"));
	await reply(fence(skill()));
	assert.ok(existsSync(learned(root)));
	await command("list");
	assert.match(selections.at(-1)![0], /rebuild-index · 0 uses · never used/);

	await emit("before_agent_start");
	for (let i = 0; i < 8; i++) {
		await emit("tool_call");
		await emit("tool_result", { toolName: "bash", isError: i === 6, input: {} });
	}
	const before = sent.length;
	await emit("agent_settled", { aborted: false });
	assert.match(statuses.at(-1)!, /💡 \/learn/);
	assert.equal(sent.length, before);
	assert.deepEqual(notices, []);
	await emit("input", { source: "interactive" });
	assert.equal(statuses.at(-1), undefined);
	response = "Archive all listed skills";
	await command("stale");
	assert.ok(existsSync(join(root, "llh-skills-archive", name, "SKILL.md")));
});
