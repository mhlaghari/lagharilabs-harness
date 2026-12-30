/**
 * Roles Extension — role-based model routing with a sovereign cloud toggle.
 *
 * Local models by default; cloud only when explicitly toggled on. While cloud is off, every
 * request to a cloud model is refused (see "The gate" below).
 * Named roles map to ordered model candidates; the first usable candidate wins.
 *
 * Config (harness.json — global ~/.pi/agent/harness.json, project .pi/harness.json):
 * - `cloud`, `localProviders`, `defaultRole` (top level)
 * - `roles` (this extension's key): name -> ordered [{ provider, model, thinking? }]
 *
 * Usage:
 * - `pi --role worker` / `pi --cloud` - startup flags (without --role, a model passed via --model is kept;
 *   the default role only applies when no model is selected or a cloud model is selected while cloud is off)
 * - `/role [name]` - apply a role (selector when no name)
 * - `/cloud on|off|status` - toggle or inspect cloud access
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { setImmediate } from "node:timers";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { BRAND, chip, setColorMode } from "../lib/brand-kit.ts";
import { projectLayer, section, topValue } from "../lib/config.ts";
import { DEFAULT_LOCAL_PROVIDERS, isLocal, isLocalModel } from "../lib/local.ts";

type Thinking = "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";

interface RoleCandidate {
	provider: string;
	model: string;
	thinking?: Thinking;
}

interface HarnessRolesConfig {
	cloud: boolean;
	localProviders: string[];
	defaultRole: string;
	roles: Record<string, RoleCandidate[]>;
}

const DEFAULT_CONFIG: HarnessRolesConfig = {
	cloud: false,
	localProviders: DEFAULT_LOCAL_PROVIDERS,
	defaultRole: "worker",
	roles: {
		worker: [
			{ provider: "ollama", model: "qwen3.6:35b-a3b-nvfp4", thinking: "off" },
			{ provider: "opencode-zen", model: "muse-spark-1.3-contributor-free", thinking: "off" },
			{ provider: "deepseek", model: "deepseek-flash" },
		],
		plan: [
			{ provider: "openai-codex", model: "gpt-5.4-codex", thinking: "high" },
			{ provider: "ollama", model: "qwen3.8:27b-mlx", thinking: "medium" },
		],
		review: [
			{ provider: "openai-codex", model: "gpt-5.4-codex", thinking: "high" },
			{ provider: "anthropic", model: "claude-sonnet-4-6", thinking: "medium" },
			{ provider: "ollama", model: "qwen3.8:27b-mlx", thinking: "medium" },
		],
		tiny: [{ provider: "ollama", model: "qwen3.5:4b", thinking: "off" }],
	},
};

function readJsonFile(path: string): Record<string, unknown> {
	try {
		const parsed: unknown = JSON.parse(readFileSync(path, "utf-8"));
		if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
			return parsed as Record<string, unknown>;
		}
	} catch (err) {
		console.error(`Failed to load ${path}: ${err}`);
	}
	return {};
}

function loadConfig(cwd: string): HarnessRolesConfig {
	return {
		cloud: topValue<boolean>(cwd, "cloud") ?? DEFAULT_CONFIG.cloud,
		localProviders: topValue<string[]>(cwd, "localProviders") ?? DEFAULT_CONFIG.localProviders,
		defaultRole: topValue<string>(cwd, "defaultRole") ?? DEFAULT_CONFIG.defaultRole,
		roles: { ...DEFAULT_CONFIG.roles, ...(section(cwd, "roles") as Record<string, RoleCandidate[]>) },
	};
}

function inferRole(cfg: HarnessRolesConfig, provider: string, modelId: string): string | undefined {
	for (const [name, candidates] of Object.entries(cfg.roles)) {
		if (candidates.some((c) => c.provider === provider && c.model === modelId)) {
			return name;
		}
	}
	return undefined;
}

export default function (pi: ExtensionAPI) {
	let cloud = false;
	let cloudSaved = true;
	let activeRole: string | undefined;

	pi.registerFlag("role", {
		description: "Harness role to apply at startup (worker|plan|review|tiny)",
		type: "string",
	});
	pi.registerFlag("cloud", {
		description: "Allow cloud (non-local) models for this session",
		type: "boolean",
		default: false,
	});

	function updateStatus(ctx: ExtensionContext) {
		if (!ctx.hasUI) {
			return;
		}
		setColorMode(ctx.ui.theme.getColorMode());
		const text =
			(cloud ? chip(BRAND.red, "☁ CLOUD") : chip(BRAND.mint, "🔒 LOCAL")) +
			" " +
			chip(BRAND.yellow, activeRole ?? "no role");
		ctx.ui.setStatus("harness", text);
	}

	/** Cloud is off but the active model is a cloud model: nothing may be sent. */
	function blocked(ctx: ExtensionContext): boolean {
		return !cloud && !!ctx.model && !isLocalModel(ctx.cwd, ctx.model);
	}

	function refuse(ctx: ExtensionContext) {
		const text = `Cloud is OFF — nothing was sent to ${ctx.model?.provider}/${ctx.model?.id}. Pick a local model with /model, or run /cloud on.`;
		if (ctx.hasUI) ctx.ui.notify(text, "error");
		else console.error(text);
	}

	/** Self-hosted endpoints (e.g. the DGX over Tailscale) can be offline; any HTTP answer counts as up. */
	async function reachable(baseUrl: string): Promise<boolean> {
		try {
			await fetch(`${baseUrl.replace(/\/$/, "")}/models`, { signal: AbortSignal.timeout(1500) });
			return true;
		} catch {
			return false;
		}
	}

	async function applyRole(name: string, ctx: ExtensionContext, opts?: { silent?: boolean }): Promise<boolean> {
		const cfg = loadConfig(ctx.cwd);
		const candidates = cfg.roles[name];
		if (!candidates) {
			ctx.ui.notify(`Unknown role "${name}". Available: ${Object.keys(cfg.roles).join(", ")}`, "error");
			return false;
		}
		const failures: string[] = [];
		for (let i = 0; i < candidates.length; i++) {
			const candidate = candidates[i];
			if (!cloud && !isLocal(candidate.provider, cfg.localProviders)) {
				failures.push(`${candidate.provider}/${candidate.model}: cloud off`);
				continue;
			}
			const model = ctx.modelRegistry.find(candidate.provider, candidate.model);
			if (!model) {
				failures.push(`${candidate.provider}/${candidate.model}: unknown model`);
				continue;
			}
			const selfHosted =
				isLocal(candidate.provider, cfg.localProviders) &&
				model.baseUrl &&
				!model.baseUrl.includes("localhost") &&
				!model.baseUrl.includes("127.0.0.1");
			if (selfHosted && !(await reachable(model.baseUrl))) {
				failures.push(`${candidate.provider}/${candidate.model}: unreachable`);
				continue;
			}
			const ok = await pi.setModel(model);
			if (!ok) {
				failures.push(`${candidate.provider}/${candidate.model}: no auth`);
				continue;
			}
			if (candidate.thinking) {
				pi.setThinkingLevel(candidate.thinking);
			}
			activeRole = name;
			pi.appendEntry("harness-role", { role: name, provider: candidate.provider, model: candidate.model });
			updateStatus(ctx);
			if (!opts?.silent || i > 0) {
				ctx.ui.notify(`role ${name} → ${candidate.provider}/${candidate.model}`, "info");
			}
			return true;
		}
		ctx.ui.notify(`role ${name}: no usable model\n${failures.join("\n")}`, "error");
		if (blocked(ctx)) {
			const local = ctx.modelRegistry.getAvailable().find((m) => isLocalModel(ctx.cwd, m));
			if (local && (await pi.setModel(local))) {
				ctx.ui.notify(`Cloud is OFF — using ${local.provider}/${local.id}`, "warning");
			}
		}
		return false;
	}

	function persistCloud(value: boolean) {
		const path = join(getAgentDir(), "harness.json");
		let data: Record<string, unknown> = {};
		if (existsSync(path)) {
			data = readJsonFile(path);
		} else {
			data = { cloud: value };
		}
		data.cloud = value;
		try {
			mkdirSync(dirname(path), { recursive: true });
			writeFileSync(path, `${JSON.stringify(data, null, 2)}\n`, "utf-8");
		} catch (err) {
			console.error(`Failed to write ${path}: ${err}`);
		}
	}

	pi.registerCommand("role", {
		description: "Apply a harness model role (worker|plan|review|tiny)",
		handler: async (args, ctx) => {
			const name = args?.trim();
			if (!name) {
				if (ctx.hasUI) {
					const picked = await ctx.ui.select("Role", Object.keys(loadConfig(ctx.cwd).roles));
					if (picked) {
						await applyRole(picked, ctx);
					}
				} else {
					ctx.ui.notify("Usage: /role <name>", "error");
				}
				return;
			}
			await applyRole(name, ctx);
		},
	});

	pi.registerCommand("cloud", {
		description: "Allow or forbid cloud models for this session: /cloud on|off [--save]|status",
		handler: async (args, ctx) => {
			const words = (args ?? "").trim().toLowerCase().split(/\s+/).filter(Boolean);
			const arg = words[0];
			const save = words.includes("--save");
			if (arg === "on" || arg === "off") {
				cloud = arg === "on";
				process.env.LLH_CLOUD = cloud ? "1" : "0";
				// Session only by default: a one-off "on" should not outlive the session. --save writes
				// the global harness.json, the old behaviour.
				if (save) persistCloud(cloud);
				cloudSaved = save;
				if (!cloud && ctx.model) {
					const cfg = loadConfig(ctx.cwd);
					if (!isLocal(ctx.model.provider, cfg.localProviders, ctx.model.baseUrl)) {
						await applyRole(activeRole ?? cfg.defaultRole, ctx);
					}
				}
				updateStatus(ctx);
				ctx.ui.notify(`cloud: ${cloud ? "on" : "off"} (${save ? "saved" : "this session only; add --save to keep it"})`, "info");
				return;
			}
			const modelStr = ctx.model ? `${ctx.model.provider}/${ctx.model.id}` : "none";
			ctx.ui.notify(`cloud: ${cloud ? "on" : "off"} (${cloudSaved ? "saved" : "this session"}) · role: ${activeRole ?? "none"} · model: ${modelStr}`, "info");
		},
	});

	pi.on("session_start", async (event, ctx) => {
		// Publish Pi's project-trust decision for lib/config.ts (every extension shares process.env).
		process.env.LLH_PROJECT_TRUSTED = ctx.isProjectTrusted() ? "1" : "0";
		const project = projectLayer(ctx.cwd);
		if (project && project.status !== "used" && ctx.hasUI) {
			ctx.ui.notify(`Project ${project.path} ${project.status}: ${project.ignoredKeys.join(", ")}`, "warning");
		}
		const cfg = loadConfig(ctx.cwd);
		cloud = pi.getFlag("cloud") === true ? true : (cfg.cloud ?? false);
		cloudSaved = pi.getFlag("cloud") !== true;
		process.env.LLH_CLOUD = cloud ? "1" : "0"; // read by orchestrator.ts, like LLH_PROJECT_TRUSTED above
		if (event.reason === "startup" || event.reason === "new") {
			// Startup policy: an explicit --role wins; otherwise only take over when Pi has no
			// model yet, or when cloud is off and the current model is a cloud model. A model the
			// user chose with --model/--provider is respected.
			const flag = pi.getFlag("role");
			if (typeof flag === "string" && flag) {
				await applyRole(flag, ctx, { silent: true });
			} else if (!ctx.model) {
				await applyRole(cfg.defaultRole, ctx, { silent: true });
			} else if (!cloud && !isLocal(ctx.model.provider, cfg.localProviders, ctx.model.baseUrl)) {
				ctx.ui.notify(
					`Cloud is OFF — switching from ${ctx.model.provider}/${ctx.model.id} to role ${cfg.defaultRole}`,
					"warning",
				);
				await applyRole(cfg.defaultRole, ctx);
			} else {
				activeRole = inferRole(cfg, ctx.model.provider, ctx.model.id);
			}
		} else {
			for (const entry of ctx.sessionManager.getBranch()) {
				if (entry.type === "custom" && entry.customType === "harness-role") {
					const data = entry.data as { role?: string } | undefined;
					if (data?.role) {
						activeRole = data.role;
					}
				}
			}
			if (!activeRole && ctx.model) {
				activeRole = inferRole(cfg, ctx.model.provider, ctx.model.id);
			}
			// A resumed session restores its own model, which can be a cloud one.
			if (blocked(ctx)) {
				await applyRole(cfg.defaultRole, ctx);
			}
		}
		updateStatus(ctx);
	});

	// The gate. Every path that can send the conversation is refused while cloud is off and the
	// model is a cloud one, however the session got there. `context_with_system` covers runs an
	// extension starts and providers that never fire `before_provider_request` (claude-bridge);
	// it empties the transcript because an abort alone can race the provider's start.
	pi.on("input", (_event, ctx) => {
		if (!blocked(ctx)) return undefined;
		refuse(ctx);
		return { action: "handled" };
	});
	pi.on("context_with_system", (_event, ctx) => {
		if (!blocked(ctx)) return undefined;
		ctx.abort();
		refuse(ctx);
		return { messages: [] };
	});
	pi.on("before_provider_request", (_event, ctx) => {
		if (!blocked(ctx)) return undefined;
		ctx.abort();
		return {};
	});
	pi.on("session_before_compact", (_event, ctx) => (blocked(ctx) ? { cancel: true } : undefined));
	pi.on("session_before_tree", (event, ctx) => (blocked(ctx) && event.preparation.userWantsSummary ? { cancel: true } : undefined));

	pi.on("model_select", async (event, ctx) => {
		if (event.source !== "restore") {
			const cfg = loadConfig(ctx.cwd);
			if (!cloud && !isLocal(event.model.provider, cfg.localProviders, event.model.baseUrl)) {
				ctx.ui.notify(
					`Cloud is OFF — ${event.model.provider}/${event.model.id} is a cloud model. Run /cloud on to allow it.`,
					"warning",
				);
				if (
					event.previousModel &&
					isLocal(event.previousModel.provider, cfg.localProviders, event.previousModel.baseUrl)
				) {
					const prev = event.previousModel;
					setImmediate(() => {
						void pi.setModel(prev);
					});
				}
			} else {
				activeRole = inferRole(cfg, event.model.provider, event.model.id);
			}
		}
		updateStatus(ctx);
	});
}
