/**
 * Deterministic voice checks for publishable drafts (the marketing persona's gate).
 * DeepSeek follows soft voice instructions weakly, so the rules that matter run in code.
 * Rules come from persona.json (sourced from brand-voice.md §5 and §8 and the brand
 * reference); the vanity-hook pattern is Brand Scribe's (hermes-os render.mjs).
 * Pure: no I/O. extensions/persona.ts runs it on ```draft blocks.
 */

import { applyNames, type NameRule } from "./names.ts";

export interface VoiceRules {
	/** phrase → what to write instead */
	avoid: Record<string, string>;
	/** comparisons that need the number instead */
	vague: string[];
	/** wrong → right (e.g. a domain) */
	forbidden: Record<string, string>;
	/** names that never appear in public copy unless the owner asks */
	privateNames: string[];
	maxEmoji: number;
	hashtags: { min: number; max: number };
	/** at most this many questions, and only in the last line */
	maxQuestions: number;
	noExclamation: boolean;
	numbersNeedSource: boolean;
	/** words that count as attribution for a number besides a link, e.g. "measured" for first-party numbers */
	sourceSignals?: string[];
}

// Brand Scribe's vanity-metric hook: an engagement count is not a story.
const VANITY_RE =
	/(\d[\d,.]*\s*[kKmM]?\+?[^.\n]{0,22}?\b(stars?|upvotes?|up-?votes?|forks?|followers?|likes?|claps?|karma)\b)|(\b(stars?|upvotes?|up-?votes?|forks?|followers?|likes?|claps?|karma)\b[^.\n]{0,22}?\d[\d,.]*\s*[kKmM]?\+?)/i;
const NUMBER_RE = /\$\s?\d|\d+(\.\d+)?\s?%|\d+(\.\d+)?\s?[×x]\b|\b\d{2,}(,\d{3})*(\.\d+)?\s?(tokens?|ms|s|GB|TB|GPUs?|hours?|days?)\b/i;
const EMOJI_RE = /\p{Extended_Pictographic}/gu;
const HASHTAG_RE = /(^|\s)#[A-Za-z][\w-]*/g;
// "No API key, no rate limit, no invoice": the stacked-negation list, an AI tell.
const NO_LIST_RE = /\bno\s[^,.;:\n]{1,40},\s*no\s[^,.;:\n]{1,40},\s*(and\s|or\s)?no\s/i;

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const phrase = (p: string) => new RegExp(`(^|[^\\w])${esc(p).replace(/\\-|\s+/g, "[-\\s]")}(?=$|[^\\w])`, "i");

/** The ```draft blocks in a reply. */
export function extractDrafts(text: string): string[] {
	return [...text.matchAll(/```draft[^\n]*\n([\s\S]*?)```/g)].map((m) => m[1].trim()).filter(Boolean);
}

export function checkDraft(draft: string, rules: VoiceRules, names: NameRule[] = []): string[] {
	const issues: string[] = [];
	const text = draft.replace(/[’‘]/g, "'");
	const prose = text.replace(/https?:\/\/\S+/g, "");
	const lines = text.split("\n").map((l) => l.trim()).filter(Boolean);
	const first = lines[0] ?? "";
	const last = lines.at(-1) ?? "";

	for (const [p, instead] of Object.entries(rules.avoid)) if (phrase(p).test(prose)) issues.push(`"${p}": ${instead}`);
	for (const p of rules.vague) if (phrase(p).test(prose)) issues.push(`"${p}": give the number instead`);
	for (const [wrong, right] of Object.entries(rules.forbidden)) if (text.toLowerCase().includes(wrong.toLowerCase())) issues.push(`"${wrong}": write "${right}"`);
	for (const n of rules.privateNames)
		if (phrase(n).test(prose)) issues.push(`names "${n}": public copy never names his employer, its clients or past employers unless Hamza asked`);

	if (rules.noExclamation && /!/.test(prose.replace(/`[^`]*`/g, ""))) issues.push("exclamation mark: matter-of-fact, the facts carry the heat");
	const emoji = prose.match(EMOJI_RE)?.length ?? 0;
	if (emoji > rules.maxEmoji) issues.push(`${emoji} emoji: at most ${rules.maxEmoji}`);

	const tags = [...prose.matchAll(HASHTAG_RE)].length;
	if (tags) {
		const tagsInLast = [...last.matchAll(HASHTAG_RE)].length;
		if (tagsInLast < tags) issues.push("hashtags inside the body: put all of them on the last line");
		else if (tags < rules.hashtags.min || tags > rules.hashtags.max) issues.push(`${tags} hashtags: use ${rules.hashtags.min}–${rules.hashtags.max}`);
	}

	const body = /^(#[\w-]+\s*)+$/.test(last) ? lines.slice(0, -1) : lines;
	const questions = (body.join("\n").match(/\?/g) ?? []).length;
	if (/\?\s*$/.test(first) && body.length > 1) issues.push("the hook is a question: open on the asserted conclusion");
	if (questions > rules.maxQuestions) issues.push(`${questions} questions: at most ${rules.maxQuestions}, as the last line`);
	else if (questions && !/\?/.test(body.at(-1) ?? "")) issues.push("the question is not the last line: move it to the end or cut it");

	if (NO_LIST_RE.test(prose)) issues.push("\"no X, no Y, no Z\" list: an AI tell; keep the one that matters and say it plainly");
	if (VANITY_RE.test(first)) issues.push("vanity-metric hook (stars/upvotes/likes): lead with the insight, not the count");
	const attributed = /https?:\/\//.test(text) || ["source", ...(rules.sourceSignals ?? [])].some((w) => phrase(w).test(prose));
	if (rules.numbersNeedSource && NUMBER_RE.test(prose) && !attributed)
		issues.push("numbers without a source: add the link for each number");

	if (names.length) for (const fix of applyNames(text, names).fixes) issues.push(`name: ${fix}`);
	return issues;
}
