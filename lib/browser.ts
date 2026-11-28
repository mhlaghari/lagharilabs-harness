import { accessSync, constants, lstatSync, mkdirSync, readdirSync, realpathSync, rmSync, statSync } from "node:fs";
import { basename, delimiter, dirname, join, resolve, sep } from "node:path";

export interface BrowserConfig {
	screenshotQuality?: number;
	maxOutput?: number;
	screenshotDir?: string;
}

export function findBrowser(agentDir: string): string | undefined {
	const binary = resolve(agentDir, "llh", "agent-browser", "node_modules", ".bin", "agent-browser");
	try {
		accessSync(binary, constants.X_OK);
		if (statSync(binary).isFile()) return binary;
	} catch {
		// A missing package or broken npm symlink needs the same install instruction.
	}
	return undefined;
}

/** Only the variables this extension owns. Pi reads the process environment on each bash spawn. */
export function browserEnv(agentDir: string, binary: string, sessionId: string, config: BrowserConfig, path: string | undefined, cwd: string) {
	if (!sessionId || basename(sessionId) !== sessionId || sessionId === "." || sessionId === "..") {
		throw new Error("Invalid browser session ID");
	}
	const binDir = dirname(binary);
	const entries = path ? path.split(delimiter).filter(entry => entry !== binDir) : [];
	// Pi prepends its own bin directory at spawn unless it is already on PATH.
	const piBin = join(agentDir, "bin");
	if (!entries.includes(piBin)) entries.unshift(piBin);
	return {
		PATH: [binDir, ...entries].join(delimiter),
		// Pi session ids are UUIDv7: the first characters are a timestamp, so take the random end.
		AGENT_BROWSER_SESSION: `llh-${sessionId.replace(/-/g, "").slice(-8)}`,
		AGENT_BROWSER_NO_VERSION_CHECK: "1",
		AGENT_BROWSER_SCREENSHOT_FORMAT: "jpeg",
		AGENT_BROWSER_SCREENSHOT_QUALITY: String(config.screenshotQuality ?? 60),
		AGENT_BROWSER_MAX_OUTPUT: String(config.maxOutput ?? 20000),
		AGENT_BROWSER_SCREENSHOT_DIR: config.screenshotDir ? resolve(cwd, config.screenshotDir) : resolve(agentDir, "llh-browser", sessionId),
	};
}

export function prepareScreenshots(agentDir: string, sessionId: string, screenshotDir: string, now = Date.now()) {
	mkdirSync(screenshotDir, { recursive: true, mode: 0o700 });
	const root = resolve(agentDir, "llh-browser");
	if (!lstatSync(root, { throwIfNoEntry: false })?.isDirectory()) return;
	const active = realpathSync(screenshotDir);
	const managedRoot = realpathSync(root);
	const cutoff = now - 7 * 24 * 60 * 60 * 1000;
	for (const entry of readdirSync(managedRoot, { withFileTypes: true })) {
		if (!entry.isDirectory() || entry.name === sessionId) continue;
		const dir = join(managedRoot, entry.name);
		if (dir === active || active.startsWith(dir + sep)) continue;
		const stat = lstatSync(dir, { throwIfNoEntry: false });
		if (stat?.isDirectory() && stat.mtimeMs < cutoff) rmSync(dir, { recursive: true, force: true });
	}
}
