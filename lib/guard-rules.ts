// Shell inspection is lexical. Never expand a glob, execute a substitution, or source a script.
import { basename, dirname, isAbsolute, relative, resolve, win32 } from "node:path";
import { fileURLToPath } from "node:url";
import type { ClassifierResult } from "./classifier.ts";

export const APPROVALS_FILE = "llh-approvals.json";
const protectedPaths = [".env", ".env.", "/.ssh/", "auth.json", "/.git/", "id_rsa", "id_ed25519", ".pem",
	APPROVALS_FILE, "llh-scope.json", ".pi/agent/auth.json", "Library/Keychains"];
const secretPaths = [".env", "/.ssh/", "auth.json", "id_rsa", "id_ed25519", ".pem", ".p12", "Library/Keychains"];
const dangerousCommands = [
	"\\brm\\s+(-[a-zA-Z]*r[a-zA-Z]*f|-[a-zA-Z]*f[a-zA-Z]*r|--recursive)",
	"\\bsudo\\b", "\\b(chmod|chown)\\b.*777", "git\\s+push\\b.*(--force|-f)\\b",
	"git\\s+reset\\s+--hard", "git\\s+checkout\\s+--\\s+\\.", "git\\s+clean\\s+-[a-zA-Z]*f",
	"\\bmkfs\\b", ">\\s*/dev/sd",
	"(\\bpython3?\\b|\\buv\\s+run\\b|\\./)[^\\n]*\\b(schedule_post|post_comment)\\.py\\b(?![^\\n]*--dry-run)",
];

export interface GuardConfig {
	/** Classifier gate: "risky" (default) sends only commands with a risk signal; "all" sends every non-read-only command. */
	classifier?: { scope?: "risky" | "all" };
	protectedPaths?: string[];
	secretPaths?: string[];
	dangerousCommands?: string[];
	hardFloor?: string[];
	allow?: string[];
	deny?: string[];
}

export interface ShellToken {
	kind: "word" | "operator";
	value: string;
	raw: string;
	nested?: Shell[];
}

interface Shell {
	tokens: ShellToken[];
	normalized: string;
	uncertain: boolean;
}

const operator = /^(?:;;&|&>>|<<<|<<-|&&|\|\||\|&|>>|<<|<>|>&|<&|>\||&>|;;|;&|[\n;|&<>()])/;
const redirects = /^[<>]|^&>/;

