import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { delimiter, join, relative } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { contract, validateReport, compareFiles, type ReportKind } from "./delegate-contract.ts";
import { changes, projectChanges, type WorkCopy } from "./workcopy.ts";

export const workers = ["opencode", "codex", "agy", "muse", "claude"] as const;
export const defaults = { worker: "opencode", model: "", timeoutMinutes: 45, maxFeedbackRounds: 2 };

export function resolveStunt() {
	if (process.env.LLH_STUNT_BIN) return process.env.LLH_STUNT_BIN;
	const candidates = [process.env.STUNTMAN_STUNT];
	if (process.env.STUNTMAN_ROOT) candidates.push(join(process.env.STUNTMAN_ROOT, "bin", "stunt"));
	const cache = join(homedir(), ".claude", "plugins", "cache", "stuntman", "stuntman");
	if (statSync(cache, { throwIfNoEntry: false })?.isDirectory()) {
		const versions = readdirSync(cache).sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
		candidates.push(...versions.map(v => join(cache, v, "bin", "stunt")));
	}
	candidates.push(join(homedir(), ".local", "bin", "stunt"));
	return candidates.find(p => p && statSync(p, { throwIfNoEntry: false })?.isFile());
}

export class RunningJobs {
	private active = new Map<AbortController, Promise<unknown>>();

	run<T>(signal: AbortSignal | undefined, action: (signal: AbortSignal) => Promise<T>) {
		const controller = new AbortController();
		const combined = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
		const task = Promise.resolve().then(() => action(combined)).finally(() => this.active.delete(controller));
		this.active.set(controller, task);
		return task;
	}

	async shutdown() {
		for (const controller of this.active.keys()) controller.abort();
		return Promise.allSettled(this.active.values());
	}
}

function signalGroup(pid: number, signal: NodeJS.Signals | 0) {
	try {
		process.kill(-pid, signal);
		return true;
	} catch (err) {
		return (err as NodeJS.ErrnoException).code !== "ESRCH";
	}
}

async function waitForStop(pid: number, ms: number) {
	const until = Date.now() + ms;
	while (signalGroup(pid, 0)) {
		if (Date.now() >= until) return false;
		await delay(50);
	}
	return true;
}

async function stopGroup(pid: number) {
	signalGroup(pid, "SIGTERM");
	if (await waitForStop(pid, 5000)) return "stopped";
	signalGroup(pid, "SIGKILL");
	return await waitForStop(pid, 1000) ? "stopped" : `could not confirm stop (pid ${pid})`;
}

export function spawnStunt(bin: string, args: string[], cwd: string, env: NodeJS.ProcessEnv, signal: AbortSignal, timeoutMs: number) {
	signal.throwIfAborted();
	return new Promise<{ stdout: string; stderr: string; code: number | null }>((resolve, reject) => {
		const child = spawn(bin, args, { cwd, env, detached: true, stdio: ["ignore", "pipe", "pipe"] });
		let stdout = "";
		let stderr = "";
		let stopping = false;
		child.stdout.setEncoding("utf8").on("data", data => { stdout += data; });
		child.stderr.setEncoding("utf8").on("data", data => { stderr += data; });
		const stop = async (reason: string) => {
			if (stopping || !child.pid) return;
			stopping = true;
			const state = await stopGroup(child.pid);
			child.stdout.destroy();
			child.stderr.destroy();
			cleanup();
			reject(new Error(`Stuntman ${reason}: ${state}`));
		};
		const abort = () => { void stop("cancelled"); };
		const timer = setTimeout(() => { void stop("timed out"); }, timeoutMs);
		const cleanup = () => {
			clearTimeout(timer);
			signal.removeEventListener("abort", abort);
		};
		signal.addEventListener("abort", abort, { once: true });
		child.on("error", err => { cleanup(); reject(err); });
		child.on("close", code => {
			if (stopping) return;
			cleanup();
			resolve({ stdout, stderr, code });
		});
	});
}

