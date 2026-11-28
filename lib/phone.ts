import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { chmodSync, linkSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { setTimeout as delay } from "node:timers/promises";

const BODY_LIMIT = 16 * 1024;
const TEXT_LIMIT = 20 * 1024;
export const HEARTBEAT_MS = 20_000;
const LOOPBACK = "127.0.0.1";

function errorCode(err: unknown) {
	return (err as NodeJS.ErrnoException)?.code;
}

// Publish a complete 0600 file atomically, even when two Pi sessions start together.
export function tokenFile(path: string, random: (n: number) => Buffer = randomBytes) {
	function read() {
		const value = readFileSync(path, "utf8");
		if (!/^[a-f0-9]{64}$/.test(value) || value.length !== 64) throw new Error("Invalid phone token file. Use /phone rotate.");
		return value;
	}
	function publish(replace: boolean) {
		const next = random(32).toString("hex");
		const tmp = path + "." + random(16).toString("hex");
		writeFileSync(tmp, next, { flag: "wx", mode: 0o600 });
		try {
			if (replace) renameSync(tmp, path);
			else linkSync(tmp, path);
		} catch (err) {
			if (replace || errorCode(err) !== "EEXIST") throw err;
		} finally {
			rmSync(tmp, { force: true });
		}
		return read();
	}
	return {
		read,
		ensure() {
			try {
				chmodSync(path, 0o600);
				return read();
			} catch (err) {
				if (errorCode(err) !== "ENOENT") throw err;
				return publish(false);
			}
		},
		rotate: () => publish(true),
	};
}

function tokenMatches(expected: string, supplied: string) {
	const digest = (s: string) => createHash("sha256").update(s).digest();
	return timingSafeEqual(digest(expected), digest(supplied));
}

function validAuthority(host: string, origin: string | undefined, tailnet: string) {
	const parts = /^(\[::1\]|[a-z0-9.-]+)(?::(\d{1,5}))?$/i.exec(host);
	if (!parts || Number(parts[2]) > 65535) return false;
	const name = parts[1].toLowerCase();
	const local = [LOOPBACK, "localhost", "[::1]"].includes(name);
	if (!local && name !== tailnet.toLowerCase()) return false;
	const own = new URL((local ? "http://" : "https://") + host);
	return origin === undefined || origin === own.origin;
}

type Mode = "steer" | "followUp";
type Phase = "idle" | "thinking" | "tool" | "error" | "done" | "stopped";
type EventType = "state" | "assistant" | "user" | "tool" | "meter" | "settled";
type Fields = Record<string, string | number | boolean>;
interface PhoneEvent {
	id: number;
	type: EventType;
	data: Fields;
}

function cappedText(text: string) {
	const bytes = Buffer.from(text.slice(0, TEXT_LIMIT + 1));
	let end = Math.min(bytes.length, TEXT_LIMIT);
	while ((bytes[end] & 0xc0) === 0x80) end--;
	return bytes.toString("utf8", 0, end);
}

function preview(args: unknown) {
	if (!args || typeof args !== "object") return "";
	const fields = args as Record<string, unknown>;
	for (const key of ["command", "path", "file_path", "pattern", "query", "url", "prompt", "text", ...Object.keys(fields)]) {
		const value = fields[key];
		if (typeof value === "string") return value.slice(0, 120).replace(/\s+/g, " ");
	}
	return "";
}

export class PhoneFeed {
	private events: PhoneEvent[] = [];
	private id = 0;
	private phase: Phase = "idle";
	private tool = "";
	private prompts = 0;
	private startTime = 0;
	private tools = 0;
	private running = false;
	private activeTools = new Map<string, string>();
	private failed = false;
	readonly now: () => number;
	onEvent?: (event: PhoneEvent) => void;

	constructor(now: () => number = Date.now) {
		this.now = now;
	}

	private emit(type: EventType, data: Fields) {
		const event = { id: ++this.id, type, data };
		this.events.push(event);
		if (this.events.length > 50) this.events.shift();
		this.onEvent?.(event);
	}

	refresh() {
		this.state(this.phase, this.tool);
	}

	private status() {
		return { phase: this.phase, tool: this.tool, active: this.running, waiting: this.prompts > 0 };
	}

	snapshot() {
		return { ...this.status(), events: this.events.slice() };
	}

	private state(phase: Phase, tool = "") {
		this.phase = phase;
		this.tool = tool;
		this.emit("state", this.status());
	}

	prompt(open: boolean) {
		this.prompts = Math.max(0, this.prompts + (open ? 1 : -1));
		this.state(this.phase, this.tool);
	}

	start() {
		if (!this.running) {
			this.startTime = this.now();
			this.tools = 0;
		}
		this.running = true;
		this.failed = false;
		this.state("thinking");
	}

	message(role: string, content: unknown, stopReason?: string) {
		if (role !== "assistant" && role !== "user") return;
		if (role === "assistant") this.failed = stopReason === "error";
		let text = "";
		if (typeof content === "string") text = content;
		else if (Array.isArray(content)) {
			text = content
				.filter(part => part?.type === "text" && typeof part.text === "string")
				.map(part => part.text)
				.join("\n");
		}
		if (text) this.emit(role, { text: role === "assistant" ? cappedText(text) : text });
	}

	toolStart(id: string, name: string, args: unknown) {
		this.activeTools.set(id, name);
		this.tools++;
		this.emit("tool", { name, preview: preview(args) });
		this.state("tool", name);
	}

	toolEnd(id: string, name: string, error: boolean) {
		this.activeTools.delete(id);
		const current = [...this.activeTools.values()].at(-1);
		if (error) this.state("error", name);
		else if (current) this.state("tool", current);
		else this.state("thinking");
	}

	meter(bytes?: number, hit?: number) {
		const data: Fields = {};
		if (typeof bytes === "number" && Number.isFinite(bytes)) data.kb = Math.round(bytes / 1024);
		if (typeof hit === "number" && Number.isFinite(hit)) data.cachePercent = Math.round(hit * 100);
		if (Object.keys(data).length) this.emit("meter", data);
	}

	settle(aborted: boolean) {
		if (!this.running) return;
		this.running = false;
		this.activeTools.clear();
		this.state(aborted ? "stopped" : this.failed ? "error" : "done");
		this.emit("settled", { durationMs: this.now() - this.startTime, tools: this.tools });
	}
}

interface Sink {
	write(frame: string): void;
	close(): void;
	onClose(fn: () => void): void;
}

interface PhoneRequest {
	method: string;
	target: string;
	host: string;
	origin?: string;
	authorization?: string;
	body?: () => Promise<string | undefined>; // undefined when the byte limit was exceeded
	stream?: () => Sink;
}

interface Dependencies {
	feed: PhoneFeed;
	page: string;
	tailnet: () => string;
	token: () => string;
	info: () => { project: string; profile: string; model: string };
	idle: () => boolean;
	fixNames: (s: string) => string;
	send: (text: string, mode?: Mode) => void;
	abort: () => void;
	connected: () => void;
	wait?: (ms: number) => Promise<void>;
}

interface Reply {
	status: number;
	body?: unknown;
}

export function phoneApp(deps: Dependencies) {
	const clients = new Map<Sink, string>();
	let sends: number[] = [];
	let closed = false;
	const snapshot = () => ({ ...deps.feed.snapshot(), ...deps.info() });
	function broadcast(frame: string) {
		if (!clients.size) return;
		let token: string | undefined;
		try {
			token = deps.token();
		} catch { /* A missing or invalid token file revokes all streams. */ }
		for (const [sink, credential] of clients) {
			if (token && tokenMatches(token, credential)) sink.write(frame);
			else {
				clients.delete(sink);
				sink.close();
			}
		}
	}
	deps.feed.onEvent = event => {
		if (!clients.size) return;
		const data = event.type === "state" ? { ...event.data, ...deps.info() } : event.data;
		broadcast(`id: ${event.id}\nevent: ${event.type}\ndata: ${JSON.stringify(data)}\n\n`);
	};
	function disconnect() {
		for (const sink of clients.keys()) sink.close();
		clients.clear();
	}
	async function unauthorized() {
		await (deps.wait ?? delay)(500);
		return { status: 401 };
	}
	async function handle(req: PhoneRequest): Promise<Reply> {
		if (closed) return { status: 503 };
		if (!validAuthority(req.host, req.origin, deps.tailnet())) return { status: 403 };
		if (!req.target.startsWith("/") || /^\/[/\\]/.test(req.target)) return { status: 400 };
		const { pathname, searchParams } = new URL(req.target, "http://localhost");
		const get = req.method === "GET";
		if (get && pathname === "/") return { status: 200, body: deps.page };
		const stream = get && pathname === "/api/events";
		const bearer = req.authorization?.match(/^Bearer (\S+)$/i)?.[1];
		const credential = bearer ?? (stream ? searchParams.get("t") : undefined) ?? "";
		if (!tokenMatches(deps.token(), credential)) return unauthorized();

		if (get && pathname === "/api/state") return { status: 200, body: snapshot() };
		if (stream && req.stream) {
			if (clients.size >= 3) return { status: 429 };
			const sink = req.stream();
			clients.set(sink, credential);
			sink.onClose(() => clients.delete(sink));
			// One synchronous snapshot per subscription closes the history/live handoff gap.
			sink.write(`event: snapshot\ndata: ${JSON.stringify(snapshot())}\n\n`);
			deps.connected();
			return { status: 200 };
		}
		if (req.method !== "POST") return { status: 404 };
		if (pathname === "/api/stop") {
			if (!deps.idle()) deps.abort();
			return { status: 204 };
		}
		if (pathname !== "/api/send") return { status: 404 };
		const body = await req.body?.();
		if (body === undefined || Buffer.byteLength(body) > BODY_LIMIT) return { status: 413 };
		let input;
		try {
			input = JSON.parse(body);
		} catch {
			return { status: 400 };
		}
		if (typeof input?.text !== "string" || !input.text.trim() || !["steer", "followUp"].includes(input.mode)) return { status: 400 };
		// A slow upload may span /phone off or a token rotation in another Pi process.
		if (closed) return { status: 503 };
		if (!tokenMatches(deps.token(), credential)) return unauthorized();
		const now = deps.feed.now();
		sends = sends.filter(t => t > now - 60_000);
		if (sends.length >= 10) return { status: 429 };
		const text = deps.fixNames(input.text);
		deps.send(text, deps.idle() ? undefined : input.mode);
		sends.push(now);
		return { status: 204 };
	}
	return {
		handle, disconnect,
		heartbeat: () => broadcast(": keep-alive\n\n"),
		close() {
			closed = true;
			deps.feed.onEvent = undefined;
			disconnect();
		},
	};
}

async function readBody(req: IncomingMessage) {
	if (Number(req.headers["content-length"]) > BODY_LIMIT) return undefined;
	const parts: Buffer[] = [];
	let size = 0;
	for await (const chunk of req.iterator({ destroyOnReturn: false })) {
		size += chunk.length;
		if (size > BODY_LIMIT) return undefined;
		parts.push(chunk);
	}
	return Buffer.concat(parts).toString("utf8");
}

function streamSink(res: ServerResponse): Sink {
	res.writeHead(200, { "Content-Type": "text/event-stream", "X-Accel-Buffering": "no" });
	return {
		write(frame) {
			if (res.writableLength > 2 * 1024 * 1024) res.destroy();
			else res.write(frame);
		},
		close: () => res.end(),
		onClose: fn => res.once("close", fn),
	};
}

export async function bindPhonePort(firstPort: number, listen: (port: number, host: string) => Promise<void>) {
	if (!Number.isInteger(firstPort) || firstPort < 0 || firstPort > 65535) throw new Error("Invalid phone.port");
	for (let port = firstPort; ; port++) {
		try {
			await listen(port, LOOPBACK);
			return;
		} catch (err) {
			if (errorCode(err) !== "EADDRINUSE" || port >= Math.min(firstPort + 5, 65535)) throw err;
		}
	}
}

export function phoneHttpServer(app: ReturnType<typeof phoneApp>) {
	const server = createServer(async (req, res) => {
		res.setHeader("Cache-Control", "no-store");
		res.setHeader("Referrer-Policy", "no-referrer");
		res.setHeader("X-Content-Type-Options", "nosniff");
		res.setHeader("Content-Security-Policy", "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
		try {
			const reply = await app.handle({
				method: req.method ?? "", target: req.url ?? "", host: req.headers.host ?? "",
				origin: req.headers.origin, authorization: req.headers.authorization,
				body: () => readBody(req), stream: () => streamSink(res),
			});
			if (res.headersSent) return;
			if (reply.status >= 400) res.setHeader("Connection", "close");
			const html = typeof reply.body === "string";
			res.writeHead(reply.status, { "Content-Type": html ? "text/html; charset=utf-8" : "application/json" });
			res.end(html ? reply.body : JSON.stringify(reply.body));
		} catch {
			if (!res.headersSent) res.writeHead(500, { Connection: "close" });
			res.end();
		}
	});
	server.headersTimeout = 10_000;
	server.requestTimeout = 30_000;
	return server;
}

export async function startPhoneServer(app: ReturnType<typeof phoneApp>, firstPort: number) {
	const server = phoneHttpServer(app);
	await bindPhonePort(firstPort, (port, host) => new Promise<void>((resolve, reject) => {
		const onError = (err: Error) => {
			server.off("listening", onListening);
			reject(err);
		};
		const onListening = () => {
			server.off("error", onError);
			resolve();
		};
		server.once("error", onError);
		server.once("listening", onListening);
		server.listen(port, host);
	}));
	const address = server.address();
	if (!address || typeof address === "string") throw new Error("Phone listener has no TCP address");
	const timer = setInterval(app.heartbeat, HEARTBEAT_MS);
	timer.unref();
	return {
		address,
		async close() {
			clearInterval(timer);
			app.close();
			await new Promise<void>(resolve => {
				server.close(() => resolve());
				server.closeAllConnections();
			});
		},
	};
}
