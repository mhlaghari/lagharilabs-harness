/**
 * Handoff Extension — project memory the Stuntman way.
 *
 * LLH does not write handoffs itself any more; the model writes them, to Stuntman's
 * contract (`stuntman:scaffold`): HANDOFF.md is a dated snapshot under 80 lines (what
 * changed, verified, next step, gotchas), STATUS.md is the board (Built / In progress /
 * Planned / Blockers) under 120 lines, older content moves to docs/handoff-archive.md.
 *
 * - Before a TUI run settles, it runs Stuntman's own Stop hook (`hooks/handoff-guard.sh`,
 *   found in the installed Stuntman plugin). In a scaffolded project (HANDOFF.md at the
 *   root, git repo) where code changed but HANDOFF.md / STATUS.md did not, the hook's
 *   reason goes to the model with the format above, and Pi continues once. Headless runs
 *   (-p, subagents, Stuntman workers) are never nudged, so children don't fight over the docs.
 * - `/scaffold` runs Stuntman's scaffolder for AGENTS.md (which Pi reads), then asks the
 *   model to fill the new docs from the project. `/handoff` (prompts/handoff.md) resumes.
 *
 * Config (harness.json key "handoff"): { "enabled": true }
 */

import { spawn } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { section } from "../lib/config.ts";

const FORMAT = [
	"Follow the Stuntman memory contract, written for a reader with zero memory of this session:",
	"- HANDOFF.md is a snapshot, not a log, under 80 lines and dated: What changed this session; Verified (commands run and their results, what is unverified, committed or not); the Next step; Gotchas.",
	"- STATUS.md is the board, under 120 lines: Built / In progress / Planned / Blockers.",
	"- Move anything older to docs/handoff-archive.md. Update SPEC.md, STRATEGY.md or README.md only if this change touched them. Never commit.",
].join("\n");

/** The newest installed Stuntman plugin that ships the handoff guard. */
function stuntmanRoot(): string | undefined {
	const cache = join(homedir(), ".claude", "plugins", "cache", "stuntman", "stuntman");
	try {
		const versions = readdirSync(cache).filter((v) => existsSync(join(cache, v, "hooks", "handoff-guard.sh")));
		versions.sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
		const newest = versions.at(-1);
		if (newest) return join(cache, newest);
	} catch {}
	const marketplace = join(homedir(), ".claude", "plugins", "marketplaces", "stuntman");
	return existsSync(join(marketplace, "hooks", "handoff-guard.sh")) ? marketplace : undefined;
}

/** Runs Stuntman's Stop hook the way Claude Code does (JSON on stdin) and returns its reason, if any. */
function guardReason(script: string, cwd: string): Promise<string | undefined> {
	return new Promise((resolve) => {
		let out = "";
		const child = spawn("bash", [script], { cwd, stdio: ["pipe", "pipe", "ignore"] });
		const timer = setTimeout(() => child.kill(), 15_000);
		child.stdout.on("data", (d) => {
			out += d;
		});
		child.on("error", () => resolve(undefined));
		child.on("close", () => {
			clearTimeout(timer);
			try {
				const r = JSON.parse(out.trim() || "{}") as { decision?: string; reason?: string };
				resolve(r.decision === "block" ? r.reason : undefined);
			} catch {
				resolve(undefined); // the hook fails open, and so does this
			}
		});
		child.stdin.end(JSON.stringify({ stop_hook_active: false, cwd }));
	});
}

export default function (pi: ExtensionAPI) {
	// Like Claude Code's stop_hook_active: nudge at most once per prompt you send.
	let nudged = false;

	pi.on("input", async () => {
		nudged = false;
		return { action: "continue" };
	});

	pi.on("agent_before_settle", async (event, ctx) => {
		if (nudged || ctx.mode !== "tui" || section<{ enabled: boolean }>(ctx.cwd, "handoff").enabled === false) return;
		const root = stuntmanRoot();
		if (!root) return;
		const reason = await guardReason(join(root, "hooks", "handoff-guard.sh"), ctx.cwd);
		if (!reason) return;
		nudged = true;
		if (ctx.hasUI) ctx.ui.notify("Stuntman: updating HANDOFF.md / STATUS.md before stopping", "info");
		return {
			entries: [
				...event.entries,
				{ type: "custom_message", customType: "stuntman-handoff", content: `${reason}\n\n${FORMAT}`, display: false },
			],
			continue: true,
		};
	});

	pi.registerCommand("scaffold", {
		description: "Set up Stuntman project memory here (AGENTS.md contract, HANDOFF, STATUS, SPEC, STRATEGY)",
		handler: async (_args, ctx) => {
			const root = stuntmanRoot();
			const scaffold = root && join(root, "bin", "scaffold");
			if (!scaffold || !existsSync(scaffold)) {
				ctx.ui.notify("Stuntman's scaffolder was not found (install the Stuntman plugin in Claude Code).", "warning");
				return;
			}
			const r = await pi.exec(scaffold, ["--host", "codex"], { cwd: ctx.cwd, timeout: 60_000 });
			ctx.ui.notify(r.code === 0 ? r.stdout.trim().split("\n").slice(-6).join("\n") : `scaffold failed: ${r.stderr.trim()}`, r.code === 0 ? "info" : "error");
			if (r.code !== 0) return;
			pi.sendUserMessage(
				"Stuntman scaffold just ran here. Populate the new living docs from reality (README, structure, recent git log): " +
					"SPEC.md (Vision, Principles, Scope, Commands you verified, Boundaries, Success criteria, Open decisions), " +
					"STRATEGY.md (Bottom line, Assessment, Direction), STATUS.md (Built / In progress / Planned / Blockers) and HANDOFF.md " +
					"(What changed, Verified, Next step, Gotchas, dated). Flag guesses. Never overwrite content that is already there.",
			);
		},
	});
}
