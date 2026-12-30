import { test } from "node:test";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { join, dirname } from "node:path";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const LLH = join(ROOT, "bin/llh.ts");

function run(args: string[]) {
	return spawnSync(process.execPath, [LLH, ...args], { encoding: "utf8", timeout: 5000 });
}

test("llh room --help exits 0 and prints usage", () => {
	const r = run(["room", "--help"]);
	if (r.status !== 0) throw new Error(`expected exit 0, got ${r.status}: ${r.stderr}`);
	if (!r.stdout.includes("node bin/team.ts")) throw new Error("help text missing");
});

test("llh room --unknown fails with exit 1 (matches standalone)", () => {
	const r = run(["room", "--unknown"]);
	if (r.status !== 1) throw new Error(`expected exit 1, got ${r.status}: ${r.stdout}`);
	if (!r.stderr.includes("unknown option") && !r.stderr.includes("Unknown option")) throw new Error("stderr missing unknown option");
});

test("llh model-check --help exits 0 and prints usage", () => {
	const r = run(["model-check", "--help"]);
	if (r.status !== 0) throw new Error(`expected exit 0, got ${r.status}: ${r.stderr}`);
	if (!r.stdout.includes("Usage: node bin/model-check.ts")) throw new Error("help text missing");
});

test("llh model-check --unknown fails with exit 2 (matches standalone)", () => {
	const r = run(["model-check", "--unknown"]);
	if (r.status !== 2) throw new Error(`expected exit 2, got ${r.status}: ${r.stdout}`);
	if (!r.stderr.includes("unknown argument")) throw new Error("stderr missing unknown argument");
});