export interface WorkerOptions {
	spec: string;
	worker: string;
	model?: string;
	session_id?: string;
	kind: ReportKind;
	cwd: string;
	copy?: WorkCopy;
	logDir: string;
	timeoutMinutes: number;
	signal: AbortSignal;
	checkUrls?: boolean;
	fetcher?: typeof fetch;
	dgx?: boolean;
}

function parseResult(stdout: string, stderr: string, code: number | null, fallback: string) {
	let data;
	try {
		data = JSON.parse(stdout.trimEnd().split("\n").at(-1) ?? "");
		if (!data || typeof data !== "object") throw new Error();
	} catch {
		throw new Error(`Stuntman output was not JSON (exit ${code}): ${(stdout + stderr).slice(-500)}`);
	}
	return {
		backend: typeof data.backend === "string" ? data.backend as string : fallback,
		session_id: typeof data.session_id === "string" && data.session_id ? data.session_id as string : null,
		result: typeof data.result === "string" ? data.result as string : "",
		is_error: data.is_error === true || code !== 0,
		usage: {
			input_tokens: Number(data.usage?.input_tokens) || 0, output_tokens: Number(data.usage?.output_tokens) || 0,
			cache_read_tokens: Number(data.usage?.cache_read_tokens) || 0, cache_write_tokens: Number(data.usage?.cache_write_tokens) || 0,
		},
		cost_usd: Number(data.cost_usd) || 0,
		hasUsage: data.usage != null, hasCost: data.cost_usd != null,
	};
}

/**
 * The claude worker runs Claude Code against a local proxy (free-claude-code, port 8082). With nothing
 * listening it hangs until the job timeout instead of failing, so check first. Returns the problem, if any.
 */
export async function claudeProxyProblem(env: NodeJS.ProcessEnv = process.env): Promise<string | undefined> {
	const launcher = (env.PATH ?? "").split(delimiter).filter(Boolean).some(dir => statSync(join(dir, "fcc-claude"), { throwIfNoEntry: false })?.isFile());
	if (launcher) return undefined; // fcc-claude checks its own proxy
	const base = env.STUNTMAN_BASE_URL ?? "http://localhost:8082";
	try {
		await fetch(base, { signal: AbortSignal.timeout(2000) });
		return undefined;
	} catch { /* nothing answered */ }
	return `The claude worker needs its local proxy (free-claude-code) at ${base}, and nothing answers there. ` +
		'For real Claude use worker "agy" with model "claude-opus-5-5-high" or "claude-sonnet-5-5-high". Codex, opencode and muse need no proxy.';
}

