import assert from "node:assert/strict";
import { test } from "node:test";
import {
	applyLessonProof,
	createLessonTracker,
	isAllowedLessonTool,
	lessonNote,
	lessonNotice,
	MAX_LESSON_FAILURES,
	recordLessonToolResult,
	resetLessonTracker,
} from "../lib/lessons.ts";

const digest = "abc1234" + "0".repeat(33);
const verified = { kind: "verified", digest, checks: 2 };
const project = "/proj";

function recovered(tool = "edit", count = 2) {
	const tracker = createLessonTracker(project);
	for (let i = 0; i < count; i++) recordLessonToolResult(tracker, tool, true);
	recordLessonToolResult(tracker, tool, false);
	return tracker;
}

test("allowlists only edit tools and ignores other tool results", () => {
	assert.equal(isAllowedLessonTool("edit"), true);
	assert.equal(isAllowedLessonTool("write"), true);
	assert.equal(isAllowedLessonTool("bash"), false);
	const tracker = createLessonTracker(project);
	for (let i = 0; i < 4; i++) {
		assert.equal(recordLessonToolResult(tracker, "bash", true), false);
	}
	assert.equal(recordLessonToolResult(tracker, "bash", false), false);
	assert.equal(applyLessonProof(tracker, verified), undefined);
});

test("offers one candidate after two failures, a recovery, and a fresh verified digest", () => {
	const tracker = createLessonTracker(project);
	recordLessonToolResult(tracker, "edit", true);
	recordLessonToolResult(tracker, "edit", true);
	recordLessonToolResult(tracker, "edit", false);
	assert.equal(applyLessonProof(tracker, { kind: "stale", digest }), undefined);
	const candidate = applyLessonProof(tracker, verified);
	assert.ok(candidate);
	assert.equal(candidate.tool, "edit");
	assert.equal(candidate.failures, 2);
	assert.equal(candidate.digest, digest);
	assert.equal(candidate.project, project);
	assert.equal(tracker.candidate, candidate);
	assert.equal(lessonNotice(candidate), "Recovered after 2 edit errors. /memory lesson <what worked>");
	// Counters reset at the fresh verification: no duplicate candidate/notice.
	assert.equal(applyLessonProof(tracker, verified), undefined);
	assert.equal(tracker.candidate, undefined);
});

test("requires failures and success for the same tool", () => {
	const tracker = createLessonTracker(project);
	recordLessonToolResult(tracker, "edit", true);
	recordLessonToolResult(tracker, "write", true);
	recordLessonToolResult(tracker, "edit", false);
	recordLessonToolResult(tracker, "write", false);
	assert.equal(applyLessonProof(tracker, verified), undefined);
	const three = createLessonTracker(project);
	for (let i = 0; i < 3; i++) recordLessonToolResult(three, "write", true);
	recordLessonToolResult(three, "write", false);
	const candidate = applyLessonProof(three, verified);
	assert.equal(candidate?.tool, "write");
	assert.equal(candidate?.failures, 3);
	assert.equal(lessonNotice(candidate!), "Recovered after 3 write errors. /memory lesson <what worked>");
	assert.equal(lessonNote(candidate!, "fix imports"), "After 3 write errors (checks passed abc1234): fix imports");
});

test("a later failure cancels an earlier recovery", () => {
	const tracker = recovered();
	recordLessonToolResult(tracker, "edit", true);
	assert.equal(applyLessonProof(tracker, verified), undefined);
});

test("further tool activity and non-verified proof events remove the candidate", () => {
	const active = recovered();
	assert.ok(applyLessonProof(active, verified));
	recordLessonToolResult(active, "read", false);
	assert.equal(active.candidate, undefined);

	const stale = recovered();
	assert.ok(applyLessonProof(stale, verified));
	applyLessonProof(stale, { kind: "stale", digest });
	assert.equal(stale.candidate, undefined);

	const failed = recovered();
	assert.ok(applyLessonProof(failed, verified));
	applyLessonProof(failed, { kind: "failed" });
	assert.equal(failed.candidate, undefined);

	const unknown = recovered();
	assert.ok(applyLessonProof(unknown, verified));
	applyLessonProof(unknown, { kind: "unknown" });
	assert.equal(unknown.candidate, undefined);
});

test("invalid proof payloads are ignored and verification requires a real digest", () => {
	const tracker = recovered();
	assert.equal(applyLessonProof(tracker, { kind: "verified", digest: "short", checks: 1 }), undefined);
	assert.equal(applyLessonProof(tracker, { nope: true }), undefined);
	const candidate = applyLessonProof(tracker, verified);
	assert.ok(candidate);
	assert.equal(applyLessonProof(tracker, null), undefined);
	assert.equal(tracker.candidate, candidate);
});

test("failure counters are capped and reset clears state", () => {
	const tracker = createLessonTracker(project);
	for (let i = 0; i < MAX_LESSON_FAILURES + 25; i++) recordLessonToolResult(tracker, "edit", true);
	recordLessonToolResult(tracker, "edit", false);
	const candidate = applyLessonProof(tracker, verified);
	assert.equal(candidate?.failures, MAX_LESSON_FAILURES);
	assert.ok(lessonNotice(candidate!).startsWith(`Recovered after ${MAX_LESSON_FAILURES} edit errors.`));

	resetLessonTracker(tracker, "/other");
	assert.equal(tracker.project, "/other");
	assert.equal(tracker.candidate, undefined);
	assert.equal(applyLessonProof(tracker, verified), undefined);
});

test("formats caller-supplied notes with a short digest prefix and ignores leading whitespace", () => {
	const tracker = recovered();
	const candidate = applyLessonProof(tracker, verified);
	assert.ok(candidate);
	assert.equal(
		lessonNote(candidate, "  run the formatter after editing imports  "),
		"After 2 edit errors (checks passed abc1234): run the formatter after editing imports",
	);
});
