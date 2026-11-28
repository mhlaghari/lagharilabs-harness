import { stripVTControlCharacters } from "node:util";

export interface Candidate {
	provider: string;
	model: string;
}

function plainText(text: string): string {
	return stripVTControlCharacters(text).replace(/[\p{Cc}\p{Cf}]/gu, " ").replace(/\s+/gu, " ").trim();
}

function limitTitle(text: string): string {
	return [...text].slice(0, 60).join("").trimEnd().replace(/\.+$/, "");
}

export function cleanTitle(reply: string): string {
	const line = plainText(reply.trim().split(/\r\n|[\r\n]/, 1)[0])
		.replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
		.replace(/(\*{1,3}|_{1,3}|`+|~~)(.+?)\1/g, "$2")
		.replace(/^[\s"'“”‘’]+|[\s"'“”‘’.]+$/gu, "")
		.replace(/^(?:#{1,6}|>|[-*+]|\d+[.)])\s+/, "")
		.replace(/^[\s"'“”‘’]+|[\s"'“”‘’.]+$/gu, "");
	const title = limitTitle(line);
	const words = title.split(" ");
	// Asked for 3–6 words; small models often give 7 or 8 good ones, so accept up to 8.
	if (words.length < 3 || words.length > 8 || !/\p{L}/u.test(title)) return "";
	if (/^(?:here(?:'s| is)\b|sure\b|title\s*:|i (?:can(?:not|'t)|am unable)\b|<think>)/i.test(title)) return "";
	return title;
}

export function fallbackTitle(prompt: string): string {
	const prose = prompt.replace(/```[\s\S]*?(?:```|$)|`[^`\n]*(?:`|$)/g, " ");
	const tokens = plainText(prose).split(" ").filter(word => !/[\/\\]|^www\./i.test(word));
	const words = tokens.map(word =>
		word.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, ""),
	).filter(Boolean);
	return limitTitle(words.slice(0, 6).join(" ")) || "Untitled coding task";
}

type CompleteTitle = (candidate: Candidate, prompt: string, signal: AbortSignal) => Promise<string>;

export async function generateTitle(
	prompt: string, candidates: Candidate[], localProviders: string[], complete: CompleteTitle,
	timeoutMs = 8000, sessionSignal?: AbortSignal,
): Promise<string> {
	const candidate = candidates[0];
	if (prompt.trim() && candidate?.model && localProviders.includes(candidate.provider)) {
		const controller = new AbortController();
		const signal = sessionSignal ? AbortSignal.any([sessionSignal, controller.signal]) : controller.signal;
		const timer = setTimeout(() => controller.abort(), timeoutMs);
		try {
			signal.throwIfAborted();
			const aborted = new Promise<string>(resolve => signal.addEventListener("abort", () => resolve(""), { once: true }));
			const input = [...prompt.slice(0, 3000)].slice(0, 1500).join("");
			const reply = await Promise.race([aborted, complete(candidate, input, signal)]);
			const title = cleanTitle(reply);
			if (title) return title;
		} catch {
			// Missing or unavailable local model. Derive the name from the prompt.
		} finally {
			clearTimeout(timer);
			controller.abort();
		}
	}
	return fallbackTitle(prompt);
}