export async function runWorker(opts: WorkerOptions) {
	const bin = resolveStunt();
	if (!bin) throw new Error("stunt binary missing (set LLH_STUNT_BIN or install Stuntman)");
	const started = Date.now();
	const env = { ...process.env, STUNTMAN_WORKER: opts.worker } as NodeJS.ProcessEnv;
	if (opts.worker === "claude") {
		const problem = await claudeProxyProblem(env);
		if (problem) throw new Error(problem);
	}
	if (opts.copy) {
		for (const key of Object.keys(env)) if (key.startsWith("GIT_")) delete env[key];
		env.PWD = opts.cwd;
	}
	if (opts.model !== undefined) {
		if (opts.model) env.STUNTMAN_MODEL = opts.model;
		else delete env.STUNTMAN_MODEL;
	}
	const id = randomUUID();
	mkdirSync(opts.logDir, { recursive: true, mode: 0o700 });
	const logPath = join(opts.logDir, id + ".log");
	let shim: string | undefined;
	try {
		if (opts.dgx) {
			// Stuntman invokes "opencode" by name. Route just this child through the
			// installed DGX launcher, which owns the Keychain lookup and provider config.
			shim = mkdtempSync(join(tmpdir(), "llh-dgx-"));
			writeFileSync(join(shim, "opencode"), '#!/bin/sh\nexport PATH="$LLH_ORIGINAL_PATH"\nexec opencode-dgx "$@"\n', { mode: 0o700 });
			env.LLH_ORIGINAL_PATH = env.PATH;
			env.PATH = shim + ":" + env.PATH;
			delete env.STUNTMAN_MODEL;
		}
		let prompt = opts.spec;
		if (!opts.session_id) {
			prompt = "You are the Stuntman executor. Work directly in the current working directory. Do not delegate.\n\n" + prompt;
			if (opts.kind === "implement") prompt += "\nRun the requested verification and fix failures before finishing.";
		}
		if (opts.copy) prompt += "\nUse this private copy for all project edits. Treat linked node_modules and .venv as read-only.";
		const instruction = contract(opts.kind);
		const invoke = async (text: string, sid?: string) => {
			const args = sid ? ["resume", sid, text] : ["exec", text];
			const io = await spawnStunt(bin, args, opts.cwd, env, opts.signal, opts.timeoutMinutes * 60000);
			writeFileSync(logPath, `STDOUT:\n${io.stdout}\nSTDERR:\n${io.stderr}\n`, { flag: "a", mode: 0o600 });
			return parseResult(io.stdout, io.stderr, io.code, opts.worker);
		};
		let result = await invoke(prompt + "\n\n" + instruction, opts.session_id);
		const validate = (reply: string) => validateReport(reply, opts.kind, opts);
		let validation = await validate(result.result);
		let sid = result.session_id ?? opts.session_id ?? null;
		if (validation.problems.length && sid) {
			const previous = result;
			try {
				result = await invoke(`Repair your final report.\n- ${validation.problems.join("\n- ")}\n${instruction}`, sid);
				sid = result.session_id ?? sid;
				for (const key of Object.keys(previous.usage) as (keyof typeof previous.usage)[]) result.usage[key] += previous.usage[key];
				result.cost_usd += previous.cost_usd;
				result.hasUsage ||= previous.hasUsage;
				result.hasCost ||= previous.hasCost;
				result.is_error ||= previous.is_error;
				validation = await validate(result.result);
			} catch (err) {
				if (opts.signal.aborted || String(err).includes("timed out:")) throw err;
				validation.problems.push(`resume failed: ${String(err)}`);
			}
		} else if (validation.problems.length) validation.problems.push("cannot resume without a session ID");
		const copyFiles = opts.copy ? changes(opts.copy).names : undefined;
		const differences: string[] = [];
		if (validation.report && "files_changed" in validation.report) {
			const actual = copyFiles ?? projectChanges(opts.cwd);
			if (actual) differences.push(...compareFiles(validation.report.files_changed, actual.filter(p => p !== relative(opts.cwd, logPath))));
			else differences.push("File cross-check unavailable outside a Git work tree.");
		}
		const { result: reply, ...metrics } = result;
		const details = {
			...metrics, session_id: sid, id, logPath, worker: opts.worker, model: env.STUNTMAN_MODEL ?? "",
			kind: opts.session_id ? "resume" as const : "exec" as const, reportKind: opts.kind,
			contractOk: !validation.problems.length, problems: validation.problems, differences,
			startedAt: new Date(started).toISOString(), durationMs: Date.now() - started, specPreview: opts.spec.slice(0, 200),
			project: opts.copy?.project ?? opts.cwd, copyId: opts.copy?.id, cleanCopy: copyFiles && !copyFiles.length,
		};
		const text = [
			...(!details.contractOk ? ["Contract failed: " + validation.problems.join("; ")] : []),
			`Stuntman ${details.backend} · session ${sid} · ${details.is_error ? "ERROR" : "done"}`,
			`usage: ${metrics.usage.input_tokens}in / ${metrics.usage.output_tokens}out · cache ${metrics.usage.cache_read_tokens} · $${metrics.cost_usd}`,
			`log: ${logPath}`, ...differences,
			reply.length > 20000 ? reply.slice(0, 20000) + "…[truncated, see log]" : reply,
		].join("\n");
		return { text, details };
	} finally {
		if (shim) rmSync(shim, { recursive: true, force: true });
	}
}

export type JobDetails = Awaited<ReturnType<typeof runWorker>>["details"];
