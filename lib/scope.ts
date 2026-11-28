import { lookup } from "node:dns/promises";
import { appendFileSync, closeSync, constants, openSync, readFileSync } from "node:fs";
import { BlockList, isIP } from "node:net";
import { basename, dirname, join } from "node:path";
import { isReadOnly, tokenizeShell } from "./guard-rules.ts";

export interface Target {
	id: string;
	hosts: string[];
	cidrs: string[];
	repos: string[];
	prod: boolean;
	expires: string;
}
export type Resolver = (host: string) => Promise<string[]>;
const hostName = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i;
const idPattern = /^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/;
const bad = (reason: string): never => { throw new Error(reason); };

function subnet(value: string) {
	const [ip, prefix, ...rest] = value.split("/");
	const family = isIP(ip);
	const bits = family === 4 ? 32 : 128;
	if (!family || ip.includes("%") || rest.length || (prefix !== undefined && (!/^\d{1,3}$/.test(prefix) || Number(prefix) > bits))) {
		return bad("Invalid address or CIDR " + value);
	}
	return { ip, prefix: prefix === undefined ? bits : Number(prefix), family: family === 4 ? "ipv4" as const : "ipv6" as const };
}

function contains(range: string, address: string): boolean {
	const outer = subnet(range);
	const inner = subnet(address);
	if (outer.family !== inner.family || outer.prefix > inner.prefix) return false;
	const list = new BlockList();
	list.addSubnet(outer.ip, outer.prefix, outer.family);
	return list.check(inner.ip, inner.family);
}

function hostname(value: string) {
	const host = value.toLowerCase().replace(/\.$/, "");
	if (isIP(host) && !host.includes("%")) return host;
	if (!hostName.test(host) || /(?:^|\.)(?:\d+|0x[\da-f]+)$/i.test(host)) return bad("Invalid hostname " + value);
	return host;
}

export function activeTargets(file: string, now = new Date()): Target[] {
	let data;
	try { data = JSON.parse(readFileSync(file, "utf8")); }
	catch (err) {
		if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
		throw err;
	}
	if (!Array.isArray(data?.targets)) return bad("Scope must contain a targets array");
	const seen = new Set<string>();
	const result: Target[] = [];
	for (const item of data.targets) {
		if (!item || typeof item.id !== "string" || !idPattern.test(item.id) || seen.has(item.id) ||
			typeof item.prod !== "boolean" || typeof item.expires !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(item.expires) ||
			!Number.isFinite(Date.parse(item.expires)) || new Date(item.expires).toISOString().slice(0, 10) !== item.expires) {
			return bad("Invalid scope target id, prod flag or expiry");
		}
		seen.add(item.id);
		const strings = (key: string): string[] => {
			const values = item[key] === undefined ? [] : item[key];
			if (!Array.isArray(values) || !values.every(s => typeof s === "string" && s.length)) return bad("Invalid " + key);
			return values;
		};
		const hosts = strings("hosts").map(h => h.startsWith("*.") ? "*." + hostname(h.slice(2)) : hostname(h));
		const cidrs = strings("cidrs");
		cidrs.forEach(subnet);
		const repos = strings("repos");
		if (item.expires >= now.toISOString().slice(0, 10)) result.push({ ...item, hosts, cidrs, repos });
	}
	return result;
}

export const systemResolver: Resolver = async host => (await lookup(host, { all: true })).map(a => a.address);

async function addresses(host: string, resolve: Resolver) {
	if (isIP(host)) return [host];
	let timer: ReturnType<typeof setTimeout> | undefined;
	try {
		const result = await Promise.race([resolve(host), new Promise<never>((_, reject) => {
			timer = setTimeout(() => reject(new Error("DNS timed out")), 3000);
		})]);
		if (!result.length || result.some(ip => !isIP(ip) || ip.includes("%"))) return bad("No usable DNS answer for " + host);
		return result;
	} finally { clearTimeout(timer); }
}

