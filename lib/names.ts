/**
 * Dictation name fixes from the vault's wiki/me/names.md ("Heard | Meant" tables).
 *
 * Only rows that are safe to apply without context become rules. A row is skipped when:
 * - the heard form carries a context note in parentheses, e.g. "Cloud (a session, a code)";
 * - the heard form is a dictionary word (macOS /usr/share/dict/words), e.g. "watch", "compose", "Claude";
 * - the meant form contains the heard form, e.g. "Laghari" -> "Laghari Vexel" (an expansion, not a fix);
 * - the heard phrase is ordinary English: only dictionary words plus a little word like "your" ("Compose your").
 */

export interface NameRule {
	heard: string;
	meant: string;
	pattern: RegExp;
}

export interface SkippedRow {
	heard: string;
	meant: string;
	reason: string;
}

const clean = (s: string) =>
	s
		.replace(/\([^)]*\)/g, "")
		.replace(/[*`_]/g, "")
		.trim();
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const words = (s: string) => new Set(s.toLowerCase().split(/\s+/).filter(Boolean));
const LITTLE = new Set(["a", "an", "the", "your", "my", "our", "to", "of", "in", "on", "and", "or", "for", "with"]);

/** Split on commas and semicolons that are not inside parentheses. */
function splitOutside(s: string): string[] {
	const parts: string[] = [];
	let depth = 0;
	let cur = "";
	for (const ch of s) {
		if (ch === "(") depth++;
		if (ch === ")") depth = Math.max(0, depth - 1);
		if ((ch === "," || ch === ";") && depth === 0) {
			parts.push(cur);
			cur = "";
		} else cur += ch;
	}
	parts.push(cur);
	return parts;
}

function commonSuffix(a: string, b: string): number {
	let n = 0;
	while (n < a.length && n < b.length && a[a.length - 1 - n].toLowerCase() === b[b.length - 1 - n].toLowerCase()) n++;
	return n;
}

/**
 * Pick the meant variant closest to the heard one: shared words first ("... OS" -> "LaghariLabs OS"),
 * then a shared ending ("scrawling" -> "scrolling"). Variants that start with a little word
 * ("on Muse Spark") are explanations, not names.
 */
function pickMeant(heard: string, options: string[]): string {
	const names = options.filter((o) => !LITTLE.has(o.split(/\s+/)[0].toLowerCase()));
	const pool = names.length ? names : options;
	const hw = words(heard);
	let best = pool[0];
	let score = -1;
	for (const o of pool) {
		const s = [...words(o)].filter((w) => hw.has(w)).length * 100 + commonSuffix(heard, o);
		if (s > score) {
			best = o;
			score = s;
		}
	}
	return best;
}

export function parseNames(markdown: string, isDictionaryWord: (w: string) => boolean): {
	rules: NameRule[];
	skipped: SkippedRow[];
} {
	const rules: NameRule[] = [];
	const skipped: SkippedRow[] = [];
	for (const line of markdown.split("\n")) {
		const cells = line.split("|").map((c) => c.trim());
		if (cells.length < 4 || /^-+$/.test(cells[1]) || /^(heard|he says)/i.test(cells[1])) continue;
		const heardCell = cells[1];
		const meantOptions = splitOutside(cells[2]).map(clean).filter(Boolean);
		if (!meantOptions.length) continue;
		for (const raw of splitOutside(heardCell)) {
			const heard = clean(raw);
			if (!heard) continue;
			const meant = pickMeant(heard, meantOptions);
			if (/\(/.test(raw)) {
				skipped.push({ heard, meant, reason: "needs context" });
			} else if (!heard.includes(" ") && isDictionaryWord(heard)) {
				skipped.push({ heard, meant, reason: "real word" });
			} else if (meant.toLowerCase().includes(heard.toLowerCase())) {
				skipped.push({ heard, meant, reason: "expansion" });
			} else if (
				heard.includes(" ") &&
				heard.split(/\s+/).some((w) => LITTLE.has(w.toLowerCase())) &&
				heard
					.split(/\s+/)
					.filter((w) => !LITTLE.has(w.toLowerCase()))
					.every((w) => isDictionaryWord(w))
			) {
				skipped.push({ heard, meant, reason: "ordinary phrase" });
			} else {
				rules.push({ heard, meant, pattern: new RegExp(`(?<![\\w-])${escape(heard)}(?![\\w-])`, "gi") });
			}
		}
	}
	// Longer phrases first, so "the very labs OS" wins over "very labs".
	rules.sort((a, b) => b.heard.length - a.heard.length);
	return { rules, skipped };
}

export function applyNames(text: string, rules: NameRule[]): { text: string; fixes: string[] } {
	const fixes: string[] = [];
	let out = text;
	for (const r of rules) {
		out = out.replace(r.pattern, (m) => {
			fixes.push(`${m}→${r.meant}`);
			return r.meant;
		});
	}
	return { text: out, fixes };
}
