// Print the LLH banner to stdout without starting Pi.
// Usage: node bin/preview-banner.ts [dark|light] [width] [height]
import { setColorMode } from "../lib/brand-kit.ts";
import { bannerLines } from "../lib/banner.ts";

const appearance = process.argv[2] === "light" ? "light" : "dark";
const width = Number(process.argv[3] ?? process.stdout.columns ?? 120);
const height = Number(process.argv[4] ?? 50);
setColorMode("truecolor");
const muted = (s: string) => `\x1b[38;2;${appearance === "light" ? "74;70;62" : "181;173;154"}m${s}\x1b[39m`;
const dim = (s: string) => `\x1b[38;2;${appearance === "light" ? "122;116;102" : "125;119;104"}m${s}\x1b[39m`;
const lines = bannerLines(
	width,
	height,
	{
		llh: "0.3.0",
		pi: "1.6.0",
		model: "dgx/deepseek-v4.1-flash",
		project: "lagharilabs-harness",
		leftOff: {
			next: "try codemode (+codemode) on the DGX; pick add-ons (pi-web-access with SearXNG first, pi-subagents).",
			source: "HANDOFF.md · 2h ago",
			git: "git master · 12 uncommitted · no commits yet",
		},
	},
	{ appearance, muted, dim },
);
process.stdout.write(lines.join("\n") + "\n");
