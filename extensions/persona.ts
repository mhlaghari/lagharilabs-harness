/**
 * Persona Extension — the code half of an llh persona (personas/<name>/persona.json).
 *
 * bin/llh puts the persona's soul and context files into the system prompt and sets
 * LLH_PERSONA_DIR. This extension adds the parts that must be enforced in code:
 * - blocks `read` and `bash` calls that match `blockReads` (e.g. a skill pack's sample voice);
 * - runs `voiceCheck` (lib/voice-check.ts) on every ```draft block in the final reply. On
 *   failure the issues go back to the model and Pi continues once; if they remain, the
 *   draft is shown with a warning. One retry per prompt you send, so it never loops.
 * Private names (employer, clients) come from harness.json `persona.privateNames`, so they
 * never live in this repo; they join `voiceCheck.privateNames`.
 * Status chip: "✎ marketing · voice ✓" or "· voice: N issues".
 * Without LLH_PERSONA_DIR (any non-persona profile) it does nothing.
 */

import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { BRAND, chip, setColorMode } from "../lib/brand-kit.ts";
import { section } from "../lib/config.ts";
import { type NameRule, parseNames } from "../lib/names.ts";
import { checkDraft, extractDrafts, type VoiceRules } from "../lib/voice-check.ts";

interface Persona {
	name: string;
	blockReads?: string[];
	denyTools?: string[];
	blockReason?: string;
	voiceCheck?: VoiceRules & { namesFile?: string };
}

const home = (p: string) => (p.startsWith("~/") ? join(homedir(), p.slice(2)) : p);

function textOf(content: unknown): string {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	return content.map((b) => ((b as { type?: string }).type === "text" ? ((b as { text?: string }).text ?? "") : "")).join("\n");
}

export default function (pi: ExtensionAPI) {
	let persona: Persona | undefined;
	let blocks: RegExp[] = [];
	let names: NameRule[] = [];
	let lastReply = "";
	let retried = false;

	function status(ctx: ExtensionContext, voice?: string, ok = true) {
		if (!persona || !ctx.hasUI) return;
		setColorMode(ctx.ui.theme.getColorMode());
		ctx.ui.setStatus("persona", chip(ok ? BRAND.purple : BRAND.red, `✎ ${persona.name}${voice ? ` · ${voice}` : ""}`));
	}

	pi.on("session_start", async (_event, ctx) => {
		const dir = process.env.LLH_PERSONA_DIR;
		if (!dir || !existsSync(join(dir, "persona.json"))) return;
		persona = JSON.parse(readFileSync(join(dir, "persona.json"), "utf-8")) as Persona;
		blocks = (persona.blockReads ?? []).map((s) => new RegExp(s, "i"));
		if (persona.voiceCheck) {
			const privateNames = section<{ privateNames: string[] }>(ctx.cwd, "persona").privateNames;
			if (Array.isArray(privateNames)) {
				persona.voiceCheck.privateNames = [...persona.voiceCheck.privateNames, ...privateNames.filter((n) => typeof n === "string")];
			}
		}
		const namesFile = persona.voiceCheck?.namesFile && home(persona.voiceCheck.namesFile);
		if (namesFile && existsSync(namesFile)) {
			let dict = new Set<string>();
			try {
				dict = new Set(readFileSync("/usr/share/dict/words", "utf-8").toLowerCase().split("\n"));
			} catch {}
			names = parseNames(readFileSync(namesFile, "utf-8"), (w) => dict.has(w.toLowerCase())).rules;
		}
		status(ctx);
	});

	pi.on("input", async () => {
		retried = false;
		return { action: "continue" };
	});

	pi.on("tool_call", async (event) => {
		if (!persona) return undefined;
		if (persona.denyTools?.includes(event.toolName)) {
			return { block: true, reason: `The ${persona.name} persona denies the ${event.toolName} tool.` };
		}
		if (!blocks.length) return undefined;
		const input = event.input as Record<string, unknown>;
		const target = event.toolName === "read" ? String(input.path ?? "") : event.toolName === "bash" ? String(input.command ?? "") : "";
		if (target && blocks.some((re) => re.test(target))) {
			return { block: true, reason: persona.blockReason ?? "Blocked by the persona." };
		}
		return undefined;
	});

	pi.on("message_end", async (event) => {
		const m = event.message as { role?: string; content?: unknown };
		if (m.role === "assistant") lastReply = textOf(m.content);
	});

	pi.on("agent_before_settle", async (event, ctx) => {
		const rules = persona?.voiceCheck;
		if (!rules) return;
		const drafts = extractDrafts(lastReply);
		if (!drafts.length) return;
		const report = drafts
			.map((d, i) => ({ i: i + 1, issues: checkDraft(d, rules, names) }))
			.filter((r) => r.issues.length);
		const count = report.reduce((n, r) => n + r.issues.length, 0);
		if (!count) {
			status(ctx, "voice ✓");
			return;
		}
		status(ctx, `voice: ${count} issue${count > 1 ? "s" : ""}`, false);
		if (retried) {
			if (ctx.hasUI) ctx.ui.notify(`Voice check: ${count} issue(s) remain after one fix. The draft is shown as is.`, "warning");
			return;
		}
		retried = true;
		if (ctx.hasUI) ctx.ui.notify(`Voice check: ${count} issue(s), sending the draft back once`, "info");
		const lines = report.map((r) => `Draft ${r.i}:\n${r.issues.map((s) => `- ${s}`).join("\n")}`).join("\n");
		return {
			entries: [
				...event.entries,
				{
					type: "custom_message",
					customType: "voice-check",
					content: `Voice check failed (code, not opinion). Fix every issue below and return each full corrected draft in a \`\`\`draft block. Do not add facts you do not have.\n\n${lines}`,
					display: false,
				},
			],
			continue: true,
		};
	});
}
