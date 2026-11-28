import { execFile } from "node:child_process";
import { getAgentDir, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { browserEnv, type BrowserConfig, findBrowser, prepareScreenshots } from "../lib/browser.ts";
import { section } from "../lib/config.ts";

export default function (pi: ExtensionAPI) {
	let close: (() => Promise<void>) | undefined;
	pi.on("session_start", (_event, ctx) => {
		const agentDir = getAgentDir();
		const binary = findBrowser(agentDir);
		if (!binary) {
			if (ctx.hasUI) ctx.ui.notify("agent-browser is not installed: run bin/install-agent-browser.sh", "warning");
			return;
		}

		const id = ctx.sessionManager.getSessionId();
		const env = browserEnv(agentDir, binary, id, section<BrowserConfig>(ctx.cwd, "browser"), process.env.PATH, ctx.cwd);
		prepareScreenshots(agentDir, id, env.AGENT_BROWSER_SCREENSHOT_DIR);
		const previous = Object.keys(env).map(key => [key, process.env[key]] as const);
		Object.assign(process.env, env);
		const childEnv = { ...process.env };

		close = () => {
			for (const [key, value] of previous) {
				if (process.env[key] !== childEnv[key]) continue;
				if (value === undefined) delete process.env[key];
				else process.env[key] = value;
			}
			return new Promise<void>(done => {
				execFile(binary, ["close"], { env: childEnv, cwd: ctx.cwd, timeout: 5000, killSignal: "SIGKILL" }, () => done());
			});
		};
	});

	pi.on("session_shutdown", async () => {
		const finish = close;
		close = undefined;
		await finish?.();
	});
}
