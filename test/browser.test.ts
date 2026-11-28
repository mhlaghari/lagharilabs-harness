import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import { browserEnv, findBrowser, prepareScreenshots } from "../lib/browser.ts";
import { moduleArgs } from "../lib/modules.ts";

function tempDir(t: TestContext) {
	const dir = mkdtempSync(join(tmpdir(), "llh-browser-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	return dir;
}

test("module prompt is present at launch or reported missing", t => {
	const root = tempDir(t);
	const module = { llh: "browser.ts", prompt: "note.md" };
	const extension = join(root, module.llh);
	const note = join(root, module.prompt);
	writeFileSync(extension, "");
	assert.deepEqual(moduleArgs(module, root, root), { args: ["-e", extension], missing: [note] });
	writeFileSync(note, "Browser note");
	assert.deepEqual(moduleArgs(module, root, root), { args: ["-e", extension, "--append-system-prompt", note], missing: [] });
});

test("only an executable file at the private install path is found", t => {
	const root = tempDir(t);
	const binary = join(root, "llh", "agent-browser", "node_modules", ".bin", "agent-browser");
	assert.equal(findBrowser(root), undefined);
	mkdirSync(dirname(binary), { recursive: true });
	writeFileSync(binary, "#!/bin/sh\nexit 0\n", { mode: 0o600 });
	assert.equal(findBrowser(root), undefined);
	chmodSync(binary, 0o700);
	assert.equal(findBrowser(root), binary);
});

test("browser environment prefers the private CLI on repeated setup and applies overrides", t => {
	const root = tempDir(t);
	const binary = join(root, "private-bin", "agent-browser");
	const id = "019ad1fe-1234-7000-9988-aa1234567890";
	const env = browserEnv(root, binary, id, {}, "/usr/bin", root);
	assert.deepEqual(env, {
		PATH: [dirname(binary), join(root, "bin"), "/usr/bin"].join(delimiter),
		AGENT_BROWSER_SESSION: "llh-34567890",
		AGENT_BROWSER_NO_VERSION_CHECK: "1",
		AGENT_BROWSER_SCREENSHOT_FORMAT: "jpeg",
		AGENT_BROWSER_SCREENSHOT_QUALITY: "60",
		AGENT_BROWSER_MAX_OUTPUT: "20000",
		AGENT_BROWSER_SCREENSHOT_DIR: join(root, "llh-browser", id),
	});
	const cwd = join(root, "project");
	const config = { screenshotQuality: 75, maxOutput: 3000, screenshotDir: "shots" };
	assert.deepEqual(browserEnv(root, binary, id, config, env.PATH, cwd), {
		...env,
		AGENT_BROWSER_SCREENSHOT_QUALITY: "75",
		AGENT_BROWSER_MAX_OUTPUT: "3000",
		AGENT_BROWSER_SCREENSHOT_DIR: join(cwd, "shots"),
	});
});

test("screenshot cleanup expires only old managed directories, preserving the active directory and symlinks", t => {
	const agentDir = tempDir(t);
	const root = join(agentDir, "llh-browser");
	const now = Date.now();
	const week = 7 * 24 * 60 * 60 * 1000;
	for (const [name, age] of [["old", week + 1000], ["recent", week - 1000], ["active", week * 2]] as const) {
		const dir = join(root, name);
		mkdirSync(dir, { recursive: true });
		const timestamp = new Date(now - age);
		utimesSync(dir, timestamp, timestamp);
	}
	const outside = join(agentDir, "custom", "shots");
	prepareScreenshots(agentDir, "active", outside, now);
	writeFileSync(join(outside, "keep.jpg"), "");
	symlinkSync(outside, join(root, "link"));
	prepareScreenshots(agentDir, "active", join(root, "active"), now);
	assert.equal(existsSync(join(root, "old")), false);
	for (const dir of ["recent", "active", "link/keep.jpg"]) assert.ok(existsSync(join(root, dir)));
});

test("installer checks the global npm prefix before the pinned private install", () => {
	const script = readFileSync(new URL("../bin/install-agent-browser.sh", import.meta.url), "utf8");
	assert.match(script, /global_prefix=\$\(npm prefix -g\)/);
	assert.match(script, /if \[\[ "\$target" -ef "\$global_prefix" \]\]; then[^]*?exit 1\nfi\nnpm install --prefix "\$target" --no-fund --no-audit agent-browser@0\.44\.0\n/);
	assert.match(script, /"\$target\/node_modules\/\.bin\/agent-browser" --version/);
});
