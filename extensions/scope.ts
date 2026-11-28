import { homedir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { getAgentDir, type ExtensionAPI, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { canonicalPath, isDirectory, projectRoot } from "../lib/approvals.ts";
import { topValue } from "../lib/config.ts";
import { decide, normalizeCommand, resolvePath } from "../lib/guard-rules.ts";
import { activeTargets, approve, checkTarget, findingIssues, logDecision, planCommand, quoteArgv, scopeEnabled } from "../lib/scope.ts";

export default function (pi: ExtensionAPI) {
	if (!scopeEnabled(process.env.LLH_PERSONA_DIR)) return;
	const root = dirname(dirname(fileURLToPath(import.meta.url)));
	const skills = canonicalPath(join(root, "skills-sec"));
	const agentDir = canonicalPath(getAgentDir());
	const file = join(agentDir, "llh-scope.json");
	const tools = ["read", "ls", "find", "grep", "bash"];
	let project = "";
	let providers: string[] = [];
	let reply = "";
	let retried = false;
	const local = (provider?: string) => !!provider && providers.includes(provider.toLowerCase());
	const message = (ctx: ExtensionContext, text: string) => {
		if (ctx.hasUI) ctx.ui.notify(text, "warning");
		else console.error(text);
	};

	async function restoreLocal(ctx: ExtensionContext, previous = ctx.model) {
		ctx.abort();
		const candidate = local(previous?.provider) ? previous : ctx.modelRegistry.getAvailable().find(m => local(m.provider));
		if (!candidate || !await pi.setModel(candidate)) {
			ctx.shutdown();
			message(ctx, "Security review needs an available local provider. Session closed.");
		} else message(ctx, "Security review selected local provider " + candidate.provider);
	}

	pi.on("session_start", async (_event, ctx) => {
		project = canonicalPath(projectRoot(ctx.cwd));
		providers = (topValue<string[]>(ctx.cwd, "localProviders") ?? ["ollama", "llama.cpp", "lmstudio", "mlx", "vllm"]).map(s => s.toLowerCase());
		pi.setActiveTools(tools);
		if (!local(ctx.model?.provider)) await restoreLocal(ctx);
	});
	pi.on("model_select", async (event, ctx) => {
		if (project && !local(event.model.provider)) await restoreLocal(ctx, event.previousModel);
	});
	pi.on("before_provider_request", (_event, ctx) => {
		if (!local(ctx.model?.provider)) {
			ctx.abort();
			message(ctx, "Blocked a non-local model request.");
			// Pi accepts a replacement payload even if cancellation races the transport.
			return {};
		}
	});

	pi.registerCommand("scope", {
		description: "Show current scope or check a host, address or CIDR",
		async handler(args, ctx) {
			let result: string;
			try {
				const targets = activeTargets(file);
				const words = args.trim().split(/\s+/);
				if (!args.trim()) {
					result = targets.map(t => t.id + "  " + [...t.hosts, ...t.cidrs].join(", ") + "  expires " + t.expires +
						(t.prod ? "  production" : "  non-production")).join("\n") || "Source review only";
				} else if (words.length === 2 && words[0] === "check") {
					const match = await checkTarget(words[1], targets);
					result = words[1] + " matches " + match.ids.join(", ") + " (" + match.ips.join(", ") + ")";
				} else result = "Use /scope or /scope check <host|ip|cidr>";
			} catch (err) { result = String(err); }
			if (ctx.hasUI) ctx.ui.notify(file + "\n" + result, "info");
			else console.error(file + "\n" + result);
		},
	});

	pi.on("tool_call", async (event, ctx) => {
		const input: Record<string, unknown> = event.input;
		const shell = typeof input.command === "string" ? input.command : undefined;
		const command = shell === undefined ? event.toolName + " " + String(input.path ?? ".") : normalizeCommand(shell);
		let ids: string[] = [];
		const log = (decision: string, reason: string) => logDecision(join(agentDir, "llh-scope-log.jsonl"), project, ids, command, decision, reason);
		try {
			if (!project || !tools.includes(event.toolName)) throw new Error("Tool outside the read-only review profile");
			const targets = activeTargets(file);
			const paths = { cwd: ctx.cwd, home: homedir(), project, canonical: canonicalPath, tui: false };
			const within = (path: string, dir: string) => path === dir || path.startsWith(dir + sep);
			function sourcePath(arg: string, includeSkills = false) {
				const path = canonicalPath(resolvePath(arg, paths));
				const roots = [project, ...targets.flatMap(t => t.repos.map(r => canonicalPath(resolvePath(r, paths))))];
				if (includeSkills) roots.push(skills, canonicalPath(resolve(process.env.LLH_PERSONA_DIR!)));
				if (within(path, agentDir) || !roots.some(r => within(path, r))) throw new Error("Path outside review scope");
				const floor = decide({ tool: "read", input: { path } }, paths);
				if (floor.action !== "allow" || /(?:^|\/)(?:etc\/shadow|\.aws\/credentials)(?:$|\/)/i.test(path)) throw new Error("Protected source path");
				return path;
			}
			if (event.toolName === "bash") {
				if (!shell) throw new Error("Missing command");
				const floor = decide({ tool: "bash", input: { command: shell } }, paths);
				if (floor.action !== "allow") throw new Error(floor.reason);
				const plan = await planCommand(shell, targets, join(root, "bin/sec"), sourcePath);
				ids = plan.ids;
				if (plan.prod && ctx.hasUI && ctx.mode === "tui") {
					await approve(plan, () => ctx.ui.confirm("Production target " + ids.join(", "), command, { blockedKind: "permission" }));
					const current = await planCommand(shell, activeTargets(file), join(root, "bin/sec"), sourcePath);
					if (JSON.stringify(plan) !== JSON.stringify(current)) throw new Error("Scope or DNS changed during confirmation");
				}
				input.command = quoteArgv(["/usr/bin/env", "LLH_SCOPE_FILE=" + file, ...plan.argv]);
			} else {
				if (shell !== undefined) throw new Error("Unexpected shell argument");
				const path = sourcePath(String(input.path ?? "."), true);
				if (event.toolName === "grep" && isDirectory(path)) {
					// Pi passes a single glob to rg. Limit custom recursive searches to source suffixes.
					if (input.glob && !/^\*\.(?:ts|tsx|js|jsx|py|go|rs|rb|java|kt|c|cpp|h|swift|md)$/i.test(String(input.glob))) {
						throw new Error("Omit the glob or select a source file extension");
					}
					input.glob ||= "!{**/.aws/credentials,**/etc/shadow,**/.ssh/**,**/auth.json,**/.env,**/.env.*,**/*.pem,**/*.p12}";
				}
				input.path = path;
				ids = ["source"];
			}
			log("allow", "Within review scope");
		} catch (err) {
			const reason = String(err) + ". See /scope.";
			try { log("block", reason); } catch { return { block: true, reason: "Cannot append scope log. " + reason }; }
			return { block: true, reason };
		}
	});

	pi.on("input", () => { retried = false; reply = ""; });
	pi.on("message_end", event => {
		if (event.message.role === "assistant") reply = event.message.content.flatMap(c => c.type === "text" ? [c.text] : []).join("\n");
	});
	pi.on("agent_before_settle", (event, ctx) => {
		const issues = findingIssues(reply, activeTargets(file));
		if (!issues.length) return;
		if (retried) { message(ctx, "Findings still need correction: " + issues.join(", ")); return; }
		retried = true;
		return { entries: [...event.entries, { type: "custom_message", customType: "scope-findings", display: false,
			content: "Correct the finding blocks using verified evidence. " + issues.join("\n") }], continue: true };
	});
}
