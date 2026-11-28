const MAX_HINT_BYTES = 1024;

interface Replacement {
	oldText: string;
	newText: string;
}

export function failedReplacement(input: Record<string, unknown>, error: string) {
	if (typeof input.path !== "string" || !Array.isArray(input.edits)) return;
	const missing = error.match(/^Could not find (?:the exact text|edits\[(\d+)\]) in /);
	const duplicate = error.match(/^Found \d+ occurrences of (?:the text|edits\[(\d+)\]) in /);
	const match = missing ?? duplicate;
	if (!match) return;
	const edit = input.edits[Number(match[1] ?? 0)] as Partial<Replacement> | undefined;
	if (typeof edit?.oldText !== "string" || !edit.oldText || typeof edit.newText !== "string") return;
	return { path: input.path, oldText: edit.oldText, newText: edit.newText, duplicate: !!duplicate };
}

function lineAt(text: string, offset: number): number {
	let line = 1;
	for (let index = text.indexOf("\n"); index >= 0 && index < offset; index = text.indexOf("\n", index + 1)) line++;
	return line;
}

// Match the built-in edit tool's duplicate counting, including its fuzzy matches.
function normalizeForDuplicate(text: string): string {
	return text.normalize("NFKC").split("\n").map((line) => line.trimEnd()).join("\n")
		.replace(/[\u2018-\u201b]/g, "'").replace(/[\u201c-\u201f]/g, '"')
		.replace(/[\u2010-\u2015\u2212]/g, "-").replace(/[\u00a0\u2002-\u200a\u202f\u205f\u3000]/g, " ");
}

function tokens(line: string): string[] {
	const words: string[] = line.match(/[\p{L}\p{N}\p{M}_$]+|[^\s]/gu) ?? [];
	// Neighboring pairs help distinguish text that uses the same tokens in a different order.
	return words.concat(words.slice(1).map((word, i) => words[i] + " " + word));
}

function closestWindow(lines: string[], oldText: string): { start: number; length: number } | undefined {
	const oldLines = oldText.split("\n");
	const length = Math.min(oldLines.length, lines.length);
	const expected = oldLines.flatMap(tokens);
	if (!expected.length) return;
	const remaining = new Map<string, number>();
	for (const token of expected) remaining.set(token, (remaining.get(token) ?? 0) + 1);

	let size = 0;
	let shared = 0;
	let bestScore = 0.5;
	let bestStart: number | undefined;
	function update(line: string[], delta: 1 | -1) {
		size += line.length * delta;
		for (const token of line) {
			const count = remaining.get(token);
			if (count === undefined) continue;
			const next = count - delta;
			shared += Math.max(count, 0) - Math.max(next, 0);
			remaining.set(token, next);
		}
	}

	const window: string[][] = [];
	for (let end = 0; end < lines.length; end++) {
		const slot = end % length;
		if (end >= length) update(window[slot], -1);
		window[slot] = tokens(lines[end]);
		update(window[slot], 1);
		if (end + 1 < length) continue;
		const score = 2 * shared / (size + expected.length);
		if (score > bestScore) {
			bestScore = score;
			bestStart = end + 1 - length;
		}
	}
	return bestStart === undefined ? undefined : { start: bestStart, length };
}

export function editHint(fileText: string, edit: Replacement, duplicate: boolean): string | undefined {
	const lf = (text: string) => text.replace(/\r\n?/g, "\n");
	const text = lf(fileText.replace(/^\uFEFF/, ""));
	if (duplicate) {
		const content = normalizeForDuplicate(text);
		const old = normalizeForDuplicate(lf(edit.oldText));
		if (!old) return;
		const lines: number[] = [];
		for (let offset = content.indexOf(old); offset !== -1 && lines.length < 5;
			offset = content.indexOf(old, offset + old.length)) {
			lines.push(lineAt(content, offset));
		}
		if (lines.length > 1) return `The old text occurs at lines ${lines.join(", ")}.`;
		return;
	}
	const replacement = lf(edit.newText);
	const offset = replacement ? text.indexOf(replacement) : -1;
	if (offset !== -1) {
		return `This change already appears at lines ${lineAt(text, offset)}–${lineAt(text, offset + replacement.length - 1)}; do not apply it again.`;
	}

	const lines = text.split("\n");
	const match = closestWindow(lines, lf(edit.oldText));
	if (!match) return;
	const { start, length } = match;
	let hint = `Closest current text (lines ${start + 1}–${start + length}):`;
	let bytes = Buffer.byteLength(hint);
	for (let i = start; i < start + length; i++) {
		const line = `\n${i + 1}: ${lines[i]}`;
		const encoded = Buffer.from(line);
		if (bytes + encoded.length > MAX_HINT_BYTES) {
			let end = MAX_HINT_BYTES - bytes - Buffer.byteLength("…");
			if (end <= 0) break;
			while ((encoded[end] & 0xc0) === 0x80) end--;
			return hint + encoded.subarray(0, end).toString("utf8") + "…";
		}
		hint += line;
		bytes += encoded.length;
	}
	return hint;
}
