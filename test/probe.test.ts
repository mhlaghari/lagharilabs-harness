import assert from "node:assert/strict";
import { type ChildProcess, type spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import { attachProbe, inspectorUrl, isNodeCommand, parseProbeArgs, type ProbeArgs, runProbe } from "../lib/probe.ts";

const endpoint = "ws://127.0.0.1:59123/00dbee00-0000-0000-0000-0123456789ab";
const input: ProbeArgs = { command: ["node", "a.test.ts"], file: "a.test.ts", line: 4, expressions: ["count"], show: false };

test("parses quoted Node arguments, file locations, expressions and --show", () => {
	assert.deepEqual(parseProbeArgs('node --test "my test.ts" -- "my test.ts":12 [count, f(1, 2), row["a,b"]] --show'), {
		command: ["node", "--test", "my test.ts"], file: "my test.ts", line: 12,
		expressions: ["count", "f(1, 2)", 'row["a,b"]'], show: true,
	});
	assert.deepEqual(parseProbeArgs("--show npm test -- test/a.ts:3"), {
		command: ["npm", "test"], file: "test/a.ts", line: 3, expressions: [], show: true,
	});
	assert.equal(parseProbeArgs('node a.js -- "folder name/a.js:12"')?.file, "folder name/a.js");
	assert.equal(parseProbeArgs("node test.ts -- test.ts:0"), undefined);
	assert.equal(parseProbeArgs("node a.js && node b.js -- b.js:4"), undefined);
	assert.ok(isNodeCommand(["node", "--test", "a.test.ts"]));
	assert.ok(isNodeCommand(["npm", "test"]));
	assert.ok(!isNodeCommand(["python", "-m", "pytest"]));
	assert.ok(!isNodeCommand(["node", "--inspect-brk=0.0.0.0:9229", "a.js"]));
});

test("parses the ephemeral inspector URL from stderr and accepts loopback only", () => {
	assert.equal(inspectorUrl(`Debugger listening on ${endpoint}\r`), endpoint);
	assert.equal(inspectorUrl(`Debugger listening on ${endpoint.replace("127.0.0.1", "0.0.0.0")}`), undefined);
	assert.equal(inspectorUrl(endpoint), undefined);
	assert.equal(inspectorUrl(`Debugger listening on ${endpoint.replace("59123", "65536")}`), undefined);
});

class FakeSocket extends EventTarget {
	calls: { id: number; method: string; params?: Record<string, unknown> }[] = [];
	closed = false;
	value = 9 as number | string;

	receive(message: object) {
		this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(message) }));
	}

	send(body: string) {
		const call = JSON.parse(body) as FakeSocket["calls"][number];
		this.calls.push(call);
		const result = {
			"Debugger.setBreakpointByUrl": { breakpointId: "bp" },
			"Debugger.evaluateOnCallFrame": { result: { type: typeof this.value, value: this.value } },
			"Runtime.getProperties": { result: [{ name: "count", value: { type: "number", value: 9 } }] },
		}[call.method] ?? {};
		queueMicrotask(() => this.receive({ id: call.id, result }));
	}

	close() { this.closed = true; }
}

const frame = {
	callFrameId: "first", functionName: "testCase", location: { scriptId: "one", lineNumber: 3 },
	scopeChain: [{ type: "local", object: { objectId: "locals" } }],
};

async function fakeCapture(args: ProbeArgs, socket: FakeSocket, frames = [frame]) {
	let capture = "";
	const failed: Error[] = [];
	const close = attachProbe(socket, "/project/a.test.ts", args, () => true,
		(text) => { capture = text; }, (error) => { failed.push(error); });
	try {
		socket.dispatchEvent(new Event("open"));
		await new Promise<void>((resolve) => setImmediate(resolve));
		assert.deepEqual(socket.calls.slice(0, 4).map((call) => call.method), [
			"Runtime.enable", "Debugger.enable", "Debugger.setBreakpointByUrl", "Runtime.runIfWaitingForDebugger",
		]);
		const breakpoint = socket.calls[2].params!;
		assert.equal(breakpoint.lineNumber, args.line - 1);
		assert.match("file:///project/a.test.ts", new RegExp(String(breakpoint.urlRegex)));
		socket.receive({ method: "Debugger.scriptParsed", params: { scriptId: "one", url: "file:///project/a.test.ts" } });
		socket.receive({ method: "Debugger.paused", params: { hitBreakpoints: [], callFrames: [frame] } });
		socket.receive({ method: "Debugger.paused", params: { hitBreakpoints: ["bp"], callFrames: frames } });
		await new Promise<void>((resolve) => setImmediate(resolve));
		assert.deepEqual(failed, []);
		assert.ok(socket.closed);
		assert.equal(socket.calls.at(-1)?.method, "Debugger.resume");
		return capture;
	} finally {
		close();
	}
}

