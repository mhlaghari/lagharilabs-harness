import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { createInterface } from "node:readline";
import { setTimeout as wait } from "node:timers/promises";
import { parseArgs } from "node:util";
import { createHash } from "node:crypto";
import { localModel, escalationModel } from "../lib/team-model.ts";
import { buildPatch } from "../lib/team-patch.ts";
import { answerJob, roomClient, serverOrigin, withApproval, type Job, type State } from "../lib/team-room.ts";

interface Login { room: string; token: string; member: string; server: string }

const { values } = parseArgs({ options: {
	server: { type: "string", default: "http://127.0.0.1:8780" },
	name: { type: "string", default: "LLH" },
	create: { type: "string" },
	session: { type: "string" },
	file: { type: "string", multiple: true },
	test: { type: "string", multiple: true },
	run: { type: "string" },
	once: { type: "boolean" },
	help: { type: "boolean", short: "h" },
} });

async function main() {
	if (values.help) {
		console.log(`node bin/team.ts [--server http://127.0.0.1:8780] [--create PROJECT] [--name LLH] [--session PRIVATE_FILE]
  [--file adapter.py --test test_adapter.py] [--once | --run VERSION]
Set LLH_MODEL_ID and either --create PROJECT, --session or LLH_TEAM_INVITE. See docs/team.md for local endpoints.
Use a dedicated connector identity. The optional session file contains a private room token.
Mention @planner in chat. Only this terminal can request /run VERSION or /quit.
--run uses an existing session without disconnecting the planner.
--once serves one planning job and exits. Repeated --file and --test paths are relative to cwd.`);
		return;
	}
	const server = serverOrigin(values.server);
	const api = roomClient(server);
	const model = localModel();
	const retry = escalationModel();
	const file = values.session;
	if (values.run !== undefined && (!/^[1-9]\d*$/.test(values.run) || !file || !existsSync(file) || values.once || values.create)) {
		throw new Error("--run VERSION requires an existing private --session.");
	}
	let login: Login;
	if (file && existsSync(file)) {
		if (values.create) throw new Error("Session already exists. Omit --create to reconnect.");
		login = JSON.parse(readFileSync(file, "utf8"));
		if (login.server !== server) throw new Error("Saved connection belongs to a different room server.");
	} else {
		const invite = process.env.LLH_TEAM_INVITE?.trim().split("#join=").at(-1);
		if (!invite && !values.create) throw new Error("Set LLH_TEAM_INVITE, use --create or provide a saved --session.");
		const enrolled = values.create
			? await api<Login & { invite: string }>("rooms", undefined, { title: values.create, name: values.name })
			: await api<Login>("join", undefined, { invite, name: values.name });
		const { room, member, token } = enrolled;
		login = { room, member, token, server };
		if (file) writeFileSync(file, JSON.stringify(login), { flag: "wx", mode: 0o600 });
		if ("invite" in enrolled) console.log("Private invite (keep this link private):", server + "/#join=" + encodeURIComponent(String(enrolled.invite)));
	}
	const { room, member, token } = login;
	if (!/^r_[a-zA-Z0-9_-]+$/.test(room) || !token || !member) throw new Error("Invalid saved session.");
	const memberApi = <T>(path: string, body?: unknown) => api<T>("rooms/" + room + "/" + path, token, body);
	const state = async () => {
		const data = await memberApi<State>("state");
		if (data.me !== member) throw new Error("Room identity changed.");
		return data;
	};
	let stop = false;
	let running: Promise<void> | undefined;
	const quit = () => { stop = true; };
	process.once("SIGINT", quit);
	process.once("SIGTERM", quit);

	async function execute(version: number) {
		if (!values.file?.length || !values.test?.length) throw new Error("Start with --file and --test to enable local patch review.");
		const result = await withApproval(version, state, spec => buildPatch({
			root: process.cwd(), files: values.file!, tests: values.test!, spec,
			ask: model.ask, retryAsk: retry?.ask,
		}));
		if (stop) return;
		let receipt = "No verified patch.";
		if (result.verified && result.patch.trim()) {
			const hash = createHash("sha256").update(result.patch).digest("hex").slice(0, 12);
			const output = room + "-v" + version + "-" + hash + ".patch";
			writeFileSync(output, result.patch, { flag: "wx", mode: 0o600 });
			console.log("Local patch ready for review:", output);
			receipt = "Tests passed on a copy. Patch " + hash + " awaits local review.";
		}
		console.log(result.summary);
		if (values.run && !result.verified) process.exitCode = 1;
		await memberApi("say", { text: "Plan v" + version + " · " + result.attempts + " attempt(s). " + receipt });
	}
	if (values.run !== undefined) {
		await execute(Number(values.run));
		return;
	}
	const existing = (await state()).agents.find(a => a.handle.toLowerCase() === "planner");
	if (existing && (existing.owner !== member || existing.model !== model.id || existing.engine !== "local" ||
		existing.role !== "architect" || existing.handle !== "planner")) throw new Error("The room already has a different planner.");
	const { code } = await memberApi<{ code: string }>("code", {});
	const device = await api<Login>("connect", undefined, {
		code, engines: { local: [{ id: model.id, label: model.id }] }, folders: [],
	});
	const asDevice = <T>(path: string, body: unknown) => api<T>("device/" + path, device.token, body);
	const input = createInterface({ input: process.stdin, terminal: false });
	try {
		if (!existing) await memberApi("agents", {
			handle: "planner", engine: "local", role: "architect", policy: "room",
			instructions: "", model: model.id, folder: null, skills: [],
		});
		console.log("Connected @planner to", room, "via", model.id, "· /run VERSION · /quit");
		if (!values.once) input.on("line", line => {
			if (line.trim() === "/quit") return quit();
			const match = /^\/run ([1-9]\d*)$/.exec(line.trim());
			if (!match || running || stop) return console.log(running ? "Run in progress." : "Use /run VERSION or /quit.");
			running = execute(Number(match[1])).catch(error => {
				console.error("Run stopped:", error.message);
			}).finally(() => { running = undefined; });
		});
		while (!stop) {
			const item = await asDevice<Job>("next", {});
			if (!item.job) { await wait(1000); continue; }
			const { id } = item.job;
			let answer;
			try {
				answer = await answerJob(item, model.id, model.ask);
			} catch {
				answer = { error: "Planner could not answer. Check the local model and request a shorter plan." };
			}
			if (!stop) await asDevice("result", { id, ...answer });
			if (values.once) break;
		}
	} finally {
		stop = true;
		input.close();
		await asDevice("bye", {}).catch(() => {});
		await running;
	}
}

main().catch(error => {
	console.error("Team connector stopped:", error.message);
	process.exitCode = 1;
});
