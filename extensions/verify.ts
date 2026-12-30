import { getAgentDir, type ExtensionAPI, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { win32 } from "node:path";
import { Text } from "@earendil-works/pi-tui";
import { BRAND, chip } from "../lib/brand-kit.ts";
import { section } from "../lib/config.ts";
import { ShadowGit } from "../lib/shadow-git.ts";
import { realDigest, TASK_PROOF_EVENT, type ProofEvent } from "../lib/task-proof.ts";
import {
	filesChanged, readVerifyRecord, runVerification, STABLE_TREE_CHECK, VERIFY_ENTRY,
	type VerifyFailure, type VerifyRecord, workTreeDigest,
} from "../lib/verify-digest.ts";

interface VerifyConfig {
	commands: string[];
	maxRetries: number;
	timeoutSeconds: number;
	onlyIfFilesChanged: boolean;
}

const DEFAULTS: VerifyConfig = { commands: [], maxRetries: 2, timeoutSeconds: 600, onlyIfFilesChanged: true };
const BASH_WRITE_PATTERN = /\b(git apply|sed -i|tee |> |>> |mv |cp |rm )/;
const GREY = "#A0A0A0";

function loadVerifyConfig(cwd: string): VerifyConfig {
	return { ...DEFAULTS, ...section<VerifyConfig>(cwd, "verify") };
}

/** ShadowGit shells out through `env -i`, which Windows does not have; the git fallback still digests. */
export function useShadow(platform: string = process.platform): boolean {
	return platform !== "win32";
}

/** The launcher puts Git's bash on PATH; LLH_GIT_BIN names the folder when it does not. */
export function bashCommand(gitBin = process.env.LLH_GIT_BIN, platform: string = process.platform): string {
	const dir = gitBin?.trim();
	return platform === "win32" && dir ? win32.join(dir, "bash.exe") : "bash";
}

function failContent(attempt: number, maxRetries: number, failure: VerifyFailure): string {
	if (failure.unstable) {
		return (
			`Verification failed (attempt ${attempt}/${maxRetries}):\n${failure.command}\n${failure.tail}` +
			`\n\nInspect the changing files and check output, fix the cause, then rerun the configured checks before finishing.`
		);
	}
	return (
		`Verification failed (attempt ${attempt}/${maxRetries}):\n$ ${failure.command}\nexit ${failure.exitCode}\n${failure.tail}` +
		`\n\nFix the failures above, re-run the command yourself, and only then finish.`
	);
}

function recentRecords(ctx: ExtensionContext) {
	let last: VerifyRecord | undefined;
	for (const entry of ctx.sessionManager.getBranch().reverse()) {
		if (entry.type !== "custom" || entry.customType !== VERIFY_ENTRY) continue;
		const record = readVerifyRecord(entry.data);
		if (!record) continue;
		last ??= record;
		if (record.ok && record.digest !== null) return { last, verified: record };
	}
	return { last, verified: undefined };
}

function updateStatus(ctx: ExtensionContext, current: string | null, last?: VerifyRecord) {
	if (!ctx.hasUI) return;
	let status: string | undefined;
	if (last) {
		if (last.digest !== null && last.digest !== current) status = chip(GREY, "· stale");
		else if (!last.ok) status = chip(BRAND.red, "✗ verify failed");
		else if (last.digest === null) status = chip(GREY, "· digest unavailable");
		else status = chip(BRAND.mint, `✓ verified ${last.digest.slice(0, 7)}`);
	}
	ctx.ui.setStatus("verify", status);
}

function describe(record: VerifyRecord, current: string | null) {
	const outcome = !record.ok ? "Verification failed" : record.formatted ? "Verified after formatting"
		: record.digest === null ? "Checks passed" : "Verified";
	const tree = current === null || record.digest === null ? "work tree match unavailable"
		: current === record.digest ? "matches current work tree" : "stale";
	return [
		`${outcome} ${record.digest ?? "(digest unavailable)"} · ${tree}`,
		...record.commands.map(({ command, exitCode, ms, unstable }) =>
			`${unstable || command === STABLE_TREE_CHECK ? command : `$ ${command}`} · exit ${exitCode} · ${ms} ms`),
	].join("\n");
}

function report(ctx: ExtensionContext, message: string, level: "info" | "warning" | "error" = "info") {
	if (ctx.hasUI) ctx.ui.notify(message, level);
	else console.log(message);
}

export default function (pi: ExtensionAPI) {
	let shadow: Promise<ShadowGit | undefined> | undefined;
	let baseline: string | null | undefined;
	let toolChanged = false;
	let retries = 0;
	let running = false;
	function emitProof(payload: ProofEvent): void {
		pi.events?.emit(TASK_PROOF_EVENT, payload);
	}

	function emitTree(current: string | null, last?: VerifyRecord): void {
		if (!last || last.digest === null) {
			emitProof({ kind: "unknown", digest: current });
			return;
		}
		if (current === null || last.digest !== current) {
			emitProof({ kind: "stale", digest: current });
			return;
		}
		if (!last.ok) emitProof({ kind: "failed", digest: current });
	}

	async function digest(ctx: ExtensionContext) {
		const shadowed = useShadow();
		if (shadowed) shadow ??= ShadowGit.open(ctx.cwd, getAgentDir(), ctx.sessionManager.getSessionId(), pi.exec).catch(() => undefined);
		return workTreeDigest(ctx.cwd, pi.exec, shadowed ? await shadow : undefined);
	}

	async function verify(cfg: VerifyConfig, ctx: ExtensionContext, before: string | null) {
		const result = await runVerification(cfg.commands, before, command => pi.exec(bashCommand(), ["-lc", command], {
			cwd: ctx.cwd,
			timeout: cfg.timeoutSeconds * 1000,
			signal: ctx.signal,
		}), () => digest(ctx));
		pi.appendEntry(VERIFY_ENTRY, result.record);
		updateStatus(ctx, result.record.digest, result.record);
		const record = result.record;
		if (record.ok && realDigest(record.digest) && record.commands.length > 0 &&
			record.commands.every(item => item.exitCode === 0)) {
			emitProof({ kind: "verified", digest: record.digest, checks: record.commands.length });
		} else if (!record.ok) {
			emitProof({ kind: "failed", digest: record.digest });
		} else {
			emitProof({ kind: "unknown", digest: record.digest });
		}
		return result;
	}

	pi.registerEntryRenderer(VERIFY_ENTRY, entry => {
		const record = readVerifyRecord(entry.data);
		if (record?.formatted) return new Text(`Verified after formatting ${record.digest}`, 0, 0);
	});

	pi.on("session_start", (_event, ctx) => {
		shadow = undefined;
		updateStatus(ctx, null);
	});

	pi.on("agent_start", async (_event, ctx) => {
		const cfg = loadVerifyConfig(ctx.cwd);
		const { last } = recentRecords(ctx);
		if (!cfg.commands.length && !last) {
			updateStatus(ctx, null);
			emitProof({ kind: "unknown", digest: null });
			return;
		}
		const current = await digest(ctx);
		updateStatus(ctx, current, last);
		if (baseline === undefined) baseline = current;
		emitTree(current, last);
	});

	pi.on("agent_settled", () => {
		baseline = undefined;
		toolChanged = false;
		retries = 0;
	});

	pi.on("tool_result", event => {
		if (event.toolName === "write" || event.toolName === "edit") {
			toolChanged = true;
		} else if (event.toolName === "bash") {
			const command = (event.input as Record<string, unknown>).command;
			if (typeof command === "string" && BASH_WRITE_PATTERN.test(command)) toolChanged = true;
		}
	});

	pi.on("agent_before_settle", async (event, ctx) => {
		if (running || event.outcome !== "completed") return;
		const cfg = loadVerifyConfig(ctx.cwd);
		const { last } = recentRecords(ctx);
		if (!cfg.commands.length && !last) return;
		running = true;
		try {
			const before = await digest(ctx);
			updateStatus(ctx, before, last);
			if (!cfg.commands.length || (cfg.onlyIfFilesChanged && retries === 0 && !filesChanged(baseline ?? null, before, toolChanged))) {
				emitTree(before, last);
				return;
			}
			const { record, failure } = await verify(cfg, ctx, before);
			if (!failure) {
				baseline = record.digest;
				toolChanged = false;
				retries = 0;
				return;
			}
			const retry = retries < cfg.maxRetries;
			const content = retry
				? failContent(++retries, cfg.maxRetries, failure)
				: `Verification still failing after ${cfg.maxRetries} attempts; stopping automatic retries. Report the failure honestly.`;
			return {
				entries: [...event.entries, { type: "custom_message", customType: "verify-failed", display: true, content }],
				continue: retry,
			};
		} finally {
			running = false;
		}
	});

	pi.registerCommand("verify", {
		description: "Show verification status or run checks with /verify run",
		handler: async (args, ctx) => {
			const action = args.trim();
			if (action && action !== "run") {
				report(ctx, "Usage: /verify [run]", "warning");
				return;
			}
			if (running) {
				report(ctx, "Verification already running.", "warning");
				return;
			}
			running = true;
			try {
				const { last, verified } = recentRecords(ctx);
				const current = await digest(ctx);
				updateStatus(ctx, current, last);
				if (!action) {
					emitTree(current, last);
					const lines = last ? [describe(last, current)] : ["No recorded verification for this session."];
					if (last && !last.ok && !verified) lines.push("No verified digest for this session.");
					if (verified && verified !== last) lines.push(`Last verified:\n${describe(verified, current)}`);
					report(ctx, lines.join("\n\n"));
					return;
				}
				const cfg = loadVerifyConfig(ctx.cwd);
				if (!cfg.commands.length) {
					emitTree(current, last);
					report(ctx, "No verify commands configured. Set verify.commands in .pi/harness.json.", "warning");
					return;
				}
				const { record, failure } = await verify(cfg, ctx, current);
				report(ctx, describe(record, failure ? await digest(ctx) : record.digest), failure ? "error" : "info");
				if (failure) {
					pi.sendMessage({
						customType: "verify-failed",
						content: failContent(1, cfg.maxRetries, failure),
						display: true,
					}, { triggerTurn: false });
				}
			} finally {
				running = false;
			}
		},
	});
}
