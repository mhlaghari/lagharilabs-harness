import { deflateSync } from "node:zlib";

export type Ask = (system: string, prompt: string, output?: "patch" | "meeting") => Promise<string>;
export type Env = Record<string, string | undefined>;
export type ModelHandle = { id: string; ask: Ask };
export type ProbeSection = { passed: boolean; attempts: number; durationMs: number };
export type ProbeResult = {
	id: string;
	ok: boolean;
	observed: { text: boolean; toolCall: boolean; vision: boolean };
	tests: { text: ProbeSection; toolCall: ProbeSection; vision: ProbeSection };
	declaredContext?: number;
	durationMs: number;
	attempts: number;
	acceptedFirstTry: boolean;
};
export type ProbeOptions = { env?: Env; timeoutMs?: number };
export type StripeColor = { name: string; rgb: [number, number, number] };

const DEFAULT_URL = "http://127.0.0.1:11434/v1";
const MAX_RESPONSE_BYTES = 1024 * 1024;
const DEFAULT_TIMEOUT_MS = 90000;
const PROBE_TIMEOUT_MS = 15000;

export const STRIPE_PALETTE: StripeColor[] = [
	{ name: "red", rgb: [255, 0, 0] },
	{ name: "green", rgb: [0, 200, 0] },
	{ name: "blue", rgb: [0, 0, 255] },
	{ name: "yellow", rgb: [255, 235, 0] },
	{ name: "orange", rgb: [255, 140, 0] },
	{ name: "purple", rgb: [160, 0, 200] },
	{ name: "pink", rgb: [255, 105, 180] },
	{ name: "cyan", rgb: [0, 200, 200] },
];
const COLOR_ALIASES: Record<string, string[]> = {
	green: ["lime"],
	purple: ["violet"],
	pink: ["magenta"],
	cyan: ["teal", "turquoise"],
};

type Cfg = { id: string; base: string; key?: string; timeoutMs: number; ollamaPort: boolean };

function isLocalIpv4(host: string): boolean {
	const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
	if (!match) return false;
	const parts = match.slice(1).map(Number);
	if (parts.some((n) => n > 255)) return false;
	const [a, b] = parts;
	return a === 127 || a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

export function validateModelUrl(raw: string): string {
	let url: URL;
	try {
		url = new URL(raw.trim());
	} catch {
		throw new Error("model URL must be a local HTTP(S) /v1 URL without credentials, query or fragment");
	}
	const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, "");
	const bad =
		(url.protocol !== "http:" && url.protocol !== "https:") ||
		url.username !== "" ||
		url.password !== "" ||
		url.search !== "" ||
		url.hash !== "" ||
		(url.pathname !== "/v1" && url.pathname !== "/v1/") ||
		(host !== "localhost" && host !== "::1" && !isLocalIpv4(host));
	if (bad) throw new Error("model URL must be a local HTTP(S) /v1 URL without credentials, query or fragment");
	url.pathname = "/v1";
	url.search = "";
	url.hash = "";
	const href = url.href;
	return href.endsWith("/") ? href.slice(0, -1) : href;
}

function normalizeId(raw: string | undefined, label: string): string {
	const id = (raw ?? "").trim();
	if (id === "" || id.length > 256 || /[\s\u0000-\u001f\u007f]/.test(id)) {
		throw new Error(`${label} is required and must be a valid model id`);
	}
	return id;
}

function optionalKey(raw: string | undefined): string | undefined {
	return raw !== undefined && raw.trim() !== "" ? raw : undefined;
}

function cfgFromEnv(env: Env, prefix: string, timeoutMs: number): Cfg {
	const rawUrl = env[`${prefix}_MODEL_URL`]?.trim();
	const base = validateModelUrl(rawUrl ? rawUrl : DEFAULT_URL);
	const id = normalizeId(env[`${prefix}_MODEL_ID`], `${prefix}_MODEL_ID`);
	return { id, base, key: optionalKey(env[`${prefix}_MODEL_KEY`]), timeoutMs, ollamaPort: new URL(base).port === "11434" };
}

function checkTimeout(timeoutMs: number): number {
	if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) throw new Error("timeout must be a positive number");
	return timeoutMs;
}

