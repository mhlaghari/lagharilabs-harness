import { createServer } from "node:http";

interface Message {
	role: string;
	content?: string | { type: string; text?: string; image_url?: { url: string } }[] | null;
	tool_call_id?: string;
}

export interface ChatRequest {
	model: string;
	stream?: boolean;
	messages: Message[];
	tools?: { function?: { name: string }; name?: string }[];
}

export interface CapturedRequest {
	path: string;
	body: ChatRequest;
}

export type Reply =
	| { text: string }
	| { tool: { id: string; name: string; args: Record<string, unknown> } };

export function formatReply(request: ChatRequest, reply: Reply, id: string) {
	const tool = "tool" in reply ? {
		id: reply.tool.id,
		type: "function",
		function: { name: reply.tool.name, arguments: JSON.stringify(reply.tool.args) },
	} : undefined;
	const message = tool ? { tool_calls: [tool] } : { content: "text" in reply ? reply.text : "" };
	const usage = { prompt_tokens: 16, completion_tokens: 1, total_tokens: 17 };
	const finish_reason = tool ? "tool_calls" : "stop";
	const envelope = { id, created: 0, model: request.model };

	if (!request.stream) {
		return {
			type: "application/json",
			body: JSON.stringify({
				...envelope, object: "chat.completion", usage,
				choices: [{ index: 0, message: { role: "assistant", content: null, ...message }, finish_reason }],
			}),
		};
	}

	const delta = tool ? { tool_calls: [{ index: 0, ...tool }] } : message;
	const chunk = { ...envelope, object: "chat.completion.chunk" };
	const events = [
		{ ...chunk, choices: [{ index: 0, delta: { role: "assistant", ...delta }, finish_reason: null }] },
		{ ...chunk, choices: [{ index: 0, delta: {}, finish_reason }] },
		{ ...chunk, choices: [], usage },
	];
	return {
		type: "text/event-stream",
		body: events.map(event => `data: ${JSON.stringify(event)}\n\n`).join("") + "data: [DONE]\n\n",
	};
}

export async function startFakeModel(scripts: Readonly<Record<string, readonly Reply[]>>) {
	const routes = new Map(Object.entries(scripts).map(([path, replies]) => [path, [...replies]]));
	const requests: CapturedRequest[] = [];
	const server = createServer(async (req, res) => {
		const path = req.url ?? "";
		const replies = routes.get(path);
		if (req.method !== "POST" || !replies) {
			res.writeHead(404).end();
			return;
		}
		try {
			let raw = "";
			req.setEncoding("utf8");
			for await (const chunk of req) raw += chunk;
			const body = JSON.parse(raw) as ChatRequest;
			if (typeof body?.model !== "string" || !Array.isArray(body.messages)) {
				res.writeHead(400).end("Expected a chat completion request");
				return;
			}
			requests.push({ path, body });
			const reply = replies.shift();
			if (!reply) {
				res.writeHead(400).end("Script exhausted");
				return;
			}
			const response = formatReply(body, reply, `chatcmpl-eval-${requests.length}`);
			res.writeHead(200, { "Content-Type": response.type }).end(response.body);
		} catch {
			res.writeHead(400).end("Invalid chat completion request");
		}
	});

	const port = await new Promise<number>((resolve, reject) => {
		server.once("error", reject);
		server.listen(0, "127.0.0.1", () => {
			server.off("error", reject);
			const address = server.address();
			if (!address || typeof address === "string") throw new Error("Expected a TCP address");
			resolve(address.port);
		});
	});

	return {
		port,
		requests,
		close: () => new Promise<void>((resolve, reject) => {
			server.close(error => error ? reject(error) : resolve());
			server.closeAllConnections();
		}),
	};
}

export function toolNames(request: ChatRequest): string[] {
	return (request.tools ?? []).map(tool => tool.function?.name ?? tool.name ?? "");
}

export function sameToolOrder(actual: readonly string[], expected: readonly string[]): boolean {
	return actual.length > 0 && actual.length === expected.length &&
		actual.every((name, index) => Boolean(name) && name === expected[index]);
}

export function comparePrefix(first: ChatRequest, second: ChatRequest) {
	const system = (request: ChatRequest) => request.messages.filter(message =>
		message.role === "system" || message.role === "developer");
	const systemIdentical = system(first).length > 0 && JSON.stringify(system(first)) === JSON.stringify(system(second));
	const toolsIdentical = toolNames(first).length > 0 && JSON.stringify(first.tools) === JSON.stringify(second.tools);
	const messagesExtended = first.messages.length < second.messages.length &&
		JSON.stringify(first.messages) === JSON.stringify(second.messages.slice(0, first.messages.length));
	// Measure a JSON serialization with the fixed tool block first, then messages
	// (which include the system prompt). Omit the closing array and object delimiters.
	const bytes = systemIdentical && toolsIdentical && messagesExtended
		? Buffer.byteLength(JSON.stringify({ tools: first.tools, messages: first.messages }).slice(0, -2))
		: 0;
	return { systemIdentical, toolsIdentical, messagesExtended, bytes, blocks: Math.floor(bytes / (4 * 2048)) };
}

export function imageBytes(request: ChatRequest, toolCallId: string): number[] {
	// OpenAI completions carries read images in a synthetic user message after
	// the tool result. Each scripted reply issues one read, so no results share it.
	const index = request.messages.findIndex(message => message.role === "tool" && message.tool_call_id === toolCallId);
	if (index < 0) return [];
	const next = request.messages[index + 1];
	const attachment = next?.role === "assistant" && next.content === "I have processed the tool results."
		? request.messages[index + 2] : next;
	if (attachment?.role !== "user" || !Array.isArray(attachment.content)) return [];
	return attachment.content.filter(block => block.type === "image_url").map(block => {
		const data = /^data:image\/[^;]+;base64,([A-Za-z0-9+/]+=*)$/.exec(block.image_url?.url ?? "");
		return data ? Buffer.byteLength(data[1]) : Infinity;
	});
}

export function toolResultText(request: ChatRequest, toolCallId: string): string {
	const content = request.messages.find(message => message.role === "tool" && message.tool_call_id === toolCallId)?.content;
	return typeof content === "string" ? content : (content ?? []).map(block => block.text ?? "").join("\n");
}
