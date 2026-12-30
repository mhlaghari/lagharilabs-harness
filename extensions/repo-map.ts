import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { section } from "../lib/config.ts";
import { buildRepoMap, clampMaxChars, type RepoMapConfig } from "../lib/repo-map.ts";

const UNTRUSTED_MSG = "repo_map requires a trusted project.";

function readMaxChars(cwd: string): number {
	const cfg = section<RepoMapConfig>(cwd, "repoMap");
	return clampMaxChars(cfg.maxChars);
}

function isTrusted(ctx: ExtensionContext): boolean {
	return typeof ctx.isProjectTrusted === "function" && ctx.isProjectTrusted();
}

export default function repoMap(pi: ExtensionAPI) {
	pi.registerTool({
		name: "repo_map",
		label: "Repo map",
		description: "Symbol outline of the repo with file:line citations. Use before repeated file searches; optional query narrows results.",
		parameters: Type.Object({
			query: Type.Optional(Type.String()),
		}),
		async execute(_id, params, signal, _onUpdate, ctx) {
			if (!isTrusted(ctx)) {
				throw new Error(UNTRUSTED_MSG);
			}
			const result = await buildRepoMap(ctx.cwd, {
				query: params.query,
				maxChars: readMaxChars(ctx.cwd),
				signal: signal ?? ctx.signal,
			});
			return {
				content: [{ type: "text", text: result.text }],
				details: {
					filesShown: result.filesShown,
					filesScanned: result.filesScanned,
					totalCandidates: result.totalCandidates,
					truncated: result.truncated,
					matched: result.matched,
				},
			};
		},
	});

	pi.registerCommand("map", {
		description: "Show a concise symbol outline of the repo, optionally filtered by query",
		async handler(args, ctx) {
			if (!isTrusted(ctx)) {
				if (ctx.hasUI) ctx.ui.notify(UNTRUSTED_MSG, "warning");
				return;
			}
			try {
				const query = args.trim() || undefined;
				const result = await buildRepoMap(ctx.cwd, {
					query,
					maxChars: readMaxChars(ctx.cwd),
					signal: ctx.signal,
				});
				if (ctx.hasUI) ctx.ui.notify(result.text, "info");
			} catch (err) {
				if (ctx.hasUI) ctx.ui.notify(err instanceof Error ? err.message : String(err), "error");
			}
		},
	});
}
