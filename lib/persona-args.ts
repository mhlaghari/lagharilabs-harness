import { delimiter, join, resolve } from "node:path";

export interface PersonaSpec {
	soul?: string;
	context?: string[];
	skills?: string[];
	skillsOnDemand?: boolean;
	pathPrepend?: string[];
	env?: Record<string, string>;
	denyTools?: string[];
}

interface PersonaPaths {
	root: string;
	personaDir: string;
	home: string;
	path?: string;
	isFile(path: string): boolean;
	children(path: string): string[];
}

/** Compose launch arguments from the manifest and the caller's filesystem view. */
export function personaArgs(spec: PersonaSpec, paths: PersonaPaths) {
	const expand = (value: string) => value === "~" ? paths.home : value.startsWith("~/") ? join(paths.home, value.slice(2)) : value;
	const args: string[] = [];
	const files: string[] = [];
	const skills = new Set<string>();
	const missing: string[] = [];
	const prompts = [...(spec.soul ? [join(paths.personaDir, spec.soul)] : []), ...(spec.context ?? []).map(expand)];
	for (const file of prompts) {
		if (paths.isFile(file)) {
			files.push(file);
			args.push("--append-system-prompt", file);
		} else missing.push(`persona file ${file}`);
	}

	for (const dir of spec.skills ?? []) {
		const parent = resolve(paths.root, dir);
		if (paths.isFile(join(parent, "SKILL.md"))) {
			skills.add(parent);
			continue;
		}
		const found = paths.children(parent).map((name) => join(parent, name)).filter((p) => paths.isFile(join(p, "SKILL.md"))).sort();
		if (!found.length) missing.push(`persona skill ${parent}`);
		for (const path of found) skills.add(path);
	}
	if (!spec.skillsOnDemand) for (const path of skills) args.push("--skill", path);

	const env = Object.fromEntries(Object.entries(spec.env ?? {}).map(([key, value]) => [key, expand(value)]));
	const pathPrepend = [...new Set((spec.pathPrepend ?? []).map((p) => resolve(paths.root, expand(p))))];
	if (pathPrepend.length) {
		const inherited = env.PATH ?? paths.path;
		env.PATH = [...new Set([...pathPrepend, ...(inherited === undefined ? [] : inherited.split(delimiter))])].join(delimiter);
	}
	return {
		args, missing, files, skills: [...skills], env, pathPrepend,
		envNames: Object.keys(spec.env ?? {}), denyTools: spec.denyTools ?? [],
		...(spec.skillsOnDemand ? { onDemandSkills: [...skills] } : {}),
	};
}

export function explainPersona(name: string, launch: ReturnType<typeof personaArgs>, home: string): string {
	const shorten = (p: string) => p.startsWith(home + "/") ? "~" + p.slice(home.length) : p;
	const lines = [`persona  ${name}: ${launch.files.map(shorten).join(", ")}`];
	if (launch.skills.length && !launch.onDemandSkills) lines.push(`skills   ${launch.skills.map(shorten).join(", ")}`);
	if (launch.pathPrepend.length) lines.push(`PATH +   ${launch.pathPrepend.map(shorten).join(", ")}`);
	if (launch.envNames.length) lines.push(`env      ${launch.envNames.join(", ")}`);
	if (launch.denyTools.length) lines.push(`denied   ${launch.denyTools.join(", ")}`);
	return lines.join("\n");
}
