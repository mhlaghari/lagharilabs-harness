// Measures what each module in modules.json adds to every request: it loads the module
// alone into a bare pi (-ne -nc -ns), records the provider payload, and subtracts the
// bare baseline. Writes docs/module-costs.json for `llh --explain`. One short model
// call per module, on the model given (default: the DGX).
//
//   node bin/measure-modules.ts [provider/model]

import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { type Module, moduleArgs } from "../lib/modules.ts";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const AGENT_DIR = process.env.PI_CODING_AGENT_DIR ?? join(homedir(), ".pi", "agent");
const [provider, model] = (process.argv[2] ?? "dgx/deepseek-v4.1-flash").split("/");
const catalog = JSON.parse(readFileSync(join(ROOT, "modules.json"), "utf-8")) as {
	modules: Record<string, Module>;
};

const work = mkdtempSync(join(tmpdir(), "llh-measure-"));
const logger = join(work, "logger.ts");
writeFileSync(
	logger,
	`import { readFileSync, writeFileSync } from "node:fs";
export default function (pi) {
	pi.on("before_provider_request", async (event) => {
		const out = process.env.LLH_MEASURE_OUT;
		if (readFileSync(out, "utf-8")) return; // first request of the run only
		const p = event.payload;
		const tools = (p.tools ?? []).map((t) => t.function?.name ?? t.name);
		writeFileSync(out, JSON.stringify({ bytes: Buffer.byteLength(JSON.stringify(p), "utf8"), tools }));
	});
}
`,
);

let run = 0;
function measure(extra: string[]): { bytes: number; tools: string[] } | undefined {
	const out = join(work, `out-${run++}.json`); // one file per run, so a late write from another run cannot land here
	writeFileSync(out, "");
	spawnSync("pi", ["-ne", "-nc", "-ns", ...extra, "-e", logger, "--provider", provider, "--model", model, "--thinking", "off", "--no-session", "-p", "ok"], {
		env: { ...process.env, LLH_MEASURE_OUT: out },
		stdio: ["ignore", "ignore", "ignore"],
		timeout: 180_000,
	});
	const text = readFileSync(out, "utf-8");
	return text ? (JSON.parse(text) as { bytes: number; tools: string[] }) : undefined;
}

const base = measure([]);
if (!base) {
	console.error("baseline request failed (is the model reachable?)");
	process.exit(1);
}
console.log(`bare pi: ${base.bytes} B, tools ${base.tools.join(", ")}`);
const modules: Record<string, { bytes: number; tools: string[] }> = {};
for (const [name, m] of Object.entries(catalog.modules)) {
	const loaded = moduleArgs(m, ROOT, AGENT_DIR);
	if (loaded.missing.length) {
		console.log(`${name.padEnd(14)} not installed`);
		continue;
	}
	const r = measure(loaded.args);
	if (!r) {
		console.log(`${name.padEnd(14)} failed`);
		continue;
	}
	modules[name] = { bytes: Math.max(0, r.bytes - base.bytes), tools: r.tools.filter((t) => !base.tools.includes(t)) };
	console.log(`${name.padEnd(14)} +${modules[name].bytes} B  ${modules[name].tools.join(", ")}`);
}
writeFileSync(
	join(ROOT, "docs", "module-costs.json"),
	`${JSON.stringify({ measuredAt: new Date().toISOString(), model: `${provider}/${model}`, base: base.bytes, modules }, null, 2)}\n`,
);
console.log("wrote docs/module-costs.json");
