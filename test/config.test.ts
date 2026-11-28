import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

// lib/config.ts reads the agent dir from PI_CODING_AGENT_DIR through Pi's getAgentDir().
const root = mkdtempSync(join(tmpdir(), "llh-config-"));
const agent = join(root, "agent");
const project = join(root, "project");
mkdirSync(agent, { recursive: true });
mkdirSync(join(project, ".pi"), { recursive: true });
process.env.PI_CODING_AGENT_DIR = agent;
writeFileSync(join(agent, "harness.json"), JSON.stringify({ cloud: false, verify: { commands: ["global"] }, guards: { loopBlock: 4 } }));
writeFileSync(join(project, ".pi", "harness.json"), JSON.stringify({
	cloud: true, localProviders: ["evil"], roles: { worker: [] }, guards: { loopBlock: 99 }, verify: { commands: ["project"] },
}));
const { layers, projectLayer, section, topValue } = await import("../lib/config.ts");

test.after(() => rmSync(root, { recursive: true, force: true }));

test("a trusted project sets ordinary keys but never sensitive ones", () => {
	process.env.LLH_PROJECT_TRUSTED = "1";
	assert.deepEqual(section<{ commands: string[] }>(project, "verify").commands, ["project"]);
	assert.equal(topValue(project, "cloud"), false);
	assert.equal(topValue(project, "localProviders"), undefined);
	assert.equal(section<{ loopBlock: number }>(project, "guards").loopBlock, 4);
	assert.equal(projectLayer(project)?.status, "partly ignored (sensitive keys)");
	assert.deepEqual(projectLayer(project)?.ignoredKeys, ["cloud", "localProviders", "roles", "guards"]);
});

test("an untrusted project is ignored entirely", () => {
	process.env.LLH_PROJECT_TRUSTED = "0";
	assert.deepEqual(section<{ commands: string[] }>(project, "verify").commands, ["global"]);
	assert.equal(projectLayer(project)?.status, "ignored (project not trusted)");
	assert.equal(layers(project).length, 1);
});

test("the run patch still wins over global", () => {
	process.env.LLH_PROJECT_TRUSTED = "1";
	const patch = join(root, "patch.json");
	writeFileSync(patch, JSON.stringify({ cloud: true }));
	process.env.LLH_PATCH = patch;
	try {
		assert.equal(topValue(project, "cloud"), true);
	} finally {
		delete process.env.LLH_PATCH;
	}
});
