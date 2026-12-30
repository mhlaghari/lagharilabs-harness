import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { approved, answerJob, roomClient, serverOrigin, splitAnswer, withApproval, type State } from "../lib/team-room.ts";

function state(approvals = ["Service", "App"]): State {
	return {
		me: "LLH", members: ["LLH", "Service", "App"].map(name => ({ name })),
		agents: [{ handle: "planner", role: "architect", model: "local", engine: "local", owner: "LLH" }],
		spec: { status: "approved", version: 3, body: "use job_id", approvals },
	};
}

test("the room planner needs two other members on the exact current version", () => {
	for (const voters of [["LLH", "App"], ["app", "App"], ["Service", "planner"], ["App", "unknown"], []]) {
		assert.throws(() => approved(state(voters), 3));
	}
	assert.throws(() => approved(state(), 2));
	assert.equal(approved(state(), 3).body, "use job_id");
});

test("recheck after inference discards a patch when approval, version or contents changed", async () => {
	for (const change of [{ version: 4 }, { body: "use id" }, { status: "replaced" }, { approvals: ["Service"] }]) {
		const current = state();
		await assert.rejects(withApproval(3, async () => current, async body => {
			assert.equal(body, "use job_id");
			Object.assign(current.spec!, change);
			return "patch";
		}));
	}
	await assert.rejects(withApproval(3, async () => state([]), async () => assert.fail("unexpected build")), /approvals/);
});

test("mentions stay inert, incomplete specs fail, and agent relays cannot propose plans", async () => {
	const response = "Check @app\n<<<SPEC\nask @service\nSPEC>>>";
	assert.deepEqual(splitAnswer(response, true), { body: "Check ＠app", spec: "ask ＠service" });
	assert.throws(() => splitAnswer("<<<SPEC\ncut", true));
	assert.throws(() => splitAnswer("<<<SPEC\n\nSPEC>>>", true));
	const reply = await answerJob({
		job: { id: 1, hop: 1, request: "draft a spec" },
		agent: { handle: "planner", model: "tiny", engine: "local" },
		context: { spec: null, messages: [{ who: "A", body: "one" }, { who: "B", body: "two" }], sources: [] },
	}, "tiny", async (_, prompt) => {
		assert.ok(prompt.includes("[A] one") && prompt.includes("[B] two"));
		return response;
	});
	assert.ok(!("spec" in reply));
	await assert.rejects(answerJob({ job: null }, "tiny", async () => assert.fail()));
});

test("the planner can propose a structured spec from chat without triggering more agents", async () => {
	const result = await answerJob({
		job: { id: 2, hop: 0, request: "write the plan" },
		agent: { handle: "planner", model: "tiny", engine: "local" },
		context: { spec: null, messages: [], sources: [] },
	}, "tiny", async (_, prompt, format) => {
		assert.equal(format, "meeting");
		assert.ok(prompt.endsWith("write the plan"));
		return JSON.stringify({ body: "Ask @service", spec: "Read job_id" });
	});
	assert.deepEqual(result, { body: "Ask ＠service", spec: "Read job_id" });
});

test("room requests stay on the chosen private origin, including redirects", async t => {
	for (const bad of ["https://example.com", "http://a.ts.net", "http://user@localhost", "http://localhost/q"]) {
		assert.throws(() => serverOrigin(bad));
	}
	assert.equal(serverOrigin("https://project.team.ts.net/"), "https://project.team.ts.net");
	let count = 0;
	const server = createServer((req, res) => {
		count++;
		assert.equal(req.headers.authorization, "Bearer test");
		res.writeHead(302, { location: "/other" }).end();
	});
	server.listen(0, "127.0.0.1");
	await once(server, "listening");
	t.after(() => { server.close(); });
	const address = server.address();
	assert.ok(address && typeof address !== "string");
	const client = roomClient("http://127.0.0.1:" + address.port);
	await assert.rejects(client("rooms", "test"));
	assert.equal(count, 1);
});
