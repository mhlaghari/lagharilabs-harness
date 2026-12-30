/**
 * Meter Extension — what each request costs and how the link to the model is doing.
 *
 * Status chip: "⇅ 536 KB · 99% cached · direct 38 ms". Request size comes from the
 * provider payload, cache hits from the reply's usage (cacheRead / all input). The link
 * is probed for remote models only: an HTTP round trip to <baseUrl>/models, plus the
 * Tailscale peer that routes the host (direct, or relayed through a DERP server).
 * On a relayed link it suggests `llh lean` once per session. The numbers also go out on
 * pi.events "llh:meter", including HTTP errors on provider retries.
 *
 * Config (harness.json key "meter"): { "enabled": true }
 */

import { existsSync } from "node:fs";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { BRAND, chip, setColorMode } from "../lib/brand-kit.ts";
import { section } from "../lib/config.ts";
import { httpErrorText, requestBytes } from "../lib/meter.ts";

export interface Link {
	kind: "direct" | "relay" | "lan" | "down";
	relay?: string;
	ms?: number;
}

export interface MeterReading {
	bytes?: number;
	hit?: number;
	link?: Link;
	status?: number;
	retry?: number;
}

const PROBE_MS = 5 * 60 * 1000;
const TAILSCALE = ["/Applications/Tailscale.app/Contents/MacOS/Tailscale", "/opt/homebrew/bin/tailscale", "/usr/local/bin/tailscale"];

function ipToInt(ip: string): number | undefined {
	const p = ip.split(".").map(Number);
	if (p.length !== 4 || p.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return undefined;
	return ((p[0] << 24) | (p[1] << 16) | (p[2] << 8) | p[3]) >>> 0;
}

function inCidr(ip: string, cidr: string): boolean {
	const [net, bits = "32"] = cidr.split("/");
	const a = ipToInt(ip);
	const b = ipToInt(net);
	if (a === undefined || b === undefined) return false;
	const mask = Number(bits) === 0 ? 0 : (~0 << (32 - Number(bits))) >>> 0;
	return (a & mask) === (b & mask);
}

export function formatKB(bytes: number): string {
	return bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.round(bytes / 1024)} KB`;
}

function linkText(l: Link): string {
	if (l.kind === "down") return "DGX unreachable";
	const ms = l.ms !== undefined ? ` ${l.ms} ms` : "";
	return l.kind === "relay" ? `relay ${l.relay ?? ""}${ms}`.replace("  ", " ") : `${l.kind}${ms}`;
}

export default function (pi: ExtensionAPI) {
	let enabled = true;
	let reading: MeterReading = {};
	let failures = 0;
	let probe: ReturnType<typeof setInterval> | undefined;
	let warned = false;

	function render(ctx: ExtensionContext) {
		pi.events.emit("llh:meter", { ...reading });
		if (!ctx.hasUI) return;
		setColorMode(ctx.ui.theme.getColorMode());
		const error = httpErrorText(reading.status, reading.retry ?? 0);
		if (error) return ctx.ui.setStatus("meter", chip(BRAND.red, `⇅ ${error}`));
		const parts: string[] = [];
		if (reading.bytes !== undefined) parts.push(formatKB(reading.bytes));
		if (reading.hit !== undefined) parts.push(`${Math.round(reading.hit * 100)}% cached`);
		if (reading.link) parts.push(linkText(reading.link));
		if (!parts.length) return ctx.ui.setStatus("meter", undefined);
		const k = reading.link?.kind;
		const fill = k === "down" ? BRAND.red : k === "relay" ? BRAND.yellow : BRAND.mint;
		ctx.ui.setStatus("meter", chip(fill, `⇅ ${parts.join(" · ")}`));
	}

	async function tailscalePeer(host: string): Promise<{ direct: boolean; relay?: string } | undefined> {
		const bin = TAILSCALE.find((p) => existsSync(p));
		if (!bin) return undefined;
		const r = await pi.exec(bin, ["status", "--json"], { timeout: 3000 });
		if (r.code !== 0) return undefined;
		try {
			const peers = Object.values((JSON.parse(r.stdout) as { Peer?: Record<string, Record<string, unknown>> }).Peer ?? {});
			for (const p of peers) {
				const routes = (p.PrimaryRoutes as string[] | undefined) ?? [];
				const ips = (p.TailscaleIPs as string[] | undefined) ?? [];
				if (ips.includes(host) || routes.some((c) => inCidr(host, c))) {
					return { direct: Boolean(p.CurAddr), relay: (p.Relay as string | undefined) || undefined };
				}
			}
		} catch {}
		return undefined;
	}

	async function probeLink(ctx: ExtensionContext) {
		const baseUrl = (ctx.model as { baseUrl?: string } | undefined)?.baseUrl;
		if (!baseUrl) return;
		// Not every provider has a web address: claude-bridge sets baseUrl to its own name.
		const host = URL.canParse(baseUrl) ? new URL(baseUrl).hostname : "";
		if(host === "localhost" || host === "127.0.0.1" || !/^\d+\.\d+\.\d+\.\d+$/.test(host)) {
			reading.link = undefined;
			return render(ctx);
		}
		const t0 = Date.now();
		let ms: number | undefined;
		try {
			await fetch(`${baseUrl.replace(/\/$/, "")}/models`, { signal: AbortSignal.timeout(3000) });
			ms = Date.now() - t0;
		} catch {
			reading.link = { kind: "down" };
			return render(ctx);
		}
		const peer = await tailscalePeer(host);
		reading.link = peer ? { kind: peer.direct ? "direct" : "relay", relay: peer.relay, ms } : { kind: "lan", ms };
		render(ctx);
		if (reading.link.kind === "relay" && !warned && process.env.LLH_PROFILE !== "lean" && ctx.hasUI) {
			warned = true;
			ctx.ui.notify(
				`The link to the model is relayed (${linkText(reading.link)}), so big requests upload slowly. \`llh lean\` keeps requests small.`,
				"warning",
			);
		}
	}

	pi.on("session_start", async (_event, ctx) => {
		reading = {};
		failures = 0;
		enabled = section<{ enabled: boolean }>(ctx.cwd, "meter").enabled ?? true;
		if (!enabled || ctx.mode !== "tui") return;
		void probeLink(ctx);
		probe = setInterval(() => void probeLink(ctx), PROBE_MS);
		probe.unref?.();
	});

	pi.on("model_select", async (_event, ctx) => {
		if (enabled && ctx.mode === "tui") void probeLink(ctx);
	});

	pi.on("session_shutdown", async () => {
		if (probe) clearInterval(probe);
		probe = undefined;
	});

	pi.on("before_provider_request", async (event, ctx) => {
		if (!enabled) return undefined;
		reading.bytes = requestBytes(event.payload);
		render(ctx);
		return undefined;
	});

	pi.on("after_provider_response", (event, ctx) => {
		if (!enabled || event.status < 200 || (event.status >= 300 && event.status < 400)) return;
		reading.status = event.status;
		failures = event.status >= 400 ? failures + 1 : 0;
		reading.retry = failures;
		render(ctx);
	});

	pi.on("agent_settled", () => {
		// A new prompt starts its own retry count. The last error stays visible until success.
		failures = 0;
	});

	pi.on("message_end", async (event, ctx) => {
		if (!enabled) return;
		const m = event.message as { role?: string; usage?: { input?: number; cacheRead?: number } };
		if (m.role !== "assistant" || !m.usage) return;
		const input = m.usage.input ?? 0;
		const cached = m.usage.cacheRead ?? 0;
		if (input + cached > 0) reading.hit = cached / (input + cached);
		render(ctx);
	});
}