async function readBounded(res: Response): Promise<string> {
	const length = Number(res.headers.get("content-length") ?? "");
	if (Number.isFinite(length) && length > MAX_RESPONSE_BYTES) throw new Error("model response too large");
	if (!res.body) {
		const text = await res.text();
		if (text.length > MAX_RESPONSE_BYTES) throw new Error("model response too large");
		return text;
	}
	const reader = res.body.getReader();
	const chunks: Uint8Array[] = [];
	let total = 0;
	for (;;) {
		const { done, value } = await reader.read();
		if (done) break;
		total += value.byteLength;
		if (total > MAX_RESPONSE_BYTES) {
			await reader.cancel().catch(() => undefined);
			throw new Error("model response too large");
		}
		chunks.push(value);
	}
	const out = new Uint8Array(total);
	let offset = 0;
	for (const chunk of chunks) {
		out.set(chunk, offset);
		offset += chunk.byteLength;
	}
	return new TextDecoder().decode(out);
}

async function requestJson(
	cfg: Cfg,
	path: string,
	options: { method?: string; body?: unknown; timeoutMs?: number } = {},
): Promise<unknown> {
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? cfg.timeoutMs);
	try {
		const hasBody = options.body !== undefined;
		const res = await fetch(`${cfg.base}${path}`, {
			method: options.method ?? "POST",
			headers: {
				accept: "application/json",
				...(hasBody ? { "content-type": "application/json" } : {}),
				...(cfg.key ? { authorization: `Bearer ${cfg.key}` } : {}),
			},
			body: hasBody ? JSON.stringify(options.body) : undefined,
			redirect: "error",
			signal: controller.signal,
		});
		if (!res.ok) throw new Error(`model request failed (status ${res.status})`);
		const text = await readBounded(res);
		try {
			return JSON.parse(text) as unknown;
		} catch {
			throw new Error("model returned a malformed response");
		}
	} catch (error) {
		if (error instanceof Error && error.message.startsWith("model ")) throw error;
		throw new Error("model request failed");
	} finally {
		clearTimeout(timer);
	}
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
	return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : undefined;
}

function firstMessage(data: unknown): Record<string, unknown> {
	const root = asRecord(data);
	const choices = Array.isArray(root?.choices) ? root.choices : [];
	const message = asRecord(asRecord(choices[0])?.message);
	if (!message) throw new Error("model returned a malformed response");
	return message;
}

function contentOf(data: unknown): string {
	const content = firstMessage(data).content;
	if (typeof content === "string") return content;
	if (Array.isArray(content)) {
		let out = "";
		for (const part of content) {
			const text = asRecord(part)?.text;
			if (typeof text === "string") out += text;
		}
		if (out !== "") return out;
	}
	throw new Error("model returned a malformed response");
}

// Constrain the decoder on local Ollama. Still validate every path and edit on receipt.
const PATCH_FORMAT = {
	type: "json_schema", json_schema: { name: "patch", strict: true, schema: {
		type: "object", required: ["files"], additionalProperties: false,
		properties: { files: { type: "array", minItems: 1, items: {
			type: "object", additionalProperties: false, required: ["path", "content"],
			properties: { path: { type: "string" }, content: { type: "string" } },
		} } },
	} },
};

const MEETING_FORMAT = {
	type: "json_schema", json_schema: { name: "meeting", strict: true, schema: {
		type: "object", required: ["body", "spec"], additionalProperties: false,
		properties: { body: { type: "string" }, spec: { type: "string" } },
	} },
};

function makeAsk(cfg: Cfg): Ask {
	return async (system, prompt, output) => {
		if (typeof system !== "string" || typeof prompt !== "string") throw new Error("system and prompt must be strings");
		const data = await requestJson(cfg, "/chat/completions", {
			body: {
				model: cfg.id,
				messages: [
					{ role: "system", content: system },
					{ role: "user", content: prompt },
				],
				temperature: 0,
				max_tokens: 4096,
				stream: false,
				think: false,
				chat_template_kwargs: { enable_thinking: false },
				...(cfg.ollamaPort ? { reasoning_effort: "none" } : {}),
				...(cfg.ollamaPort && output === "patch" ? { response_format: PATCH_FORMAT } : {}),
				...(cfg.ollamaPort && output === "meeting" ? { response_format: MEETING_FORMAT } : {}),
			},
		});
		if (firstMessage(data).finish_reason === "length" || asRecord((asRecord(data)?.choices as unknown[])?.[0])?.finish_reason === "length") {
			throw new Error("Model reply was cut short.");
		}
		return contentOf(data);
	};
}

