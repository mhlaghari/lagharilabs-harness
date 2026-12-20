import { appendFileSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { getAgentDir, type ExtensionAPI, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { BRAND, chip } from "../lib/brand-kit.ts";
import { canonicalPath, isDirectory, loadApprovals, projectRoot, saveApproval } from "../lib/approvals.ts";
import { sessionClassifier, type ClassifierOptions } from "../lib/classifier.ts";
import { section } from "../lib/config.ts";
import { APPROVALS_FILE, decide, normalizeCommand, resolvePath, shellCommand, type GuardConfig } from "../lib/guard-rules.ts";
import { LoopGuard, type LoopOptions } from "../lib/loop-guard.ts";

type Settings = GuardConfig & LoopOptions & { classifier?: ClassifierOptions };

function start(ctx: ExtensionContext) {
	const config = section<Settings>(ctx.cwd, "guards");
	const dir = getAgentDir();
	const file = join(dir, APPROVALS_FILE);
	const project = projectRoot(ctx.cwd);
	let remembered: Set<string>;
	try { remembered = loadApprovals(file, project); } catch (err) {
		console.error("Cannot load guard approvals:", err);
		remembered = new Set();
	}
	return {
		config, dir, file, project, remembered, allowAll: false, loop: new LoopGuard(config),
		classifier: sessionClassifier(ctx.cwd, ctx.modelRegistry, config.classifier),
	};
}

export default function (pi: ExtensionAPI) {
	let session: ReturnType<typeof start>;
	pi.on("session_start", (_event, ctx) => {
		session?.classifier?.close();
		session = start(ctx);
		ctx.ui.setStatus("allow", undefined);
	});
	pi.registerCommand("allow", {
		description: "Skip the risky-command prompts for this session: /allow on|off|status. The hard floor, secret reads and guards.deny still apply.",
		handler: async (args, ctx) => {
			const arg = (args ?? "").trim().toLowerCase();
			if (arg === "on" || arg === "off") {
				session.allowAll = arg === "on";
				ctx.ui.setStatus("allow", session.allowAll ? chip(BRAND.yellow, "ALLOW ALL") : undefined);
			}
			ctx.ui.notify(`allow: ${session.allowAll ? "on (this session only; the hard floor, secret reads and guards.deny still apply)" : "off"}`, "info");
		},
	});
	pi.on("session_shutdown", () => session?.classifier?.close());

	pi.on("tool_call", async (event, ctx) => {
		const state = session;
		const tool = event.toolName;
		const input: Record<string, unknown> = event.input;
		const call = { tool, input };
		const shell = shellCommand(tool, input);
		const command = shell === undefined ? String(input.path ?? "") : normalizeCommand(shell);
		const tui = ctx.hasUI && ctx.mode === "tui";
		function log(rule: string, decision: string, reason?: string) {
			try {
				mkdirSync(state.dir, { recursive: true, mode: 0o700 });
				appendFileSync(join(state.dir, "llh-guard-log.jsonl"), JSON.stringify({
					time: new Date().toISOString(), project: state.project, tool, command: command.slice(0, 500), rule, decision, reason,
				}) + "\n", { mode: 0o600 });
			} catch (err) { console.error("Cannot append guard log:", err); }
		}
		function block(rule: string, reason: string, notify = true) {
			log(rule, "deny");
			if (notify && tui) ctx.ui.notify(reason, "warning");
			return { block: true, reason };
		}
		// In print, JSON and RPC modes only assistant text reaches the user.
		if (tool === "say" && ctx.mode !== "tui") return block("say", "No `say` tool in this mode. Reply in plain assistant text.", false);
		const repeat = state.loop.before(call);
		if (repeat) return block("loop", repeat);

		const paths = { cwd: ctx.cwd, project: state.project, home: homedir(), canonical: canonicalPath, isDirectory };
		const override = input.cwd ?? input.workdir;
		if (shell !== undefined && typeof override === "string") paths.cwd = resolvePath(override, paths);
		const options = { ...paths, tui, config: state.config, remembered: state.remembered, classifier: !!state.classifier };
		let decision = decide(call, options);
		if (state.allowAll && (decision.action === "classify" || decision.action === "ask" && decision.rule === "dangerous")) {
			log(decision.rule, "allow", "allow-all");
			decision = { rule: "allow", action: "allow" };
		}
		if (decision.action === "classify" && state.classifier) {
			const verdict = await state.classifier.judge({ command, cwd: paths.cwd, project: state.project });
			decision = decide(call, { ...options, verdict });
			log(verdict.verdict, decision.action, verdict.reason.slice(0, 500));
		}
		if (decision.action === "deny") return block(decision.rule, decision.reason!);
		if (decision.action === "ask") {
			log(decision.rule, "ask");
			const choices = decision.remember ? ["Allow once", "Allow for this session", "Always allow in this project", "Deny"] : ["Allow once", "Deny"];
			const answer = await ctx.ui.select(`${decision.reason}\n\n${shell ?? command}`, choices, { blockedKind: "permission" });
			if (!answer || !choices.includes(answer) || answer === "Deny") return block(decision.rule, "Blocked by user");
			if (answer === "Always allow in this project") {
				try { await saveApproval(state.file, state.project, command); } catch (err) {
					return block("approval", "Cannot save project approval: " + err);
				}
			}
			if (answer !== "Allow once") state.remembered.add(command);
			log(decision.rule, answer);
		}
		state.loop.record(call, event.toolCallId);
	});

	pi.on("tool_result", (event) => {
		const warning = session.loop.result({ tool: event.toolName, input: event.input }, event.toolCallId, event.content, event.isError);
		if (!warning) return;
		const content = [...event.content];
		const last = content.at(-1);
		if (last?.type === "text") content[content.length - 1] = { ...last, text: last.text + "\n" + warning };
		else content.push({ type: "text", text: warning });
		return { content, structuredContent: event.structuredContent };
	});
}
