import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import test, { type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import skillbookExtension from "../extensions/skillbook.ts";
import { buildCatalogue, loadSkill, readSkillbook, recordSkillUse, skillCompletions, skillbookDirs } from "../lib/skillbook.ts";

const root = fileURLToPath(new URL("../", import.meta.url));

function temporaryDir(t: TestContext) {
	const dir = realpathSync(mkdtempSync(join(tmpdir(), "llh-skillbook-")));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	return dir;
}

function skillDir(parent: string, folder: string, frontmatter: string) {
	const dir = join(parent, folder);
	mkdirSync(dir, { recursive: true });
	writeFileSync(join(dir, "SKILL.md"), `---\n${frontmatter}\n---\n\nRead references/guide.md.\n`);
	return dir;
}

test("routes only opted-in module and persona skills into the launcher environment", (t) => {
	const dir = temporaryDir(t);
	for (const relative of ["bin/llh.ts", "lib/modules.ts", "lib/persona-args.ts", "lib/pi-launch.ts", "lib/skillbook.ts"]) {
		mkdirSync(dirname(join(dir, relative)), { recursive: true });
		cpSync(join(root, relative), join(dir, relative));
	}
	symlinkSync(join(root, "node_modules"), join(dir, "node_modules"), "dir");
	const agentDir = join(dir, "agent");
	const pack = join(agentDir, "git", "example", "pack", "skills");
	const eager = skillDir(pack, "eager", "name: eager\ndescription: Eager skill");
	const lazy = skillDir(pack, "lazy", "name: lazy\ndescription: On-demand skill");
	const personal = skillDir(join(dir, "skills"), "personal", "name: personal\ndescription: Persona skill");
	mkdirSync(join(dir, "personas", "fixture"), { recursive: true });
	const manifest = join(dir, "personas", "fixture", "persona.json");
	const modules = {
		modules: {
			eager: { git: "example/pack", skills: ["eager"] },
			lazy: { git: "example/pack", skills: ["lazy"], onDemand: true },
		},
		bundles: { eager: ["eager"], mixed: ["eager", "lazy"] },
	};
	writeFileSync(join(dir, "modules.json"), JSON.stringify(modules));
	writeFileSync(join(dir, "profiles.json"), JSON.stringify({
		default: "eager",
		profiles: { eager: { bundles: ["eager"] }, mixed: { bundles: ["mixed"], persona: "personas/fixture" } },
	}));
	writeFileSync(join(dir, "bin", "pi"), '#!/bin/sh\nprintf "%s\\n" "${LLH_SKILLBOOK-unset}" "$@"\n', { mode: 0o700 });
	const launch = (...args: string[]) => {
		const result = spawnSync(process.execPath, [join(dir, "bin", "llh.ts"), ...args], {
			encoding: "utf8",
			env: { ...process.env, PATH: join(dir, "bin") + delimiter + process.env.PATH, PI_CODING_AGENT_DIR: agentDir, LLH_SKILLBOOK: "inherited", LLH_PI_ENTRY: "" },
		});
		assert.equal(result.status, 0, result.stderr || String(result.error));
		return result.stdout.trim().split("\n");
	};

	writeFileSync(manifest, JSON.stringify({ skills: ["skills"] }));
	assert.deepEqual(launch("eager"), ["unset", "-ne", "--skill", eager, "--role", "worker"]);
	assert.deepEqual(launch("mixed"), [JSON.stringify([lazy]), "-ne", "--skill", eager, "--skill", personal, "--role", "worker"]);
	writeFileSync(manifest, JSON.stringify({ skills: ["skills", "skills/personal"], skillsOnDemand: true }));
	assert.deepEqual(launch("mixed"), [JSON.stringify([lazy, personal]), "-ne", "--skill", eager, "--role", "worker"]);
	const size = Buffer.byteLength(buildCatalogue(readSkillbook([lazy, personal])));
	assert.ok(launch("mixed", "--explain").includes(`skills   2 on demand · catalogue ${size} B`));
});

test("catalogue sorts declared names, parses YAML and caps descriptions at 60 characters", (t) => {
	const dir = temporaryDir(t);
	const z = skillDir(dir, "declares-z", "name: zebra\ndescription: >-\n  Read the first line\n  and the second line.");
	const description = "語".repeat(60);
	const a = skillDir(dir, "declares-a", `name: alpha\ndescription: "${description}cut"`);
	const invalid = skillDir(dir, "invalid", "name: invalid\ndescription: [broken YAML");
	const book = readSkillbook([z, invalid, a, join(dir, "missing")]);
	assert.deepEqual(buildCatalogue(book).split("\n"), [
		"Load a skill's full instructions by name before doing its task.",
		`alpha — ${description}`,
		"zebra — Read the first line and the second line.",
	]);
});

test("catalogue falls back to names only based on UTF-8 bytes and stays under 4 KB", () => {
	const book = new Map(Array.from({ length: 30 }, (_, i) => [`skill-${i.toString().padStart(2, "0")}`, { dir: "", description: "語".repeat(60) }]));
	const catalogue = buildCatalogue(book);
	assert.deepEqual(catalogue.split("\n").slice(1), [...book.keys()]);
	assert.ok(Buffer.byteLength(catalogue) < 4096);
	const oversized = new Map(Array.from({ length: 100 }, (_, i) => [`skill-${i.toString().padStart(2, "0")}-${"x".repeat(55)}`, { dir: "", description: "A skill" }]));
	assert.ok(Buffer.byteLength(buildCatalogue(oversized)) < 4096);
	assert.equal(skillCompletions(oversized, "skill-99").length, 1);
});

test("loads full instructions by name, suggests five close matches and completes prefixes", (t) => {
	const dir = temporaryDir(t);
	const names = ["video-design", "copywriting", "copy-editing", "seo-audit", "launch", "copywriting-guide"];
	const paths = names.map((name) => skillDir(dir, name, `name: ${name}\ndescription: Use this skill`));
	const book = readSkillbook(paths);
	const copywriting = paths[1];
	const original = readFileSync(join(copywriting, "SKILL.md"), "utf8");
	assert.deepEqual(loadSkill(book, "copywriting"), {
		text: `${original}\n\nSkill folder: ${copywriting} (read files referenced above from there)`,
		loaded: true,
	});
	const unknown = loadSkill(book, "copywritng");
	assert.equal(unknown.loaded, false);
	const suggestions = unknown.text.split("Closest matches: ")[1].slice(0, -1).split(", ");
	assert.equal(suggestions.length, 5);
	assert.equal(suggestions[0], "copywriting");
	assert.deepEqual(skillCompletions(book, "COPY"), ["copy-editing", "copywriting", "copywriting-guide"].map((name) => ({ value: name, label: name })));
	assert.deepEqual(skillCompletions(book, "unknown"), []);
	assert.deepEqual(skillbookDirs("invalid"), []);
	assert.deepEqual(skillbookDirs(JSON.stringify(["relative", null, copywriting])), [copywriting]);
});

test("the extension registers at session start, dispatches the command and counts successful loads", async (t) => {
	const dir = temporaryDir(t);
	const path = skillDir(dir, "writing", "name: writing\ndescription: Write a draft");
	const usagePath = join(dir, "llh-skillbook-usage.json");
	const learned = { approved: { uses: 7 } };
	writeFileSync(usagePath, JSON.stringify(learned));
	const env = { LLH_SKILLBOOK: process.env.LLH_SKILLBOOK, PI_CODING_AGENT_DIR: process.env.PI_CODING_AGENT_DIR };
	t.after(() => {
		for (const [key, value] of Object.entries(env)) {
			if (value === undefined) delete process.env[key];
			else process.env[key] = value;
		}
	});
	delete process.env.LLH_SKILLBOOK;
	skillbookExtension({ on: () => assert.fail("empty Skillbook should stay inert") } as unknown as ExtensionAPI);
	process.env.LLH_SKILLBOOK = JSON.stringify([path]);
	process.env.PI_CODING_AGENT_DIR = dir;

	let start: (() => void) | undefined;
	const tools: Parameters<ExtensionAPI["registerTool"]>[0][] = [];
	const commands: Parameters<ExtensionAPI["registerCommand"]>[1][] = [];
	const messages: string[] = [];
	skillbookExtension({
		on: (event: string, handler: () => void) => {
			assert.equal(event, "session_start");
			start = handler;
		},
		registerTool: (tool: (typeof tools)[number]) => tools.push(tool),
		registerCommand: (name: string, command: (typeof commands)[number]) => {
			assert.equal(name, "skillbook");
			commands.push(command);
		},
		sendUserMessage: (message: string) => messages.push(message),
	} as unknown as ExtensionAPI);
	assert.equal(tools.length, 0);
	assert.ok(start);
	start();
	assert.deepEqual(tools.map(({ name }) => name), ["skill"]);
	assert.deepEqual(await commands[0].getArgumentCompletions?.("wri"), [{ value: "writing", label: "writing" }]);
	const commandContext = {
		hasUI: true,
		isIdle: () => true,
		ui: { select: async (_title: string, options: string[]) => options[0] },
	} as Parameters<(typeof commands)[number]["handler"]>[1];
	await commands[0].handler("", commandContext);
	await commands[0].handler(" writing ", commandContext);
	assert.equal(messages.length, 2);
	assert.equal(messages[0], messages[1]);
	assert.match(messages[0], /"writing" using the skill tool/);
	assert.deepEqual(JSON.parse(readFileSync(usagePath, "utf8")), learned);

	const tool = tools[0];
	const call = (name: string) => tool.execute("test", { name }, undefined, undefined, { hasUI: false } as Parameters<typeof tool.execute>[4]);
	const unknown = (await call("writng")).content[0];
	assert.equal(unknown.type, "text");
	assert.match(unknown.text, /Closest matches: writing/);
	const result = await call("writing");
	assert.deepEqual(result.content, [{ type: "text", text: loadSkill(readSkillbook([path]), "writing").text }]);
	await Promise.all([recordSkillUse(usagePath, "writing"), recordSkillUse(usagePath, "writing")]);
	const usage = JSON.parse(readFileSync(usagePath, "utf8"));
	assert.deepEqual(usage.approved, learned.approved);
	assert.deepEqual(Object.keys(usage.onDemand), ["writing"]);
	assert.equal(usage.onDemand.writing.uses, 3);
	assert.ok(Number.isFinite(Date.parse(usage.onDemand.writing.lastUsed)));
});
