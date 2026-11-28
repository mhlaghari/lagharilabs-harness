import { writeFileSync } from "node:fs";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

export default function (pi: ExtensionAPI) {
	pi.on("before_provider_request", () => {
		const output = process.env.LLH_EVAL_ACTIVE_TOOLS;
		if (!output) return;
		// Use warm.ts's ordered lookup. Keep the witness separate from the HTTP payload.
		const known = new Set(pi.getAllTools().map(tool => tool.name));
		const names = pi.getActiveTools().filter(name => known.has(name));
		writeFileSync(output, JSON.stringify(names), { flag: "wx" });
	});
}