export function localModel(env: Env = process.env, options: { timeoutMs?: number } = {}): ModelHandle {
	const cfg = cfgFromEnv(env, "LLH", checkTimeout(options.timeoutMs ?? DEFAULT_TIMEOUT_MS));
	return { id: cfg.id, ask: makeAsk(cfg) };
}

export function escalationModel(env: Env = process.env, options: { timeoutMs?: number } = {}): ModelHandle | undefined {
	if ((env.LLH_RETRY_MODEL_ID ?? "").trim() === "") return undefined;
	const cfg = cfgFromEnv(env, "LLH_RETRY", checkTimeout(options.timeoutMs ?? DEFAULT_TIMEOUT_MS));
	return { id: cfg.id, ask: makeAsk(cfg) };
}

const CRC_TABLE = (() => {
	const table = new Uint32Array(256);
	for (let n = 0; n < 256; n++) {
		let c = n;
		for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
		table[n] = c >>> 0;
	}
	return table;
})();

function crc32(data: Uint8Array): number {
	let crc = 0xffffffff;
	for (const byte of data) crc = CRC_TABLE[(crc ^ byte) & 0xff]! ^ (crc >>> 8);
	return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Uint8Array): Uint8Array {
	const out = new Uint8Array(12 + data.length);
	const view = new DataView(out.buffer);
	view.setUint32(0, data.length);
	for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
	out.set(data, 8);
	view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
	return out;
}

export function stripePng(colors: StripeColor[]): Buffer {
	if (colors.length === 0 || colors.length > 8) throw new Error("stripePng needs 1 to 8 colors");
	for (const color of colors) {
		if (color.rgb.some((v) => !Number.isInteger(v) || v < 0 || v > 255)) throw new Error("invalid stripe color");
	}
	const width = 32 * colors.length;
	const height = 48;
	const rowBytes = 1 + width * 3;
	const raw = new Uint8Array(rowBytes * height);
	for (let y = 0; y < height; y++) {
		const row = y * rowBytes;
		raw[row] = 0;
		for (let x = 0; x < width; x++) {
			const [r, g, b] = colors[Math.floor(x / 32)]!.rgb;
			const at = row + 1 + x * 3;
			raw[at] = r;
			raw[at + 1] = g;
			raw[at + 2] = b;
		}
	}
	const ihdr = new Uint8Array(13);
	const ihdrView = new DataView(ihdr.buffer);
	ihdrView.setUint32(0, width);
	ihdrView.setUint32(4, height);
	ihdr[8] = 8;
	ihdr[9] = 2;
	const signature = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10]);
	return Buffer.concat([
		Buffer.from(signature),
		Buffer.from(pngChunk("IHDR", ihdr)),
		Buffer.from(pngChunk("IDAT", deflateSync(raw))),
		Buffer.from(pngChunk("IEND", new Uint8Array(0))),
	]);
}

function declaredContextOf(data: unknown, modelId: string): number | undefined {
	const root = asRecord(data);
	const list = Array.isArray(root?.data) ? root.data : Array.isArray(root?.models) ? root.models : [];
	for (const item of list) {
		const entry = asRecord(item);
		if (!entry || entry.id !== modelId) continue;
		const limits = asRecord(entry.limits);
		const candidates = [
			entry.context_length,
			entry.context_window,
			entry.max_context_length,
			entry.max_model_len,
			entry.maxContextLength,
			limits?.context_length,
			limits?.max_context_length,
		];
		for (const candidate of candidates) {
			if (typeof candidate === "number" && Number.isFinite(candidate) && candidate > 0) return Math.floor(candidate);
			if (typeof candidate === "string" && /^\d+$/.test(candidate.trim())) return Number(candidate.trim());
		}
	}
	return undefined;
}

async function runSection(fn: () => Promise<boolean>): Promise<ProbeSection> {
	const start = Date.now();
	try {
		return { passed: await fn(), attempts: 1, durationMs: Date.now() - start };
	} catch {
		return { passed: false, attempts: 1, durationMs: Date.now() - start };
	}
}

const THINK_OFF = { think: false, chat_template_kwargs: { enable_thinking: false } };

