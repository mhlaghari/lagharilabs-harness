/**
 * The Laghari Labs Harness startup banner, as a pure function so it can be
 * previewed outside Pi (bin/preview-banner.ts). Layout, widest first:
 *
 *   [Vexel on a blue tile ]    LAGHARILABS        (pixel wordmark)
 *   [  with a pop shadow   ]   [ HARNESS ]        (red band, ink letters)
 *                              tagline
 *                              [chips: version · profile · pi · model · project]
 *                              hints
 */

import { type Appearance, BRAND, chipRow, halfBlocks, inkFor, pixelText, tile, visibleWidth, fg } from "./brand-kit.ts";
import { wrap } from "./leftoff.ts";
import { type Sprite, VEXEL_FACE } from "./vexel.ts";

export interface LeftOff {
	/** Next step text (plain). */
	next?: string;
	/** Where it came from, e.g. "HANDOFF.md · 2h ago". */
	source?: string;
	/** e.g. "git master · 3 uncommitted · last commit 2h ago". */
	git?: string;
}

export interface BannerInfo {
	llh: string;
	pi: string;
	model?: string;
	project: string;
	/** Active llh profile (bin/llh), when started through it. */
	profile?: string;
	leftOff?: LeftOff;
}

export interface BannerStyle {
	appearance: Appearance;
	muted: (s: string) => string;
	dim: (s: string) => string;
}

/**
 * Terminal rows needed so Vexel does not scroll off: the ~17-row banner plus
 * Pi's startup listing (~12 rows) and the editor and footer (~7 rows).
 */
const FACE_MIN_ROWS = 38;

function vexelTile(sprite: Sprite, shadow: string): string[] {
	const at = (x: number, y: number): string | undefined => {
		const k = sprite.rows[y]?.[x];
		return k && k !== "." ? sprite.palette[k] : undefined;
	};
	// Blue tile: Vexel's skin is yellow-orange and disappears on a yellow one.
	return tile(at, sprite.rows[0].length, sprite.rows.length, BRAND.blue, shadow, 2);
}

const GAP = 3;
const HINTS = "/ commands · ! bash · esc stop · /role /cloud /delegate /verify /rewind /vault";

function wordmark(ink: string): string[] {
	const px = pixelText("LAGHARILABS");
	return halfBlocks(px[0].length, 6, (x, y) => (px[y]?.[x] ? ink : undefined));
}

function harnessBand(shadow: string): string[] {
	const px = pixelText("HARNESS");
	return tile((x, y) => (px[y]?.[x] ? BRAND.ink : undefined), px[0].length, 5, BRAND.red, shadow, 1);
}

function rightColumn(info: BannerInfo, style: BannerStyle): string[] {
	const ink = inkFor(style.appearance);
	const [chips, shadows] = chipRow(
		[
			// Profile sits inside the LLH chip and the Pi version only in the narrow layout:
			// a wider chip row pushes Vexel off the banner on a 120-column terminal.
			{ fill: BRAND.yellow, text: `LLH v${info.llh}${info.profile ? ` · ${info.profile}` : ""}` },
			{ fill: BRAND.purple, text: info.model ?? "no model" },
			{ fill: BRAND.mint, text: info.project },
		],
		ink,
	);
	return [
		"",
		"",
		...wordmark(ink),
		"",
		...harnessBand(ink),
		"",
		fg(ink, "Own the stack. Don't rent it.") + style.muted("  local-first · stuntman-native · verify-gated"),
		"",
		chips,
		shadows,
		style.dim(HINTS),
	];
}

const CARD_W = 50;

/** "Where you left off": yellow label with a pop shadow, the next step behind a red bar, git underneath. */
function leftOffCard(lo: LeftOff, style: BannerStyle): string[] {
	const ink = inkFor(style.appearance);
	const [label, labelShadow] = chipRow([{ fill: BRAND.yellow, text: "WHERE YOU LEFT OFF" }], ink);
	const out = [label + (lo.source ? style.dim(`  ${lo.source}`) : ""), labelShadow];
	if (lo.next) for (const l of wrap(lo.next, CARD_W - 2, 4)) out.push(fg(BRAND.red, "┃ ") + fg(ink, l));
	else out.push(style.dim("no next step written yet"));
	if (lo.git) out.push("", style.muted(lo.git));
	return out;
}

export function bannerLines(width: number, height: number, info: BannerInfo, style: BannerStyle): string[] {
	const ink = inkFor(style.appearance);
	const right = rightColumn(info, style);
	const rightW = Math.max(...right.map(visibleWidth));
	const sprite = height >= FACE_MIN_ROWS ? VEXEL_FACE : undefined;
	const left = sprite ? vexelTile(sprite, ink) : [];
	const leftW = Math.max(0, ...left.map(visibleWidth));

	// No card outside a project: nothing written and not a git repo.
	const card = info.leftOff?.next || info.leftOff?.git ? leftOffCard(info.leftOff, style) : [];
	const cardFits = card.length > 0 && sprite !== undefined && width >= leftW + GAP + rightW + GAP + 1 + CARD_W;
	if (card.length && !cardFits && info.leftOff?.next) {
		right.push(style.muted("↳ next: ") + style.dim(wrap(info.leftOff.next, Math.max(20, rightW - 8), 1)[0] ?? ""));
	}

	if (sprite && width >= leftW + GAP + rightW) {
		const rows = Math.max(left.length, right.length);
		const top = Math.max(0, Math.floor((left.length - right.length) / 2)); // centre the text on Vexel
		const out: string[] = [""];
		for (let i = 0; i < rows; i++) {
			const l = left[i] ?? "";
			let line = l + " ".repeat(leftW - visibleWidth(l) + GAP) + (right[i - top] ?? "");
			const c = cardFits ? card[i - top - 2] : undefined; // card starts level with the wordmark
			if (c !== undefined) line += " ".repeat(Math.max(0, leftW + GAP + rightW + GAP + 1 - visibleWidth(line))) + c;
			out.push(line);
		}
		return [...out, ""];
	}
	if (width >= rightW) return ["", ...right.slice(2), ""];

	// Narrow terminal: one coloured name line and the hints.
	const name = fg(ink, "Laghari ") + fg(BRAND.red, "Labs ") + fg(BRAND.blue, "Harness");
	return ["", name + style.dim(`  v${info.llh}${info.profile ? ` · ${info.profile}` : ""} · pi ${info.pi}`), style.dim(info.model ?? ""), ""];
}
