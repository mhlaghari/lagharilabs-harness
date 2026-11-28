/**
 * Names Extension — fixes dictated names before the model sees them.
 *
 * Rules come from the vault's wiki/me/names.md (lib/names.ts decides which rows are
 * safe without context). Each fix shows as a purple chip in the footer until the next
 * prompt. Commands (/...) and bash (!...) are never touched.
 *
 * Config (harness.json key "names"): { "enabled": true, "file": "<path to names.md>" }
 * Commands: /names (list rules and skipped rows), /names on|off
 */

import { existsSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { BRAND, chip } from "../lib/brand-kit.ts";
import { applyNames, type NameRule, parseNames, type SkippedRow } from "../lib/names.ts";
import { section } from "../lib/config.ts";

interface NamesConfig {
	enabled: boolean;
	file: string;
}

const DEFAULT_FILE = join(homedir(), "Documents/Documents/MyProjects/laghari-vault/wiki/me/names.md");

function loadConfig(cwd: string): NamesConfig {
	return { enabled: true, file: DEFAULT_FILE, ...section<NamesConfig>(cwd, "names") };
}

export default function (pi: ExtensionAPI) {
	let enabled = true;
	let rules: NameRule[] = [];
	let skipped: SkippedRow[] = [];
	let loadedFrom = "";
	let loadedMtime = 0;
	let dictionary: Set<string> | undefined;

	function refresh(ctx: ExtensionContext): void {
		const cfg = loadConfig(ctx.cwd);
		enabled = cfg.enabled;
		if (!existsSync(cfg.file)) {
			rules = [];
			skipped = [];
			return;
		}
		const mtime = statSync(cfg.file).mtimeMs;
		if (cfg.file === loadedFrom && mtime === loadedMtime) return;
		if (!dictionary) {
			try {
				dictionary = new Set(readFileSync("/usr/share/dict/words", "utf-8").toLowerCase().split("\n"));
			} catch {
				dictionary = new Set();
			}
		}
		const dict = dictionary;
		({ rules, skipped } = parseNames(readFileSync(cfg.file, "utf-8"), (w) => dict.has(w.toLowerCase())));
		loadedFrom = cfg.file;
		loadedMtime = mtime;
	}

	pi.on("session_start", async (_event, ctx) => {
		refresh(ctx);
	});

	pi.on("input", async (event, ctx) => {
		if (event.source !== "interactive" || !enabled) return { action: "continue" };
		const text = event.text.trimStart();
		if (text.startsWith("/") || text.startsWith("!")) return { action: "continue" };
		refresh(ctx); // picks up edits to names.md
		const result = applyNames(event.text, rules);
		if (ctx.hasUI) ctx.ui.setStatus("names", result.fixes.length ? chip(BRAND.purple, `✎ ${result.fixes.join(" · ")}`) : undefined);
		if (!result.fixes.length) return { action: "continue" };
		return { action: "transform", text: result.text, images: event.images };
	});

	pi.registerCommand("names", {
		description: "Dictation name fixes from the vault: /names, /names on|off",
		handler: async (args, ctx) => {
			const arg = args.trim().toLowerCase();
			if (arg === "on" || arg === "off") {
				enabled = arg === "on";
				ctx.ui.notify(`Name fixes ${enabled ? "on" : "off"} for this session`, "info");
				return;
			}
			refresh(ctx);
			if (!rules.length && !skipped.length) {
				ctx.ui.notify(`No names table found (${loadConfig(ctx.cwd).file})`, "warning");
				return;
			}
			const active = rules.map((r) => `${r.heard} → ${r.meant}`).join(", ");
			const left = skipped.map((s) => `${s.heard} (${s.reason})`).join(", ");
			ctx.ui.notify(
				`Name fixes ${enabled ? "on" : "off"}: ${rules.length} active, ${skipped.length} skipped.\nActive: ${active}\nSkipped: ${left}`,
				"info",
			);
		},
	});
}
