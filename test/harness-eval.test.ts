import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { comparePrefix, formatReply, imageBytes, sameToolOrder, startFakeModel, toolNames, toolResultText, type ChatRequest, type Reply } from "../lib/fake-model.ts";
import { NOTE } from "../lib/prune.ts";

const request: ChatRequest = {
	model: "fixture",
	stream: true,
	messages: [{ role: "system", content: "Fixed system prompt" }, { role: "user", content: "Read a file" }],
	tools: [{ function: { name: "read" } }, { function: { name: "bash" } }],
};
const read: Reply = { tool: { name: "read", id: "call_1", args: { path: "read.txt" } } };
const final: Reply = { text: "Done" };

function sse(body: string) {
	assert.ok(body.endsWith("data: [DONE]\n\n"));
	return body.trimEnd().split("\n\n").slice(0, -1).map(line => {
		assert.match(line, /^data: /);
		return JSON.parse(line.slice(6));
	});
}

test("formats OpenAI tool calls, usage and final text for streaming and JSON clients", () => {
	const streaming = formatReply(request, read, "sse");
	assert.equal(streaming.type, "text/event-stream");
	const [start, stop, usage] = sse(streaming.body);
	assert.equal(start.object, "chat.completion.chunk");
	assert.equal(start.model, request.model);
	assert.deepEqual(start.choices[0], {
		index: 0,
		delta: {
			role: "assistant",
			tool_calls: [{ index: 0, id: "call_1", type: "function", function: { name: "read", arguments: '{"path":"read.txt"}' } }],
		},
		finish_reason: null,
	});
	assert.equal(stop.choices[0].finish_reason, "tool_calls");
	assert.equal(usage.usage.total_tokens, usage.usage.prompt_tokens + usage.usage.completion_tokens);

	const text = sse(formatReply(request, final, "text").body);
	assert.equal(text[0].choices[0].delta.content, "Done");
	assert.equal(text[1].choices[0].finish_reason, "stop");
	const json = formatReply({ ...request, stream: false }, final, "json");
	assert.equal(json.type, "application/json");
	assert.deepEqual(JSON.parse(json.body).choices[0], {
		index: 0, message: { role: "assistant", content: "Done" }, finish_reason: "stop",
	});
});

test("loopback fake server captures requests and consumes each provider script independently", async t => {
	const local = "/local/v1/chat/completions";
	const cloud = "/cloud/v1/chat/completions";
	let server;
	try {
		server = await startFakeModel({ [local]: [read, final], [cloud]: [final] });
	} catch (error) {
		const code = (error as NodeJS.ErrnoException).code;
		if (code === "EPERM" || code === "EACCES") {
			t.skip(`sandbox prevents binding 127.0.0.1 (${code})`);
			return;
		}
		throw error;
	}
	t.after(server.close);
	const post = (path: string, body: ChatRequest) => fetch(`http://127.0.0.1:${server.port}${path}`, {
		method: "POST",
		body: JSON.stringify(body),
		headers: { "Content-Type": "application/json" },
		signal: AbortSignal.timeout(2000),
	});
	const first = await post(local, request);
	assert.equal(first.status, 200);
	assert.match(first.headers.get("content-type") ?? "", /^text\/event-stream/);
	assert.equal(sse(await first.text())[0].choices[0].delta.tool_calls[0].id, "call_1");

	const other = { ...request, stream: false };
	const cloudReply = await post(cloud, other);
	assert.equal(cloudReply.status, 200);
	assert.equal((await cloudReply.json()).choices[0].message.content, "Done");

	const second = await post(local, request);
	assert.equal(sse(await second.text())[0].choices[0].delta.content, "Done");
	const extra = await post(local, other);
	assert.equal(extra.status, 400);
	assert.equal(await extra.text(), "Script exhausted");
	assert.deepEqual(server.requests, [
		{ path: local, body: request },
		{ path: cloud, body: other },
		{ path: local, body: request },
		{ path: local, body: other },
	]);
});

test("the synthetic non-local hostname resolves to loopback in the eval child", () => {
	const preload = fileURLToPath(new URL("./fixtures/harness-eval/loopback-dns.cjs", import.meta.url));
	const address = execFileSync(process.execPath, ["--require", preload, "--input-type=module", "-e",
		'import { lookup } from "node:dns"; lookup("llh-eval-cloud.invalid", (error, host) => { if (error) throw error; console.log(host); });',
	], { encoding: "utf8", timeout: 2000 });
	assert.equal(address.trim(), "127.0.0.1");
});

test("tool order requires matching names in order and rejects missing declarations", () => {
	assert.deepEqual(toolNames(request), ["read", "bash"]);
	assert.ok(sameToolOrder(toolNames(request), ["read", "bash"]));
	assert.ok(!sameToolOrder(toolNames(request), ["bash", "read"]));
	assert.ok(!sameToolOrder(toolNames(request), ["read"]));
	assert.ok(!sameToolOrder([], []));
	assert.ok(!sameToolOrder(toolNames({ ...request, tools: [{}] }), [""]));
});

test("prefix comparison checks serialized system, tools and messages and counts UTF-8 bytes", () => {
	const first = { ...request, messages: [{ role: "system", content: "é".repeat(9000) }, request.messages[1]] };
	const second = { ...first, messages: [...first.messages, { role: "tool", content: "file result" }] };
	const bytes = Buffer.byteLength(JSON.stringify({ tools: first.tools, messages: first.messages }).slice(0, -2));
	assert.deepEqual(comparePrefix(first, second), {
		systemIdentical: true, toolsIdentical: true, messagesExtended: true,
		bytes, blocks: Math.floor(bytes / 8192),
	});
	assert.ok(comparePrefix(first, second).blocks >= 2);
	assert.equal(comparePrefix(first, first).messagesExtended, false);
	assert.equal(comparePrefix(first, { ...second, tools: [...request.tools!].reverse() }).toolsIdentical, false);
	assert.equal(comparePrefix(first, { ...second, messages: [{ role: "system", content: "Changed" }, ...second.messages.slice(1)] }).systemIdentical, false);
	assert.equal(comparePrefix(first, { ...second, messages: [second.messages[0], { role: "user", content: "Changed" }, second.messages[2]] }).bytes, 0);
});

test("attributes encoded image bytes and prune notes to individual read results", () => {
	const afterPrune: ChatRequest = {
		...request,
		messages: [
			...request.messages,
			{ role: "tool", tool_call_id: "old", content: NOTE },
			{ role: "assistant", content: null },
			{ role: "tool", tool_call_id: "new", content: "(see attached image)" },
			{ role: "user", content: [{ type: "image_url", image_url: { url: "data:image/png;base64,YWJjZA==" } }] },
		],
	};
	assert.deepEqual(imageBytes(afterPrune, "old"), []);
	assert.deepEqual(imageBytes(afterPrune, "missing"), []);
	assert.deepEqual(imageBytes(afterPrune, "new"), [8]);
	assert.equal(toolResultText(afterPrune, "old"), NOTE);
	assert.equal(toolResultText(afterPrune, "missing"), "");
});
