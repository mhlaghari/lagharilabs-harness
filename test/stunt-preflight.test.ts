import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { claudeProxyProblem } from "../lib/stunt.ts";

test("the claude worker fails fast, and names the working route, when its proxy is down", async () => {
	const problem = await claudeProxyProblem({ PATH: "", STUNTMAN_BASE_URL: "http://127.0.0.1:9" });
	assert.ok(problem);
	assert.match(problem, /needs its local proxy.*127\.0\.0\.1:9/);
	assert.match(problem, /worker "agy" with model "claude-opus-5-5-high"/);
});

test("any answer from the proxy counts as up", async () => {
	const server = createServer((_req, res) => { res.statusCode = 401; res.end("no"); });
	await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
	try {
		const { port } = server.address() as { port: number };
		assert.equal(await claudeProxyProblem({ PATH: "", STUNTMAN_BASE_URL: `http://127.0.0.1:${port}` }), undefined);
	} finally {
		server.close();
	}
});

test("fcc-claude on the path checks its own proxy, so no check here", async () => {
	const bin = mkdtempSync(join(tmpdir(), "llh-fcc-"));
	try {
		writeFileSync(join(bin, "fcc-claude"), "#!/bin/sh\n");
		chmodSync(join(bin, "fcc-claude"), 0o755);
		assert.equal(await claudeProxyProblem({ PATH: bin, STUNTMAN_BASE_URL: "http://127.0.0.1:9" }), undefined);
	} finally {
		rmSync(bin, { recursive: true, force: true });
	}
});
