import assert from "node:assert/strict";
import { test } from "node:test";
import type { Api, AssistantMessage, Context, Model } from "@earendil-works/pi-ai";
import { consult, type ConsultLog } from "../lib/consult.ts";

const label = "anthropic/review-model";
const privateText = "  Explain this 🙂:\nconst n = 1;\n";
const cloud = { provider: "anthropic", id: "review-model" } as Model<Api>;
const local = { provider: "dgx", id: "local-model" } as Model<Api>;

function fixture() {
	const calls: Context[] = [];
	const editors: string[][] = [];
	const confirmations: unknown[][] = [];
	const displayed: string[][] = [];
	const messages: string[] = [];
	const notices: string[] = [];
	const log: ConsultLog[] = [];
	const state = { confirmed: true, choice: "Add to conversation", authed: true };
	const options: Parameters<typeof consult>[0] = {
		hasUI: true,
		ui: {
			editor: async (title, prefill) => {
				editors.push([title, prefill ?? ""]);
				return privateText;
			},
			confirm: async (...args) => {
				confirmations.push(args);
				return state.confirmed;
			},
			select: async () => state.choice,
			notify: (message) => { notices.push(message); },
		},
		registry: {
			find: (provider, id) => [local, cloud].find((model) => model.provider === provider && model.id === id),
			hasConfiguredAuth: () => state.authed,
			complete: async (_, context) => {
				calls.push(context);
				return { stopReason: "stop", content: [{ type: "text", text: "Consider the invariant." }] } as AssistantMessage;
			},
		},
		config: {},
		review: [local, cloud].map(({ provider, id }) => ({ provider, model: id })),
		localProviders: [local.provider],
		prefill: "Explain this",
		showAnswer: async (model, answer) => { displayed.push([model, answer]); },
		addMessage: (message) => { messages.push(message); },
		log: async (entry) => { log.push(entry); },
	};
	return { options, state, calls, editors, confirmations, displayed, messages, notices, log };
}

test("the disclosure and request use exactly the text returned by the editor", async () => {
	const f = fixture();
	await consult(f.options);
	assert.deepEqual(f.editors, [[`Consult ${label}`, "Explain this"]]);
	assert.deepEqual(f.confirmations, [["Consult", `Send ${[...privateText].length} characters to ${label}?`, {
		blockedKind: "permission",
	}]]);
	assert.equal(f.calls.length, 1);
	assert.deepEqual(f.calls[0], { messages: [{ role: "user", content: privateText, timestamp: f.calls[0].messages[0].timestamp }] });
	assert.deepEqual(f.displayed, [[label, "Consider the invariant."]]);
	assert.deepEqual(f.messages, [`A second opinion from ${label}:\n\nConsider the invariant.`]);
	assert.deepEqual(f.log, [{
		time: f.log[0].time, model: label, charactersSent: [...privateText].length, charactersReceived: 23,
	}]);
});

test("a decline makes no request, annotation or log entry", async () => {
	const f = fixture();
	f.state.confirmed = false;
	await consult(f.options);
	assert.deepEqual(f.calls, []);
	assert.deepEqual(f.messages, []);
	assert.deepEqual(f.log, []);
});

test("local-only review roles refuse before opening the editor", async () => {
	const f = fixture();
	f.options.review = [{ provider: local.provider, model: local.id }];
	await consult(f.options);
	assert.match(f.notices[0], /No cloud model/);
	assert.deepEqual(f.editors, []);
	assert.deepEqual(f.calls, []);
});

test("a configured model overrides the review role and a discarded answer stays out of the conversation", async () => {
	const f = fixture();
	f.options.review = [];
	f.options.config.model = label;
	f.state.choice = "Discard";
	await consult(f.options);
	assert.equal(f.calls.length, 1);
	assert.equal(f.displayed.length, 1);
	assert.deepEqual(f.messages, []);
});

test("headless consult and missing credentials stop before the editor", async () => {
	const headless = fixture();
	headless.options.hasUI = false;
	await consult(headless.options);
	assert.match(headless.notices[0], /requires the TUI/);
	assert.deepEqual(headless.editors, []);
	const unauthenticated = fixture();
	unauthenticated.state.authed = false;
	await consult(unauthenticated.options);
	assert.match(unauthenticated.notices[0], /credentials/);
	assert.deepEqual(unauthenticated.editors, []);
	assert.deepEqual(unauthenticated.calls, []);
});