function isLoopback(ip: string) {
	const loop = new BlockList();
	loop.addSubnet("127.0.0.0", 8);
	loop.addAddress("::1", "ipv6");
	return loop.check(ip, isIP(ip) === 6 ? "ipv6" : "ipv4");
}

export async function checkTarget(raw: string, targets: Target[], resolve = systemResolver) {
	const range = raw.includes("/");
	const host = range ? subnet(raw).ip : hostname(raw);
	const matched = targets.filter(t => (!range && t.hosts.some(h => h === host || (!isIP(host) && h.startsWith("*.") && host.endsWith(h.slice(1))))) ||
		(isIP(host) && t.cidrs.some(c => contains(c, raw))));
	if (!matched.length) return bad("Outside scope or expired: " + raw);
	const ips = await addresses(host, resolve);
	// Overlapping grants use the strictest constraints, including production status.
	for (const target of matched) {
		for (const ip of ips) {
			if (target.cidrs.length && !target.cidrs.some(c => contains(c, range ? raw : ip))) return bad("Address outside " + target.id + " CIDRs: " + ip);
			if (isLoopback(ip) && !target.hosts.includes(ip) && !(host === "localhost" && target.hosts.includes(host)) &&
				!target.cidrs.some(c => isLoopback(subnet(c).ip) && contains(c, ip) && (subnet(c).prefix >= (isIP(ip) === 4 ? 8 : 128)))) {
				return bad("Loopback needs an explicit scope entry");
			}
		}
	}
	const grants = targets.filter(t => matched.includes(t) || ips.some(ip =>
		t.hosts.includes(ip) || t.cidrs.some(c => contains(c, ip))));
	return { host, ips, ids: grants.map(t => t.id), prod: grants.some(t => t.prod) };
}

export async function hostsForId(id: string, targets: Target[], resolve = systemResolver) {
	const target = targets.find(t => t.id === id);
	if (!target) return bad("Unknown or expired target id: " + id);
	if (!target.hosts.length || target.hosts.some(h => h.startsWith("*."))) return bad("A TLS check needs concrete hosts in " + id);
	return Promise.all(target.hosts.map(h => checkTarget(h, targets, resolve)));
}

