import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { getAgentDir, type ExtensionAPI, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { isKeyRelease, parseKey } from "@earendil-works/pi-tui";
import { BRAND, chip } from "../lib/brand-kit.ts";
import { section } from "../lib/config.ts";
import { applyNames, parseNames } from "../lib/names.ts";
import { spawnVoice, type VoiceConfig, VoiceLoop } from "../lib/voice.ts";

const labels = { idle: "🎙 voice", listening: "🎙 listening", transcribing: "✎ transcribing", speaking: "🔊 speaking" };
const shortcut = "f8";

export default function (pi: ExtensionAPI) {
	let enabled = false;
	let loop: VoiceLoop | undefined;
	let unsubscribe: (() => void) | undefined;
	let voiced = false;
	let answer = "";
	let dictionary: Set<string> | undefined;

	function fixNames(text: string, cwd: string) {
		const cfg = section<{ file: string; enabled: boolean }>(cwd, "names");
		const file = cfg.file ?? join(homedir(), "Documents/Documents/MyProjects/laghari-vault/wiki/me/names.md");
		if (cfg.enabled === false || !existsSync(file)) return text;
		if (!dictionary) {
			const dict = "/usr/share/dict/words";
			dictionary = new Set(existsSync(dict) ? readFileSync(dict, "utf8").toLowerCase().split("\n") : []);
		}
		const { rules } = parseNames(readFileSync(file, "utf8"), word => dictionary!.has(word.toLowerCase()));
		return applyNames(text, rules).text;
	}

	function status(ctx: ExtensionContext) {
		if (ctx.hasUI) ctx.ui.setStatus("voice", enabled && loop ? chip(BRAND.mint, labels[loop.state]) : undefined);
	}

	pi.on("session_start", (_event, ctx) => {
		enabled = voiced = false;
		answer = "";
		loop = new VoiceLoop({
			root: join(getAgentDir(), "llh-voice"),
			bin: fileURLToPath(new URL("../bin/video/", import.meta.url)),
			spawn: spawnVoice,
			after(ms, fn) {
				const timer = setTimeout(fn, ms);
				return () => clearTimeout(timer);
			},
			idle: () => ctx.isIdle(),
			fix: text => fixNames(text, ctx.cwd),
			send(text, steer) {
				voiced = true;
				if (steer) pi.sendUserMessage(text, { deliverAs: "steer" });
				else pi.sendUserMessage(text);
			},
			status: () => status(ctx),
			notice: text => { if (ctx.hasUI) ctx.ui.notify(text, "info"); },
		});
		if (ctx.hasUI) unsubscribe = ctx.ui.onTerminalInput(data => {
			if (loop?.state === "speaking" && !isKeyRelease(data) && (parseKey(data) || /^[^\x1b]/u.test(data) || data.startsWith("\x1b[200~"))) loop.interrupt();
			return undefined;
		});
	});

	function toggle(ctx: ExtensionContext) {
		if (!enabled || !loop || !ctx.hasUI) return;
		if (loop.state === "listening") loop.finishRecording();
		else void loop.listen(section<VoiceConfig>(ctx.cwd, "voice"));
	}

	pi.registerShortcut(shortcut, { description: "Start or finish voice recording", handler: toggle });
	pi.registerCommand("voice", {
		description: "Local dictation and spoken replies. /voice on|off|listen|stop (F8 toggles recording)",
		handler: async (args, ctx) => {
			if (!ctx.hasUI || !loop) return;
			switch (args.trim().toLowerCase()) {
				case "on": enabled = true; break;
				case "off": enabled = false; voiced = false; loop.interrupt(); break;
				case "stop": voiced = false; loop.interrupt(); break;
				case "listen":
					if (enabled) toggle(ctx);
					else ctx.ui.notify("Enable dictation with /voice on.", "info");
					break;
				default: ctx.ui.notify("Use /voice on, off, listen or stop. F8 starts or finishes recording.", "info");
			}
			status(ctx);
		},
	});
	pi.on("input", (event, ctx) => {
		loop?.interrupt();
		if (ctx.isIdle() && event.source !== "extension") voiced = false;
	});
	pi.on("agent_start", () => { answer = ""; });
	pi.on("message_end", ({ message }) => {
		if (enabled && message.role === "assistant") {
			answer = message.stopReason === "error" || message.stopReason === "aborted" ? ""
				: message.content.filter(part => part.type === "text").map(part => part.text).join("\n");
		}
	});
	pi.on("agent_settled", ({ aborted }, ctx) => {
		const fromVoice = voiced;
		voiced = false;
		if (!enabled || !ctx.hasUI || aborted) return;
		const cfg = section<VoiceConfig>(ctx.cwd, "voice");
		if (fromVoice || cfg.speakAll) void loop?.speak(answer, cfg);
		answer = "";
	});
	pi.on("session_shutdown", (_event, ctx) => {
		enabled = voiced = false;
		unsubscribe?.();
		unsubscribe = undefined;
		loop?.interrupt();
		loop = undefined;
		status(ctx);
	});
}
