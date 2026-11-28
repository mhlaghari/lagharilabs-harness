/**
 * Old-image pruning for requests (extensions/prune.ts applies it).
 *
 * Pi resends the whole conversation on every request, images included. A session with
 * a few screenshots grows to megabytes per request, which is slow on a weak link to the
 * DGX and can hit the gateway's 30 s upload limit. opencode avoids this by clearing old
 * tool results; this does the same for images only.
 *
 * Rule: images in the newest `keep` image-bearing tool results stay. Older images are
 * replaced by a short note, in batches: nothing changes until `batch` older images are
 * waiting, then all of them go at once. An image that was cleared stays cleared (the
 * caller keeps `cleared` between requests), so the start of the conversation stays
 * byte-identical between requests and the DGX prefix cache keeps working.
 */

export const NOTE = "[Old image removed from the context to keep requests small. Read the file again if you need to see it.]";

interface Block {
	type: string;
	data?: string;
}

interface ToolResult {
	role: "toolResult";
	toolCallId: string;
	content: Block[];
}

function isImageResult(m: unknown): m is ToolResult {
	const r = m as Partial<ToolResult>;
	return r?.role === "toolResult" && typeof r.toolCallId === "string" && Array.isArray(r.content) && r.content.some((b) => b?.type === "image");
}

export interface PruneResult<T> {
	/** The messages to send. Untouched messages are the same objects as the input. */
	messages: T[];
	/** Tool call ids cleared by this call (already added to `cleared`). */
	newly: string[];
	/** Base64 characters of image data left out of this request. */
	saved: number;
}

export function pruneImages<T>(messages: T[], cleared: Set<string>, keep: number, batch: number): PruneResult<T> {
	const withImages = (messages as unknown[]).filter(isImageResult);
	const older = withImages.slice(0, Math.max(0, withImages.length - keep));
	const waiting = older.filter((m) => !cleared.has(m.toolCallId));
	const newly = waiting.length >= batch ? waiting.map((m) => m.toolCallId) : [];
	for (const id of newly) cleared.add(id);

	let saved = 0;
	const out = messages.map((m) => {
		if (!isImageResult(m) || !cleared.has(m.toolCallId)) return m;
		const content = m.content.map((b) => {
			if (b.type !== "image") return b;
			saved += b.data?.length ?? 0;
			return { type: "text", text: NOTE };
		});
		return { ...m, content } as T;
	});
	return { messages: out, newly, saved };
}
