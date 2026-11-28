import { randomUUID } from "node:crypto";
import { readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { setTimeout } from "node:timers/promises";
import { parseFrontmatter } from "@earendil-works/pi-coding-agent";

interface Skill {
	dir: string;
	description: string;
}

type Skillbook = ReadonlyMap<string, Skill>;
const introduction = "Load a skill's full instructions by name before doing its task.";
const catalogueLimit = 4096;

export function readSkillbook(dirs: Iterable<string>): Skillbook {
	const skills = new Map<string, Skill>();
	for (const dir of dirs) {
		try {
			const { frontmatter } = parseFrontmatter(readFileSync(join(dir, "SKILL.md"), "utf8"));
			const { name, description } = frontmatter;
			if (typeof name !== "string" || name.length > 64 || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name)) continue;
			if (typeof description !== "string" || !description.trim() || skills.has(name)) continue;
			skills.set(name, { dir, description: description.trim().replace(/\s+/g, " ") });
		} catch {
			// A missing, unreadable or malformed file leaves the rest of the catalogue available.
		}
	}
	return new Map([...skills].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0));
}

export function skillbookDirs(json: string | undefined): string[] {
	if (!json) return [];
	try {
		const dirs: unknown = JSON.parse(json);
		if (Array.isArray(dirs)) return dirs.filter((dir): dir is string => typeof dir === "string" && isAbsolute(dir));
	} catch {
		// Ignore a malformed launcher environment.
	}
	return [];
}

export function buildCatalogue(book: Skillbook): string {
	const entries = [...book];
	const verbose = [introduction, ...entries.map(([name, skill]) => `${name} — ${[...skill.description].slice(0, 60).join("")}`)].join("\n");
	if (Buffer.byteLength(verbose) < catalogueLimit) return verbose;

	const names = [introduction, ...entries.map(([name]) => name)].join("\n");
	if (Buffer.byteLength(names) < catalogueLimit) return names;

	const notice = "More skills are available by name. Use /skillbook to list them.";
	const lines = [introduction];
	let bytes = Buffer.byteLength(introduction) + 1 + Buffer.byteLength(notice);
	for (const [name] of entries) {
		bytes += 1 + Buffer.byteLength(name);
		if (bytes >= catalogueLimit) break;
		lines.push(name);
	}
	return [...lines, notice].join("\n");
}

function editDistance(a: string, b: string): number {
	let row = Array.from({ length: b.length + 1 }, (_, i) => i);
	for (let i = 0; i < a.length; i++) {
		const next = [i + 1];
		for (let j = 0; j < b.length; j++) {
			next.push(Math.min(row[j + 1] + 1, next[j] + 1, row[j] + Number(a[i] !== b[j])));
		}
		row = next;
	}
	return row[b.length];
}

function closestSkills(book: Skillbook, name: string): string[] {
	const query = name.trim().toLowerCase();
	return [...book.keys()]
		.map((candidate) => ({ candidate, distance: editDistance(query, candidate) }))
		.sort((a, b) => a.distance - b.distance)
		.slice(0, 5)
		.map(({ candidate }) => candidate);
}

export function skillCompletions(book: Skillbook, prefix: string) {
	const query = prefix.trim().toLowerCase();
	return [...book.keys()].filter((name) => name.startsWith(query)).map((name) => ({ value: name, label: name }));
}

export function loadSkill(book: Skillbook, name: string): { text: string; loaded: boolean } {
	const skill = book.get(name);
	if (!skill) {
		const matches = closestSkills(book, name);
		return { text: `Unknown skill "${name}".${matches.length ? ` Closest matches: ${matches.join(", ")}.` : ""}`, loaded: false };
	}
	const text = readFileSync(join(skill.dir, "SKILL.md"), "utf8");
	return { text: `${text}\n\nSkill folder: ${skill.dir} (read files referenced above from there)`, loaded: true };
}

function record(value: unknown): Record<string, unknown> {
	return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function countSkillUse(current: unknown, name: string, lastUsed: string) {
	const usage = record(current);
	const onDemand = record(usage.onDemand);
	const previous = Object.hasOwn(onDemand, name) ? record(onDemand[name]) : {};
	const uses = typeof previous.uses === "number" && Number.isSafeInteger(previous.uses) && previous.uses >= 0 ? previous.uses : 0;
	return { ...usage, onDemand: { ...onDemand, [name]: { ...previous, uses: uses + 1, lastUsed } } };
}

export async function recordSkillUse(path: string, name: string): Promise<void> {
	const lockPath = path + ".lock";
	// Serialise updates from separate Pi processes while keeping the JSON readable by other consumers.
	for (let attempt = 0; ; attempt++) {
		try {
			writeFileSync(lockPath, "", { flag: "wx", mode: 0o600 });
			break;
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "EEXIST" || attempt === 5) throw error;
			await setTimeout(20);
		}
	}
	const temp = path + "." + randomUUID() + ".tmp";
	try {
		let usage: unknown;
		try {
			usage = JSON.parse(readFileSync(path, "utf8"));
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
		}
		const next = countSkillUse(usage, name, new Date().toISOString());
		writeFileSync(temp, JSON.stringify(next, null, 2) + "\n", { flag: "wx", mode: 0o600 });
		renameSync(temp, path);
	} finally {
		rmSync(lockPath);
		rmSync(temp, { force: true });
	}
}
