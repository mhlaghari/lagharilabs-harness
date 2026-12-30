/** Pure helpers for /orchestrator: parse the command, read model settings, build each step's prompt. */

export const JOBS = ["planner", "executor", "reviewer", "debugger", "scout", "redteam"] as const;
export type Job = (typeof JOBS)[number];
/** The jobs a plain task runs through, in order. The other jobs run on their own. */
export const PIPELINE: readonly Job[] = ["planner", "executor", "reviewer"];

export type Command =
	| { kind: "setup" }
	| { kind: "status" }
	| { kind: "usage"; job: Job }
	| { kind: "pipeline"; task: string }
	| { kind: "job"; job: Job; task: string };

export function parseArgs(args: string): Command {
	const text = args.trim();
	if (!text) return { kind: "setup" };
	if (text === "status") return { kind: "status" };
	const [first] = text.split(/\s+/);
	const job = JOBS.find(j => j === first);
	if (job) {
		const task = text.slice(first.length).trim();
		return task ? { kind: "job", job, task } : { kind: "usage", job };
	}
	return { kind: "pipeline", task: text };
}

export function isOff(value: unknown): boolean {
	const v = typeof value === "string" ? value.trim().toLowerCase() : "";
	return !v || v === "off" || v === "n/a" || v === "na";
}

/** `provider/model` names a model (the model id may hold more slashes). Anything else names a role. */
export function parseRef(value: string): { provider: string; model: string } | { role: string } {
	const slash = value.indexOf("/");
	return slash > 0 ? { provider: value.slice(0, slash), model: value.slice(slash + 1) } : { role: value };
}

/** The jobs a plain task will run: the pipeline jobs that have a model. */
export function pipelineJobs(models: Partial<Record<string, string>>): Job[] {
	return PIPELINE.filter(job => !isOff(models[job]));
}

interface MessageLike { role?: string; content?: unknown; stopReason?: string }

/** The last assistant reply of a run: its text, and whether the run was stopped or failed. */
export function lastReply(messages: readonly unknown[]): { text: string; aborted: boolean; failed: boolean } {
	const last = [...messages].reverse().find((m): m is MessageLike => (m as MessageLike)?.role === "assistant");
	if (!last) return { text: "", aborted: false, failed: true };
	const blocks = Array.isArray(last.content) ? last.content : [];
	const text = blocks
		.map(b => ((b as { type?: string }).type === "text" ? (b as { text?: string }).text ?? "" : ""))
		.join("\n").trim();
	return { text, aborted: last.stopReason === "aborted", failed: last.stopReason === "error" };
}

/** The ```spec block of a planner reply, or the whole reply when it has none. */
export function extractSpec(text: string): string {
	const match = /```spec[^\n]*\n([\s\S]*?)```/.exec(text);
	return (match ? match[1] : text).trim();
}

export function stepPrompt(job: Job, soul: string, input: { task: string; spec?: string; report?: string }): string {
	const head = `You now act as the ${job} for this one step. Follow these rules for this step only.\n\n${soul.trim()}\n\n---\n`;
	const spec = input.spec ?? input.task;
	if (job === "planner") return `${head}Task from the owner:\n${input.task}\n\nWrite the spec now.`;
	if (job === "executor") return `${head}Spec to carry out:\n${spec}`;
	if (job === "reviewer") {
		return `${head}The executor carried out this spec:\n${spec}\n\n` +
			(input.report ? `Executor report:\n${input.report}\n\n` : "") + "Review the changes against the spec.";
	}
	return `${head}${input.task}`;
}
