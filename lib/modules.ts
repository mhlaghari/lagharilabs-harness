/**
 * Turns a modules.json entry into the pi arguments that load it. Used by bin/llh.ts and
 * bin/measure-modules.ts (plain Node, no Pi imports).
 *
 *   llh      an extension file in this repo            → -e <repo>/<path>
 *   npm      a package installed with `pi install npm:` → -e ~/.pi/agent/npm/node_modules/<name>
 *   git      a package installed with `pi install git:` → --skill <dir>/skills/<s> per listed skill,
 *            or -e <dir> when no skills are listed
 *   builtin  a Pi built-in extension                   → -e builtin:<name>
 */

import { existsSync } from "node:fs";
import { join, resolve } from "node:path";

export interface Module {
	llh?: string;
	npm?: string;
	git?: string;
	builtin?: string;
	/** For git packs: load only these skills (folder names under skills/). */
	skills?: string[];
	/** Route explicitly listed git skills through Skillbook. */
	onDemand?: boolean;
	/** Repo-relative text file appended to the system prompt at launch. */
	prompt?: string;
	about?: string;
}

export function moduleKind(m: Module): string {
	return m.llh ? "llh" : m.npm ? "npm" : m.git ? "git" : m.builtin ? "builtin" : "?";
}

/** The pi arguments for one module, and any paths that are not installed. */
export function moduleArgs(m: Module, root: string, agentDir: string): { args: string[]; missing: string[]; onDemandSkills?: string[] } {
	const args: string[] = [];
	const missing: string[] = [];
	let onDemandSkills: string[] | undefined;
	const add = (flag: string, path: string) => (existsSync(path) ? args.push(flag, path) : missing.push(path));
	if (m.llh) add("-e", join(root, m.llh));
	else if (m.npm) add("-e", join(agentDir, "npm", "node_modules", m.npm));
	else if (m.git && m.skills?.length) {
		if (m.onDemand) onDemandSkills = [];
		for (const s of m.skills) {
			const path = join(agentDir, "git", m.git, "skills", s);
			if (!onDemandSkills) add("--skill", path);
			else if (existsSync(join(path, "SKILL.md"))) onDemandSkills.push(resolve(path));
			else missing.push(path);
		}
	} else if (m.git) add("-e", join(agentDir, "git", m.git));
	else if (m.builtin) args.push("-e", `builtin:${m.builtin}`);
	else missing.push("(no llh, npm, git or builtin entry)");
	if (m.prompt) add("--append-system-prompt", resolve(root, m.prompt));
	return { args, missing, ...(onDemandSkills ? { onDemandSkills } : {}) };
}
