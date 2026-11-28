import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { section, topValue } from "../lib/config.ts";
import { generateTitle, type Candidate } from "../lib/title.ts";

// Match roles.ts when the owner has no role or provider overrides.
const defaultTiny = [{ provider: "ollama", model: "qwen3.5:4b" }];
const defaultLocal = ["ollama", "llama.cpp", "lmstudio", "mlx", "vllm"];

export default function (pi: ExtensionAPI) {
	let attempted = false;
	let session = new AbortController();

	pi.on("session_start", () => {
		attempted = false;
		session = new AbortController();
	});
	pi.on("session_shutdown", () => session.abort());

	pi.on("agent_end", async (_event, ctx) => {
		if (attempted) return;
		attempted = true;
		if (ctx.sessionManager.getSessionName()) return;
		const config = section<{ headless: boolean; timeoutMs: number }>(ctx.cwd, "title");
		const tui = ctx.hasUI && ctx.mode === "tui";
		if (!tui && !config.headless) return;

		let prompt = "";
		for (const entry of ctx.sessionManager.getBranch()) {
			if (entry.type !== "message" || entry.message.role !== "user") continue;
			const content = entry.message.content;
			prompt = typeof content === "string" ? content : content.filter(block => block.type === "text").map(block => block.text).join("\n");
			break;
		}

		const tiny = section<{ tiny: Candidate[] }>(ctx.cwd, "roles").tiny ?? defaultTiny;
		const local = topValue<string[]>(ctx.cwd, "localProviders") ?? defaultLocal;
		const signal = session.signal;
		const title = await generateTitle(prompt, tiny, local, async (candidate, input, signal) => {
			const model = ctx.modelRegistry.find(candidate.provider, candidate.model);
			if (!model) return "";
			const reply = await ctx.modelRegistry.streamSimple(model, {
				systemPrompt: "Write a 3 to 6 word title for this coding task. Reply with the title only.",
				messages: [{ role: "user", content: input, timestamp: Date.now() }],
			}, {
				maxTokens: 24, maxRetries: 0, signal,
				// qwen3.5 on Ollama spends the whole budget thinking (empty title) unless reasoning is off.
				onPayload: (payload) => (model.api === "openai-completions" ? { ...(payload as object), reasoning_effort: "none" } : undefined),
			}).result();
			if (reply.stopReason === "error" || reply.stopReason === "aborted") return "";
			return reply.content.filter(block => block.type === "text").map(block => block.text).join("\n");
		}, config.timeoutMs, signal);

		if (signal.aborted || ctx.sessionManager.getSessionName()) return;
		pi.setSessionName(title);
		if (tui) ctx.ui.setTitle(`Laghari Labs Harness · ${title}`);
	});
}
