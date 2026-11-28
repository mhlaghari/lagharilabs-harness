/**
 * Laghari Labs brand kit for the terminal: tokens, fills, pills with hard
 * offset ("pop") shadows, a 5px pixel font for the wordmark, and a half-block
 * sprite renderer. Source of the tokens: lagharilabs-website tokens.css.
 * Lives outside extensions/ so Pi does not load it as an extension.
 */

export const BRAND = {
	cream: "#F2EBDA",
	card: "#FFFBF2",
	ink: "#0E0E12",
	red: "#FF4D2E",
	yellow: "#FFD23F",
	blue: "#3A86FF",
	mint: "#06D6A0",
	purple: "#B388FF",
} as const;

export type Appearance = "dark" | "light";

/** Shadow and wordmark colour: ink on a cream terminal, cream on an ink one (the brand's dark-mode flip). */
export function inkFor(appearance: Appearance): string {
	return appearance === "light" ? BRAND.ink : BRAND.cream;
}

let truecolor = true;
/** Pi reports the terminal's colour mode; fall back to the 256-colour cube when it is not truecolor. */
export function setColorMode(mode: string): void {
	truecolor = mode === "truecolor";
}

function rgb(hex: string): [number, number, number] {
	return [parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16)];
}

function code(hex: string, layer: 38 | 48): string {
	const [r, g, b] = rgb(hex);
	if (truecolor) return `\x1b[${layer};2;${r};${g};${b}m`;
	const c = (v: number) => (v < 48 ? 0 : v < 115 ? 1 : Math.min(5, Math.floor((v - 35) / 40)));
	return `\x1b[${layer};5;${16 + 36 * c(r) + 6 * c(g) + c(b)}m`;
}

export const fg = (hex: string, s: string): string => `${code(hex, 38)}${s}\x1b[39m`;
export const bg = (hex: string, s: string): string => `${code(hex, 48)}${s}\x1b[49m`;
export const fgbg = (fgHex: string, bgHex: string, s: string): string =>
	`${code(fgHex, 38)}${code(bgHex, 48)}${s}\x1b[39;49m`;

/** A brand fill chip: ink text on a fill, one space of padding. */
export function chip(fill: string, text: string): string {
	return fgbg(BRAND.ink, fill, ` ${text} `);
}

/** Visible width, ignoring escape codes; counts most emoji as two cells. */
export function visibleWidth(s: string): number {
	let w = 0;
	for (const ch of s.replace(/\x1b\[[0-9;]*m/g, "")) {
		const cp = ch.codePointAt(0) ?? 0;
		w += cp >= 0x1f000 || (cp >= 0x2600 && cp <= 0x27bf) ? 2 : 1;
	}
	return w;
}

/**
 * A row of chips with a hard offset shadow, as two lines: the chips, then the
 * shadow half a row lower and one column to the right (the brand's 4px 4px 0).
 */
export function chipRow(chips: { fill: string; text: string }[], shadow: string, gap = 2): [string, string] {
	const sep = " ".repeat(gap);
	const tops: string[] = [];
	const unders: string[] = [];
	for (const c of chips) {
		const body = ` ${c.text} `;
		const w = visibleWidth(body);
		tops.push(fgbg(BRAND.ink, c.fill, body) + fg(shadow, "▄"));
		unders.push(" " + fg(shadow, "▀".repeat(w)));
	}
	return [tops.join(sep), unders.join(sep)];
}

// 5px pixel font in the spirit of Silkscreen (the brand wordmark face).
const FONT: Record<string, string[]> = {
	A: [".###.", "#...#", "#####", "#...#", "#...#"],
	B: ["####.", "#...#", "####.", "#...#", "####."],
	E: ["#####", "#....", "####.", "#....", "#####"],
	G: [".####", "#....", "#..##", "#...#", ".###."],
	H: ["#...#", "#...#", "#####", "#...#", "#...#"],
	I: ["###", ".#.", ".#.", ".#.", "###"],
	L: ["#....", "#....", "#....", "#....", "#####"],
	N: ["#...#", "##..#", "#.#.#", "#..##", "#...#"],
	R: ["####.", "#...#", "####.", "#..#.", "#...#"],
	S: [".####", "#....", ".###.", "....#", "####."],
	" ": ["..", "..", "..", "..", ".."],
};

/** Text as a pixel bitmap (rows of booleans), one pixel between letters. */
export function pixelText(text: string): boolean[][] {
	const rows: boolean[][] = [[], [], [], [], []];
	[...text.toUpperCase()].forEach((ch, i) => {
		const g = FONT[ch] ?? FONT[" "];
		for (let y = 0; y < 5; y++) {
			if (i > 0) rows[y].push(false);
			for (const p of g[y]) rows[y].push(p === "#");
		}
	});
	return rows;
}

/**
 * Render a pixel grid with half blocks: each terminal row shows two pixel rows.
 * `colorAt` returns a hex colour, or undefined for a transparent pixel.
 */
export function halfBlocks(w: number, h: number, colorAt: (x: number, y: number) => string | undefined): string[] {
	const out: string[] = [];
	for (let y = 0; y < h; y += 2) {
		let line = "";
		for (let x = 0; x < w; x++) {
			const top = colorAt(x, y);
			const bot = y + 1 < h ? colorAt(x, y + 1) : undefined;
			if (top && bot) line += top === bot ? fg(top, "█") : fgbg(top, bot, "▀");
			else if (top) line += fg(top, "▀");
			else if (bot) line += fg(bot, "▄");
			else line += " ";
		}
		out.push(line);
	}
	return out;
}

/**
 * A pixel grid on a filled tile with a hard offset shadow (one pixel right,
 * one pixel down). `pad` pixels of fill surround the art.
 */
export function tile(
	art: (x: number, y: number) => string | undefined,
	artW: number,
	artH: number,
	fill: string,
	shadow: string,
	pad = 2,
): string[] {
	const tw = artW + pad * 2;
	const th = artH + pad * 2;
	const at = (x: number, y: number): string | undefined => {
		if (x < tw && y < th) {
			const ax = x - pad;
			const ay = y - pad;
			const inside = ax >= 0 && ay >= 0 && ax < artW && ay < artH;
			return (inside ? art(ax, ay) : undefined) ?? fill;
		}
		// shadow: the tile's footprint moved one pixel right and down
		if (x >= 1 && x <= tw && y >= 1 && y <= th) return shadow;
		return undefined;
	};
	const h = th + 1 + ((th + 1) % 2);
	return halfBlocks(tw + 1, h, at);
}
