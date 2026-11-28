import { appendFile } from "node:fs/promises";
import { join } from "node:path";
import { getAgentDir, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { matchesKey, stripTerminalSequences, truncateToWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import { consult, DEFAULT_LOCAL_PROVIDERS, DEFAULT_REVIEW_MODELS, type ConsultConfig } from "../lib/consult.ts";
import { section, topValue } from "../lib/config.ts";

export default function (pi: ExtensionAPI) {
	let active: AbortController | undefined;

	pi.on("session_shutdown", () => active?.abort());
	pi.registerCommand("consult", {
		description: "Ask a second model using only the text you confirm",
		handler: async (args, ctx) => {
			if (!ctx.hasUI || ctx.mode !== "tui") {
				if (ctx.hasUI) ctx.ui.notify("/consult requires the TUI.", "warning");
				else console.error("/consult requires the TUI.");
				return;
			}
			if (active) {
				ctx.ui.notify("A consult is already open.", "warning");
				return;
			}

			const controller = new AbortController();
			active = controller;
			try {
				const { review = DEFAULT_REVIEW_MODELS } = section<{ review: typeof DEFAULT_REVIEW_MODELS }>(ctx.cwd, "roles");
				const draft = ctx.ui.getEditorText();
				await consult({
					hasUI: ctx.hasUI,
					ui: ctx.ui,
					registry: ctx.modelRegistry,
					config: section<ConsultConfig>(ctx.cwd, "consult"),
					review,
					localProviders: topValue<string[]>(ctx.cwd, "localProviders") ?? DEFAULT_LOCAL_PROVIDERS,
					prefill: [args, draft === args || /^\/consult(?:\s|$)/.test(draft) ? "" : draft].filter(Boolean).join("\n\n"),
					signal: controller.signal,
					log: (entry) => appendFile(join(getAgentDir(), "llh-consult-log.jsonl"), JSON.stringify(entry) + "\n", { mode: 0o600 }),
					addMessage: (message) => pi.sendUserMessage(message, { deliverAs: "followUp", expandPromptTemplates: false }),
					showAnswer: async (model, answer) => {
						const text = stripTerminalSequences(answer).replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, "");
						await ctx.ui.custom<void>((tui, theme, keys, done) => {
							let offset = 0;
							let lastOffset = 0;
							return {
								render(width) {
									const rows = Math.max(1, tui.terminal.rows - 5);
									const lines = wrapTextWithAnsi(text, Math.max(1, width));
									lastOffset = Math.max(0, lines.length - rows);
									offset = Math.min(offset, lastOffset);
									return [
										truncateToWidth(theme.fg("accent", `Second opinion from ${model}`), width),
										...lines.slice(offset, offset + rows),
										truncateToWidth("↑/↓ Scroll · Enter Continue", width),
									];
								},
								handleInput(data) {
									if (keys.matches(data, "tui.select.confirm") || keys.matches(data, "tui.select.cancel")) done();
									if (matchesKey(data, "up")) offset = Math.max(0, offset - 1);
									if (matchesKey(data, "down")) offset = Math.min(lastOffset, offset + 1);
									tui.requestRender();
								},
								invalidate() {},
							};
						});
					},
				});
			} finally {
				active = undefined;
			}
		},
	});
}
