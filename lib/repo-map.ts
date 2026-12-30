import { execFile } from "node:child_process";
import { lstat, readFile, realpath } from "node:fs/promises";
import { basename, dirname, extname, isAbsolute, posix, resolve, sep } from "node:path";

export const DEFAULT_MAX_CHARS = 4000;
export const CAP_MAX_CHARS = 12000;
export const MAX_QUERY_CHARS = 200;
export const MAX_CANDIDATE_FILES = 400;
export const MAX_FILE_BYTES = 128 * 1024;
export const MAX_TOTAL_BYTES = 8 * 1024 * 1024;
const GIT_TIMEOUT_MS = 5000;
const GIT_MAX_BUFFER = 8 * 1024 * 1024;
const MAX_SYMBOLS_PER_FILE = 6;
const PASS1_SYMBOLS_PER_FILE = 1;
const CENTRALITY_CAP = 32;

export interface RepoMapConfig {
	maxChars?: number;
}

export interface RepoMapOptions {
	query?: string;
	maxChars?: number;
	signal?: AbortSignal;
	maxCandidateFiles?: number;
	maxTotalBytes?: number;
}

export interface RepoSymbol {
	kind: string;
	name: string;
	line: number;
	exported: boolean;
}

export interface RepoMapResult {
	text: string;
	filesShown: number;
	filesScanned: number;
	totalCandidates: number;
	truncated: boolean;
	matched: boolean;
}

type Lang = "ts" | "py" | "go" | "rs";

const EXT_TO_LANG: Record<string, Lang> = {
	".ts": "ts",
	".tsx": "ts",
	".mts": "ts",
	".cts": "ts",
	".js": "ts",
	".jsx": "ts",
	".mjs": "ts",
	".cjs": "ts",
	".py": "py",
	".pyi": "py",
	".go": "go",
	".rs": "rs",
};

const KNOWN_CODE_EXT_RE = /\.(?:d\.[cm]?ts|[cm]?[jt]sx?|pyi?|go|rs)$/i;

const IGNORED_DIRS = new Set([
	"node_modules",
	"vendor",
	"third_party",
	"third-party",
	"dist",
	"build",
	"out",
	"target",
	".git",
	".next",
	".nuxt",
	".svelte-kit",
	".turbo",
	".cache",
	".venv",
	"venv",
	"__pycache__",
	".pytest_cache",
	".mypy_cache",
	".ruff_cache",
	"coverage",
	".coverage",
	"generated",
	"gen",
	"__generated__",
	"bower_components",
	"pods",
	"deriveddata",
	".gradle",
	".tox",
	".eggs",
	"bazel-bin",
	"bazel-out",
	"bazel-testlogs",
	"storybook-static",
]);

const SECRET_DIR_RE = /^(\.ssh|\.aws|\.gnupg|secrets?|credentials?|private[-_]?keys?)$/i;
const SECRET_FILE_RE =
	/^\.env(?:rc)?($|\.)|\.env(?:rc)?$|\.(pem|key|p12|pfx|jks|keystore|kdbx|crt|cer|der|gpg|asc|age|secrets?)$|^(id_(rsa|ed25519|ecdsa|dsa)(\..+)?|\.(npmrc|pypirc|netrc|htpasswd|pgpass|dockercfg|git-credentials)|auth\.json|master\.key|cookies\.txt)$/i;
const SECRET_SINGLE_TOKENS = new Set([
	"secret",
	"secrets",
	"credential",
	"credentials",
	"apikey",
	"apikeys",
	"passwd",
	"htpasswd",
	"envrc",
	"keystore",
	"keychain",
]);
const SECRET_KEY_PREFIXES = new Set(["private", "api", "access", "signing", "master", "ssh", "secret"]);
const GENERATED_FILE_RE = /(\.min\.(js|mjs|cjs|css)|\.bundle\.js|\.generated\.[^.]+|\.gen\.[^.]+|\.pb\.go|_pb2\.py)$/i;
const VALID_IDENT_RE = /^[A-Za-z_$][\w$]*$/;
const CONTROL_CHAR_RE = /[\x00-\x1f\x7f]/;

export function clampMaxChars(value: unknown): number {
	if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
		return DEFAULT_MAX_CHARS;
	}
	return Math.min(CAP_MAX_CHARS, Math.floor(value));
}

function fitBudget(text: string, maxChars: number): string {
	return text.length > maxChars ? text.slice(0, maxChars) : text;
}

export function splitTokens(text: string): string[] {
	const expanded = text
		.replace(/([a-z0-9])([A-Z])/g, "$1 $2")
		.replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2");
	return expanded
		.toLowerCase()
		.split(/[^a-z0-9]+/)
		.filter((t) => t.length > 0);
}

export function isSafeRelativePath(relPath: string): boolean {
	if (!relPath || CONTROL_CHAR_RE.test(relPath)) {
		return false;
	}
	if (relPath.startsWith("/") || relPath.startsWith("\\") || /^[A-Za-z]:/.test(relPath)) {
		return false;
	}
	if (isAbsolute(relPath)) return false;
	const parts = relPath.split(/[\\/]/);
	for (const part of parts) {
		if (!part || part === "." || part === "..") return false;
	}
	return true;
}

