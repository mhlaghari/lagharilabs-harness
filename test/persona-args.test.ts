import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import test, { type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import personaExtension from "../extensions/persona.ts";
import { explainPersona, personaArgs } from "../lib/persona-args.ts";

const paths = {
	root: "/repo",
	personaDir: "/repo/personas/editor",
	home: "/home/editor",
	path: ["/usr/bin", "/local/bin", "/usr/bin"].join(delimiter),
	isFile: (_path: string) => false,
	children: (_path: string): string[] => [],
};

function manifest(name: string) {
	return JSON.parse(readFileSync(new URL(`../personas/${name}/persona.json`, import.meta.url), "utf8"));
}

test("loads individual skills and ordered skill folders once, and reports missing resources", () => {
	const files = new Set(["/repo/single/SKILL.md", "/repo/pack/z/SKILL.md", "/repo/pack/a/SKILL.md"]);
	const launch = personaArgs({ skills: ["single", "pack", "pack/a", "absent"], soul: "missing.md" }, {
		...paths,
		isFile: (p) => files.has(p),
		children: (p) => p === "/repo/pack" ? ["z", "LOCK.json", "a", "plain-folder"] : [],
	});
	assert.deepEqual(launch.args, ["--skill", "/repo/single", "--skill", "/repo/pack/a", "--skill", "/repo/pack/z"]);
	assert.deepEqual(launch.missing, ["persona file /repo/personas/editor/missing.md", "persona skill /repo/absent"]);
});

test("prepends PATH in declared order and expands home in environment values", () => {
	const launch = personaArgs({
		pathPrepend: ["/local/bin", "bin/video", "~/bin", "bin/video"],
		env: { CACHE: "~/cache", ROOT: "~", LITERAL: "one~two" },
	}, paths);
	assert.deepEqual(launch.env, {
		CACHE: "/home/editor/cache", ROOT: "/home/editor", LITERAL: "one~two",
		PATH: ["/local/bin", "/repo/bin/video", "/home/editor/bin", "/usr/bin"].join(delimiter),
	});
});

test("marketing still appends its soul and both context files in order", () => {
	const launch = personaArgs(manifest("marketing"), { ...paths, personaDir: "/repo/personas/marketing", isFile: () => true });
	assert.deepEqual(launch.args, [
		"--append-system-prompt", "/repo/personas/marketing/SOUL.md",
		"--append-system-prompt", "/home/editor/Documents/Documents/MyProjects/hermes-os/brand-scribe-staging/brand-voice.md",
		"--append-system-prompt", "/home/editor/Documents/Documents/MyProjects/laghari-vault/wiki/references/lagharilabs-brand.md",
	]);
	assert.deepEqual(launch.missing, []);
	assert.deepEqual(launch.env, {});
});

test("explain lists skills, PATH additions, env names and denied tools without revealing env values", () => {
	const spec = { skills: ["trim"], env: { TOKEN: "private-value" }, denyTools: ["upload"], pathPrepend: ["~/bin"] };
	const launch = personaArgs(spec, { ...paths, isFile: () => true });
	const lines = explainPersona("editor", launch, paths.home);
	for (const entry of ["/repo/trim", "~/bin", "TOKEN", "upload"]) assert.ok(lines.includes(entry));
	assert.ok(!lines.includes("private-value"));
});

async function toolGuard(t: TestContext, personaDir: string) {
	const handlers = new Map<string, (event: unknown, ctx?: unknown) => unknown>();
	personaExtension({ on: (name: string, fn: (ev: unknown, ctx?: unknown) => unknown) => handlers.set(name, fn) } as unknown as ExtensionAPI);
	const previous = process.env.LLH_PERSONA_DIR;
	process.env.LLH_PERSONA_DIR = personaDir;
	t.after(() => {
		if (previous === undefined) delete process.env.LLH_PERSONA_DIR;
		else process.env.LLH_PERSONA_DIR = previous;
	});
	await handlers.get("session_start")!({}, { hasUI: false });
	return (toolName: string, input: Record<string, string>) => handlers.get("tool_call")!({ toolName, input });
}

test("denies exact tool names even when there are no blockReads", async (t) => {
	const dir = mkdtempSync(join(tmpdir(), "persona-tools-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	writeFileSync(join(dir, "persona.json"), JSON.stringify({ name: "editor", denyTools: ["upload"] }));
	const call = await toolGuard(t, dir);
	assert.deepEqual(await call("upload", {}), { block: true, reason: "The editor persona denies the upload tool." });
	assert.equal(await call("upload_preview", {}), undefined);
});

test("planner, reviewer and scout deny every file-writing tool of their profile, but not reading", async (t) => {
	for (const name of ["planner", "reviewer", "scout"]) {
		const call = await toolGuard(t, fileURLToPath(new URL(`../personas/${name}`, import.meta.url)));
		// pi-lens (the lens bundle) adds ast_grep_replace, which rewrites files with apply: true.
		for (const tool of ["edit", "write", "ast_grep_replace"]) assert.equal((await call(tool, {}) as { block?: boolean })?.block, true, `${name} ${tool}`);
		assert.equal(await call("read", { path: "README.md" }), undefined, name);
	}
});

test("video blocks cloud and posting commands while allowing local editing", async (t) => {
	const spec = manifest("video");
	const dir = new URL("../personas/video/", import.meta.url);
	const call = await toolGuard(t, fileURLToPath(dir));
	for (const cmd of ["ElevenLabs", "heygen", "RunPod", "modal run x", "modal deploy x", "replicate",
		"curl https://api.openai.com", "ideogram", "python dewatermark.py", "python upload_parts.py",
		"npx ffmpeg-skill setup", "npx --yes ffmpeg-skill@4.7.1 setup", "python schedule_post.py"]) {
		assert.deepEqual(await call("bash", { command: cmd }), { block: true, reason: spec.blockReason }, cmd);
	}
	assert.deepEqual(await call("read", { path: "tools/upload_parts.py" }), { block: true, reason: spec.blockReason });
	assert.equal(await call("bash", { command: "transcribe out/demo.mp4" }), undefined);
});
