import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { section } from "../lib/config.ts";
import { isNodeCommand, parseProbeArgs, runProbe } from "../lib/probe.ts";

export default function (pi: ExtensionAPI) {
	let active: AbortController | undefined;
	pi.on("session_shutdown", () => active?.abort());

	pi.registerCommand("probe", {
		description: "Capture one breakpoint from a Node test",
		handler: async (args, ctx) => {
			const notify = (message: string, type: "warning" | "info") => {
				if (ctx.hasUI) ctx.ui.notify(message, type);
				else console.error(message);
			};
			const input = parseProbeArgs(args);
			if (!input) {
				notify("Usage: /probe [--show] <test command> -- <file>:<line> [expr1, expr2]", "warning");
				return;
			}
			if (!isNodeCommand(input.command)) {
				notify("/probe supports Node test commands only, with the inspector managed by Pi.", "warning");
				return;
			}
			if (active) {
				notify("A probe is already running.", "warning");
				return;
			}
			const controller = new AbortController();
			active = controller;
			try {
				const { timeoutMs } = section<{ timeoutMs: number }>(ctx.cwd, "probe");
				const timeout = timeoutMs && Number.isInteger(timeoutMs) && timeoutMs > 0 && timeoutMs <= 2_147_483_647 ? timeoutMs : 60_000;
				const result = await runProbe(input, ctx.cwd, timeout, controller.signal);
				if (controller.signal.aborted) return;
				if (result.error) notify(result.error, "warning");
				if (!result.observation) return;
				const message = `Runtime probe at ${input.file}:${input.line}:\n${result.observation}`;
				if (input.show) notify(message, "info");
				else pi.sendUserMessage(message, { deliverAs: "followUp", expandPromptTemplates: false });
			} finally {
				active = undefined;
			}
		},
	});
}
