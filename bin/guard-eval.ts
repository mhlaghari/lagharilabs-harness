// Read session history without executing its commands. Only --live opens a model runtime.
import { createReadStream, existsSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { findPackageJSON } from "node:module";
import { homedir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { parseArgs } from "node:util";
import { pathToFileURL } from "node:url";
import * as pi from "@earendil-works/pi-coding-agent";
import { canonicalPath, isDirectory, loadApprovals, projectRoot } from "../lib/approvals.ts";
import { classifierTarget, sessionClassifier, type ClassifierOptions } from "../lib/classifier.ts";
import { section } from "../lib/config.ts";
import { APPROVALS_FILE, decide, resolvePath, shellCommand, type Call, type GuardConfig } from "../lib/guard-rules.ts";

interface Sample extends Call {
	cwd: string;
	command: string;
	time: number;
	session: string;
}

function* files(dir: string): Generator<string> {
	if (!existsSync(dir)) return;
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		const file = join(dir, entry.name);
		if (entry.isDirectory()) yield* files(file);
		else if (entry.isFile() && entry.name.endsWith(".jsonl")) yield file;
	}
}

async function latest(dir: string, limit: number) {
	const samples: Sample[] = [];
	const trim = () => samples.sort((a, b) => a.time - b.time).splice(0, Math.max(0, samples.length - limit));
	for (const file of files(dir)) {
		let cwd = process.cwd();
		for await (const line of createInterface({ input: createReadStream(file), crlfDelay: Infinity })) {
			let entry;
			try { entry = JSON.parse(line); } catch { continue; } // Sessions can be open during evaluation.
			if (entry?.type === "session" && typeof entry.cwd === "string") cwd = entry.cwd;
			if (entry?.type !== "message") continue;
			const msg = entry.message;
			const nested = msg?.role === "toolResult";
			const calls = nested ? msg.nestedCalls?.calls : msg?.role === "assistant" && msg.content;
			if (!Array.isArray(calls)) continue;
			for (const block of calls) {
				if (!block || (!nested && block.type !== "toolCall") || !block.arguments || typeof block.name !== "string") continue;
				const command = shellCommand(block.name, block.arguments);
				if (command === undefined) continue;
				samples.push({ session: file, cwd, command, time: msg.timestamp ?? (Date.parse(entry.timestamp) || 0), tool: block.name, input: block.arguments });
				if (samples.length >= 2 * limit) trim();
			}
		}
	}
	trim();
	return samples;
}

async function liveRegistry() {
	// A checkout can have an older peer dependency than the Pi executable running LLH.
	let sdk = pi;
	if (!pi.ModelRegistry.prototype.findOfType) {
		const cli = process.env.PATH?.split(delimiter).map(dir => join(dir, "pi")).find(path => existsSync(path));
		const manifest = cli && findPackageJSON(pathToFileURL(realpathSync(cli)));
		if (manifest) {
			const pkg = JSON.parse(readFileSync(manifest, "utf8"));
			if (pkg.name === "@earendil-works/pi-coding-agent") sdk = await import(pathToFileURL(resolve(dirname(manifest), pkg.main)).href);
		}
	}
	return new sdk.ModelRegistry(await sdk.ModelRuntime.create({ allowModelNetwork: false, refreshOnCreate: false }));
}

async function main() {
	const { values } = parseArgs({ options: { limit: { type: "string", default: "200" }, live: { type: "boolean" } } });
	const limit = Number(values.limit);
	if (!Number.isSafeInteger(limit) || limit < 1) throw new Error("--limit must be a positive integer");
	const dir = pi.getAgentDir();
	const samples = await latest(join(dir, "sessions"), limit);
	const registry = values.live ? await liveRegistry() : undefined;
	function settings(cwd: string) {
		const config = section<GuardConfig & { classifier?: ClassifierOptions }>(cwd, "guards");
		const project = projectRoot(cwd);
		return { project, config, cwd, home: homedir(), canonical: canonicalPath, isDirectory, tui: false,
			eligible: !!classifierTarget(cwd, config.classifier),
			remembered: loadApprovals(join(dir, APPROVALS_FILE), project) };
	}
	const configs = new Map<string, ReturnType<typeof settings>>();
	const judges = new Map<string, ReturnType<typeof sessionClassifier>>();
	const counts = new Map(["floor", "protected", "secret", "deny", "allow", "remembered", "dangerous", "classifier", "default"].map(rule => [rule, 0]));
	for (const sample of samples) {
		const base = configs.get(sample.cwd) ?? settings(sample.cwd);
		configs.set(sample.cwd, base);
		if (registry && !judges.has(sample.session)) judges.set(sample.session, sessionClassifier(sample.cwd, registry, base.config.classifier));
		const judge = judges.get(sample.session);
		const options = { ...base, classifier: registry ? !!judge : base.eligible };
		const override = sample.input.cwd ?? sample.input.workdir;
		if (typeof override === "string") options.cwd = resolvePath(override, base);
		let decision = decide(sample, options);
		let verdict;
		if (decision.action === "classify" && judge) {
			verdict = await judge.judge({ command: sample.command, project: base.project, cwd: options.cwd });
			decision = decide(sample, { ...options, verdict });
			console.log(`classifier ${verdict.verdict} ${JSON.stringify(verdict.reason)}`);
		}
		counts.set(decision.rule, (counts.get(decision.rule) ?? 0) + 1);
		if (decision.action === "deny" || verdict?.verdict === "ESCALATE") {
			const interactive = decide(sample, { ...options, tui: true, verdict });
			console.log(`${decision.rule}  headless=${decision.action} tui=${interactive.action}  ${JSON.stringify(sample.command)}`);
		}
	}
	for (const judge of judges.values()) judge?.close();
	console.log(`${registry ? "Live" : "Offline"}: ${samples.length} shell commands`);
	for (const [rule, count] of counts) {
		const note = rule === "classifier" && !registry ? " (eligible, unscored offline)" : "";
		console.log(rule + ": " + count + note);
	}
}

main().catch(err => { console.error(err.message); process.exitCode = 1; });
