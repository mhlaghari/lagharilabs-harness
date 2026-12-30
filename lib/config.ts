/**
 * Layered harness config, composed like a DSH profile. Later layers win:
 *
 *   1. profile patch   env LLH_PROFILE_PATCH (JSON, set by bin/llh from profiles.json)
 *   2. global          ~/.pi/agent/harness.json
 *   3. project         <cwd>/.pi/harness.json
 *   4. run patch       env LLH_PATCH (path to a JSON file, from `llh --patch <file>`)
 *
 * Each extension owns one top-level key. `section()` shallow-merges that key's object
 * across the layers (arrays replace, they do not concatenate). `topValue()` returns the
 * last layer's value for a plain top-level key (roles uses `cloud`, `localProviders`, …).
 *
 * Project trust (Pi 1.6.1 `ctx.isProjectTrusted()`): roles.ts publishes it at session_start as
 * env LLH_PROJECT_TRUSTED ("1" or "0", shared by every extension in the process). When it is "0"
 * the project layer is skipped. Whatever the trust, a project file can never set SENSITIVE keys
 * (cloud access, what counts as local, models, the safety floor, phone access, the worker): a
 * checked-out repo must not grant itself powers. Unset (outside Pi, e.g. `llh --explain`): the
 * project layer is read without its sensitive keys.
 */

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { CONFIG_DIR_NAME, getAgentDir } from "@earendil-works/pi-coding-agent";

type Json = Record<string, unknown>;

export interface Layer {
	source: string;
	data: Json;
}

function isObject(v: unknown): v is Json {
	return typeof v === "object" && v !== null && !Array.isArray(v);
}

function parse(source: string, text: string): Layer | undefined {
	try {
		const data: unknown = JSON.parse(text.replace(/^\uFEFF/, ""));
		if (isObject(data)) return { source, data };
		console.error(`harness config ${source}: not a JSON object`);
	} catch (err) {
		console.error(`harness config ${source}: ${err}`);
	}
	return undefined;
}

function fromFile(path: string): Layer | undefined {
	return existsSync(path) ? parse(path, readFileSync(path, "utf-8")) : undefined;
}

/** Keys a project's .pi/harness.json can never set, trusted or not. */
export const SENSITIVE_KEYS = ["cloud", "localProviders", "roles", "defaultRole", "guards", "phone", "stuntman", "consult", "scope", "orchestrator"];

export interface ProjectLayerStatus {
	path: string;
	status: "used" | "ignored (project not trusted)" | "partly ignored (sensitive keys)";
	ignoredKeys: string[];
}

/** How the project layer was applied, for `llh --explain` and the untrusted-project notice. */
export function projectLayer(cwd: string): ProjectLayerStatus | undefined {
	const path = join(cwd, CONFIG_DIR_NAME, "harness.json");
	const layer = fromFile(path);
	if (!layer) return undefined;
	if (process.env.LLH_PROJECT_TRUSTED === "0") return { path, status: "ignored (project not trusted)", ignoredKeys: Object.keys(layer.data) };
	const ignoredKeys = Object.keys(layer.data).filter((k) => SENSITIVE_KEYS.includes(k));
	return { path, status: ignoredKeys.length ? "partly ignored (sensitive keys)" : "used", ignoredKeys };
}

function projectFile(cwd: string): Layer | undefined {
	if (process.env.LLH_PROJECT_TRUSTED === "0") return undefined;
	const layer = fromFile(join(cwd, CONFIG_DIR_NAME, "harness.json"));
	if (!layer) return undefined;
	const data: Json = {};
	for (const [k, v] of Object.entries(layer.data)) if (!SENSITIVE_KEYS.includes(k)) data[k] = v;
	return { source: layer.source, data };
}

/** The config layers in precedence order (lowest first). */
export function layers(cwd: string): Layer[] {
	const out: (Layer | undefined)[] = [];
	const profilePatch = process.env.LLH_PROFILE_PATCH;
	if (profilePatch) out.push(parse(`profile ${process.env.LLH_PROFILE ?? "?"}`, profilePatch));
	out.push(fromFile(join(getAgentDir(), "harness.json")));
	out.push(projectFile(cwd));
	const runPatch = process.env.LLH_PATCH;
	if (runPatch) out.push(fromFile(runPatch));
	return out.filter((l): l is Layer => l !== undefined);
}

/** Shallow merge of one extension's key across all layers. */
export function section<T extends object>(cwd: string, key: string): Partial<T> {
	let merged: Json = {};
	for (const { data } of layers(cwd)) {
		const value = data[key];
		if (isObject(value)) merged = { ...merged, ...value };
	}
	return merged as Partial<T>;
}

/** The highest layer's value for a plain top-level key. */
export function topValue<T>(cwd: string, key: string): T | undefined {
	let value: unknown;
	for (const { data } of layers(cwd)) if (key in data) value = data[key];
	return value as T | undefined;
}
