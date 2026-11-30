/** Which models count as yours. The cloud switch (roles.ts) and vault recall (vault.ts) rely on it. */

import { topValue } from "./config.ts";

export const DEFAULT_LOCAL_PROVIDERS = ["ollama", "llama.cpp", "lmstudio", "mlx", "vllm"];

export function isLocal(provider: string, localProviders: readonly string[], baseUrl?: string): boolean {
	const p = provider.toLowerCase();
	return p.startsWith("llama") || localProviders.some((l) => l.toLowerCase() === p) ||
		/^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?:[:/]|$)/i.test(baseUrl ?? "");
}

export function isLocalModel(cwd: string, model: { provider: string; baseUrl?: string }): boolean {
	return isLocal(model.provider, topValue<string[]>(cwd, "localProviders") ?? DEFAULT_LOCAL_PROVIDERS, model.baseUrl);
}