export function isSecretPath(relPath: string): boolean {
	const parts = relPath.split("/");
	const file = parts[parts.length - 1] ?? "";
	if (SECRET_FILE_RE.test(file)) return true;
	for (let i = 0; i < parts.length - 1; i++) {
		if (SECRET_DIR_RE.test(parts[i])) return true;
	}
	const stem = file.replace(KNOWN_CODE_EXT_RE, "");
	const tokens = splitTokens(stem);
	if (tokens.length === 1 && (tokens[0] === "key" || tokens[0] === "keys")) return true;
	for (let i = 0; i < tokens.length; i++) {
		const tok = tokens[i];
		if (SECRET_SINGLE_TOKENS.has(tok)) return true;
		const next = tokens[i + 1];
		if (next && (next === "key" || next === "keys") && SECRET_KEY_PREFIXES.has(tok)) return true;
		if (tok === "service" && next === "account") return true;
	}
	return false;
}

export function isIgnoredPath(relPath: string): boolean {
	const parts = relPath.split("/");
	const file = parts[parts.length - 1] ?? "";
	if (GENERATED_FILE_RE.test(file)) return true;
	for (let i = 0; i < parts.length - 1; i++) {
		if (IGNORED_DIRS.has(parts[i].toLowerCase())) return true;
	}
	return false;
}

function getLang(relPath: string): Lang | undefined {
	return EXT_TO_LANG[extname(relPath).toLowerCase()];
}

function isBinaryBuffer(buf: Buffer): boolean {
	const sampleLen = Math.min(buf.length, 8192);
	let suspicious = 0;
	for (let i = 0; i < sampleLen; i++) {
		const b = buf[i];
		if (b === 0) return true;
		if (b < 7 || (b > 14 && b < 32)) suspicious++;
	}
	return sampleLen > 0 && suspicious / sampleLen > 0.1;
}

function execGitLsFiles(cwd: string, signal?: AbortSignal): Promise<string[]> {
	return new Promise((resolvePromise, rejectPromise) => {
		if (signal?.aborted) {
			rejectPromise(signal.reason instanceof Error ? signal.reason : new Error("Aborted"));
			return;
		}
		execFile(
			"git",
			["ls-files", "-z", "--cached", "--others", "--exclude-standard"],
			{
				cwd,
				encoding: "buffer",
				timeout: GIT_TIMEOUT_MS,
				maxBuffer: GIT_MAX_BUFFER,
				signal,
			},
			(err, stdout, stderr) => {
				if (err) {
					if (signal?.aborted || (err as NodeJS.ErrnoException).name === "AbortError") {
						const abortErr = new Error("Aborted");
						abortErr.name = "AbortError";
						rejectPromise(abortErr);
						return;
					}
					const msg = Buffer.isBuffer(stderr) ? stderr.toString("utf-8").trim() : String(stderr ?? "");
					if (/not a git repository/i.test(msg)) {
						rejectPromise(new Error("Not a git repository (repo_map only scans git repositories)."));
						return;
					}
					rejectPromise(new Error(msg || err.message));
					return;
				}
				const out = Buffer.isBuffer(stdout) ? stdout.toString("utf-8") : String(stdout);
				const items = out.split("\0").filter((p) => p.length > 0);
				resolvePromise(items);
			},
		);
	});
}

async function isInsideRealCwdWithoutSymlinks(
	realCwd: string,
	relPath: string,
	dirOkCache: Map<string, boolean>,
): Promise<boolean> {
	const parts = relPath.split("/");
	let cur = realCwd;
	let key = "";
	for (let i = 0; i < parts.length - 1; i++) {
		const part = parts[i];
		key = key ? `${key}/${part}` : part;
		cur = resolve(cur, part);
		const cached = dirOkCache.get(key);
		if (cached === false) return false;
		if (cached === true) continue;
		try {
			const st = await lstat(cur);
			if (st.isSymbolicLink() || !st.isDirectory()) {
				dirOkCache.set(key, false);
				return false;
			}
			const realDir = await realpath(cur);
			if (realDir !== realCwd && !realDir.startsWith(realCwd + sep)) {
				dirOkCache.set(key, false);
				return false;
			}
			dirOkCache.set(key, true);
		} catch {
			dirOkCache.set(key, false);
			return false;
		}
	}
	return true;
}

interface CScanState {
	inBlockComment: boolean;
	inTemplate: boolean;
}

