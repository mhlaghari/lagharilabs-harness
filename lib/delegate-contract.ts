export type ReportKind = "implement" | "research";

export interface ImplementReport {
	summary: string;
	files_changed: string[];
	verification: { command: string; exit_code: number }[];
	open_risks: string[];
}

interface Claim {
	text: string;
	url: string;
	quote: string;
}

interface ResearchReport {
	summary: string;
	claims: Claim[];
}

export const contract = (kind: ReportKind) => {
	const shape = kind === "implement"
		? '{"summary": string, "files_changed": string[], "verification": [{"command": string, "exit_code": integer}], "open_risks": string[]}'
		: '{"summary": string, "claims": [{"text": string, "url": "http(s) URL", "quote": "exact passage from that page"}]}';
	return `End your final reply with a fenced json block matching ${shape}. Use a non-empty summary.${kind === "research" ? " Include at least one claim." : " Use project-relative file paths."}`;
};

const object = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const nonempty = (v: unknown): v is string => typeof v === "string" && v.trim() !== "";
const strings = (v: unknown) => Array.isArray(v) && v.every(s => typeof s === "string");

export interface Validation {
	problems: string[];
	report?: ImplementReport | ResearchReport;
}

export function parseReport(reply: string, kind: ReportKind): Validation {
	const blocks = [...reply.matchAll(/^[ \t]*```json[ \t]*\r?\n([\s\S]*?)^[ \t]*```[ \t]*\r?$/gim)];
	const last = blocks.at(-1);
	if (!last) return { problems: ["missing fenced json block"] };
	if (reply.slice(last.index! + last[0].length).trim()) return { problems: ["reply must end with the fenced json block"] };
	let data: unknown;
	try {
		data = JSON.parse(last[1]);
	} catch {
		return { problems: ["invalid JSON in final block"] };
	}
	if (!object(data)) return { problems: ["report must be an object"] };
	const problems: string[] = [];
	if (!nonempty(data.summary)) problems.push("summary must be a non-empty string");
	if (kind === "implement") {
		if (!strings(data.files_changed)) problems.push("files_changed must be a string array");
		if (!strings(data.open_risks)) problems.push("open_risks must be a string array");
		if (!Array.isArray(data.verification)) problems.push("verification must be an array");
		else data.verification.forEach((v, i) => {
			if (!object(v) || typeof v.command !== "string") problems.push(`verification[${i}].command must be a string`);
			if (!object(v) || !Number.isInteger(v.exit_code)) problems.push(`verification[${i}].exit_code must be an integer`);
		});
	} else if (!Array.isArray(data.claims) || !data.claims.length) {
		problems.push("claims must contain at least one claim");
	} else {
		data.claims.forEach((c, i) => {
			for (const key of ["text", "quote", "url"]) {
				if (!object(c) || !nonempty(c[key])) problems.push(`claims[${i}].${key} must be a non-empty string`);
			}
			if (object(c) && nonempty(c.url) && !["https:", "http:"].includes(URL.parse(c.url)?.protocol ?? "")) {
				problems.push(`claims[${i}].url must be an HTTP(S) URL`);
			}
		});
	}
	return problems.length ? { problems } : { problems, report: data as unknown as ImplementReport | ResearchReport };
}

const normalize = (s: string) => s.replace(/\s+/g, " ").trim().toLowerCase();

function pageText(html: string) {
	return html.replace(/<!--[^]*?-->|<(script|style)\b[^>]*>[^]*?<\/\1>/gi, "")
		.replace(/<\/?(?:p|div|br|li|h[1-6]|tr|section)\b[^>]*>/gi, " ").replace(/<[^>]+>/g, "")
		.replace(/&(nbsp|amp|lt|gt|quot|apos|#\d+|#x[\da-f]+);/gi, (token, name: string) => {
			const entities: Record<string, string> = { nbsp: " ", amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
			if (name[0] !== "#") return entities[name.toLowerCase()] ?? token;
			const code = name[1].toLowerCase() === "x" ? parseInt(name.slice(2), 16) : Number(name.slice(1));
			return code <= 0x10ffff ? String.fromCodePoint(code) : token;
		});
}

export async function validateReport(reply: string, kind: ReportKind, options: {
	checkUrls?: boolean; fetcher?: typeof fetch; timeoutMs?: number; signal?: AbortSignal;
} = {}): Promise<Validation> {
	const parsed = parseReport(reply, kind);
	if (!parsed.report || !("claims" in parsed.report) || options.checkUrls === false) return parsed;
	const problems: string[] = [];
	for (const [i, claim] of parsed.report.claims.entries()) {
		options.signal?.throwIfAborted();
		const timeout = new AbortController();
		const timer = setTimeout(() => timeout.abort(), options.timeoutMs ?? 8000);
		const signal = options.signal ? AbortSignal.any([timeout.signal, options.signal]) : timeout.signal;
		const check = async () => {
			const response = await (options.fetcher ?? fetch)(claim.url, { redirect: "follow", signal });
			if (!response.ok) throw new Error(`HTTP ${response.status}`);
			if (!normalize(pageText(await response.text())).includes(normalize(claim.quote))) throw new Error("quote missing from page");
		};
		let abort!: () => void;
		const interrupted = new Promise<never>((_resolve, reject) => {
			abort = () => reject(signal.reason);
			signal.addEventListener("abort", abort, { once: true });
		});
		try {
			await Promise.race([check(), interrupted]);
		} catch (err) {
			options.signal?.throwIfAborted();
			problems.push(`claims[${i}] ${claim.url}: ${timeout.signal.aborted ? "timed out" : String(err)}`);
		} finally {
			clearTimeout(timer);
			signal.removeEventListener("abort", abort);
		}
	}
	return { ...parsed, problems };
}

export function compareFiles(reported: string[], actual: string[]): string[] {
	const claimed = new Set(reported.map(f => f.replace(/^\.\//, "")));
	const changed = new Set(actual);
	return [
		...[...changed].filter(f => !claimed.has(f)).map(f => `Changed but unreported: ${f}`),
		...[...claimed].filter(f => !changed.has(f)).map(f => `Reported but unchanged: ${f}`),
	];
}
