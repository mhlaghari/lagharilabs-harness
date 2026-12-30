import assert from "node:assert/strict";
import { test } from "node:test";
import {
	applyProofEvent,
	checkManualDone,
	isCheckTask,
	screenTodoReplacement,
	TASK_PROOF_EVENT,
	type ProofEvent,
} from "../lib/task-proof.ts";
import type { Task } from "../lib/tasks.ts";

const DIGEST = "a".repeat(40);
const OTHER = "b".repeat(40);

function task(content: string, status: Task["status"] = "pending"): Task {
	return { content, status, priority: "medium" };
}

test("default off leaves marked completion and replacement untouched", () => {
	const incoming = [task("[check] build", "completed"), task("ordinary", "completed")];
	const screened = screenTodoReplacement(incoming, [], { requested: new Set() });
	assert.deepEqual(screened.todos, incoming);
	assert.deepEqual(screened.blocked, []);
	assert.equal(checkManualDone(incoming, 1, false).blocked, false);
	const pending = [task("[check] build")];
	const outcome = applyProofEvent(pending, new Set(), { kind: "verified", digest: DIGEST, checks: 1 } satisfies ProofEvent);
	assert.equal(outcome.changed, false);
	assert.equal(outcome.todos[0].status, "pending");
	assert.equal(TASK_PROOF_EVENT.length > 0, true);
	assert.equal(isCheckTask("[check] build"), true);
	assert.equal(isCheckTask("build"), false);
});

test("gate blocks marked completion from todowrite and /todos done, keeps pending/in_progress", () => {
	const current = [task("[check] build"), task("ordinary")];
	const incoming = [
		task("[check] build", "completed"),
		task("[check] test", "completed"),
		task("ordinary", "completed"),
	];
	const screened = screenTodoReplacement(incoming, current, {
		requireVerification: true,
		requested: new Set(),
	});
	assert.deepEqual(screened.blocked, ["[check] build", "[check] test"]);
	assert.equal(screened.todos.find((t) => t.content === "[check] build")?.status, "pending");
	assert.equal(screened.todos.find((t) => t.content === "[check] test")?.status, "pending");
	assert.equal(screened.todos.find((t) => t.content === "ordinary")?.status, "completed");
	assert.deepEqual(screened.requested.sort(), ["[check] build", "[check] test"]);

	const inProgress = [task("[check] build", "in_progress")];
	const kept = screenTodoReplacement([task("[check] build", "completed")], inProgress, {
		requireVerification: true,
		requested: new Set(),
	});
	assert.equal(kept.todos[0].status, "in_progress");
	assert.deepEqual(kept.blocked, ["[check] build"]);

	const manual = checkManualDone(current, 1, true);
	assert.equal(manual.blocked, true);
	assert.equal(manual.key, "[check] build");
	assert.equal(checkManualDone(current, 2, true).blocked, false);
});

test("replacement preserves omitted outstanding marked tasks but allows explicit cancel", () => {
	const current = [task("[check] build", "in_progress"), task("[check] test"), task("ordinary")];
	const replaced = screenTodoReplacement([task("ordinary", "completed")], current, {
		requireVerification: true,
		requested: new Set(["[check] test"]),
	});
	assert.deepEqual(replaced.restored, ["[check] build", "[check] test"]);
	assert.equal(replaced.todos.find((t) => t.content === "[check] build")?.status, "in_progress");
	assert.equal(replaced.todos.find((t) => t.content === "[check] test")?.status, "pending");
	assert.deepEqual(replaced.requested, ["[check] test"]);

	const cancelled = screenTodoReplacement([task("[check] build", "cancelled")], current, {
		requireVerification: true,
		requested: new Set(["[check] build", "[check] test"]),
	});
	assert.deepEqual(cancelled.restored, ["[check] test"]);
	assert.deepEqual(cancelled.requested, ["[check] test"]);
});

test("blocked in_progress item becomes pending when another incoming item is active", () => {
	const current = [task("[check] build", "in_progress"), task("ordinary")];
	const screened = screenTodoReplacement([task("[check] build", "completed"), task("ordinary", "in_progress")], current, {
		requireVerification: true,
		requested: new Set(),
	});
	assert.equal(screened.todos.find((t) => t.content === "[check] build")?.status, "pending");
	assert.equal(screened.todos.filter((t) => t.status === "in_progress").length, 1);
});

