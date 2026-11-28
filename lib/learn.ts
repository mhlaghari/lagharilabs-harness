import { lookup } from "node:dns/promises";
import {
	existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync,
	rmdirSync, unlinkSync, writeFileSync,
} from "node:fs";
import { isIP } from "node:net";
import { homedir } from "node:os";
import { join, relative, resolve, sep } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { parseFrontmatter } from "@earendil-works/pi-coding-agent";

export const LEARN_PROMPT = [
	"Use this session to write ONE reusable skill about a hard-won, verified lesson. Reply in text only. Do not call tools or write files.",
	"Return one fenced block opening with ```skill. Start it with YAML frontmatter: name (kebab-case, at most 40 characters) and description (starts with 'Use when', at most 200 characters).",
	"The body has at most 120 lines. Say when it applies, give the steps, explain the gotcha and how to verify the result.",
	"Omit secrets, contact information, private names, real network addresses and absolute home paths. Use ~/ and placeholders.",
	"Capture the working fix or retry pattern. Omit environment-specific failures, blanket claims about broken tools, resolved transient errors, one-off task narratives and unverified workarounds.",
	"If there is no durable lesson with a working method, reply NO_SKILL.",
].join("\n");

const NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const validName = (name: string) => name.length <= 40 && NAME.test(name);

/** Check the selected Pi endpoint before asking it to process the session. */
export async function localLearnEndpoint(baseUrl: string | undefined, lookupHost = (host: string) => lookup(host, { all: true })) {
	if (!baseUrl || !URL.canParse(baseUrl)) return false;
	const url = new URL(baseUrl);
	if (!["http:", "https:"].includes(url.protocol)) return false;
	const host = url.hostname.replace(/^\[|\]$/g, "");
	const localAddress = (ip: string) => {
		if (isIP(ip) === 6) return ip === "::1" || /^fd7a:115c:a1e0:/i.test(ip);
		const [first, second] = ip.split(".").map(Number);
		return isIP(ip) === 4 && (first === 127 || (first === 100 && second >= 64 && second <= 127));
	};
	if (isIP(host)) return localAddress(host);
	if (host === "localhost" || host.endsWith(".localhost")) return true;
	try {
		const addresses = await lookupHost(host);
		return addresses.length > 0 && addresses.every(({ address }) => localAddress(address));
	} catch {
		return false;
	}
}

export function extractSkill(reply: string): string | undefined {
	const text = reply.replace(/\r\n?/g, "\n").trim();
	if (text === "NO_SKILL") return undefined;
	const blocks = [...text.matchAll(/^(`{3,})skill[ \t]*\n([\s\S]*?)^\1[ \t]*$/gm)];
	if (blocks.length !== 1 || (text.match(/^`{3,}skill[ \t]*$/gm) ?? []).length !== 1) {
		throw new Error("Return exactly one closed ```skill block or NO_SKILL.");
	}
	const [block] = blocks;
	if (/^`{3,}/m.test(text.slice(block.index + block[0].length))) {
		throw new Error("Use a longer outer skill fence around examples with backticks.");
	}
	return block[2];
}

// Issue text goes back into the conversation. Never echo a detected value.
export function safetyIssues(text: string, privateNames: string[] = [], home = homedir()): string[] {
	const issues: string[] = [];
	const checks: [RegExp, string][] = [
		[/\b(?:sk-[\w-]{6,}|ghp_[\w]{6,}|xox[a-z]-[\w-]+|(?:AKIA|ASIA)[A-Z0-9]{16})\b/i, "Remove the API key."],
		[/\b[A-Fa-f\d]{32,}\b|[A-Za-z\d+/]{40,}={0,2}|(?<![\w-])(?=[\w-]*[A-Z])(?=[\w-]*\d)[\w-]{40,}/, "Remove the long token."],
		[/-----BEGIN [^-\n]*PRIVATE KEY(?: BLOCK)?-----/i, "Remove the private key."],
		[/\b[a-z][a-z\d+.-]*:\/\/[^\s/@]*:[^\s/@]+@/i, "Remove the URL password."],
		[/[\w.%+-]+@[\w.-]+\.[a-z]{2,}/i, "Remove the email address."],
		[/(?<!\w)(?:\+\d{1,3}[ .-]*)?(?:\(\d{2,4}\)|\d{2,4})[ .-]?\d{3,4}[ .-]?\d{4}(?!\w)|\+\d(?:[ ()-]*\d){6,14}\b|\b\d{3}[- ]\d{4}\b/, "Remove the phone number."],
		[/[\x00-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/, "Remove hidden control characters."],
		// Hermes background review's do-not-capture rules. The owner reviews the lesson in context.
		[/\b(?:command not found|unconfigured credentials|(?:tool|feature)s? (?:is broken|are broken|do(?:es)? not work)|nothing worked|none of (?:these|the) (?:attempts|methods) worked|in (?:today's|this) session we)\b/i,
			"Describe a verified reusable procedure and omit the one-off failure or session narrative."],
	];
	for (const [pattern, issue] of checks) if (pattern.test(text)) issues.push(issue);
	const v4 = text.match(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g) ?? [];
	const v6 = text.match(/[\da-f:.]+/gi) ?? [];
	if (v4.some((ip) => isIP(ip) === 4 && !ip.startsWith("127.")) ||
		v6.some((value) => {
			const ip = value.replace(/^:(?!:)/, "").replace(/\.+$/, "");
			return isIP(ip) === 6 && new URL(`http://[${ip}]`).hostname !== "[::1]";
		})) issues.push("Replace the IP address with a placeholder or loopback.");
	const escapedHome = home.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
	if (new RegExp(escapedHome + "(?![\\w.-])", "i").test(text)) issues.push("Replace the absolute home path with ~/.");
	if (privateNames.some((name) => name.trim() && text.toLowerCase().includes(name.trim().toLowerCase()))) {
		issues.push("Remove the configured private name.");
	}
	return issues;
}

