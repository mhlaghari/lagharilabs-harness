import { getAgentDir, type ExtensionAPI, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { BRAND, chip } from "../lib/brand-kit.ts";
import { topValue } from "../lib/config.ts";
import { openIndex, refreshIndex, searchIndex, type SearchParams } from "../lib/session-index.ts";

function canReturnHistory(ctx: ExtensionContext) {
	if (!ctx.model) return false;
	const providers = topValue<string[]>(ctx.cwd, "localProviders") ?? ["ollama", "llama.cpp", "lmstudio", "mlx", "vllm"];
	if (providers.includes(ctx.model.provider)) return true;
	try {
		const host = new URL(ctx.model.baseUrl).hostname;
		return host === "localhost" || host === "127.0.0.1" || host === "[::1]" || host.endsWith(".ts.net")
			|| /^100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(host);
	} catch {
		return false;
	}
}

export default function sessions(pi: ExtensionAPI) {
	let indexedFor: string | undefined;
	let queue = Promise.resolve();
	let lifecycle = new AbortController();

	function lookup(ctx: ExtensionContext, params: SearchParams, rebuild = false, selectedPath?: string) {
		const current = { id: ctx.sessionManager.getSessionId(), path: ctx.sessionManager.getSessionFile() };
		const signal = lifecycle.signal;
		const request = queue.then(async () => {
			signal.throwIfAborted();
			const agentDir = getAgentDir();
			const db = await openIndex(agentDir);
			try {
				if (indexedFor !== current.id || rebuild) {
					let shown = false;
					const timer = ctx.hasUI ? setTimeout(() => {
						ctx.ui.setStatus("sessions", chip(BRAND.blue, "indexing sessions…"));
						shown = true;
					}, 2000) : undefined;
					try {
						await refreshIndex(db, agentDir, current, rebuild, signal);
						indexedFor = current.id;
					} finally {
						clearTimeout(timer);
						if (shown) ctx.ui.setStatus("sessions", undefined);
					}
				}
				return searchIndex(db, current, params, selectedPath);
			} finally {
				db.close();
			}
		});
		queue = request.then(() => {}, () => {});
		return request;
	}

	pi.on("session_shutdown", async () => {
		lifecycle.abort();
		await queue;
		indexedFor = undefined;
		lifecycle = new AbortController();
	});

	pi.registerTool({
		name: "session_search",
		label: "Search sessions",
		description: "Search earlier local Pi sessions by words, read prompts and final answers by session ID or prefix, or omit both to list recent sessions.",
		parameters: Type.Object({
			query: Type.Optional(Type.String()),
			session: Type.Optional(Type.String()),
			limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 25, default: 8 })),
		}),
		async execute(_id, params, _signal, _onUpdate, ctx) {
			if (!canReturnHistory(ctx)) throw new Error("Session history requires a local model. Use /sessions to browse it here.");
			const { text } = await lookup(ctx, params);
			return { content: [{ type: "text", text }], details: {} };
		},
	});

	pi.registerCommand("sessions", {
		description: "Browse earlier sessions, search by words, or rebuild with /sessions reindex",
		async handler(args, ctx) {
			if (!ctx.hasUI) return;
			try {
				const query = args.trim();
				const rebuild = query === "reindex";
				const result = await lookup(ctx, { query: rebuild ? undefined : query }, rebuild);
				if (!result.rows.length) {
					await ctx.ui.select(result.text, ["Close"]);
					return;
				}
				const options = result.rows.map((row, i) => (i + 1) + ". " + row.label);
				const picked = await ctx.ui.select(rebuild ? "Index rebuilt · Earlier sessions" : "Earlier sessions", options);
				if (picked === undefined) return;
				const row = result.rows[options.indexOf(picked)];
				if (row) {
					const transcript = await lookup(ctx, { session: row.id }, false, row.path);
					await ctx.ui.editor("Session " + row.id, transcript.text);
				}
			} catch (error) {
				ctx.ui.notify(error instanceof Error ? error.message : String(error), "error");
			}
		},
	});
}
