/**
 * "Where you left off": the latest next step from a project's HANDOFF.md, or the
 * first item under "## Next" in STATUS.md. Handles the formats used across the
 * projects: "**Next step:** …", "- **Next:** …", "- Next (…): …", "## Next step" + lines.
 */

const INLINE = /^\s*(?:[-*]\s+)?\**\s*next(?:\s+steps?)?(?:\s+(?:for|after)[^:*]*)?(?:\s*\([^)]*\))?\s*\**\s*:\s*\**\s*(.*)$/i;
const HEADING = /^#{1,6}\s+next\b/i;
const PLACEHOLDER = /^\(?\s*(fill in|tbd|none)\s*\)?$/i;

function plain(s: string): string {
	return s
		.replace(/\[\[([^\]|]+)(?:\|[^\]]+)?\]\]/g, "$1")
		.replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
		.replace(/[*`]/g, "")
		.replace(/^\s*(?:[-*]|\d+\.)\s+/, "")
		.replace(/\s+/g, " ")
		.trim();
}

/** The paragraph that starts at `start`: stops at a blank line, a heading, or a new list item. */
function paragraph(lines: string[], start: number, first: string): string {
	const parts = [first];
	for (let i = start; i < lines.length && parts.join(" ").length < 400; i++) {
		const l = lines[i];
		if (!l.trim() || /^#{1,6}\s/.test(l) || (/^\s*(?:[-*]|\d+\.)\s/.test(l) && parts.join("").trim())) break;
		parts.push(l);
	}
	return plain(parts.join(" "));
}

/** True when dated headings run newest-first (e.g. "## 2026-11-24 …" above "## 2026-11-20 …"). */
function newestFirst(lines: string[]): boolean {
	const dates = lines
		.map((l) => /^#{1,6}\s.*?(20\d\d-\d\d-\d\d)/.exec(l)?.[1])
		.filter((d): d is string => Boolean(d));
	return dates.length >= 2 && dates[0] > dates[dates.length - 1];
}

export function nextFromHandoff(text: string): string | undefined {
	const lines = text.split("\n");
	const found: string[] = [];
	for (let i = 0; i < lines.length; i++) {
		if (/superseded/i.test(lines[i])) continue;
		const inline = INLINE.exec(lines[i]);
		if (inline) {
			const p = paragraph(lines, i + 1, inline[1]);
			if (p && !PLACEHOLDER.test(p)) found.push(p);
		} else if (HEADING.test(lines[i])) {
			const body = lines.slice(i + 1).findIndex((l) => l.trim());
			if (body >= 0) {
				const at = i + 1 + body;
				const p = paragraph(lines, at + 1, lines[at]);
				if (p && !PLACEHOLDER.test(p)) found.push(p);
			}
		}
	}
	return newestFirst(lines) ? found[0] : found[found.length - 1];
}

export function nextFromStatus(text: string): string | undefined {
	const lines = text.split("\n");
	const h = lines.findIndex((l) => /^#{1,6}\s+next\b/i.test(l));
	if (h < 0) return undefined;
	const item = lines.slice(h + 1).find((l) => /^\s*(?:[-*]|\d+\.)\s+\S/.test(l));
	return item ? plain(item) : undefined;
}

/** Word-wrap plain text to `width` columns, at most `max` lines (the last one gets an ellipsis). */
export function wrap(text: string, width: number, max: number): string[] {
	const out: string[] = [];
	let line = "";
	for (const word of text.split(" ")) {
		if ((line + " " + word).trim().length > width) {
			out.push(line);
			line = word;
			if (out.length === max) break;
		} else line = (line + " " + word).trim();
	}
	if (out.length < max && line) out.push(line);
	if (out.length === max && out.join(" ").length < text.length) {
		const last = out[max - 1];
		out[max - 1] = (last.length > width - 1 ? last.slice(0, width - 1) : last) + "…";
	}
	return out;
}