export interface Skill {
	name: string;
	text: string;
}

export function validateSkill(content: string, privateNames: string[] = []): Skill {
	const text = content.replace(/\r\n?/g, "\n").replace(/\n*$/, "\n");
	const header = /^---\n[\s\S]*?\n---\n/.exec(text);
	if (!header) throw new Error("Start with YAML frontmatter between --- lines.");
	let parsed;
	try {
		parsed = parseFrontmatter(text);
	} catch {
		throw new Error("Fix the malformed YAML frontmatter.");
	}
	const { frontmatter, body } = parsed;
	const { name, description } = frontmatter;
	if (typeof name !== "string" || !validName(name)) throw new Error("Use a kebab-case name of at most 40 characters.");
	if (typeof description !== "string" || !/^Use when\b/.test(description)) throw new Error('Start the description with "Use when".');
	if ([...description].length > 200) throw new Error("Keep the description within 200 characters.");
	if (!body.length || text.slice(header[0].length, -1).split("\n").length > 120) throw new Error("Write a body of 1 to 120 lines.");
	let decoded: string;
	try {
		decoded = JSON.stringify(frontmatter);
	} catch {
		throw new Error("Use plain YAML values in the frontmatter.");
	}
	const issues = safetyIssues(text + "\n" + decoded, privateNames);
	if (issues.length) throw new Error(issues.join("\n"));
	return { name, text };
}

export class RunTools {
	calls = 0;
	failed = false;
	recovered = false;

	result(isError: boolean) {
		if (isError) this.failed = true;
		else if (this.failed) this.recovered = true;
	}

	get suggest() {
		return this.calls >= 8 && this.recovered;
	}
}

interface Usage {
	name: string;
	created: string;
	sourceSessionId: string;
	uses: number;
	lastUsed: string | null;
}

export interface LearnedSkill {
	name: string;
	uses: number;
	lastUsed: string | null;
}

export function staleSkills(skills: LearnedSkill[], days: number, now = Date.now()) {
	const cutoff = now - days * 86_400_000;
	return skills.filter((s) => !s.lastUsed || Date.parse(s.lastUsed) <= cutoff);
}

const STAGING = "llh-skills-staging";
const LEARNED = ["skills", "llh-learned"];
const ARCHIVE = "llh-skills-archive";
const FILE = "SKILL.md";

// Treat agentDir as the trusted root. Never follow a linked descendant on a write.
function directory(root: string, parts: string[], create = false) {
	let path = root;
	for (const part of parts) {
		path = join(path, part);
		if (create) mkdirSync(path, { recursive: true, mode: 0o700 });
		const stat = lstatSync(path, { throwIfNoEntry: false });
		if (stat && !stat.isDirectory()) throw new Error("A skill storage path is not a directory or is a symlink.");
	}
	return path;
}

function regularFile(path: string) {
	const stat = lstatSync(path, { throwIfNoEntry: false });
	if (stat && !stat.isFile()) throw new Error("A skill storage file is not a regular file.");
	return Boolean(stat);
}

export class SkillStore {
	readonly root: string;
	constructor(agentDir: string) {
		this.root = resolve(agentDir);
	}

	private usage(): Usage[] {
		const file = join(this.root, "llh-skill-usage.json");
		if (!regularFile(file)) return [];
		const rows = JSON.parse(readFileSync(file, "utf8"));
		if (!Array.isArray(rows) || !rows.every((r) => r && typeof r.name === "string" &&
			Number.isSafeInteger(r.uses) && r.uses >= 0 && (r.lastUsed === null || Number.isFinite(Date.parse(r.lastUsed))))) {
			throw new Error("Invalid skill usage data. Check llh-skill-usage.json.");
		}
		return rows;
	}

	// Serialize read/modify/write across Pi sessions. Keep temporary files out of skill discovery.
	private async update<T>(change: (usage: Usage[], save: () => void) => T) {
		const stage = directory(this.root, [STAGING], true);
		const lock = join(stage, ".usage-lock");
		for (let attempt = 0; ; attempt++) {
			try {
				mkdirSync(lock, { mode: 0o700 });
				break;
			} catch (error) {
				if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
				if (attempt >= 100) throw new Error("Skill usage is locked. Retry, or inspect llh-skills-staging/.usage-lock after closing Pi sessions.");
				await delay(20);
			}
		}
		const temp = join(lock, "usage.json");
		try {
			const rows = this.usage();
			return change(rows, () => {
				writeFileSync(temp, JSON.stringify(rows, null, 2) + "\n", { mode: 0o600, flag: "wx" });
				renameSync(temp, join(this.root, "llh-skill-usage.json"));
			});
		} finally {
			if (existsSync(temp)) unlinkSync(temp);
			rmdirSync(lock);
		}
	}

