import { join } from "node:path";
import { getAgentDir, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { section } from "../lib/config.ts";
import { pruneSpills, spillResult, type SpillConfig } from "../lib/spill.ts";

export default function (pi: ExtensionAPI) {
	const root = join(getAgentDir(), "llh-spill");
	let config: Partial<SpillConfig> = {};
	pi.on("session_start", (_event, ctx) => {
		config = section<SpillConfig>(ctx.cwd, "spill");
		pruneSpills(root, config.keepDays);
	});
	pi.on("tool_result", (event, ctx) => spillResult(root, ctx.sessionManager.getSessionId(), event, config));
}
