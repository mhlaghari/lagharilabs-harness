import { getAgentDir, type ExtensionAPI, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { BRAND, chip, setColorMode } from "../lib/brand-kit.ts";
import { section } from "../lib/config.ts";
import { extractSkill, LEARN_PROMPT, localLearnEndpoint, RunTools, SkillStore, staleSkills, validateSkill } from "../lib/learn.ts";

const tui = (ctx: ExtensionContext) => ctx.hasUI && ctx.mode === "tui";
const issue = (error: unknown) => error instanceof Error ? error.message : String(error);

export default function (pi: ExtensionAPI) {
	let store = new SkillStore(getAgentDir());
	let run = new RunTools();
	let request: { prompt: string; retried: boolean; reply: string } | undefined;

	pi.on("session_start", () => {
		store = new SkillStore(getAgentDir());
		run = new RunTools();
		request = undefined;
	});

	pi.on("session_shutdown", () => { request = undefined; });

	pi.registerCommand("learn", {
		description: "Review a skill from this session, list learned skills, or archive stale ones",
		handler: async (args, ctx) => {
			if (!tui(ctx)) return;
			const hint = args.trim();
			try {
				if (hint === "list") {
					const rows = store.list().map((s) => `${s.name} · ${s.uses} uses · ${s.lastUsed ?? "never used"}`);
					await ctx.ui.select("Learned skills", rows.length ? rows : ["No learned skills"]);
					return;
				}
				if (/^stale(?:\s|$)/.test(hint)) {
					const match = /^stale(?:\s+(\d+))?$/.exec(hint);
					const days = Number(match?.[1] ?? 30);
					if (!match || !Number.isSafeInteger(days)) throw new Error("Use /learn stale [days] with a nonnegative whole number.");
					const stale = staleSkills(store.list(), days);
					const names = stale.map((s) => s.name);
					if (!names.length) {
						await ctx.ui.select("Stale learned skills", ["No stale skills"]);
						return;
					}
					const all = "Archive all listed skills";
					const choice = await ctx.ui.select(`Archive a skill unused for ${days} days or never used`, ["Cancel", ...names, all]);
					if (choice === all) await store.archive(names, days);
					else if (choice && names.includes(choice)) await store.archive([choice], days);
					return;
				}
				const endpoint = ctx.model?.baseUrl;
				if (!await localLearnEndpoint(endpoint) || ctx.model?.baseUrl !== endpoint) {
					throw new Error("Choose a loopback or tailnet model for /learn.");
				}
				if (!ctx.isIdle()) throw new Error("Run /learn after the current run settles.");
				const prompt = hint ? `${LEARN_PROMPT}\n\nHint: ${hint}` : LEARN_PROMPT;
				request = { prompt, retried: false, reply: "" };
				pi.sendUserMessage(prompt);
			} catch (error) {
				ctx.ui.notify(issue(error), "warning");
			}
		},
	});

	pi.on("input", (event, ctx) => {
		if (tui(ctx)) ctx.ui.setStatus("learn", undefined);
		if (event.source !== "extension" && ctx.isIdle()) request = undefined;
	});
	pi.on("before_agent_start", (event) => {
		run = new RunTools();
		if (event.messageType !== "user" || event.prompt !== request?.prompt) request = undefined;
	});
	pi.on("tool_call", () => {
		run.calls++;
		if (request) return { block: true, reason: "Return the proposed skill as text for owner review." };
	});
	pi.on("tool_result", async (event, ctx) => {
		run.result(event.isError);
		try {
			await store.recordRead(event, ctx.cwd);
		} catch (error) {
			if (tui(ctx)) ctx.ui.notify(`Could not record skill use: ${issue(error)}`, "warning");
		}
	});
	pi.on("message_end", (event) => {
		const message = event.message;
		if (request && message.role === "assistant") {
			request.reply = message.content.filter((part) => part.type === "text").map((part) => part.text).join("\n");
		}
	});

	pi.on("agent_before_settle", async (event, ctx) => {
		if (!request || !tui(ctx) || event.outcome !== "completed") return;
		const current = request;
		const configured = section<{ privateNames: string[] }>(ctx.cwd, "learn").privateNames ?? [];
		if (!Array.isArray(configured) || !configured.every((n) => typeof n === "string")) {
			request = undefined;
			ctx.ui.notify("Set learn.privateNames to an array of strings.", "warning");
			return;
		}
		let draft;
		try {
			const block = extractSkill(current.reply);
			draft = block === undefined ? undefined : validateSkill(block, configured);
		} catch (error) {
			if (!current.retried && await localLearnEndpoint(ctx.model?.baseUrl) && request === current) {
				current.retried = true;
				current.reply = "";
				return {
					continue: true,
					entries: [...event.entries, {
						type: "custom_message", customType: "learn-retry", display: false,
						content: `Fix the following issues and return one complete \`\`\`skill block or NO_SKILL.\n${issue(error)}`,
					}],
				};
			}
			request = undefined;
			ctx.ui.notify(`Skill discarded. ${issue(error)}`, "warning");
			return;
		}
		if (draft) {
			try {
				await store.review(draft, configured, ctx.sessionManager.getSessionId(), {
					editor: (title, text) => ctx.ui.editor(title, text),
					select: async (title, options) => {
						if (current !== request) return;
						const choice = await ctx.ui.select(title, options);
						return current === request ? choice : undefined;
					},
				});
			} catch (error) {
				ctx.ui.notify(`Skill review failed. ${issue(error)}`, "warning");
			}
		}
		if (current === request) request = undefined;
	});
	pi.on("agent_settled", (event, ctx) => {
		request = undefined;
		if (tui(ctx) && !event.aborted && run.suggest) {
			setColorMode(ctx.ui.theme.getColorMode());
			ctx.ui.setStatus("learn", chip(BRAND.yellow, "💡 /learn"));
		}
	});
}