	private approved(name: string, create = false) {
		if (!validName(name)) throw new Error("Invalid skill name.");
		return join(directory(this.root, [...LEARNED, name], create), FILE);
	}

	list(): LearnedSkill[] {
		const learned = directory(this.root, LEARNED);
		if (!existsSync(learned)) return [];
		const rows = this.usage();
		return readdirSync(learned, { withFileTypes: true })
			.filter((d) => d.isDirectory() && validName(d.name) && regularFile(this.approved(d.name)))
			.map(({ name }) => {
				const row = rows.find((r) => r.name === name);
				return { name, uses: row?.uses ?? 0, lastUsed: row?.lastUsed ?? null };
			}).sort((a, b) => a.name.localeCompare(b.name));
	}

	async review(draft: Skill, privateNames: string[], sessionId: string, ui: {
		editor(title: string, prefill: string): Promise<string | undefined>;
		select(title: string, options: string[]): Promise<string | undefined>;
	}) {
		const initial = validateSkill(draft.text, privateNames);
		const stage = join(directory(this.root, [STAGING], true), initial.name);
		mkdirSync(stage, { mode: 0o700 }); // Exclusive: never discard another session's review.
		const file = join(stage, FILE);
		const original = lstatSync(stage);
		const checkStage = () => {
			const current = lstatSync(directory(this.root, [STAGING, initial.name]));
			if (current.dev !== original.dev || current.ino !== original.ino) throw new Error("The staging directory changed during review.");
		};
		try {
			writeFileSync(file, initial.text, { flag: "wx", mode: 0o600 });
			const edited = await ui.editor("Review skill", initial.text);
			if (edited === undefined) return;
			const skill = validateSkill(edited, privateNames);
			const dest = this.approved(skill.name);
			const replace = regularFile(dest);
			const old = replace ? readFileSync(dest) : undefined;
			const action = replace ? "Replace" : "Approve";
			if (await ui.select(`${action} ${skill.name}?`, ["Discard", action]) !== action) return;
			await this.update((rows, save) => {
				this.approved(skill.name, true);
				if (regularFile(dest) !== replace || (old && !readFileSync(dest).equals(old))) {
					throw new Error("The approved skill changed during review. Run /learn again.");
				}
				const now = new Date().toISOString();
				const row = rows.find((r) => r.name === skill.name);
				const usage = { name: skill.name, created: now, sourceSessionId: sessionId, uses: 0, lastUsed: null };
				if (row && replace) Object.assign(row, { sourceSessionId: sessionId });
				else if (row) Object.assign(row, usage);
				else rows.push(usage);
				checkStage();
				unlinkSync(file);
				writeFileSync(file, skill.text, { flag: "wx", mode: 0o600 });
				renameSync(file, dest);
				try {
					save();
				} catch (error) {
					if (old) {
						writeFileSync(file, old, { mode: 0o600, flag: "wx" });
						renameSync(file, dest);
					} else unlinkSync(dest);
					throw error;
				}
			});
		} finally {
			checkStage();
			if (lstatSync(file, { throwIfNoEntry: false })) unlinkSync(file);
			rmdirSync(stage);
		}
	}

	async recordRead(event: { toolName: string; isError: boolean; input: Record<string, unknown> }, cwd: string) {
		if (event.toolName !== "read" || event.isError || typeof event.input.path !== "string") return;
		const path = event.input.path.replace(/^@/, "").replace(/^~(?=\/)/, homedir());
		const absolute = resolve(cwd, path);
		const learned = join(this.root, ...LEARNED);
		const [name, ...inside] = relative(learned, absolute).split(sep);
		if (!validName(name) || !inside.length || !regularFile(this.approved(name)) || !existsSync(absolute)) return;
		if (!realpathSync(absolute).startsWith(realpathSync(join(learned, name)) + sep)) return;
		await this.update((rows, save) => {
			const row = rows.find((r) => r.name === name);
			if (!row || !regularFile(this.approved(name))) return;
			row.uses++;
			row.lastUsed = new Date().toISOString();
			save();
		});
	}

	async archive(names: string[], days: number) {
		await this.update(() => {
			const stale = new Set(staleSkills(this.list(), days).map((s) => s.name));
			for (const name of names) {
				if (!stale.has(name)) continue; // A read or another archive may have raced the dialog.
				const archive = directory(this.root, [ARCHIVE], true);
				let dest = join(archive, name);
				for (let i = 2; lstatSync(dest, { throwIfNoEntry: false }); i++) dest = join(archive, `${name}-${i}`);
				renameSync(directory(this.root, [...LEARNED, name]), dest);
			}
		});
	}
}