// Keep quoting, word boundaries and list separators in approval keys. Whitespace inside
// a quoted filename (and the body of a here-document) can change what gets executed.
export function tokenizeShell(command: string): Shell {
	let at = 0;
	function scan(end = "", depth = 0): Shell {
		const shell: Shell = { tokens: [], normalized: "", uncertain: false };
		let spaced = false;
		let groups = 0;
		const start = at;
		const push = (kind: ShellToken["kind"], value: string, raw: string, normalized = raw) => {
			shell.tokens.push({ kind, value, raw });
			if (spaced && shell.normalized && !shell.normalized.endsWith("\n") && raw !== "\n") shell.normalized += " ";
			shell.normalized += normalized;
			spaced = false;
		};
		while (at < command.length) {
			const c = command[at];
			if (c === "\\" && command[at + 1] === "\n") { at += 2; continue; }
			if (c === end && (end === "`" || !groups)) break;
			if (c === " " || c === "\t") { spaced = true; at++; continue; }
			if (c === "#") {
				const newline = command.indexOf("\n", at);
				at = newline < 0 ? command.length : newline;
				continue;
			}
			const op = operator.exec(command.slice(at, at + 3))?.[0];
			if (op) {
				if (op === "(") groups++;
				if (op === ")" && groups) groups--;
				push("operator", op, op);
				at += op.length;
				continue;
			}
			const begin = at;
			const nested: Shell[] = [];
			let unchanged = begin;
			let normalized = "";
			let value = "";
			let quote = "";
			while (at < command.length) {
				const ch = command[at];
				if (!quote && (ch === end || /[ \t\n;&|<>()]/.test(ch))) break;
				if (ch === "\\" && quote !== "'") {
					const next = command[++at];
					if (next === undefined) { shell.uncertain = true; break; }
					if (next !== "\n") value += quote && !/["$`\\]/.test(next) ? "\\" + next : next;
					at++;
				} else if (ch === quote || (!quote && (ch === "'" || ch === '"'))) {
					quote = quote ? "" : ch;
					at++;
				} else if (quote !== "'" && (command.startsWith("$(", at) || ch === "`")) {
					const close = ch === "`" ? "`" : ")";
					const subStart = at;
					at += ch === "`" ? 1 : 2;
					if (depth >= 32) { shell.uncertain = true; at = command.length; break; }
					const body = at;
					const sub = scan(close, depth + 1);
					normalized += command.slice(unchanged, body) + sub.normalized;
					unchanged = at;
					nested.push(sub);
					if (command[at] === close) at++;
					else shell.uncertain = true;
					value += command.slice(subStart, at);
				} else {
					value += ch;
					at++;
				}
			}
			if (quote) shell.uncertain = true;
			push("word", value, command.slice(begin, at), normalized + command.slice(unchanged, at));
			if (nested.length) shell.tokens[shell.tokens.length - 1].nested = nested;
		}
		if (groups) shell.uncertain = true;
		if (shell.tokens.some(t => t.kind === "operator" && t.value.startsWith("<<"))) {
			shell.uncertain = true;
			shell.normalized = command.slice(start, at);
		} else shell.normalized = shell.normalized.replace(/^\n+|\n+$/g, "");
		return shell;
	}
	return scan();
}

export function normalizeCommand(command: string): string {
	return tokenizeShell(command).normalized;
}

export function shellCommand(tool: string, input: Record<string, unknown>): string | undefined {
	if (tool !== "delegate" && typeof input.command === "string") return input.command;
	return undefined;
}

export interface GuardPaths {
	cwd: string;
	project: string;
	home: string;
	// The extension can check existing symlinks as well as the literal path.
	canonical?: (path: string) => string;
	isDirectory?: (path: string) => boolean;
}

const windowsPath = /^(?:[a-zA-Z]:[\\/]|\\\\)/;

function isWindowsPath(path: string, platform = process.platform): boolean {
	return platform === "win32" || windowsPath.test(path);
}

function stripExtendedPrefix(path: string): string {
	return path.replace(/^\\\\\?\\UNC\\/i, "\\\\").replace(/^\\\\\?\\(?=[a-zA-Z]:[\\/])/, "");
}

// Normalize a resolved/absolute Windows path via win32.resolve/parse:
// resolves dot segments, converts slashes to '/', lowercases, and trims non-root trailing slashes.
function normalizeWindowsPath(path: string): string {
	const cleaned = stripExtendedPrefix(path);
	const resolved = windowsPath.test(cleaned) || /^\/\/[^/]+\/[^/]+/.test(cleaned) || process.platform === "win32"
		? win32.resolve(cleaned) : cleaned;
	const parsed = win32.parse(resolved);
	const root = parsed.root.replace(/\\/g, "/").toLowerCase();
	const slash = resolved.replace(/\\/g, "/").toLowerCase();
	if (root && (slash === root || slash + "/" === root)) return root;
	return slash.length > 1 ? slash.replace(/\/+$/, "") : slash;
}

function pathKey(path: string, windows = isWindowsPath(path)): string {
	if (windows) return normalizeWindowsPath(path);
	return path.replace(/\/+$/, "") || "/";
}

function isRootPath(key: string, windows: boolean): boolean {
	if (key === "/") return true;
	if (!windows) return false;
	const parsed = win32.parse(key);
	return Boolean(parsed.root) && parsed.dir === parsed.root && parsed.base === "";
}

export function resolvePath(path: string, paths: GuardPaths): string {
	const win = process.platform === "win32" || windowsPath.test(path) || windowsPath.test(paths.cwd) || windowsPath.test(paths.home);
	const expanded = path.replace(win ? /^(?:~|\$HOME|\$\{HOME\})(?=[\\/]|$)/ : /^(?:~|\$HOME|\$\{HOME\})(?=\/|$)/, () => paths.home);
	// A drive or UNC path (or Windows cwd) resolves with Win32 semantics even on POSIX hosts.
	if (process.platform !== "win32" && (windowsPath.test(expanded) || windowsPath.test(paths.cwd))) {
		return win32.resolve(paths.cwd, stripExtendedPrefix(expanded));
	}
	return resolve(paths.cwd, expanded);
}

function pathMatch(path: string, entries: string[], paths: GuardPaths): boolean {
	const full = resolvePath(path, paths);
	const physical = paths.canonical?.(full);
	return [full, ...(physical && physical !== full ? [physical] : [])].some(raw => {
		const windows = isWindowsPath(raw);
		const file = pathKey(raw, windows);
		const parts = file.split("/");
		return entries.some(rawEntry => {
			if (!rawEntry) return false;
			// Normalize slashes before testing $HOME/${HOME}/~ so case-sensitive prefixes survive lowercasing.
			const slashed = windows ? rawEntry.replace(/\\/g, "/") : rawEntry;
			const entry = windows ? slashed.toLowerCase() : rawEntry;
			if (entry === ".env" || entry === ".env.") {
				return parts.some(p => (p === ".env" || p.startsWith(".env.")) && !/^\.env\.(example|sample|template)$/.test(p));
			}
			if (entry === ".pem" || entry === ".p12") return parts.some(p => p.endsWith(entry));
			if ((isAbsolute(slashed) || windowsPath.test(rawEntry)) && entry !== "/.ssh/" && entry !== "/.git/"
				|| /^(?:~|\$HOME|\$\{HOME\})(?:\/|$)|^\.\.?\//.test(slashed)) {
				const resolved = resolvePath(rawEntry, paths);
				const target = pathKey(resolved, windows || isWindowsPath(resolved));
				return file === target || file.startsWith(target.endsWith("/") ? target : target + "/");
			}
			const fragment = entry.replace(/^\/+|\/+$/g, "");
			return fragment !== "" && (file + "/").includes("/" + fragment + "/");
		});
	});
}

const plainReaders = new Set("ls cat head tail wc grep rg fd find stat file pwd echo printf which type env jq sed awk sort uniq cut tr diff git npm node tsc du df".split(" "));
const shells = new Set(["sh", "bash", "zsh", "dash", "ksh"]);
const secretReaders = new Set(["cat", "less", "head", "tail", "grep", "rg", "base64", "xxd", "open"]);

function readOnlyCommand(name: string, args: string[]): boolean {
	if (!plainReaders.has(name)) return false;
	const options = args.join(" ");
	switch (name) {
		case "find": return !args.some(a => /^-(?:delete|exec(dir)?|ok(dir)?|fprint.*|fls)$/.test(a));
		case "env":
			return args.every(a => ["-0", "--null", "-i", "--ignore-environment"].includes(a) || /^[A-Za-z_]\w*=/.test(a));
		case "sed": return args.includes("-n") && !args.some(a => /^-[a-zA-Z]*[if]|^--(in-place|file)/.test(a))
			&& !/(?:^|[;\n\s\d}])[ew](?:\s|$)|s(.).*\1.*\1[\w\d]*[ew]/.test(options);
		case "awk": return !/(?:[<>|]|@(?:load|include)\b|\bsystem\s*\(|\bgetline\b|(?:^|\s)-[fEi])/.test(options);
		case "rg": return !args.some(a => /^--(pre|hostname-bin)(=|$)/.test(a));
		case "fd": return !args.some(a => /^-[^-]*[xX]|^--exec/.test(a));
		case "sort": return !args.some(a => /^-[^-]*[oT]|^--(output|compress-program|temporary-directory)/.test(a));
		case "uniq": return args.filter(a => !a.startsWith("-")).length <= 1;
		case "file": return !args.includes("-C") && !args.includes("--compile");
		case "jq": return !args.some(a => a === "--run-tests" || a === "-f" || a === "--from-file");
		case "diff": return !args.some(a => /^--(to-file|output)(=|$)/.test(a));
		case "git":
			if (args[0] === "branch") {
				return args.length === 1 || args.slice(1).every(a => ["--list", "-l", "-a", "-r", "-v", "-vv", "--show-current"].includes(a))
					|| (args[1] === "--list" && args.slice(2).every(a => !a.startsWith("-")));
			}
			return ["status", "diff", "log", "show", "blame", "ls-files", "rev-parse"].includes(args[0])
				&& !args.some(a => /^--(output|ext-diff|textconv|exec|open-files-in-pager)(=|$)/.test(a));
		case "npm": return args[0] === "ls" && args.slice(1).every(a => !a.startsWith("-") || ["--json", "--all", "--long"].includes(a));
		case "node": return args.length === 1 && ["--version", "-v"].includes(args[0]);
		case "tsc": return args.length === 1 && args[0] === "--noEmit";
		default: return true;
	}
}

interface Inspection {
	readOnly: boolean;
	floor?: string;
	immutable?: string;
	secret?: string;
	commands: string[];
}

const assignment = /^[A-Za-z_]\w*=/;
const wrappers = new Set(["command", "exec", "env", "sudo", "builtin"]);
const prefixes = new Set(["if", "then", "elif", "else", "while", "until", "do", "{", "!"]);

function executable(words: string[]) {
	let i = 0;
	while (i < words.length && (assignment.test(words[i]) || prefixes.has(words[i]))) i++;
	while (wrappers.has(basename(words[i] ?? "")) && i + 1 < words.length) {
		const wrapper = basename(words[i]);
		if (wrapper === "env" && readOnlyCommand("env", words.slice(i + 1))) break;
		i++;
		while (i < words.length && (words[i].startsWith("-") || assignment.test(words[i]))) {
			const option = words[i++];
			if (wrapper === "sudo" && ["-u", "-g", "-h", "-D", "-R"].includes(option)) i++;
			else if (wrapper === "env" && ["-u", "-C", "--unset", "--chdir"].includes(option)) i++;
		}
	}
	const program = words[i] ?? "";
	return { name: basename(program), args: words.slice(i + 1), plain: i === 0 && (!program.includes("/") || /^\/(?:usr\/)?bin\/[^/]+$/.test(program)) };
}

function rootTarget(p: string, paths: GuardPaths): boolean {
	const resolved = resolvePath(p, paths);
	const windows = isWindowsPath(resolved);
	const target = pathKey(resolved);
	const home = pathKey(resolvePath(paths.home, paths));
	return isRootPath(target, windows) || target === home;
}

function recursiveRemoval(p: string, paths: GuardPaths): boolean {
	const resolved = resolvePath(p, paths);
	const physical = paths.canonical?.(resolved) ?? resolved;
	const windows = isWindowsPath(physical) || isWindowsPath(resolved) || isWindowsPath(paths.project);
	const full = pathKey(physical);
	const projectRaw = paths.canonical?.(paths.project) ?? resolvePath(paths.project, paths);
	const project = pathKey(projectRaw);
	const home = pathKey(resolvePath(paths.home, paths));
	if (rootTarget(p, paths) || isRootPath(full, windows) || full === home) return true;
	const parsed = windows ? win32.parse(full) : null;
	const base = parsed ? parsed.base : basename(full);
	const parent = parsed ? pathKey(parsed.dir, true) : pathKey(dirname(full), false);
	if (base === "*" && (isRootPath(parent, windows) || parent === home || parent === project)) return true;
	const rel = windows ? win32.relative(project, full).replace(/\\/g, "/") : relative(project, full);
	const parts = windows ? p.split(/[\\/]/) : p.split("/");
	return parts.includes("..") && (rel === ".." || rel.startsWith("../") || (windows && win32.isAbsolute(rel)));
}

function commandFloor(name: string, args: string[], operands: string[], paths: GuardPaths): string | undefined {
	const recursive = args.some(a => /^-[^-]*[rR]|^--recursive$/.test(a));
	if (name === "rm" && recursive && operands.some(p => recursiveRemoval(p, paths))) return "Recursive removal at a root or above the project";
	if (/^mkfs(?:\.|$)/.test(name) || (name === "dd" && args.some(a => a.startsWith("of=/dev/")))) return "Write to a device";
	if (recursive && (name === "chown" || name === "chmod" && /^0?777$/.test(operands[0])) && operands.slice(1).some(p => rootTarget(p, paths))) {
		return "Recursive permissions at root or home";
	}
	if (name === "security" && (args.includes("dump-keychain") || args.includes("find-generic-password") && args.some(a => /^-[^-]*w/.test(a)))) {
		return "Access to Keychain secrets";
	}
	if (name === "git" && args.includes("push") && args.some(a => /^-[^-]*f|^--force(?:$|=)|^\+/.test(a))
		&& args.some(a => /(?:^|:|\/|^\+)(?:main|master)$/.test(a))) return "Force push to main or master";
}

// grep's first positional argument is a pattern unless -e or -f supplied one.
function grepFiles(args: string[]): string[] {
	const files: string[] = [];
	let hasPattern = args.some(a => /^-(?:e|f)|^--(?:regexp|file)(?:=|$)/.test(a));
	let options = true;
	for (let i = 0; i < args.length; i++) {
		const a = args[i];
		if (options && a === "--") { options = false; continue; }
		if (options && (a === "-f" || a === "--file")) {
			if (args[i + 1]) files.push(args[++i]);
		} else if (options && /^(?:-f.|--file=)/.test(a)) files.push(a.replace(/^(?:-f|--file=)/, ""));
		else if (options && ["-e", "--regexp", "-A", "-B", "-C", "-m", "--context", "--max-count"].includes(a)) i++;
		else if (!options || !a.startsWith("-")) {
			if (hasPattern) files.push(a);
			hasPattern = true;
		}
	}
	return files;
}

function copyPaths(args: string[], operands: string[], paths: GuardPaths) {
	const flag = args.find(a => /^--target-directory=|^-t.+/.test(a));
	const index = args.findIndex(a => a === "-t" || a === "--target-directory");
	const directory = flag?.replace(/^--target-directory=|^-t/, "") ?? (index >= 0 ? args[index + 1] : undefined);
	const target = directory ?? operands.at(-1);
	const sources = directory ? operands.filter(p => p !== directory) : operands.slice(0, -1);
	const writes: string[] = [];
	if (target) {
		writes.push(target);
		if (directory || sources.length > 1 || /(?:^|\/)(?:\.\.?)?$/.test(target) || paths.isDirectory?.(resolvePath(target, paths))) {
			for (const source of sources) writes.push(resolve(resolvePath(target, paths), basename(source)));
		}
	}
	return { sources, writes };
}

function inspect(shell: Shell, paths: GuardPaths, config: GuardConfig, report: Inspection, depth = 0) {
	if (shell.uncertain || !shell.tokens.length) report.readOnly = false;
	if (depth > 32) { report.readOnly = false; return; }
	if (/:\s*\(\s*\)\s*\{\s*:\s*\|\s*:\s*&\s*\}\s*;?\s*:/.test(shell.normalized)) report.floor = "Fork bomb";
	let location = paths;
	const checkRead = (p: string) => {
		if (pathMatch(p, config.secretPaths ?? secretPaths, location)) report.secret = p;
	};
	const checkWrite = (p: string) => {
		if (pathMatch(p, [APPROVALS_FILE], location)) report.immutable = p;
		if (pathMatch(p, config.protectedPaths ?? protectedPaths, location)) report.floor = "Write to protected path " + p;
	};
	const inspectNested = (word: ShellToken) => {
		for (const sub of word.nested ?? []) inspect(sub, location, config, report, depth + 1);
	};
	let words: string[] = [];
	let download = false;
	function finish(next: string) {
		if (!words.length) {
			// A newline after a pipe continues the pipeline.
			if (next !== "\n") download = false;
			return;
		}
		const { name, args, plain } = executable(words);
		const operands = args.filter(a => !a.startsWith("-"));
		report.commands.push(words.join(" "));
		words = [];
		if (!plain || !readOnlyCommand(name, args)) report.readOnly = false;
		report.floor ??= commandFloor(name, args, operands, location);
		if (shells.has(name)) {
			if (download) report.floor = "Download piped to a shell";
			const c = args.findIndex(a => /^-[^-]*c/.test(a));
			if (c >= 0 && args[c + 1]) inspect(tokenizeShell(args[c + 1]), location, config, report, depth + 1);
		}
		if (["tee", "rm", "touch", "truncate"].includes(name) || name === "sed" && args.some(a => /^-[^-]*i|^--in-place/.test(a))) {
			operands.forEach(checkWrite);
		}
		if (name === "cp" || name === "mv") {
			const { sources, writes } = copyPaths(args, operands, location);
			sources.forEach(checkRead);
			if (name === "mv") sources.forEach(checkWrite);
			writes.forEach(checkWrite);
		}
		if (name === "grep" || name === "rg") grepFiles(args).forEach(checkRead);
		else if (secretReaders.has(name)) operands.forEach(checkRead);
		if (name === "cd" && operands.length <= 1) location = { ...location, cwd: resolvePath(operands[0] ?? "~", location) };
		download = (next === "|" || next === "|&") && (download || name === "curl" || name === "wget");
	}
	for (let i = 0; i < shell.tokens.length; i++) {
		const token = shell.tokens[i];
		if (token.kind === "word") {
			inspectNested(token);
			words.push(token.value);
		} else if (redirects.test(token.value)) {
			const target = shell.tokens[i + 1];
			if (token.value !== "<" || target?.kind !== "word") report.readOnly = false;
			if (target?.kind !== "word") continue;
			i++;
			inspectNested(target);
			if (token.value.includes(">")) {
				checkWrite(target.value);
				if (/^\/dev\/(?:sd|disk)/.test(resolvePath(target.value, location))) report.floor = "Redirect to a device";
			} else if (token.value === "<") checkRead(target.value);
		} else {
			if (token.value === "&") report.readOnly = false;
			finish(token.value);
		}
	}
	finish("");
}

// Commands worth a classifier call: they delete, move, send data, change the system, or touch
// paths outside the project. Ordinary builds and tests (npm test, tsc, node x.ts) skip it, so a
// shell call costs nothing extra in the common case. guards.classifier.scope "all" classifies every
// non-read-only command instead.
const RISK_RE = /(^|[\s;&|(`])(rm|rmdir|mv|chmod|chown|chflags|kill|pkill|killall|curl|wget|ssh|scp|sftp|rsync|nc|ncat|socat|ftp|docker|kubectl|launchctl|defaults|osascript|crontab|security|dd|truncate|shred|brew|pip3?|gem|cargo\s+publish|npm\s+(publish|unpublish|(i|install|uninstall|rm)\s+(-g|--global))|yarn\s+publish|git\s+(push|reset|clean|checkout|restore|rebase|filter-branch|filter-repo|branch\s+-[dD]|stash\s+(drop|clear)|tag\s+-d|remote|config))\b|\$HOME|(^|[\s=])~\/|\.\.\//;
const SAFE_ROOTS = ["/tmp/", "/private/tmp/", "/dev/null", "/var/folders/", "/opt/homebrew/", "/usr/bin/", "/usr/local/bin/", "/bin/"];

export function hasRiskSignal(command: string, project?: string): boolean {
	if (RISK_RE.test(command)) return true;
	for (const m of command.matchAll(/(?:^|[\s=:'"])(\/[^\s'";|&)]+)/g)) {
		const path = m[1];
		if (project && (path === project || path.startsWith(project + "/"))) continue;
		if (SAFE_ROOTS.some((root) => path.startsWith(root))) continue;
		return true;
	}
	return false;
}

export function isReadOnly(command: string): boolean {
	const report: Inspection = { readOnly: true, commands: [] };
	inspect(tokenizeShell(command), { cwd: "/", project: "/", home: "/" }, {}, report);
	return report.readOnly && report.commands.length > 0;
}

export interface Call {
	tool: string;
	input: Record<string, unknown>;
}

export interface Decision {
	action: "allow" | "ask" | "deny" | "classify";
	rule: "floor" | "protected" | "secret" | "deny" | "allow" | "remembered" | "dangerous" | "classifier" | "default";
	reason?: string;
	remember?: boolean;
}

export interface DecisionOptions extends GuardPaths {
	tui: boolean;
	config?: GuardConfig;
	remembered?: ReadonlySet<string>;
	classifier?: boolean;
	verdict?: ClassifierResult;
}

function strings(configured: string[] | undefined, defaults: string[]): string[] {
	return Array.isArray(configured) ? configured.filter(value => typeof value === "string") : defaults;
}

function matches(patterns: string[], commands: string[]): boolean {
	return patterns.some(pattern => {
		try {
			const regex = new RegExp(pattern, "i");
			return commands.some(command => regex.test(command));
		} catch { return false; }
	});
}

export function decide({ tool, input }: Call, opts: DecisionOptions): Decision {
	const cfg = opts.config;
	const config = {
		protectedPaths: strings(cfg?.protectedPaths, protectedPaths),
		secretPaths: strings(cfg?.secretPaths, secretPaths),
		dangerousCommands: strings(cfg?.dangerousCommands, dangerousCommands),
		hardFloor: strings(cfg?.hardFloor, []),
		allow: strings(cfg?.allow, []),
		deny: strings(cfg?.deny, []),
	};
	const ask = (rule: Decision["rule"], reason: string, remember = false): Decision =>
		({ action: opts.tui ? "ask" : "deny", rule, reason, remember });
	let path = typeof input.path === "string" ? input.path.replace(/^@/, "").replace(/[\u00a0\u2000-\u200a\u202f\u205f\u3000]/g, " ") : "";
	if (["read", "write", "edit"].includes(tool) && path.startsWith("file://")) {
		try { path = fileURLToPath(path); } catch { return { rule: "protected", action: "deny", reason: "Invalid file URL" }; }
	}
	if (path && (tool === "write" || tool === "edit") && pathMatch(path, [APPROVALS_FILE, ...config.protectedPaths], opts)) {
		return { rule: "protected", action: "deny", reason: "Protected path: " + path };
	}
	if (path && tool === "read" && pathMatch(path, config.secretPaths, opts)) return ask("secret", "Read secret path: " + path);
	const command = shellCommand(tool, input);
	if (command === undefined) return { rule: "default", action: "allow" };
	const shell = tokenizeShell(command);
	const report: Inspection = { readOnly: true, commands: [] };
	inspect(shell, opts, config, report);
	const key = shell.normalized;
	if (report.immutable) return { rule: "floor", action: "deny", reason: "The approvals file is protected" };
	if (report.floor || matches(config.hardFloor, [key])) return ask("floor", report.floor ?? "Hard floor pattern");
	if (matches(config.deny, [key])) return { rule: "deny", action: "deny", reason: "Command matches guards.deny" };
	if (report.secret) return ask("secret", "Read secret path: " + report.secret);
	if (matches(config.allow, [key])) return { rule: "allow", action: "allow" };
	if (opts.remembered?.has(key)) return { rule: "remembered", action: "allow" };
	if (matches(config.dangerousCommands, [key, ...report.commands])) return ask("dangerous", "Dangerous command", true);
	const scope = opts.config?.classifier?.scope ?? "risky";
	if (opts.classifier && !report.readOnly && (scope === "all" || hasRiskSignal(key, opts.project))) {
		if (!opts.verdict) return { rule: "classifier", action: "classify" };
		const { verdict, reason } = opts.verdict;
		if (verdict === "DENY" || verdict === "ESCALATE" && opts.tui) return ask("classifier", verdict + ": " + reason, true);
		if (verdict !== "ERROR") return { rule: "classifier", action: "allow", reason };
	}
	return { rule: "default", action: "allow" };
}
