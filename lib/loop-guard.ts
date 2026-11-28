import { createHash } from "node:crypto";
import { isReadOnly, shellCommand, type Call } from "./guard-rules.ts";

export interface LoopOptions {
	loopWindow?: number;
	loopLimit?: number;
	loopBlock?: number;
	loopWarn?: number;
	loopExempt?: string[];
}

interface Entry {
	key: string;
	toolCallId: string;
	resultHash?: string;
	isError?: boolean;
	// Run length at each period, including matches that just rolled out of the window.
	cycles: number[];
}

function keyOf({ tool, input }: Call): string {
	return tool + "\0" + JSON.stringify(input, (_name, value) =>
		value && typeof value === "object" && !Array.isArray(value)
			? Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]]))
			: value);
}

function same(a: Entry, b?: Entry): boolean {
	return !!a.resultHash && a.resultHash === b?.resultHash && a.key === b.key && a.isError === b.isError;
}

const periods = [2, 3, 4];
function positive(value: number | undefined, fallback: number): number {
	return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : fallback;
}

export class LoopGuard {
	private entries: Entry[] = [];
	private window: number;
	private warn: number;
	private block: number;
	private exempt: Set<string>;

	constructor(options: LoopOptions = {}) {
		this.window = positive(options.loopWindow, 12);
		this.warn = positive(options.loopWarn, 2);
		this.block = positive(options.loopBlock ?? options.loopLimit, 4);
		this.exempt = new Set(options.loopExempt ?? ["delegate", "say"]);
	}

	private cycle(period: number, rounds: number): boolean {
		const tail = this.entries.at(-1);
		if (!tail || (tail.cycles[period] ?? 0) < rounds * period) return false;
		// A run of one identical call has its own configurable warn/block thresholds.
		return this.entries.slice(-period).some(entry => !same(tail, entry));
	}

	before(call: Call): string | undefined {
		if (this.exempt.has(call.tool)) return;
		const key = keyOf(call);
		const latest = this.entries.filter(entry => entry.key === key && entry.resultHash).at(-1);
		if (!latest) return;
		const repeats = this.entries.filter(entry => same(latest, entry)).length;
		const cycle = periods.some(p => this.cycle(p, 4) && this.entries.at(-p)?.key === key);
		if (cycle || repeats >= this.block) {
			const count = cycle ? Math.max(4, repeats) : repeats;
			return `Loop guard: this exact call returned the same result ${count} times. Stop, say what you expected and what you got, and change approach.`;
		}
	}

	record(call: Call, toolCallId: string) {
		if (this.exempt.has(call.tool)) return;
		this.entries.push({ key: keyOf(call), toolCallId, cycles: [] });
		if (this.entries.length > this.window) this.entries.shift();
	}

	result(call: Call, toolCallId: string, content: readonly { type: string; text?: string }[], isError: boolean): string | undefined {
		const command = shellCommand(call.tool, call.input);
		if (!isError && (call.tool === "write" || call.tool === "edit" || command !== undefined && !isReadOnly(command))) {
			this.entries = [];
			return;
		}
		if (this.exempt.has(call.tool)) return;
		const index = this.entries.findIndex(entry => entry.toolCallId === toolCallId);
		if (index < 0) return;
		const entry = this.entries[index];
		const texts = content.filter(c => c.type === "text").map(c => c.text).join("");
		const images = content.filter(c => c.type === "image").length;
		entry.resultHash = createHash("sha1").update(images + "\0" + texts).digest("hex");
		entry.isError = isError;
		// Results from parallel tools can finish in a different order from their calls.
		for (let i = index; i < this.entries.length; i++) {
			const current = this.entries[i];
			for (const p of periods) {
				if (same(current, this.entries[i - p])) {
					current.cycles[p] = Math.max(p, this.entries[i - 1]?.cycles[p] ?? 0) + 1;
				} else current.cycles[p] = 0;
			}
		}
		const repeats = this.entries.filter(item => same(item, entry)).length;
		const cycle = periods.some(p => this.cycle(p, 3));
		if (repeats >= this.warn || cycle) {
			return `Loop guard: same call, same result as before (${cycle ? Math.max(3, repeats) : repeats} times). Change approach before repeating it.`;
		}
	}
}
