/**
 * Notify Extension
 *
 * Plays a sound when a run ends in the TUI (like Claude Code's Stop hook), and sends a
 * macOS notification (plus the standard OSC 777 terminal escape in TUI mode) when the
 * run took long enough to matter. Headless runs (-p, subagents) stay silent.
 *
 * Config in harness.json under the `notify` key ("sound": "" turns the sound off):
 * ```json
 * { "notify": { "minSeconds": 20, "title": "Laghari Harness", "sound": "~/.pi/agent/sounds/mario-powerup.mp3" } }
 * ```
 */

import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { section } from "../lib/config.ts";

interface NotifyConfig {
	minSeconds: number;
	title: string;
	sound: string;
}

const DEFAULTS: NotifyConfig = { minSeconds: 20, title: "Laghari Harness", sound: join(getAgentDir(), "sounds", "mario-powerup.mp3") };

/** Fire and forget: afplay runs on its own, so the TUI never waits for the sound. */
function playSound(path: string): void {
	const file = path.startsWith("~/") ? join(homedir(), path.slice(2)) : path;
	if (process.platform !== "darwin" || !file || !existsSync(file)) return;
	try {
		spawn("afplay", [file], { detached: true, stdio: "ignore" }).unref();
	} catch {
		// A missing sound never matters to the run.
	}
}

function loadNotifyConfig(cwd: string): NotifyConfig {
	return { ...DEFAULTS, ...section<NotifyConfig>(cwd, "notify") };
}

async function fire(pi: ExtensionAPI, ctx: ExtensionContext, title: string, elapsedSeconds: number): Promise<void> {
	if (process.platform === "darwin") {
		try {
			await pi.exec("osascript", [
				"-e",
				`display notification "Ready for input (${Math.round(elapsedSeconds)}s)" with title "${title}"`,
			]);
		} catch {
			// Notification delivery is best-effort; never fail the run for it.
		}
	}
	if (ctx.mode === "tui") {
		process.stdout.write(`\x1b]777;notify;${title};Ready for input\x07`);
	}
}

export default function (pi: ExtensionAPI) {
	let startedAt = 0;

	pi.on("agent_start", async () => {
		startedAt = Date.now();
	});

	pi.on("agent_settled", async (_event, ctx) => {
		const cfg = loadNotifyConfig(ctx.cwd);
		if (ctx.mode === "tui") playSound(cfg.sound);
		const elapsed = (Date.now() - startedAt) / 1000;
		if (elapsed < cfg.minSeconds) return;
		await fire(pi, ctx, cfg.title, elapsed);
	});

	pi.registerCommand("notify-test", {
		description: "Play the finish sound and fire the settled-run notification now",
		handler: async (_args, ctx) => {
			const cfg = loadNotifyConfig(ctx.cwd);
			playSound(cfg.sound);
			const start = startedAt === 0 ? Date.now() : startedAt;
			await fire(pi, ctx, cfg.title, (Date.now() - start) / 1000);
		},
	});
}