export interface Plan { argv: string[]; ids: string[]; prod: boolean }
const plan = (argv: string[], ids = ["source"], prod = false): Plan => ({ argv, ids, prod });
export const staticTools = ["semgrep", "gitleaks", "trivy-fs", "osv"];
export async function planCommand(command: string, targets: Target[], bin: string, sourcePath: (arg: string) => string, resolve = systemResolver): Promise<Plan> {
	const shell = tokenizeShell(command);
	if (shell.uncertain || shell.tokens.some(t => t.kind !== "word" || t.nested?.length || /[$`{}\n\r]/.test(t.raw))) {
		return bad("Use a single literal review command");
	}
	const [program = "", ...args] = shell.tokens.map(t => t.value);
	const name = dirname(program) === bin || dirname(program) === "bin/sec" ? basename(program) : program;
	if (name !== program && ![...staticTools, "testssl"].includes(name)) return bad("Unknown scope wrapper");
	if (name === "pwd" && !args.length && isReadOnly(command)) return plan(["/bin/pwd"]);
	if (staticTools.includes(name) && args.length === 1) return plan([join(bin, name), sourcePath(args[0])]);
	if (name === "testssl" && args.length === 1) {
		const checked = await hostsForId(args[0], targets, resolve);
		return plan(["/usr/bin/env", "LLH_TLS_APPROVAL=" + JSON.stringify(checked), join(bin, name), args[0]],
			[...new Set(checked.flatMap(c => c.ids))], checked.some(c => c.prod));
	}
	if (name === "curl" && args.length === 2 && ["-I", "--head"].includes(args[0])) {
		const url = new URL(args[1]);
		if (!["https:", "http:"].includes(url.protocol) || url.username || url.password || url.hash || /[\x00-\x20\\]/.test(args[1])) return bad("Use an HTTP(S) HEAD URL");
		const checked = await checkTarget(url.hostname.replace(/^\[|\]$/g, ""), targets, resolve);
		const argv = ["/usr/bin/curl", "--disable", "--noproxy", "*", "--globoff", "--head", "--max-time", "15"];
		if (!isIP(checked.host)) {
			const ip = checked.ips[0];
			argv.push("--resolve", url.hostname + ":" + (url.port || (url.protocol === "https:" ? "443" : "80")) + ":" + (isIP(ip) === 6 ? "[" + ip + "]" : ip));
		}
		return plan([...argv, "--", url.href], checked.ids, checked.prod);
	}
	if (name === "nslookup" && args.length === 2) {
		const query = await checkTarget(hostname(args[0]), targets, resolve);
		const server = await checkTarget(hostname(args[1]), targets, resolve);
		return plan(["/usr/bin/nslookup", "-type=A", query.host + ".", server.ips[0]], [...new Set([...query.ids, ...server.ids])], query.prod || server.prod);
	}
	if (name === "dig" && args[0]?.startsWith("@") && args.length >= 2 && args.length <= 3 && ["A", "AAAA"].includes(args[2] ?? "A")) {
		const server = await checkTarget(args[0].slice(1), targets, resolve);
		const query = await checkTarget(hostname(args[1]), targets, resolve);
		return plan(["/usr/bin/dig", "-r", "@" + server.ips[0], "-q", query.host + ".", "-t", args[2] ?? "A", "+time=3", "+tries=1"],
			[...new Set([...server.ids, ...query.ids])], server.prod || query.prod);
	}
	return bad("Use the source tools or a scoped HEAD, DNS or TLS check");
}

export function quoteArgv(argv: string[]): string {
	return argv.map(s => "'" + s.replaceAll("'", "'\\''") + "'").join(" ");
}

export async function approve(plan: Plan, confirm?: () => Promise<boolean>) {
	if (plan.prod && confirm && !await confirm()) bad("Production check declined");
}

export function logDecision(file: string, project: string, target: string[], command: string, decision: string, reason: string) {
	const fd = openSync(file, constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT | constants.O_NOFOLLOW, 0o600);
	try { appendFileSync(fd, JSON.stringify({ time: new Date().toISOString(), project, target, command, decision, reason }) + "\n"); }
	finally { closeSync(fd); }
}

export function findingIssues(reply: string, targets: Target[]) {
	const issues: string[] = [];
	const lines = reply.split(/\r?\n/);
	for (let i = 0; i < lines.length; i++) {
		if (!/^\s*```finding\s*$/.test(lines[i])) continue;
		const first = i + 1;
		while (++i < lines.length && !/^\s*```\s*$/.test(lines[i])) { /* collect the full block */ }
		if (i === lines.length) { issues.push("Unclosed finding at line " + first); break; }
		try {
			const f = JSON.parse(lines.slice(first, i).join("\n"));
			for (const key of ["id", "title", "target", "evidence", "impact", "fix"]) {
				if (typeof f?.[key] !== "string" || !f[key].trim()) issues.push("Finding at line " + first + " needs " + key);
			}
			if (typeof f?.evidence === "string" && f.evidence.trim() &&
				!/(?:^|\s)\S+:\d+\b/.test(f.evidence) && f.evidence.split(/\r?\n| → | => | output: /i).filter((part: string) => part.trim()).length < 2) {
				issues.push("Evidence at line " + first + " needs a file:line or a command and output excerpt on separate lines");
			}
			if (!["critical", "high", "medium", "low", "info"].includes(f?.severity)) issues.push("Invalid severity at line " + first);
			if (f?.target !== "source" && !targets.some(t => t.id === f?.target)) issues.push("Unknown finding target at line " + first);
		} catch { issues.push("Invalid finding JSON at line " + first); }
	}
	return issues;
}

export function scopeEnabled(personaDir?: string) {
	if (!personaDir) return false;
	return JSON.parse(readFileSync(join(personaDir, "persona.json"), "utf8")).scope === true;
}
