/**
 * Companion Extension — one live status line above the editor that follows the agent.
 *
 * States: thinking (purple, dots), tool (blue chip with the current call), error (red,
 * "✗ X failed" for 2 s), done (mint, "done in Ns" with tools and tok/s), stopped, and idle ("your move").
 * The timer runs only while the agent works. The pixel Vexel is in the banner only.
 *
 * Config (harness.json key "companion"): { "enabled": true }
 * Command: /vexel on|off
 */

import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { BRAND, setColorMode } from "../lib/brand-kit.ts";
import { type CompanionView, companionLines } from "../lib/companion.ts";
import { section } from "../lib/config.ts";

type Mode = "idle" | "thinking" | "tool" | "error" | "done" | "stopped";

const TICK_MS = 400;
const DONE_MS = 8000;
const ERROR_MS = 2000;

function configEnabled(cwd: string): boolean {
	return section<{ enabled: boolean }>(cwd, "companion").enabled ?? true;
}

function summarize(name: string, args: unknown, cwd: string): string {
	const a = (args ?? {}) as Record<string, unknown>;
	const s = (v: unknown) => (typeof v === "string" ? v.replace(cwd + "/", "") : "");
	switch (name) {
		case "bash":
			return `$ ${s(a.command).split("\n")[0]}`;
		case "read":
		case "write":
		case "edit":
			return `${name} ${s(a.path ?? a.file_path)}`;
		case "grep":
			return `grep ${s(a.pattern)} ${s(a.path)}`.trim();
		case "find":
			return `find ${s(a.pattern ?? a.glob)}`.trim();
		case "ls":
			return `ls ${s(a.path) || "."}`;
		default:
			return name;
	}
}

export default function (pi: ExtensionAPI) {
	let enabled = true;
	let mode: Mode = "idle";
	let tool = "";
	let failedTool = "";
	let runStart = 0;
	let tools = 0;
	let lastRun: { secs: number; tools: number } | undefined;
	let tokPerSec: number | undefined;
	let msgStart = 0;
	let tick = 0;
	let requestRender: (() => void) | undefined;
	let anim: ReturnType<typeof setInterval> | undefined;
	const timers = new Set<ReturnType<typeof setTimeout>>();

	const later = (ms: number, fn: () => void) => {
		const t = setTimeout(() => {
			timers.delete(t);
			fn();
		}, ms);
		t.unref?.();
		timers.add(t);
	};
	const stopAnim = () => {
		if (anim) clearInterval(anim);
		anim = undefined;
	};
	const clearAll = () => {
		stopAnim();
		for (const t of timers) clearTimeout(t);
		timers.clear();
	};
	const secs = () => Math.round((Date.now() - runStart) / 100) / 10;
	const speed = () => (tokPerSec ? ` · ⚡ ${Math.round(tokPerSec)} tok/s` : "");

	function view(): CompanionView {
		switch (mode) {
			case "thinking":
				return { fill: BRAND.purple, text: `thinking${".".repeat((tick % 3) + 1)}`, detail: `${secs()}s · ${tools} tools${speed()}` };
			case "tool":
				return { fill: BRAND.blue, text: `⚙ ${tool}`, detail: `${secs()}s · ${tools} tools${speed()}` };
			case "error":
				return { fill: BRAND.red, text: `✗ ${failedTool} failed`, detail: `${secs()}s · ${tools} tools` };
			case "done":
				return { fill: BRAND.mint, text: `✓ done in ${lastRun?.secs ?? 0}s`, detail: `${lastRun?.tools ?? 0} tools${speed()}` };
			case "stopped":
				return { fill: BRAND.red, text: "stopped", detail: `${lastRun?.secs ?? 0}s · ${lastRun?.tools ?? 0} tools` };
			default:
				return {
					fill: BRAND.yellow,
					text: "your move",
					detail: lastRun ? `last run ${lastRun.secs}s · ${lastRun.tools} tools${speed()}` : undefined,
				};
		}
	}

	function set(next: Mode) {
		mode = next;
		tick = 0;
		requestRender?.();
	}

	function mount(ctx: ExtensionContext) {
		ctx.ui.setWidget(
			"vexel",
			(tui, theme) => {
				requestRender = () => tui.requestRender();
				return {
					render(width: number): string[] {
						setColorMode(theme.getColorMode());
						return companionLines(view(), width, (s) => theme.fg("dim", s));
					},
					invalidate() {},
				};
			},
			{ placement: "aboveEditor" },
		);
	}

	pi.on("session_start", async (_event, ctx) => {
		if (ctx.mode !== "tui") return;
		enabled = configEnabled(ctx.cwd);
		if (enabled) mount(ctx);
	});

	pi.on("session_shutdown", async () => {
		clearAll();
	});

	pi.on("agent_start", async () => {
		if (!enabled) return;
		clearAll();
		runStart = Date.now();
		tools = 0;
		set("thinking");
		anim = setInterval(() => {
			tick++;
			requestRender?.();
		}, TICK_MS);
		anim.unref?.();
	});

	// Output speed: from the first streamed token to the end, so prompt reading time is not counted.
	pi.on("message_start", async () => {
		msgStart = 0;
	});

	pi.on("message_update", async (event) => {
		if (!msgStart && (event.message as { role?: string }).role === "assistant") msgStart = Date.now();
	});

	pi.on("message_end", async (event) => {
		const m = event.message as { role?: string; usage?: { output?: number } };
		const out = m.role === "assistant" ? m.usage?.output : undefined;
		const dt = msgStart ? (Date.now() - msgStart) / 1000 : 0;
		if (out && out > 20 && dt > 0.2) tokPerSec = out / dt;
	});

	pi.on("tool_execution_start", async (event, ctx) => {
		if (!enabled || event.parentToolCallId) return;
		tools++;
		tool = summarize(event.toolName, event.args, ctx.cwd);
		set("tool");
	});

	pi.on("tool_execution_end", async (event) => {
		if (!enabled || event.parentToolCallId) return;
		if (event.isError) {
			failedTool = event.toolName;
			set("error");
			later(ERROR_MS, () => {
				if (mode === "error") set("thinking");
			});
		} else if (mode === "tool") {
			set("thinking");
		}
	});

	pi.on("agent_end", async (event) => {
		if (!enabled) return;
		stopAnim();
		const last = [...event.messages].reverse().find((m) => (m as { role?: string }).role === "assistant") as
			| { stopReason?: string }
			| undefined;
		lastRun = { secs: secs(), tools };
		set(last?.stopReason === "aborted" || last?.stopReason === "error" ? "stopped" : "done");
		later(DONE_MS, () => {
			if (mode === "done" || mode === "stopped") set("idle");
		});
	});

	pi.registerCommand("vexel", {
		description: "Show or hide the live status line: /vexel on|off",
		handler: async (args, ctx) => {
			const arg = args.trim().toLowerCase();
			if (arg !== "on" && arg !== "off") {
				ctx.ui.notify(`Status line is ${enabled ? "on" : "off"}. Use /vexel on|off`, "info");
				return;
			}
			enabled = arg === "on";
			clearAll();
			if (enabled) {
				set("idle");
				mount(ctx);
			} else {
				ctx.ui.setWidget("vexel", undefined);
				requestRender = undefined;
			}
			ctx.ui.notify(`Status line ${enabled ? "on" : "off"}`, "info");
		},
	});
}
