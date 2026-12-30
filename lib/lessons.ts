/**
 * Pure opt-in lesson tracking: count allowlisted edit-tool failures and
 * successful recoveries since the last fresh verification, and surface one
 * candidate lesson only after a verified recovery.
 */

import { parseProofEvent } from "./task-proof.ts";

export const ALLOWED_LESSON_TOOLS = ["edit", "write"] as const;
export const MAX_LESSON_FAILURES = 20;

export interface LessonCandidate {
	tool: string;
	failures: number;
	digest: string;
	project: string;
}

export interface LessonTracker {
	project: string;
	tools: Map<string, { failures: number; recovered: boolean }>;
	candidate?: LessonCandidate;
}

export function createLessonTracker(project = ""): LessonTracker {
	return { project, tools: new Map() };
}

export function resetLessonTracker(tracker: LessonTracker, project = tracker.project): void {
	tracker.project = project;
	tracker.tools.clear();
	tracker.candidate = undefined;
}

export function isAllowedLessonTool(name: string): boolean {
	return (ALLOWED_LESSON_TOOLS as readonly string[]).includes(name);
}

export function clearLessonCandidate(tracker: LessonTracker): void {
	tracker.candidate = undefined;
}

/** Any tool result clears the pending candidate; only allowlisted names are counted. */
export function recordLessonToolResult(tracker: LessonTracker, toolName: string, isError: boolean): boolean {
	tracker.candidate = undefined;
	if (!isAllowedLessonTool(toolName)) return false;
	const state = tracker.tools.get(toolName) ?? { failures: 0, recovered: false };
	if (isError) {
		state.failures = Math.min(MAX_LESSON_FAILURES, state.failures + 1);
		state.recovered = false;
	} else {
		state.recovered = state.failures >= 2;
	}
	tracker.tools.set(toolName, state);
	return true;
}

/**
 * Apply a proof event. Non-verified events drop the candidate; a fresh
 * verified digest turns a recovered >=2-failure tool into the candidate,
 * then resets the counters for the next verification window.
 */
export function applyLessonProof(tracker: LessonTracker, raw: unknown): LessonCandidate | undefined {
	const event = parseProofEvent(raw);
	if (!event) return undefined;
	if (event.kind !== "verified") {
		tracker.candidate = undefined;
		return undefined;
	}
	let best: { tool: string; failures: number } | undefined;
	for (const tool of ALLOWED_LESSON_TOOLS) {
		const state = tracker.tools.get(tool);
		if (!state || !state.recovered || state.failures < 2) continue;
		if (!best || state.failures > best.failures) best = { tool, failures: state.failures };
	}
	tracker.tools.clear();
	tracker.candidate = best
		? { tool: best.tool, failures: best.failures, digest: event.digest, project: tracker.project }
		: undefined;
	return tracker.candidate;
}

export function lessonNotice(candidate: LessonCandidate): string {
	return `Recovered after ${candidate.failures} ${candidate.tool} errors. /memory lesson <what worked>`;
}

export function lessonNote(candidate: LessonCandidate, text: string): string {
	return `After ${candidate.failures} ${candidate.tool} errors (checks passed ${candidate.digest.slice(0, 7)}): ${text.trim()}`;
}