export async function probeModel(options: ProbeOptions = {}): Promise<ProbeResult> {
	const start = Date.now();
	const env = options.env ?? process.env;
	const timeoutMs = checkTimeout(options.timeoutMs ?? PROBE_TIMEOUT_MS);
	const cfg = cfgFromEnv(env, "LLH", timeoutMs);
	const id = cfg.id;
	const thinkOff = { ...THINK_OFF, ...(cfg.ollamaPort ? { reasoning_effort: "none" } : {}) };

	const text = await runSection(async () => {
		const data = await requestJson(cfg, "/chat/completions", {
			timeoutMs,
			body: {
				model: id,
				messages: [
					{ role: "system", content: "Reply with exactly: pong" },
					{ role: "user", content: "Reply with exactly: pong" },
				],
				temperature: 0,
				max_tokens: 64,
				stream: false,
				...thinkOff,
			},
		});
		return contentOf(data).trim().toLowerCase() === "pong";
	});

	const toolCall = await runSection(async () => {
		const data = await requestJson(cfg, "/chat/completions", {
			timeoutMs,
			body: {
				model: id,
				messages: [
					{ role: "system", content: "You must call the get_weather tool." },
					{ role: "user", content: "Call get_weather for Paris in celsius." },
				],
				tools: [
					{
						type: "function",
						function: {
							name: "get_weather",
							description: "Get the weather for a city.",
							parameters: {
								type: "object",
								properties: {
									city: { type: "string" },
									unit: { type: "string", enum: ["celsius", "fahrenheit"] },
								},
								required: ["city", "unit"],
								additionalProperties: false,
							},
						},
					},
				],
				tool_choice: { type: "function", function: { name: "get_weather" } },
				temperature: 0,
				max_tokens: 256,
				stream: false,
				...thinkOff,
			},
		});
		const calls = firstMessage(data).tool_calls;
		if (!Array.isArray(calls) || calls.length === 0) return false;
		const call = asRecord(calls[0]);
		const fn = asRecord(call?.function);
		if (call?.type !== undefined && call.type !== "function") return false;
		if (fn?.name !== "get_weather") return false;
		let args: unknown = fn.arguments;
		if (typeof args === "string") {
			try {
				args = JSON.parse(args) as unknown;
			} catch {
				return false;
			}
		}
		const record = asRecord(args);
		if (!record) return false;
		const keys = Object.keys(record).sort();
		return keys.length === 2 && keys[0] === "city" && keys[1] === "unit" && record.city === "Paris" && record.unit === "celsius";
	});

	const vision = await runSection(async () => {
		const pool = [...STRIPE_PALETTE];
		for (let i = pool.length - 1; i > 0; i--) {
			const j = Math.floor(Math.random() * (i + 1));
			const tmp = pool[i]!;
			pool[i] = pool[j]!;
			pool[j] = tmp;
		}
		const chosen = pool.slice(0, 3);
		const png = stripePng(chosen);
		const data = await requestJson(cfg, "/chat/completions", {
			timeoutMs,
			body: {
				model: id,
				messages: [
					{
						role: "user",
						content: [
							{ type: "text", text: "List the three vertical stripe colors from left to right, comma separated. Reply with color names only." },
							{ type: "image_url", image_url: { url: `data:image/png;base64,${png.toString("base64")}` } },
						],
					},
				],
				temperature: 0,
				max_tokens: 128,
				stream: false,
				...thinkOff,
			},
		});
		const words = contentOf(data).toLowerCase().match(/[a-z]+/g) ?? [];
		let pos = -1;
		for (const color of chosen) {
			const aliases = [color.name, ...(COLOR_ALIASES[color.name] ?? [])];
			let next = -1;
			for (let i = pos + 1; i < words.length; i++) {
				if (aliases.includes(words[i]!)) {
					next = i;
					break;
				}
			}
			if (next === -1) return false;
			pos = next;
		}
		return true;
	});

	let declaredContext: number | undefined;
	try {
		const data = await requestJson(cfg, "/models", { method: "GET", timeoutMs: Math.min(timeoutMs, 5000) });
		declaredContext = declaredContextOf(data, id);
	} catch {
		declaredContext = undefined;
	}

	const tests = { text, toolCall, vision };
	const attempts = text.attempts + toolCall.attempts + vision.attempts;
	const ok = text.passed && toolCall.passed && vision.passed;
	const result: ProbeResult = {
		id,
		ok,
		observed: { text: text.passed, toolCall: toolCall.passed, vision: vision.passed },
		tests,
		durationMs: Date.now() - start,
		attempts,
		acceptedFirstTry: ok && text.attempts === 1 && toolCall.attempts === 1 && vision.attempts === 1,
	};
	if (declaredContext !== undefined) result.declaredContext = declaredContext;
	return result;
}
