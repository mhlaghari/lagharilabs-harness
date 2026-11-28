/**
 * Warm Extension — fills a self-hosted model's prompt cache before the first prompt.
 *
 * At start, it sends one request with the session's system prompt and tools (one-token
 * cap, through Pi's own request builder), so the first real reply does not re-read them
 * cold: on the DGX, first reply 9–11 s → 3 s. Between runs nothing is needed: the DGX
 * keeps cache entries until memory runs short (a 10-minute idle gap still hit), and Pi's
 * own idle warmer skips $0 models anyway.
 *
 * Config (harness.json key "warm"): { "enabled": true, "providers": ["dgx"] }
 */

import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { section } from "../lib/config.ts";

interface WarmConfig {
	enabled: boolean;
	providers: string[];
}

export default function (pi: ExtensionAPI) {
	let cfg: WarmConfig = { enabled: true, providers: ["dgx"] };
	const applies = (ctx: ExtensionContext) => cfg.enabled && !!ctx.model && cfg.providers.includes(ctx.model.provider);

	async function warmStart(ctx: ExtensionContext) {
		const model = ctx.model;
		if (!model) return;
		// Same tools in the same order as Pi's request, or the cached prefix stops at the first mismatch.
		const byName = new Map(pi.getAllTools().map((t) => [t.name, t]));
		const tools = pi
			.getActiveTools()
			.flatMap((name) => {
				const t = byName.get(name);
				return t ? [{ name: t.name, description: t.description, parameters: t.parameters }] : [];
			});
		const t0 = Date.now();
		try {
			// The same call Pi's own cache warmer uses; the registry resolves auth.
			const reply = await ctx.modelRegistry
				.streamSimple(
					model,
					{ systemPrompt: ctx.getSystemPrompt(), messages: [{ role: "user", content: "ok", timestamp: Date.now() }], tools },
					{ maxTokens: 1 },
				)
				.result();
			pi.events.emit("llh:warm", { ms: Date.now() - t0, input: reply.usage.input, cacheRead: reply.usage.cacheRead });
		} catch {
			// A failed warm-up costs nothing: the first real request just starts cold.
		}
	}

	pi.on("session_start", async (_event, ctx) => {
		cfg = { ...cfg, ...section<WarmConfig>(ctx.cwd, "warm") };
		if (ctx.mode !== "tui" || !applies(ctx)) return;
		// Let the other extensions finish registering tools before reading the tool set.
		setTimeout(() => void warmStart(ctx), 300).unref?.();
	});
}