function scanCLikeLine(raw: string, state: CScanState, trackTemplates: boolean): string {
	const startedAtCol0 = !/^\s/.test(raw);
	let out = "";
	let quote: string | undefined;
	let i = 0;

	while (i < raw.length) {
		const ch = raw[i];
		const next = raw[i + 1];

		if (state.inBlockComment) {
			if (ch === "*" && next === "/") {
				state.inBlockComment = false;
				i += 2;
				if (out.length > 0 && !out.endsWith(" ")) out += " ";
				continue;
			}
			i++;
			continue;
		}

		if (state.inTemplate) {
			if (ch === "\\") {
				i += 2;
				continue;
			}
			if (ch === "`") {
				state.inTemplate = false;
				i++;
				continue;
			}
			i++;
			continue;
		}

		if (quote) {
			out += ch;
			if (ch === "\\") {
				if (next !== undefined) out += next;
				i += 2;
				continue;
			}
			if (ch === quote) quote = undefined;
			i++;
			continue;
		}

		if (ch === "/" && next === "/") break;
		if (ch === "/" && next === "*") {
			state.inBlockComment = true;
			i += 2;
			if (out.length > 0 && !out.endsWith(" ")) out += " ";
			continue;
		}
		if (ch === "'" || ch === "\"") {
			quote = ch;
			out += ch;
			i++;
			continue;
		}
		if (trackTemplates && ch === "`") {
			state.inTemplate = true;
			out += ch;
			i++;
			continue;
		}
		out += ch;
		i++;
	}

	return startedAtCol0 ? out.replace(/^[ \t]+/, "") : out;
}

function scanPyTripleState(raw: string, openQuote: string | undefined): { startedInTriple: boolean; openQuote: string | undefined } {
	const startedInTriple = openQuote !== undefined;
	let q = openQuote;
	let singleQuote: string | undefined;
	let i = 0;

	while (i < raw.length) {
		const ch = raw[i];
		if (q) {
			if (ch === "\\") {
				i += 2;
				continue;
			}
			if (raw.startsWith(q, i)) {
				q = undefined;
				i += 3;
				continue;
			}
			i++;
			continue;
		}
		if (singleQuote) {
			if (ch === "\\") {
				i += 2;
				continue;
			}
			if (ch === singleQuote) singleQuote = undefined;
			i++;
			continue;
		}
		if (ch === "#") break;
		if (raw.startsWith("\"\"\"", i)) {
			q = "\"\"\"";
			i += 3;
			continue;
		}
		if (raw.startsWith("'''", i)) {
			q = "'''";
			i += 3;
			continue;
		}
		if (ch === "\"" || ch === "'") {
			singleQuote = ch;
			i++;
			continue;
		}
		i++;
	}

	return { startedInTriple, openQuote: q };
}

