import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { getAgentDir, type ExtensionAPI, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { BRAND, chip } from "../lib/brand-kit.ts";
import { section } from "../lib/config.ts";
import { applyNames, parseNames } from "../lib/names.ts";
import { PhoneFeed, phoneApp, startPhoneServer, tokenFile } from "../lib/phone.ts";
import type { MeterReading } from "./meter.ts";

const MAC_CLI = "/Applications/Tailscale.app/Contents/MacOS/Tailscale";
const DEFAULT_NAMES = join(homedir(), "Documents/Documents/MyProjects/laghari-vault/wiki/me/names.md");

async function tailnetInfo(pi: ExtensionAPI) {
	for (const cli of ["tailscale", MAC_CLI]) {
		try {
			const result = await pi.exec(cli, ["status", "--json"], { timeout: 2500 });
			if (result.code !== 0) continue;
			const name = JSON.parse(result.stdout).Self?.DNSName;
			if (typeof name !== "string") continue;
			const dns = name.toLowerCase().replace(/\.$/, "");
			if (/^(?:[a-z0-9-]+\.)+[a-z0-9-]+$/.test(dns)) return { dns, cli };
		} catch { /* Also try the App Store CLI. */ }
	}
	return { dns: "", cli: "tailscale" };
}

function namesFixer(cwd: string) {
	let dictionary: Set<string> | undefined;
	return (text: string) => {
		const cfg = section<{ enabled: boolean; file: string }>(cwd, "names");
		if (cfg.enabled === false || /^[!/]/.test(text.trimStart())) return text;
		let table: string;
		try {
			table = readFileSync(cfg.file ?? DEFAULT_NAMES, "utf8");
		} catch (err) {
			if ((err as NodeJS.ErrnoException).code === "ENOENT") return text;
			throw err;
		}
		if (!dictionary) {
			try {
				dictionary = new Set(readFileSync("/usr/share/dict/words", "utf8").toLowerCase().split("\n"));
			} catch {
				dictionary = new Set();
			}
		}
		const words = dictionary;
		const { rules } = parseNames(table, word => words.has(word.toLowerCase()));
		return applyNames(text, rules).text;
	};
}

export default function (pi: ExtensionAPI) {
	let feed = new PhoneFeed();
	let listener: Awaited<ReturnType<typeof startPhoneServer>> | undefined;
	let app: ReturnType<typeof phoneApp> | undefined;
	let tailnet = { dns: "", cli: "tailscale" };
	let notified = false;
	let unsubscribeMeter: (() => void) | undefined;
	let pending = Promise.resolve();
	const tokens = () => tokenFile(join(getAgentDir(), "llh-phone-token"));
	const config = (cwd: string) => section<{ port: number; autoStart: boolean }>(cwd, "phone");
	const notify = (ctx: ExtensionContext, message: string, level: "info" | "error" = "info") => {
		if (ctx.hasUI) ctx.ui.notify(message, level);
	};

	function serialize(action: () => Promise<void>, ctx: ExtensionContext) {
		pending = pending.then(action).catch(err => notify(ctx, `Phone: ${err.message ?? "command failed"}`, "error"));
		return pending;
	}

	async function start(ctx: ExtensionContext) {
		if (listener) return;
		const file = tokens();
		file.ensure();
		tailnet = await tailnetInfo(pi);
		const candidate = phoneApp({
			feed, page: readFileSync(new URL("../phone/index.html", import.meta.url), "utf8"),
			token: file.read, tailnet: () => tailnet.dns,
			info: () => ({ project: basename(ctx.cwd), profile: process.env.LLH_PROFILE ?? "pi", model: ctx.model?.id ?? "No model" }),
			idle: () => ctx.isIdle(), abort: () => ctx.abort(), fixNames: namesFixer(ctx.cwd),
			send: (text, mode) => {
				if (mode) pi.sendUserMessage(text, { deliverAs: mode });
				else pi.sendUserMessage(text);
			},
			connected: () => {
				if (!notified) notify(ctx, "Phone connected to this session");
				notified = true;
			},
		});
		try {
			listener = await startPhoneServer(candidate, config(ctx.cwd).port ?? 8787);
		} catch (err) {
			candidate.close();
			throw err;
		}
		app = candidate;
		if (ctx.hasUI) ctx.ui.setStatus("phone", chip(BRAND.mint, "📱 phone"));
	}

	async function stop(ctx: ExtensionContext) {
		await listener?.close();
		listener = undefined;
		app = undefined;
		if (ctx.hasUI) ctx.ui.setStatus("phone", undefined);
	}

	pi.on("session_start", (_event, ctx) => {
		feed = new PhoneFeed();
		notified = false;
		unsubscribeMeter = pi.events.on("llh:meter", value => {
			const reading = value as MeterReading | undefined;
			feed.meter(reading?.bytes, reading?.hit);
		});
		if (config(ctx.cwd).autoStart === true) return serialize(() => start(ctx), ctx);
	});
	pi.on("session_shutdown", (_event, ctx) => {
		unsubscribeMeter?.();
		return serialize(() => stop(ctx), ctx);
	});

	pi.registerCommand("phone", {
		description: "Control the iPhone connection: /phone on|off|url|rotate",
		handler: (args, ctx) => serialize(async () => {
			switch (args.trim()) {
				case "on":
					await start(ctx);
					break;
				case "off":
					await stop(ctx);
					break;
				case "rotate":
					tokens().rotate();
					app?.disconnect();
					notify(ctx, "Phone token rotated. Open /phone url to update your bookmark.");
					break;
				case "url": {
					if (!listener) return notify(ctx, "Start the listener with /phone on first.");
					tailnet = await tailnetInfo(pi);
					if (!tailnet.dns) return notify(ctx, "Could not read the Mac’s Tailscale DNS name. Connect Tailscale and retry /phone url.", "error");
					const port = listener.address.port;
					notify(ctx, `${tailnet.cli} serve --bg --https=${port} http://127.0.0.1:${port}\nhttps://${tailnet.dns}:${port}/#t=${tokens().read()}`);
					break;
				}
				default:
					notify(ctx, `Phone is ${listener ? "on" : "off"}. Use /phone on|off|url|rotate.`);
			}
		}, ctx),
	});

	pi.on("agent_start", () => feed.start());
	pi.on("agent_settled", event => feed.settle(event.aborted));
	pi.on("ui_prompt_start", () => feed.prompt(true));
	pi.on("ui_prompt_end", () => feed.prompt(false));
	pi.on("model_select", () => feed.refresh());
	pi.on("message_end", ({ message }) => {
		if (message.role === "assistant") feed.message("assistant", message.content, message.stopReason);
		if (message.role === "user") feed.message("user", message.content);
	});
	pi.on("tool_execution_start", event => feed.toolStart(event.toolCallId, event.toolName, event.args));
	pi.on("tool_execution_end", event => feed.toolEnd(event.toolCallId, event.toolName, event.isError));
}
