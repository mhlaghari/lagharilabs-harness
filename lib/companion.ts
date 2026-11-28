/**
 * The live companion line above the editor: one chip that follows the agent plus a dim
 * detail (time, tools, speed, request size). Pure rendering; extensions/companion.ts owns
 * the state. The pixel Vexel lives only in the banner (lib/banner.ts).
 */

import { chip, visibleWidth } from "./brand-kit.ts";

export interface CompanionView {
	fill: string;
	text: string;
	detail?: string;
}

function cut(s: string, max: number): string {
	return visibleWidth(s) > max ? `${s.slice(0, Math.max(1, max - 1))}…` : s;
}

export function companionLines(view: CompanionView, width: number, dim: (s: string) => string): string[] {
	if (width < 20) return [];
	const left = chip(view.fill, cut(view.text, Math.max(10, Math.floor(width / 2))));
	const room = width - visibleWidth(left) - 3;
	const detail = view.detail && room > 8 ? `  ${dim(cut(view.detail, room))}` : "";
	return [` ${left}${detail}`];
}