export function extractSymbolsAndImports(source: string, lang: Lang): { symbols: RepoSymbol[]; imports: string[] } {
	const symbols: RepoSymbol[] = [];
	const imports: string[] = [];
	const seen = new Set<string>();
	const lines = source.split(/\r?\n/);

	const cState: CScanState = { inBlockComment: false, inTemplate: false };
	let pyTripleQuote: string | undefined;
	let inGoImportBlock = false;

	const addSymbol = (kind: string, name: string, line: number, exported: boolean) => {
		if (!VALID_IDENT_RE.test(name)) return;
		const key = `${line}:${name}`;
		if (seen.has(key)) return;
		seen.add(key);
		symbols.push({ kind, name, line, exported });
	};

	for (let i = 0; i < lines.length; i++) {
		const raw = lines[i];
		const lineNo = i + 1;

		if (lang === "py") {
			const pyScan = scanPyTripleState(raw, pyTripleQuote);
			pyTripleQuote = pyScan.openQuote;
			if (pyScan.startedInTriple) continue;

			const trimmed = raw.trim();
			if (trimmed.length === 0 || trimmed.startsWith("#")) continue;
			if (trimmed.startsWith("\"\"\"") || trimmed.startsWith("'''")) continue;

			if (!/^\s/.test(raw)) {
				let m = /^from\s+([.\w]+)\s+import\b/.exec(raw);
				if (m) {
					imports.push(m[1]);
					continue;
				}
				m = /^import\s+([\w.,\s]+)/.exec(raw);
				if (m) {
					for (const part of m[1].split(",")) {
						const mod = part.trim().split(/\s+/)[0];
						if (mod) imports.push(mod);
					}
					continue;
				}

				if ((m = /^(?:async\s+)?def\s+([A-Za-z_]\w*)\s*\(/.exec(raw))) {
					addSymbol("def", m[1], lineNo, !m[1].startsWith("_"));
				} else if ((m = /^class\s+([A-Za-z_]\w*)\b/.exec(raw))) {
					addSymbol("class", m[1], lineNo, !m[1].startsWith("_"));
				} else if ((m = /^type\s+([A-Za-z_]\w*)\s*=/.exec(raw))) {
					addSymbol("type", m[1], lineNo, !m[1].startsWith("_"));
				} else if ((m = /^([A-Z][A-Z0-9_]{1,})\s*(?::[^=]+)?=/.exec(raw))) {
					addSymbol("const", m[1], lineNo, !m[1].startsWith("_"));
				} else if ((m = /^([A-Za-z_]\w*)\s*:\s*TypeAlias\s*=/.exec(raw))) {
					addSymbol("type", m[1], lineNo, !m[1].startsWith("_"));
				}
			}
			continue;
		}

		const line = scanCLikeLine(raw, cState, lang === "ts");
		const trimmed = line.trim();
		if (trimmed.length === 0) continue;

		if (lang === "ts") {
			const fromMatch = /^(?:import|export)\b.*?\bfrom\s+["']([^"']+)["']/.exec(line);
			if (fromMatch) imports.push(fromMatch[1]);
			const sideEffectImport = /^import\s+["']([^"']+)["']/.exec(line);
			if (sideEffectImport) imports.push(sideEffectImport[1]);
			const reqMatch = /\brequire\(\s*["']([^"']+)["']\s*\)/.exec(line);
			if (reqMatch) imports.push(reqMatch[1]);

			if (/^\s/.test(line)) continue;
			const exported = /^export\b/.test(line);
			let m: RegExpExecArray | null;
			if ((m = /^(?:export\s+(?:default\s+)?)?(?:declare\s+)?(?:async\s+)?function\s*\*?\s+([A-Za-z_$][\w$]*)/.exec(line))) {
				addSymbol("fn", m[1], lineNo, exported);
			} else if ((m = /^(?:export\s+(?:default\s+)?)?(?:declare\s+)?(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)/.exec(line))) {
				addSymbol("class", m[1], lineNo, exported);
			} else if ((m = /^(?:export\s+)?(?:declare\s+)?interface\s+([A-Za-z_$][\w$]*)/.exec(line))) {
				addSymbol("interface", m[1], lineNo, exported);
			} else if ((m = /^(?:export\s+)?(?:declare\s+)?type\s+([A-Za-z_$][\w$]*)\s*(?:<|=)/.exec(line))) {
				addSymbol("type", m[1], lineNo, exported);
			} else if ((m = /^(?:export\s+)?(?:declare\s+)?(?:const\s+)?enum\s+([A-Za-z_$][\w$]*)/.exec(line))) {
				addSymbol("enum", m[1], lineNo, exported);
			} else if ((m = /^(?:export\s+)?(?:declare\s+)?namespace\s+([A-Za-z_$][\w$]*)/.exec(line))) {
				addSymbol("namespace", m[1], lineNo, exported);
			} else if ((m = /^(?:export\s+)?(?:declare\s+)?(const|let|var)\s+([A-Za-z_$][\w$]*)\b/.exec(line))) {
				const kind = /=\s*(?:async\s+)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>/.test(line) ? "fn" : m[1];
				addSymbol(kind, m[2], lineNo, exported);
			}
			continue;
		}

		if (lang === "go") {
			if (inGoImportBlock) {
				if (trimmed.startsWith(")")) {
					inGoImportBlock = false;
					continue;
				}
				const im = /"([^"]+)"/.exec(trimmed);
				if (im) imports.push(im[1]);
				continue;
			}
			if (/^import\s*\(/.test(line)) {
				inGoImportBlock = true;
				continue;
			}
			const singleImport = /^import\s+(?:[A-Za-z_.]\w*\s+)?"([^"]+)"/.exec(line);
			if (singleImport) {
				imports.push(singleImport[1]);
				continue;
			}
			if (/^\s/.test(line)) continue;
			let m: RegExpExecArray | null;
			if ((m = /^func\s+(?:\([^)]+\)\s+)?([A-Za-z_]\w*)\s*(?:\[|\()/.exec(line))) {
				addSymbol("func", m[1], lineNo, /^[A-Z]/.test(m[1]));
			} else if ((m = /^type\s+([A-Za-z_]\w*)\s+(struct|interface)\b/.exec(line))) {
				addSymbol(m[2], m[1], lineNo, /^[A-Z]/.test(m[1]));
			} else if ((m = /^type\s+([A-Za-z_]\w*)\b/.exec(line))) {
				addSymbol("type", m[1], lineNo, /^[A-Z]/.test(m[1]));
			} else if ((m = /^(const|var)\s+([A-Za-z_]\w*)\b/.exec(line))) {
				addSymbol(m[1], m[2], lineNo, /^[A-Z]/.test(m[2]));
			}
			continue;
		}

		if (lang === "rs") {
			if (/^\s/.test(line)) continue;
			const useMatch = /^(?:pub(?:\([^)]*\))?\s+)?(?:use|mod)\s+([A-Za-z_][\w:]*)/.exec(line);
			if (useMatch) imports.push(useMatch[1]);
			const exported = /^pub\b/.test(line);
			let m: RegExpExecArray | null;
			if ((m = /^(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?(?:unsafe\s+)?(?:const\s+)?(?:extern\s+(?:"[^"]*"\s+)?)?fn\s+([A-Za-z_]\w*)\b/.exec(line))) {
				addSymbol("fn", m[1], lineNo, exported);
			} else if ((m = /^(?:pub(?:\([^)]*\))?\s+)?struct\s+([A-Za-z_]\w*)\b/.exec(line))) {
				addSymbol("struct", m[1], lineNo, exported);
			} else if ((m = /^(?:pub(?:\([^)]*\))?\s+)?enum\s+([A-Za-z_]\w*)\b/.exec(line))) {
				addSymbol("enum", m[1], lineNo, exported);
			} else if ((m = /^(?:pub(?:\([^)]*\))?\s+)?(?:unsafe\s+)?trait\s+([A-Za-z_]\w*)\b/.exec(line))) {
				addSymbol("trait", m[1], lineNo, exported);
			} else if ((m = /^(?:pub(?:\([^)]*\))?\s+)?type\s+([A-Za-z_]\w*)\b/.exec(line))) {
				addSymbol("type", m[1], lineNo, exported);
			} else if ((m = /^(?:pub(?:\([^)]*\))?\s+)?(const|static)\s+([A-Za-z_]\w*)\b/.exec(line))) {
				addSymbol(m[1], m[2], lineNo, exported);
			} else if ((m = /^(?:pub(?:\([^)]*\))?\s+)?mod\s+([A-Za-z_]\w*)\b/.exec(line))) {
				addSymbol("mod", m[1], lineNo, exported);
			}
		}
	}

	return { symbols, imports };
}

