import { spawn } from "node:child_process";
import { realpathSync } from "node:fs";
import { basename, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const INSPECT = "--inspect-brk=127.0.0.1:0";
const MAX_CAPTURE_BYTES = 2048;
const MAX_VALUE_BYTES = 256;

export interface ProbeArgs {
	command: string[];
	file: string;
	line: number;
	expressions: string[];
	show: boolean;
}

function commandWords(text: string): string[] | undefined {
	const words: string[] = [];
	const pieces = /\s+|(?:"(?:\\.|[^"\\])*"|'[^']*'|\\.|[^\s"'\\;&|<>`])+/gy;
	let end = 0;
	for (let match = pieces.exec(text); match; match = pieces.exec(text)) {
		end = pieces.lastIndex;
		if (!match[0].trim()) continue;
		words.push(match[0].replace(/"((?:\\.|[^"\\])*)"|'([^']*)'|\\(.)/g,
			(_, double, single, escaped) => single ?? escaped ?? double.replace(/\\(["\\])/g, "$1")));
	}
	return end === text.length ? words : undefined;
}

export function parseProbeArgs(input: string): ProbeArgs | undefined {
	// A quoted path or argument can itself contain a literal '--'.
	const location = /\s+--\s+(?:"([^"]+):(\d+)"|'([^']+):(\d+)'|(?:"([^"]+)"|'([^']+)'|(\S+?)):(\d+))(?=\s|$)/g;
	for (const match of input.matchAll(location)) {
		const words = commandWords(input.slice(0, match.index));
		const line = Number(match[2] ?? match[4] ?? match[8]);
		if (!words?.length || !words[0] || !Number.isSafeInteger(line) || line < 1) continue;
		const show = words[0] === "--show";
		if (show) words.shift();
		if (!words[0]) continue;
		let tail = input.slice(match.index + match[0].length).trim();
		const showAtEnd = tail === "--show" || tail.endsWith(" --show");
		if (showAtEnd) tail = tail.slice(0, -6).trimEnd();
		if (tail && !/^\[[\s\S]*\]$/.test(tail)) continue;
		const expressions = splitExpressions(tail.slice(1, -1));
		if (!expressions) continue;
		const file = match[1] ?? match[3] ?? match[5] ?? match[6] ?? match[7];
		return { command: words, file, line, expressions, show: show || showAtEnd };
	}
}

function splitExpressions(text: string): string[] | undefined {
	if (!text.trim()) return [];
	const expressions: string[] = [];
	const closers: string[] = [];
	let quote = "";
	let start = 0;
	for (let i = 0; i < text.length; i++) {
		const char = text[i];
		if (quote) {
			if (char === "\\") i++;
			else if (char === quote) quote = "";
		} else if (/^["'`]$/.test(char)) quote = char;
		else if (char === "(") closers.push(")");
		else if (char === "[" || char === "{") closers.push(char === "[" ? "]" : "}");
		else if (char === ")" || char === "]" || char === "}") {
			if (closers.pop() !== char) return;
		} else if (char === "," && !closers.length) {
			expressions.push(text.slice(start, i).trim());
			start = i + 1;
		}
	}
	expressions.push(text.slice(start).trim());
	if (!quote && !closers.length && expressions.every(Boolean)) return expressions;
}

export function isNodeCommand([command, subcommand, ...args]: string[]): boolean {
	if ([subcommand, ...args].some((arg) => /^--(?:inspect|debug)(?:[-_=]|$)/.test(arg ?? ""))) return false;
	const name = basename(command);
	if (["node", "nodejs", "tsx", "ts-node", "vitest", "jest", "mocha"].includes(name)) return true;
	return ["npm", "pnpm", "yarn"].includes(name) && ["test", "t", "run", "run-script"].includes(subcommand);
}

export function inspectorUrl(line: string): string | undefined {
	const url = /^Debugger listening on (ws:\/\/127\.0\.0\.1:(\d{1,5})\/[\da-f-]+)\s*$/i.exec(line);
	if (url && Number(url[2]) > 0 && Number(url[2]) <= 65535) return url[1];
}

function cap(text: string, max: number): string {
	const bytes = Buffer.from(text);
	if (bytes.length <= max) return text;
	let end = max - 3;
	while ((bytes[end] & 0xc0) === 0x80) end--;
	return bytes.subarray(0, end).toString("utf8") + "…";
}

interface Location {
	scriptId: string;
	lineNumber: number;
}

interface Frame {
	callFrameId: string;
	functionName: string;
	url?: string;
	location: Location;
	scopeChain: { type: string; object: { objectId?: string } }[];
}

interface RemoteValue {
	type: string;
	value?: unknown;
	unserializableValue?: string;
	description?: string;
	preview?: { overflow: boolean; properties: { name: string; value?: string; type: string }[] };
}

function formatValue(value?: RemoteValue): string {
	if (!value) return "<unavailable>";
	if (value.unserializableValue) return value.unserializableValue;
	if ("value" in value) return JSON.stringify(value.value) ?? "undefined";
	if (value.preview) {
		const fields = value.preview.properties.map((property) => {
			const text = cap(property.value ?? property.type, 80);
			return `${JSON.stringify(property.name)}: ${property.type === "string" ? JSON.stringify(text) : text}`;
		});
		if (value.preview.overflow) fields.push("…");
		return `{${fields.join(", ")}}`;
	}
	return value.description ?? value.type;
}

function displayUrl(url: string): string {
	try {
		return url.startsWith("file://") ? fileURLToPath(url) : url;
	} catch {
		return url;
	}
}

export interface ProbeSocket {
	send(data: string): void;
	close(): void;
	addEventListener(type: string, listener: (event: Event) => void): void;
}

interface CdpEvent {
	id?: number;
	error?: unknown;
	result?: unknown;
	method?: string;
	params?: unknown;
}

function urlRegex(file: string): string {
	const escape = (part: string) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
	const paths = new Set([file]);
	try {
		paths.add(realpathSync(file));
	} catch {
		// The test may generate this file after launch.
	}
	return "^(" + [...paths].flatMap((path) => [path, pathToFileURL(path).href]).map(escape).join("|") + ")$";
}

export function attachProbe(socket: ProbeSocket, file: string, input: ProbeArgs, claim: () => boolean,
	observed: (text: string) => void, failed: (error: Error) => void): () => void {
	let nextId = 0;
	let breakpointId: string | undefined;
	let closed = false;
	const sourcePattern = urlRegex(file);
	const scripts = new Map<string, string>();
	const requests = new Map<number, (reply?: CdpEvent) => void>();

	function close() {
		if (closed) return;
		closed = true;
		for (const settle of requests.values()) settle();
		requests.clear();
		socket.close();
	}

	function request<T = unknown>(method: string, params?: object): Promise<T> {
		return new Promise((fulfill, reject) => {
			if (closed) {
				reject(new Error("Inspector disconnected."));
				return;
			}
			const id = ++nextId;
			requests.set(id, (reply) => {
				if (reply && !reply.error) fulfill(reply.result as T);
				else reject(new Error(`Inspector could not run ${method}.`));
			});
			socket.send(JSON.stringify({ id, method, params }));
		});
	}

	function fail(error: Error) {
		if (!closed) failed(error);
		close();
	}

	async function capture(frames: Frame[]): Promise<string> {
		const lines = frames.slice(0, 8).map((frame) => {
			const url = displayUrl(frame.url || scripts.get(frame.location.scriptId) || "<unknown>");
			return cap(`  ${frame.functionName || "<anonymous>"} (${url}:${frame.location.lineNumber + 1})`, 180);
		});
		let text = "Call stack:\n" + lines.join("\n") + "\nValues:";
		const frame = frames[0];
		function append(label: string, value: string) {
			text += "\n" + cap(label, 100) + " = " + cap(value, MAX_VALUE_BYTES);
			return Buffer.byteLength(text) < MAX_CAPTURE_BYTES;
		}
		if (input.expressions.length) {
			for (const expression of input.expressions) {
				const value = await request<{ result: RemoteValue; exceptionDetails?: unknown }>("Debugger.evaluateOnCallFrame", {
					callFrameId: frame.callFrameId, expression, silent: true, throwOnSideEffect: true, generatePreview: true,
				});
				if (!append(expression, value.exceptionDetails ? "<evaluation failed or had side effects>" : formatValue(value.result))) break;
			}
		} else {
			const scope = frame.scopeChain.find(({ type }) => type === "local") ??
				frame.scopeChain.find(({ type }) => type === "module" || type === "script");
			const local = scope?.object.objectId;
			if (local) {
				const { result } = await request<{ result: { name: string; value?: RemoteValue }[] }>("Runtime.getProperties", {
					objectId: local, ownProperties: true, generatePreview: true,
				});
				for (const { name, value } of result) if (!append(name, formatValue(value))) break;
			}
		}
		return cap(text, MAX_CAPTURE_BYTES);
	}

	async function pause(params: { reason?: string; hitBreakpoints?: string[]; callFrames: Frame[] }) {
		const [frame] = params.callFrames;
		const atStartLocation = params.reason === "Break on start" && frame &&
			frame.location.lineNumber === input.line - 1 &&
			new RegExp(sourcePattern).test(frame.url || scripts.get(frame.location.scriptId) || "");
		const hit = breakpointId !== undefined && params.hitBreakpoints?.includes(breakpointId);
		if (frame && (hit || atStartLocation) && claim()) {
			observed(await capture(params.callFrames));
			await request("Debugger.resume");
			close();
		} else {
			await request("Debugger.resume");
		}
	}

	socket.addEventListener("open", () => {
		void (async () => {
			await request("Runtime.enable");
			await request("Debugger.enable");
			const breakpoint = await request<{ breakpointId: string }>("Debugger.setBreakpointByUrl", {
				urlRegex: sourcePattern, lineNumber: input.line - 1,
			});
			breakpointId = breakpoint.breakpointId;
			await request("Runtime.runIfWaitingForDebugger");
		})().catch(fail);
	});
	socket.addEventListener("message", (event) => {
		let message: CdpEvent;
		try {
			message = JSON.parse((event as MessageEvent<string>).data);
		} catch {
			return;
		}
		if (message.id !== undefined) {
			const settle = requests.get(message.id);
			requests.delete(message.id);
			settle?.(message);
		} else if (message.method === "Debugger.scriptParsed") {
			const { scriptId, url } = message.params as { scriptId: string; url: string };
			if (url) scripts.set(scriptId, url);
		} else if (message.method === "Debugger.paused") {
			void pause(message.params as Parameters<typeof pause>[0]).catch(fail);
		} else if (message.method === "Runtime.executionContextDestroyed" ||
			message.method === "Runtime.executionContextsCleared") {
			close();
		}
	});
	socket.addEventListener("error", () => fail(new Error("Could not connect to the Node inspector.")));
	socket.addEventListener("close", () => close());
	return close;
}

interface ProbeDependencies {
	spawnChild: typeof spawn;
	connect(url: string): ProbeSocket;
	killGroup(pid: number): void;
}

const dependencies: ProbeDependencies = {
	spawnChild: spawn,
	connect: (url) => new WebSocket(url),
	killGroup: (pid) => process.kill(-pid, "SIGKILL"),
};

export interface ProbeResult {
	observation?: string;
	error?: string;
}

export function runProbe(input: ProbeArgs, cwd: string, timeoutMs: number, signal: AbortSignal,
	deps: ProbeDependencies = dependencies): Promise<ProbeResult> {
	return new Promise((fulfill) => {
		if (signal.aborted) {
			fulfill({ error: "Probe cancelled." });
			return;
		}
		const [command, ...args] = input.command;
		const env: NodeJS.ProcessEnv = { ...process.env, NODE_OPTIONS: [process.env.NODE_OPTIONS, INSPECT].filter(Boolean).join(" ") };
		// A probe launched from a test is a new run, not a recursive node:test worker.
		delete env.NODE_TEST_CONTEXT;
		const child = deps.spawnChild(command, args, {
			cwd, detached: true, stdio: ["ignore", "pipe", "pipe"], env,
		});
		const detach = new Map<string, () => void>();
		let claimed = false;
		let observation: string | undefined;
		let inspectorUnavailable = false;
		let finished = false;
		const abort = () => finish("Probe cancelled.");
		const timer = setTimeout(() => finish(`Probe timed out after ${timeoutMs} ms.`), timeoutMs);

		function finish(error?: string) {
			if (finished) return;
			finished = true;
			clearTimeout(timer);
			signal.removeEventListener("abort", abort);
			for (const close of detach.values()) close();
			try {
				if (child.pid) deps.killGroup(child.pid);
			} catch {
				// The process group may already have exited.
			}
			child.stdout?.destroy();
			child.stderr?.destroy();
			fulfill({ observation, error });
		}

		function readLines(stream: NodeJS.ReadableStream | null, onLine: (line: string) => void) {
			let pending = "";
			stream?.setEncoding("utf8");
			stream?.on("data", (chunk: string) => {
				const lines = (pending + chunk).split("\n");
				pending = (lines.pop() ?? "").slice(0, 1024);
				for (const line of lines) if (!finished) onLine(line);
			});
		}

		function checkBindFailure(line: string) {
			if (/^(?:# )?Starting inspector on 127\.0\.0\.1:0 failed:/.test(line)) inspectorUnavailable = true;
		}
		// node:test forwards successful inspector announcements to stderr and may report
		// startup failures through the test reporter on stdout.
		readLines(child.stdout, checkBindFailure);
		readLines(child.stderr, (line) => {
			checkBindFailure(line);
			const url = inspectorUrl(line);
			if (!url || detach.has(url)) return;
			try {
				detach.set(url, attachProbe(deps.connect(url), resolve(cwd, input.file), input, () => {
					if (claimed) return false;
					claimed = true;
					return true;
				}, (text) => { observation = text; }, (error) => {
					finish(error.message);
				}));
			} catch {
				finish("Could not connect to the Node inspector.");
			}
		});
		child.once("error", () => finish(`Could not start ${command}.`));
		child.once("exit", () => finish(observation ? undefined :
			inspectorUnavailable ? "The Node inspector could not bind to loopback." :
				detach.size ? "The breakpoint was never reached." : "No Node inspector was started."));
		signal.addEventListener("abort", abort, { once: true });
	});
}
