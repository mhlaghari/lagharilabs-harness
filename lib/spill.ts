import { createHash, randomUUID } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ToolResultEvent, ToolResultEventResult } from "@earendil-works/pi-coding-agent";

export interface SpillConfig {
	thresholdBytes: number;
	headChars: number;
	tailChars: number;
	keepDays: number;
	exempt: string[];
}
const builtins = new Set(["read", "bash", "edit", "write", "grep", "find", "ls", "powershell"]);

// Tool-call IDs can contain slashes (nested calls) or exceed the filesystem's name limit.
function component(value: string): string {
	const encoded = encodeURIComponent(value);
	if (encoded.length <= 100 && encoded !== "." && encoded !== ".." && encoded) return encoded;
	return "~" + createHash("sha256").update(value).digest("hex");
}

function privateDirectory(path: string): void {
	mkdirSync(path, { recursive: true, mode: 0o700 });
	if (!lstatSync(path).isDirectory()) throw new Error("Spill directory must be a directory");
}

function saveText(dir: string, name: string, text: string): string {
	privateDirectory(dir);
	const path = join(dir, name + ".txt");
	try {
		writeFileSync(path, text, { mode: 0o600, flag: "wx" });
		return path;
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
		// A provider may reuse a call ID. Prior transcript links must keep their original contents.
		const unique = join(dir, name + "-" + randomUUID() + ".txt");
		writeFileSync(unique, text, { mode: 0o600, flag: "wx" });
		return unique;
	}
}

export function spillResult(
	root: string, sessionId: string, event: Pick<ToolResultEvent, "toolName" | "toolCallId" | "content" | "isError" | "structuredContent">,
	config: Partial<SpillConfig> = {},
): ToolResultEventResult | undefined {
	if (builtins.has(event.toolName) || config.exempt?.includes(event.toolName)) return;
	const blocks = event.content.filter(block => block.type === "text");
	const full = blocks.map(block => block.text).join("\n");
	const bytes = Buffer.byteLength(full);
	if (bytes <= (config.thresholdBytes ?? 16384) || !blocks.length) return;

	const headChars = Math.max(0, config.headChars ?? 6000);
	const tailChars = Math.max(0, config.tailChars ?? 2000);
	// Count code points in the preview only. Each occupies at most two UTF-16 units.
	const head = [...full.slice(0, headChars * 2)].slice(0, headChars).join("");
	const tailWindow = full.slice(Math.max(head.length, full.length - tailChars * 2));
	const tail = tailChars ? [...tailWindow].slice(-tailChars).join("") : "";
	privateDirectory(root);
	const path = saveText(join(root, component(sessionId)), component(event.toolName) + "-" + component(event.toolCallId), full);
	const cutKB = Math.ceil((bytes - Buffer.byteLength(head) - Buffer.byteLength(tail)) / 1024);
	const notice = `\n[… ${cutKB} KB cut. Full output: ${path}. Read it with the read tool and offset/limit if you need more.]\n`;

	// Project the preview back onto the original text blocks so interleaved images stay in order.
	let offset = 0;
	let inserted = false;
	const content = event.content.flatMap((block): ToolResultEvent["content"] => {
		if (block.type !== "text") return [block];
		const start = offset;
		offset += block.text.length + 1; // newline between text blocks in the saved file
		let text = block.text.slice(0, Math.max(0, head.length - start));
		if (!inserted && offset > head.length) {
			text += notice;
			inserted = true;
		}
		text += block.text.slice(Math.max(0, full.length - tail.length - start));
		return text ? [{ ...block, text }] : [];
	});
	return { content, isError: event.isError, structuredContent: event.structuredContent };
}

export function pruneSpills(root: string, keepDays = 7): void {
	if (!existsSync(root) || !lstatSync(root).isDirectory()) return;
	const cutoff = Date.now() - Math.max(0, keepDays) * 86400000;
	for (const entry of readdirSync(root, { withFileTypes: true })) {
		if (!entry.isDirectory()) continue;
		const path = join(root, entry.name);
		const dir = lstatSync(path, { throwIfNoEntry: false });
		if (dir?.isDirectory() && dir.mtimeMs < cutoff) rmSync(path, { recursive: true, force: true });
	}
}
