/**
 * Prune Extension — keeps old images out of requests.
 *
 * Pi resends every image in the conversation with every request. A few screenshots
 * make each request megabytes large; on a slow link to the DGX that hits the gateway's
 * 30 s upload limit ("408 request body did not arrive in time"). This clears images
 * from older tool results in what is sent (rule in lib/prune.ts). The session file keeps
 * the originals. It runs in `context_with_system`, after every `context` handler, and
 * changes only the cleared image blocks, so the cached start of the conversation stays
 * identical between requests.
 *
 * Config (harness.json key "prune"): { "enabled": true }
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { pruneImages } from "../lib/prune.ts";
import { section } from "../lib/config.ts";

/** Images from the newest image result always stay. */
const KEEP = 1;
/** Older images leave two at a time, so a request carries at most two images. */
const BATCH = 2;

function configEnabled(cwd: string): boolean {
	return section<{ enabled: boolean }>(cwd, "prune").enabled ?? true;
}

export default function (pi: ExtensionAPI) {
	let enabled = true;
	let cleared = new Set<string>();

	pi.on("session_start", async (_event, ctx) => {
		enabled = configEnabled(ctx.cwd);
		cleared = new Set();
	});

	pi.on("context_with_system", async (event, ctx) => {
		if (!enabled) return undefined;
		const r = pruneImages(event.messages, cleared, KEEP, BATCH);
		if (!r.saved) return undefined;
		if (r.newly.length && ctx.hasUI) {
			const mb = r.saved / 1024 / 1024; // base64 characters are request bytes
			ctx.ui.notify(`Cleared ${r.newly.length} old image(s) from the context · ${mb.toFixed(1)} MB less per request`, "info");
		}
		return { messages: r.messages };
	});
}