test("resumes the startup pause and captures expressions only at the requested breakpoint", async () => {
	const socket = new FakeSocket();
	const capture = await fakeCapture(input, socket);
	assert.match(capture, /testCase \(\/project\/a\.test\.ts:4\)/);
	assert.match(capture, /count = 9/);
	assert.deepEqual(socket.calls.filter((call) => call.method === "Debugger.evaluateOnCallFrame").map((call) => call.params), [
		{ callFrameId: "first", expression: "count", silent: true, throwOnSideEffect: true, generatePreview: true },
	]);
});

test("gets the local scope's own properties when no expressions are supplied", async () => {
	const socket = new FakeSocket();
	const capture = await fakeCapture({ ...input, expressions: [] }, socket);
	assert.match(capture, /count = 9/);
	assert.deepEqual(socket.calls.find((call) => call.method === "Runtime.getProperties")?.params,
		{ objectId: "locals", ownProperties: true, generatePreview: true });
});

test("caps the stack, individual values and total UTF-8 bytes", async () => {
	const socket = new FakeSocket();
	socket.value = "🌀".repeat(5000);
	const expressions = Array.from({ length: 25 }, (_, i) => `value${i}`);
	const frames = Array.from({ length: 12 }, (_, i) => ({ ...frame, functionName: `frame${i}` }));
	const capture = await fakeCapture({ ...input, expressions }, socket, frames);
	assert.equal((capture.match(/  frame\d+/g) ?? []).length, 8);
	assert.ok(Buffer.byteLength(capture) <= 2048);
	assert.ok(!capture.includes("\uFFFD"));
	assert.ok(Buffer.byteLength(capture.split("\n").find((line) => line.startsWith("value0"))!.split(" = ")[1]) <= 256);
	assert.ok(socket.calls.filter((call) => call.method === "Debugger.evaluateOnCallFrame").length < expressions.length);
});

test("timeout and shutdown both kill the child process group and close inspector sockets", async () => {
	for (const shouldAbort of [false, true]) {
		const socket = new FakeSocket();
		const child = Object.assign(new EventEmitter(), { pid: 321, stderr: new PassThrough() });
		const killed: number[] = [];
		const controller = new AbortController();
		const run = runProbe(input, "/project", shouldAbort ? 1000 : 20, controller.signal, {
			spawnChild: ((command, args, opts) => {
				assert.equal(command, "node");
				assert.deepEqual(args, ["a.test.ts"]);
				assert.equal(opts?.detached, true);
				assert.match(opts?.env?.NODE_OPTIONS ?? "", /--inspect-brk=127\.0\.0\.1:0$/);
				return child as unknown as ChildProcess;
			}) as typeof spawn,
			connect: (url) => { assert.equal(url, endpoint); return socket; },
			killGroup: (pid) => { killed.push(pid); },
		});
		child.stderr.write("Debugg");
		child.stderr.write(`er listening on ${endpoint}\n`);
		if (shouldAbort) controller.abort();
		const result = await run;
		assert.match(result.error ?? "", shouldAbort ? /cancelled/ : /timed out/);
		assert.deepEqual(killed, [321]);
		assert.ok(socket.closed);
	}
});

test("captures a real Node test process, when loopback inspector is available", async (t) => {
	const cwd = mkdtempSync(join(tmpdir(), "llh-probe-"));
	try {
		writeFileSync(join(cwd, "a.test.ts"),
			'import { test } from "node:test";\ntest("example", () => {\n\tconst count = 41;\n\tif (count !== 42) throw new Error("test failed");\n});\n');
		const result = await runProbe({ ...input, command: [process.execPath, "--test", input.file] },
			cwd, 5000, new AbortController().signal);
		if (result.error === "The Node inspector could not bind to loopback.") {
			t.skip("Node inspector cannot bind to loopback in this environment");
			return;
		}
		assert.equal(result.error, undefined);
		assert.match(result.observation ?? "", /a\.test\.ts:4/);
		assert.match(result.observation ?? "", /count = 41/);
	} finally {
		rmSync(cwd, { recursive: true, force: true });
	}
});