interface ParsedQuery {
	rawLower: string;
	rawPathLower: string;
	rawTerms: string[];
	tokens: string[];
}

function stripKnownExt(text: string): string {
	return text.replace(KNOWN_CODE_EXT_RE, "");
}

function parseQuery(query?: string): ParsedQuery | undefined {
	const trimmed = query?.trim().slice(0, MAX_QUERY_CHARS);
	if (!trimmed) return undefined;
	const rawLower = trimmed.toLowerCase();
	const rawPathLower = rawLower.replace(/\\/g, "/").replace(/^\.\//, "");
	const rawTerms = rawLower.split(/\s+/).filter(Boolean);
	const tokenSet = new Set<string>();
	for (const term of rawTerms) {
		const cleaned = stripKnownExt(term);
		for (const tok of splitTokens(cleaned)) tokenSet.add(tok);
	}
	return { rawLower, rawPathLower, rawTerms, tokens: [...tokenSet] };
}

function isDownrankedTree(relPath: string, query?: ParsedQuery): boolean {
	const lower = relPath.toLowerCase();
	const isPiRef = lower === "docs/pi-reference" || lower.startsWith("docs/pi-reference/");
	const hasSkills = lower.split("/").some((seg, idx, arr) => idx < arr.length - 1 && /^skills($|[-_.])/.test(seg));
	if (!isPiRef && !hasSkills) return false;
	if (!query) return true;
	if (lower === query.rawPathLower) return false;
	if (isPiRef && (query.rawPathLower.includes("pi-reference") || query.tokens.includes("reference") || query.tokens.includes("docs"))) {
		return false;
	}
	if (hasSkills && (query.rawPathLower.includes("skills") || query.tokens.includes("skill") || query.tokens.includes("skills"))) {
		return false;
	}
	return true;
}

function isExactPathMatch(relPath: string, query: ParsedQuery): boolean {
	const lower = relPath.toLowerCase();
	return lower === query.rawPathLower || stripKnownExt(lower) === query.rawPathLower;
}

function isExactBasenameMatch(relPath: string, query: ParsedQuery): boolean {
	const base = basename(relPath).toLowerCase();
	const stem = stripKnownExt(base);
	return base === query.rawPathLower || stem === query.rawLower || query.rawTerms.includes(base) || query.rawTerms.includes(stem);
}

function scorePathQuery(relPath: string, query: ParsedQuery): number {
	const base = basename(relPath).toLowerCase();
	const stem = stripKnownExt(base);
	const pathNoExt = stripKnownExt(relPath);
	const pathTokens = new Set(splitTokens(pathNoExt));
	const stemTokens = new Set(splitTokens(stem));
	let score = 0;

	if (isExactPathMatch(relPath, query)) {
		score += 200;
	} else if (base === query.rawPathLower || stem === query.rawLower) {
		score += 120;
	} else if (query.rawTerms.includes(base) || query.rawTerms.includes(stem)) {
		score += 90;
	}

	let matchedTokens = 0;
	for (const tok of query.tokens) {
		if (stemTokens.has(tok)) {
			score += 24;
			matchedTokens++;
		} else if (pathTokens.has(tok)) {
			score += 14;
			matchedTokens++;
		} else if (tok.length >= 3 && stem.includes(tok)) {
			score += 8;
			matchedTokens++;
		}
	}
	if (query.tokens.length > 1 && matchedTokens === query.tokens.length) {
		score += 20;
	}
	return score;
}

function scoreSymbolQuery(name: string, query: ParsedQuery): { score: number; exact: boolean } {
	const lower = name.toLowerCase();
	const symTokens = new Set(splitTokens(name));
	let score = 0;
	let exact = false;

	if (lower === query.rawLower) {
		score += 160;
		exact = true;
	} else if (query.rawTerms.includes(lower)) {
		score += 120;
		exact = true;
	}

	let matched = 0;
	for (const tok of query.tokens) {
		if (symTokens.has(tok)) {
			score += 28;
			matched++;
		} else if (lower.startsWith(tok) && tok.length >= 2) {
			score += 18;
			matched++;
		} else if (tok.length >= 3 && lower.includes(tok)) {
			score += 8;
			matched++;
		}
	}
	if (query.tokens.length > 1 && matched === query.tokens.length) {
		score += 25;
	}
	return { score, exact };
}

interface AnalyzedFile {
	path: string;
	lang: Lang;
	symbols: RepoSymbol[];
	imports: string[];
	inDegree: number;
	exportCount: number;
	exactPath: boolean;
	exactSymbol: boolean;
	exactBasename: boolean;
	downranked: boolean;
	queryScore: number;
	totalScore: number;
	symbolScores: Map<RepoSymbol, number>;
	importers: string[];
}

function stripExt(relPath: string): string {
	const ext = extname(relPath);
	return ext ? relPath.slice(0, -ext.length) : relPath;
}

function computeInDegrees(files: AnalyzedFile[]): void {
	const byNoExt = new Map<string, AnalyzedFile>();
	const byStem = new Map<string, AnalyzedFile[]>();

	for (const f of files) {
		const noExt = stripExt(f.path);
		byNoExt.set(noExt, f);
		if (basename(noExt) === "index" || basename(noExt) === "__init__" || basename(noExt) === "mod") {
			const dir = dirname(f.path);
			if (dir && dir !== ".") byNoExt.set(dir, f);
		}
		const stem = basename(noExt).toLowerCase();
		const list = byStem.get(stem);
		if (list) list.push(f);
		else byStem.set(stem, [f]);
	}

	for (const f of files) {
		const targets = new Set<AnalyzedFile>();
		const fromDir = dirname(f.path);

		for (const imp of f.imports) {
			if (imp.startsWith(".")) {
				if (f.lang === "py") {
					const modPart = imp.replace(/^\.+/, "").replace(/\./g, "/");
					const dots = imp.length - imp.replace(/^\.+/, "").length;
					let baseDir = fromDir === "." ? "" : fromDir;
					for (let d = 1; d < dots; d++) {
						baseDir = posix.dirname(baseDir);
						if (baseDir === ".") baseDir = "";
					}
					const joined = modPart ? posix.normalize(baseDir ? `${baseDir}/${modPart}` : modPart) : baseDir;
					const hit = byNoExt.get(joined);
					if (hit && hit !== f) targets.add(hit);
				} else {
					const relNorm = posix.normalize(fromDir === "." ? imp : `${fromDir}/${imp}`);
					const hit = byNoExt.get(stripExt(relNorm)) ?? byNoExt.get(relNorm);
					if (hit && hit !== f) targets.add(hit);
				}
				continue;
			}

			const normalized = imp.replace(/^crate::|^super::|^self::/, "").replace(/::|\./g, "/");
			const direct = byNoExt.get(normalized);
			if (direct && direct !== f) {
				targets.add(direct);
				continue;
			}
			const lastPart = normalized.split("/").pop()?.toLowerCase();
			if (lastPart) {
				const candidates = byStem.get(lastPart);
				if (candidates && candidates.length === 1 && candidates[0] !== f) {
					targets.add(candidates[0]);
				}
			}
		}

		for (const target of targets) {
			target.inDegree++;
			target.importers.push(f.path);
		}
	}
}

export async function buildRepoMap(cwd: string, options: RepoMapOptions = {}): Promise<RepoMapResult> {
	const signal = options.signal;
	signal?.throwIfAborted();

	const maxChars = clampMaxChars(options.maxChars);
	const maxCandidateFiles = options.maxCandidateFiles ?? MAX_CANDIDATE_FILES;
	const maxTotalBytes = options.maxTotalBytes ?? MAX_TOTAL_BYTES;
	const parsedQuery = parseQuery(options.query);

	const realCwd = await realpath(cwd);
	const rawFiles = await execGitLsFiles(realCwd, signal);
	signal?.throwIfAborted();

	const candidates: string[] = [];
	const seenPaths = new Set<string>();
	for (const raw of rawFiles) {
		const rel = raw.replace(/\\/g, "/");
		if (seenPaths.has(rel)) continue;
		if (!isSafeRelativePath(rel)) continue;
		if (isIgnoredPath(rel) || isSecretPath(rel)) continue;
		if (!getLang(rel)) continue;
		seenPaths.add(rel);
		candidates.push(rel);
	}

	const totalCandidates = candidates.length;
	if (totalCandidates === 0) {
		const msg = parsedQuery ? "No matching source files (0 candidates)." : "No supported source files found.";
		return {
			text: fitBudget(msg, maxChars),
			filesShown: 0,
			filesScanned: 0,
			totalCandidates: 0,
			truncated: false,
			matched: false,
		};
	}

	// Prioritize exact paths, non-downranked trees, and query-matching names BEFORE truncating candidates
	const preMeta = new Map<string, { exactPath: boolean; exactBase: boolean; downranked: boolean; score: number }>();
	for (const rel of candidates) {
		preMeta.set(rel, {
			exactPath: parsedQuery ? isExactPathMatch(rel, parsedQuery) : false,
			exactBase: parsedQuery ? isExactBasenameMatch(rel, parsedQuery) : false,
			downranked: isDownrankedTree(rel, parsedQuery),
			score: parsedQuery ? scorePathQuery(rel, parsedQuery) : 0,
		});
	}
	candidates.sort((a, b) => {
		const ma = preMeta.get(a)!;
		const mb = preMeta.get(b)!;
		if (ma.exactPath !== mb.exactPath) return ma.exactPath ? -1 : 1;
		if (ma.exactBase !== mb.exactBase) return ma.exactBase ? -1 : 1;
		if (ma.downranked !== mb.downranked) return ma.downranked ? 1 : -1;
		if (mb.score !== ma.score) return mb.score - ma.score;
		const depthDiff = a.split("/").length - b.split("/").length;
		if (depthDiff !== 0) return depthDiff;
		return a.localeCompare(b);
	});

	const candidatesCapped = candidates.length > maxCandidateFiles;
	const selectedPaths = candidates.slice(0, maxCandidateFiles);

	const dirOkCache = new Map<string, boolean>();
	const analyzed: AnalyzedFile[] = [];
	let totalBytesRead = 0;
	let bytesCapped = false;

	for (const rel of selectedPaths) {
		signal?.throwIfAborted();
		const lang = getLang(rel);
		if (!lang) continue;

		if (!(await isInsideRealCwdWithoutSymlinks(realCwd, rel, dirOkCache))) continue;
		const fullPath = resolve(realCwd, rel);

		let st;
		try {
			st = await lstat(fullPath);
		} catch {
			continue;
		}
		if (st.isSymbolicLink() || !st.isFile()) continue;
		if (st.size > MAX_FILE_BYTES) continue;

		let realFile: string;
		try {
			realFile = await realpath(fullPath);
		} catch {
			continue;
		}
		if (!realFile.startsWith(realCwd + sep)) continue;

		if (totalBytesRead + st.size > maxTotalBytes) {
			bytesCapped = true;
			break;
		}

		let buf: Buffer;
		try {
			buf = await readFile(fullPath);
		} catch {
			continue;
		}
		if (buf.length > MAX_FILE_BYTES) continue;
		if (totalBytesRead + buf.length > maxTotalBytes) {
			bytesCapped = true;
			break;
		}
		totalBytesRead += buf.length;
		if (isBinaryBuffer(buf)) continue;

		const source = buf.toString("utf-8");
		const { symbols, imports } = extractSymbolsAndImports(source, lang);
		const exportCount = symbols.reduce((acc, s) => acc + (s.exported ? 1 : 0), 0);

		analyzed.push({
			path: rel,
			lang,
			symbols,
			imports,
			inDegree: 0,
			exportCount,
			exactPath: parsedQuery ? isExactPathMatch(rel, parsedQuery) : false,
			exactSymbol: false,
			exactBasename: parsedQuery ? isExactBasenameMatch(rel, parsedQuery) : false,
			downranked: isDownrankedTree(rel, parsedQuery),
			queryScore: 0,
			totalScore: 0,
			symbolScores: new Map(),
			importers: [],
		});
	}

	computeInDegrees(analyzed);

	for (const f of analyzed) {
		const rawCentrality = Math.min(f.inDegree, 6) * 4 + Math.min(f.exportCount, 8) * 1.0 + Math.min(f.symbols.length, 8) * 0.25;
		const centrality = Math.min(CENTRALITY_CAP, rawCentrality);
		if (parsedQuery) {
			const pathScore = scorePathQuery(f.path, parsedQuery);
			let bestSym = 0;
			let sumSym = 0;
			for (const s of f.symbols) {
				const { score, exact } = scoreSymbolQuery(s.name, parsedQuery);
				f.symbolScores.set(s, score);
				if (exact) f.exactSymbol = true;
				if (score > bestSym) bestSym = score;
				sumSym += score;
			}
			f.queryScore = pathScore + bestSym + Math.min(sumSym - bestSym, 40) * 0.25;
			f.totalScore = f.queryScore > 0 ? f.queryScore + centrality * 0.25 : 0;
		} else {
			f.totalScore = centrality;
		}
	}

	const ranked = analyzed
		.filter((f) => (parsedQuery ? f.queryScore > 0 : f.symbols.length > 0))
		.sort((a, b) => {
			if (a.exactPath !== b.exactPath) return a.exactPath ? -1 : 1;
			if (a.exactSymbol !== b.exactSymbol) return a.exactSymbol ? -1 : 1;
			if (a.downranked !== b.downranked) return a.downranked ? 1 : -1;
			if (a.exactBasename !== b.exactBasename) return a.exactBasename ? -1 : 1;
			if (b.totalScore !== a.totalScore) return b.totalScore - a.totalScore;
			if (b.inDegree !== a.inDegree) return b.inDegree - a.inDegree;
			return a.path.localeCompare(b.path);
		});

	const partialScan = candidatesCapped || bytesCapped;
	if (ranked.length === 0) {
		const msg = parsedQuery
			? partialScan
				? `No matches in partial scan (${analyzed.length}/${totalCandidates} files scanned).`
				: `No matches (${analyzed.length} files scanned).`
			: partialScan
				? `No top-level symbols in partial scan (${analyzed.length}/${totalCandidates} files scanned).`
				: `No top-level symbols found (${analyzed.length} files scanned).`;
		return {
			text: fitBudget(msg, maxChars),
			filesShown: 0,
			filesScanned: analyzed.length,
			totalCandidates,
			truncated: partialScan,
			matched: false,
		};
	}

	const fileCandidates = ranked.map((f) => {
		const ordered = [...f.symbols].sort((a, b) => {
			const sa = f.symbolScores.get(a) ?? 0;
			const sb = f.symbolScores.get(b) ?? 0;
			if (sb !== sa) return sb - sa;
			if (a.exported !== b.exported) return a.exported ? -1 : 1;
			return a.line - b.line;
		});
		const lines =
			ordered.length > 0
				? ordered.slice(0, MAX_SYMBOLS_PER_FILE).map((s) => ({
						line: s.line,
						text: `${f.path}:${s.line} ${s.kind} ${s.name}`,
					}))
				: [{ line: 1, text: `${f.path}:1 (file match)` }];

		const isExactHit = f.exactPath || f.exactSymbol;
		if (isExactHit && f.importers.length > 0) {
			const testFirst = [...f.importers].sort((a, b) => {
				const aTest = /\.(test|spec)\./.test(a) || /\/test\//.test(a) || /\/tests\//.test(a);
				const bTest = /\.(test|spec)\./.test(b) || /\/test\//.test(b) || /\/tests\//.test(b);
				return aTest === bTest ? 0 : aTest ? -1 : 1;
			});
			const topImporters = testFirst.slice(0, 4);
			const importerLine = `Imported by: ${topImporters.join(", ")}`;
			lines.push({ line: 0, text: importerLine });
		}

		return {
			file: f,
			entries: lines,
			omittedInFile: Math.max(0, ordered.length - MAX_SYMBOLS_PER_FILE),
		};
	});

	const makeNotice = (shownFiles: number, totalMatched: number) => {
		const scope = partialScan
			? `partial scan ${analyzed.length}/${totalCandidates} files`
			: "output limited";
		return `[truncated: ${scope}, showing ${shownFiles}/${totalMatched} files${parsedQuery ? "" : "; pass query to focus"}]`;
	};

	const maxNoticeLen = makeNotice(ranked.length, ranked.length).length + 1;
	const chosenPerFile = new Map<number, { line: number; text: string }[]>();
	let usedChars = 0;
	let budgetHit = false;

	const tryAdd = (fileIdx: number, entry: { line: number; text: string }, reserveFooter: boolean): boolean => {
		const extra = (usedChars > 0 ? 1 : 0) + entry.text.length;
		const limit = reserveFooter ? Math.max(0, maxChars - maxNoticeLen) : maxChars;
		if (usedChars + extra > limit) {
			budgetHit = true;
			return false;
		}
		let list = chosenPerFile.get(fileIdx);
		if (!list) {
			list = [];
			chosenPerFile.set(fileIdx, list);
		}
		list.push(entry);
		usedChars += extra;
		return true;
	};

	const totalAvailableEntries = fileCandidates.reduce((acc, fc) => acc + fc.entries.length, 0);
	const totalRawChars = fileCandidates.reduce(
		(acc, fc) => acc + fc.entries.reduce((s, e) => s + e.text.length + 1, 0),
		0,
	);
	const mightTruncate =
		partialScan ||
		totalRawChars > maxChars ||
		fileCandidates.some((fc) => fc.omittedInFile > 0);

	for (let fi = 0; fi < fileCandidates.length; fi++) {
		const fc = fileCandidates[fi];
		const limit = Math.min(PASS1_SYMBOLS_PER_FILE, fc.entries.length);
		for (let ei = 0; ei < limit; ei++) {
			if (!tryAdd(fi, fc.entries[ei], mightTruncate)) break;
		}
		if (budgetHit) break;
	}

	if (!budgetHit) {
		for (let fi = 0; fi < fileCandidates.length; fi++) {
			const fc = fileCandidates[fi];
			for (let ei = PASS1_SYMBOLS_PER_FILE; ei < fc.entries.length; ei++) {
				if (!tryAdd(fi, fc.entries[ei], mightTruncate)) break;
			}
			if (budgetHit) break;
		}
	}

	if (chosenPerFile.size === 0 && fileCandidates.length > 0 && fileCandidates[0].entries.length > 0) {
		tryAdd(0, fileCandidates[0].entries[0], false);
	}

	const outputLines: string[] = [];
	let emittedEntries = 0;
	for (let fi = 0; fi < fileCandidates.length; fi++) {
		const picked = chosenPerFile.get(fi);
		if (!picked || picked.length === 0) continue;
		if (!parsedQuery) picked.sort((a, b) => a.line - b.line);
		for (const item of picked) {
			outputLines.push(item.text);
			emittedEntries++;
		}
	}

	const filesShown = chosenPerFile.size;
	const truncated =
		partialScan ||
		budgetHit ||
		filesShown < ranked.length ||
		emittedEntries < totalAvailableEntries ||
		fileCandidates.some((fc) => fc.omittedInFile > 0);

	if (truncated) {
		const notice = makeNotice(filesShown, ranked.length);
		if (outputLines.length === 0) {
			outputLines.push(notice);
		} else {
			const currentText = outputLines.join("\n");
			if (currentText.length + 1 + notice.length <= maxChars) {
				outputLines.push(notice);
			}
		}
	}

	return {
		text: fitBudget(outputLines.join("\n"), maxChars),
		filesShown,
		filesScanned: analyzed.length,
		totalCandidates,
		truncated,
		matched: true,
	};
}
