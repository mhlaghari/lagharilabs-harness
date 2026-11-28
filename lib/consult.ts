import type { Api, Context, Model } from "@earendil-works/pi-ai";
import type { ExtensionUIContext, ModelRegistry } from "@earendil-works/pi-coding-agent";

interface Candidate {
	provider: string;
	model: string;
}

export interface ConsultConfig {
	model?: string;
}

export const DEFAULT_REVIEW_MODELS: readonly Candidate[] = [
	{ provider: "openai-codex", model: "gpt-5.4-codex" },
	{ provider: "anthropic", model: "claude-sonnet-4-6" },
	{ provider: "ollama", model: "qwen3.8:27b-mlx" },
];

export const DEFAULT_LOCAL_PROVIDERS = ["ollama", "llama.cpp", "lmstudio", "mlx", "vllm"];

export interface ConsultLog {
	time: string;
	model: string;
	charactersSent: number;
	charactersReceived: number;
}

interface ConsultOptions {
	hasUI: boolean;
	ui: Pick<ExtensionUIContext, "editor" | "confirm" | "select" | "notify">;
	registry: Pick<ModelRegistry, "find" | "hasConfiguredAuth" | "complete">;
	config: ConsultConfig;
	review: readonly Candidate[];
	localProviders: readonly string[];
	prefill: string;
	showAnswer(model: string, answer: string): Promise<void>;
	addMessage(message: string): void;
	log(entry: ConsultLog): Promise<void>;
	signal?: AbortSignal;
}

function isLocal(provider: string, localProviders: readonly string[], model?: Model<Api>): boolean {
	const name = provider.toLowerCase();
	return name.startsWith("llama") || localProviders.some((local) => name === local.toLowerCase()) ||
		/^(?:https?:\/\/)(?:localhost|127\.0\.0\.1|\[::1\])(?:[:/]|$)/i.test(model?.baseUrl ?? "");
}

export async function consult(options: ConsultOptions): Promise<void> {
	const { ui, registry } = options;
	if (!options.hasUI) {
		ui.notify("/consult requires the TUI.", "warning");
		return;
	}

	let destination: Candidate | undefined;
	let model: Model<Api> | undefined;
	if (options.config.model !== undefined) {
		const match = /^([^/\s]+)\/(\S+)$/.exec(options.config.model);
		if (!match) {
			ui.notify("Set consult.model to provider/model.", "error");
			return;
		}
		destination = { provider: match[1], model: match[2] };
		model = registry.find(destination.provider, destination.model);
	} else {
		for (const candidate of options.review) {
			if (isLocal(candidate.provider, options.localProviders)) continue;
			model = registry.find(candidate.provider, candidate.model);
			if (isLocal(candidate.provider, options.localProviders, model)) continue;
			destination = candidate;
			break;
		}
	}
	if (!destination) {
		ui.notify("No cloud model in roles.review. Set consult.model or add a cloud review model.", "warning");
		return;
	}

	const label = `${destination.provider}/${destination.model}`;
	if (!model || !registry.hasConfiguredAuth(model)) {
		ui.notify(`Cannot resolve ${label} or its credentials. Check the model ID and sign in with /login.`, "error");
		return;
	}

	const text = await ui.editor(`Consult ${label}`, options.prefill);
	if (!text?.trim() || options.signal?.aborted) return;
	const count = (value: string) => Array.from(value).length;
	const charactersSent = count(text);
	const confirmed = await ui.confirm("Consult", `Send ${charactersSent} characters to ${label}?`, {
		blockedKind: "permission",
	});
	if (!confirmed || options.signal?.aborted) return;

	const context: Context = { messages: [{ role: "user", content: text, timestamp: Date.now() }] };
	let answer = "";
	let failed = false;
	try {
		const response = await registry.complete(model, context, { maxRetries: 0, signal: options.signal });
		failed = response.stopReason === "error" || response.stopReason === "aborted";
		answer = response.content.flatMap((item) => item.type === "text" ? [item.text] : []).join("\n");
	} catch {
		failed = true;
	}
	try {
		await options.log({ time: new Date().toISOString(), model: label, charactersSent, charactersReceived: count(answer) });
	} catch {
		ui.notify("Could not write the consult log.", "warning");
	}
	if (options.signal?.aborted) return;
	if (failed || !answer.trim()) {
		ui.notify(`No answer from ${label}. Check the provider connection and credentials.`, "error");
		return;
	}

	await options.showAnswer(label, answer);
	const choice = await ui.select(`Second opinion from ${label}`, ["Add to conversation", "Discard"]);
	if (choice === "Add to conversation" && !options.signal?.aborted) {
		options.addMessage(`A second opinion from ${label}:\n\n${answer}`);
	}
}
