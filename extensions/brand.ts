/**
 * Brand Extension — Laghari Labs Harness banner and terminal title.
 *
 * Replaces Pi's built-in startup header with the LLH banner (lib/banner.ts):
 * pixel Vexel on a blue tile, the pixel wordmark, a red HARNESS band, brand
 * chips with hard offset shadows, and a "where you left off" card (next step
 * from HANDOFF.md or STATUS.md, plus git state). `/pi-header` restores Pi's header.
 * `/profile` shows the llh profile (bin/llh) and its modules.
 * A folder pill leads the footer status line, so the working folder stays in view.
 */

import { existsSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { VERSION } from "@earendil-works/pi-coding-agent";
import { truncateToWidth } from "@earendil-works/pi-tui";
import { bannerLines, type LeftOff } from "../lib/banner.ts";
import { BRAND, fgbg, inkFor, setColorMode } from "../lib/brand-kit.ts";
import { nextFromHandoff, nextFromStatus } from "../lib/leftoff.ts";

function harnessVersion(): string {
	try {
		const dir = dirname(fileURLToPath(import.meta.url));
		const pkg = JSON.parse(readFileSync(join(dir, "..", "package.json"), "utf-8")) as { version?: string };
		return pkg.version ?? "0.0.0";
	} catch {
		return "0.0.0";
	}
}

function ago(ms: number): string {
	const m = Math.round((Date.now() - ms) / 60000);
	if (m < 60) return `${Math.max(1, m)}m ago`;
	if (m < 48 * 60) return `${Math.round(m / 60)}h ago`;
	return `${Math.round(m / 1440)}d ago`;
}

function nextStep(cwd: string): Pick<LeftOff, "next" | "source"> {
	for (const [file, parse] of [
		["HANDOFF.md", nextFromHandoff],
		["STATUS.md", nextFromStatus],
	] as const) {
		const path = join(cwd, file);
		if (!existsSync(path)) continue;
		const next = parse(readFileSync(path, "utf-8"));
		if (next) return { next, source: `${file} · ${ago(statSync(path).mtimeMs)}` };
	}
	return {};
}

async function gitLine(pi: ExtensionAPI, cwd: string): Promise<string | undefined> {
	const git = (...args: string[]) => pi.exec("git", ["-C", cwd, ...args], { timeout: 2000 });
	const branch = await git("rev-parse", "--abbrev-ref", "HEAD");
	if (branch.code !== 0) {
		const inRepo = await git("rev-parse", "--git-dir");
		if (inRepo.code !== 0) return undefined;
	}
	const status = await git("status", "--porcelain");
	const dirty = status.stdout.split("\n").filter(Boolean).length;
	const last = await git("log", "-1", "--format=%cr");
	const files = dirty ? `${dirty} uncommitted` : "clean";
	if (branch.code !== 0 || last.code !== 0 || !last.stdout.trim()) return `git · ${files} · no commits yet`;
	return `git ${branch.stdout.trim()} · ${files} · last commit ${last.stdout.trim()}`;
}

export default function (pi: ExtensionAPI) {
	const llh = harnessVersion();

	pi.on("session_start", async (_event, ctx: ExtensionContext) => {
		if (ctx.mode !== "tui") return;
		ctx.ui.setTitle("Laghari Labs Harness");
		// Pi sorts footer statuses by key; "folder" comes first. Ink pill on a light theme, cream on a dark one.
		setColorMode(ctx.ui.theme.getColorMode());
		const pill = inkFor(ctx.ui.theme.appearance);
		const folder = ctx.cwd === homedir() ? "~" : basename(ctx.cwd);
		ctx.ui.setStatus("folder", fgbg(pill === BRAND.ink ? BRAND.cream : BRAND.ink, pill, ` 📁 ${folder} `));
		const leftOff: LeftOff = nextStep(ctx.cwd);
		let requestRender: (() => void) | undefined;
		ctx.ui.setHeader((tui, theme) => {
			requestRender = () => tui.requestRender();
			return {
				render(width: number): string[] {
					setColorMode(theme.getColorMode());
					const model = ctx.model ? `${ctx.model.provider}/${ctx.model.id}` : undefined;
					return bannerLines(
						width,
						process.stdout.rows ?? 0,
						{ llh, pi: VERSION, model, project: basename(ctx.cwd), profile: process.env.LLH_PROFILE, leftOff },
						{ appearance: theme.appearance, muted: (s) => theme.fg("muted", s), dim: (s) => theme.fg("dim", s) },
					).map((line) => truncateToWidth(line, width));
				},
				invalidate() {},
			};
		});
		// Git can take a moment in big repos; fill it in when it arrives.
		gitLine(pi, ctx.cwd)
			.then((line) => {
				leftOff.git = line;
				requestRender?.();
			})
			.catch(() => {});
	});

	pi.registerCommand("profile", {
		description: "Show the llh profile and its modules",
		handler: async (_args, ctx) => {
			const profile = process.env.LLH_PROFILE;
			if (!profile) {
				ctx.ui.notify("Started without llh, so every installed package is loaded. Start `llh <profile>` to choose; `llh --profiles` lists them.", "info");
				return;
			}
			const modules = (process.env.LLH_MODULES ?? "").split(",").filter(Boolean);
			ctx.ui.notify(
				`Profile ${profile}: ${modules.join(", ")}\nTo switch, quit and run \`llh <profile> -c\` (continues this session). \`llh --explain <profile>\` shows what each loads.`,
				"info",
			);
		},
	});

	pi.registerCommand("pi-header", {
		description: "Restore the built-in Pi header",
		handler: async (_args, ctx) => {
			ctx.ui.setHeader(undefined);
			ctx.ui.notify("Built-in Pi header restored", "info");
		},
	});
}
