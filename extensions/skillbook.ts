import { join } from "node:path";
import { getAgentDir, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { buildCatalogue, loadSkill, readSkillbook, recordSkillUse, skillbookDirs, skillCompletions } from "../lib/skillbook.ts";

export default function (pi: ExtensionAPI) {
	const dirs = skillbookDirs(process.env.LLH_SKILLBOOK);
	if (!dirs.length) return;

	pi.on("session_start", () => {
		const book = readSkillbook(dirs);
		if (!book.size) return;
		const usagePath = join(getAgentDir(), "llh-skillbook-usage.json");
		let warnedAboutUsage = false;

		pi.registerTool({
			name: "skill",
			label: "Skill",
			description: buildCatalogue(book),
			parameters: Type.Object({ name: Type.String() }),
			async execute(_id, { name }, _signal, _onUpdate, ctx) {
				const result = loadSkill(book, name);
				if (result.loaded) {
					try {
						await recordSkillUse(usagePath, name);
					} catch {
						if (ctx.hasUI && !warnedAboutUsage) {
							warnedAboutUsage = true;
							ctx.ui.notify(`Could not update skill usage in ${usagePath}`, "warning");
						}
					}
				}
				return { content: [{ type: "text", text: result.text }], details: undefined };
			},
		});

		pi.registerCommand("skillbook", {
			description: "List or load on-demand skills",
			getArgumentCompletions: (prefix) => skillCompletions(book, prefix),
			handler: async (args, ctx) => {
				let name = args.trim();
				if (!name) {
					if (!ctx.hasUI) return;
					name = await ctx.ui.select("Skillbook", [...book.keys()]) ?? "";
					if (!name) return;
				}
				pi.sendUserMessage(`Load ${JSON.stringify(name)} using the skill tool, then follow its instructions for the current task.`,
					ctx.isIdle() ? undefined : { deliverAs: "followUp" });
			},
		});
	});
}