test("full list reports overflow instead of dropping outstanding marked tasks", () => {
	const current = [task("[check] keep")];
	const incoming = Array.from({ length: 40 }, (_, i) => task(`item ${i}`, i === 0 ? "in_progress" : "pending"));
	const screened = screenTodoReplacement(incoming, current, {
		requireVerification: true,
		requested: new Set(),
	});
	assert.deepEqual(screened.overflow, ["[check] keep"]);
	assert.equal(screened.todos.length, 40);
	assert.equal(screened.todos.some((t) => t.content === "[check] keep"), false);
});

test("marked prefix is case insensitive and explicit pending/in_progress clears requests", () => {
	assert.equal(isCheckTask("[CHECK] Build"), true);
	const current = [task("[CHECK] build")];
	const blocked = screenTodoReplacement([task("[check] build", "completed")], current, {
		requireVerification: true,
		requested: new Set(),
	});
	assert.deepEqual(blocked.blocked, ["[check] build"]);
	assert.deepEqual(blocked.requested, ["[check] build"]);
	for (const status of ["pending", "in_progress"] as const) {
		const cleared = screenTodoReplacement([task("[check] build", status)], current, {
			requireVerification: true,
			requested: new Set(["[check] build"]),
		});
		assert.deepEqual(cleared.requested, []);
		assert.equal(cleared.todos[0].status, status);
	}
});

test("fresh success promotes only requested marked items", () => {
	const todos = [task("[check] build"), task("[check] test"), task("ordinary")];
	const outcome = applyProofEvent(
		todos,
		new Set(["[check] build"]),
		{ kind: "verified", digest: DIGEST, checks: 2 },
		{ requireVerification: true },
	);
	assert.deepEqual(outcome.promoted, ["[check] build"]);
	assert.equal(outcome.todos.find((t) => t.content === "[check] build")?.status, "completed");
	assert.equal(outcome.todos.find((t) => t.content === "[check] test")?.status, "pending");
	assert.equal(outcome.todos.find((t) => t.content === "ordinary")?.status, "pending");
	assert.deepEqual(outcome.requested, []);
});

test("failure, unknown, stale and invalid success reopen marked completed items", () => {
	for (const event of [
		{ kind: "failed", digest: DIGEST },
		{ kind: "unknown", digest: null },
		{ kind: "stale", digest: OTHER },
		{ kind: "verified", digest: null, checks: 2 },
		{ kind: "verified", digest: DIGEST, checks: 0 },
		{ kind: "verified", digest: "short", checks: 3 },
	]) {
		const todos = [task("[check] build", "completed"), task("[check] test", "completed"), task("ordinary", "completed")];
		const outcome = applyProofEvent(todos, new Set(), event, { requireVerification: true });
		assert.deepEqual(outcome.promoted, []);
		assert.deepEqual(outcome.reopened, ["[check] build", "[check] test"]);
		assert.equal(outcome.todos.filter((t) => t.status === "pending").length, 2);
		assert.equal(outcome.todos.find((t) => t.content === "ordinary")?.status, "completed");
	}
});

test("fresh verified item reopens on stale; pending request survives failure until success", () => {
	let state = [task("[check] build"), task("[check] test")];
	let requested = new Set(["[check] build"]);
	let outcome = applyProofEvent(state, requested, { kind: "verified", digest: DIGEST, checks: 1 }, { requireVerification: true });
	state = outcome.todos;
	requested = new Set(outcome.requested);
	assert.equal(state[0].status, "completed");

	outcome = applyProofEvent(state, new Set(["[check] test"]), { kind: "failed", digest: OTHER }, { requireVerification: true });
	state = outcome.todos;
	requested = new Set(outcome.requested);
	assert.equal(state[0].status, "pending");
	assert.deepEqual(outcome.reopened, ["[check] build"]);
	assert.deepEqual([...requested], ["[check] test"]);

	outcome = applyProofEvent(state, requested, { kind: "verified", digest: OTHER, checks: 1 }, { requireVerification: true });
	assert.deepEqual(outcome.promoted, ["[check] test"]);
	assert.equal(outcome.todos[0].status, "pending");
	assert.equal(outcome.todos[1].status, "completed");
});
