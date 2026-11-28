import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { test, type TestContext } from "node:test";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import extension from "../extensions/scope.ts";
import { activeTargets, approve, checkTarget, findingIssues, hostsForId, logDecision, planCommand, scopeEnabled, staticTools, type Target } from "../lib/scope.ts";

const now = new Date("2026-11-27T23:59:59Z");
const lab: Target = { id: "lab", hosts: ["app.example.test", "*.dev.example.test"], cidrs: ["192.0.2.0/24", "2001:db8::/64"], prod: false, expires: "2026-11-27", repos: [] };
const dns = async () => ["192.0.2.7", "2001:db8::1"];
const bin = resolve("bin/sec");
const plan = (command: string, targets = [lab]) => planCommand(command, targets, bin, p => resolve(p), dns);
function temp(t: TestContext) {
	const dir = mkdtempSync(join(tmpdir(), "llh-scope-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	return dir;
}

test("scope expires at the end of its UTC date and malformed grants fail closed", t => {
	const path = join(temp(t), "llh-scope.json");
	assert.deepEqual(activeTargets(path, now), []);
	const put = (targets: unknown) => writeFileSync(path, JSON.stringify({ targets }));
	put([lab, { ...lab, id: "old", expires: "2026-11-26" }]);
	assert.deepEqual(activeTargets(path, now), [lab]);
	assert.deepEqual(activeTargets(path, new Date("2026-11-28T00:00:00Z")), []);
	for (const bad of [{ expires: "2026-02-30" }, { prod: "false" }, { hosts: "*" }, { hosts: ["*"] }, { cidrs: ["::/200"] }]) {
		put([{ ...lab, ...bad }]);
		assert.throws(() => activeTargets(path, now));
	}
	put([lab, lab]);
	assert.throws(() => activeTargets(path, now));
});

test("scope matches full hosts, wildcard boundaries and whole IPv4 or IPv6 prefixes", async () => {
	for (const arg of ["APP.EXAMPLE.TEST.", "x.dev.example.test", "192.0.2.7", "192.0.2.0/25", "2001:db8::3", "2001:db8::/80"]) {
		assert.deepEqual((await checkTarget(arg, [lab], dns)).ids, ["lab"]);
	}
	for (const bad of ["bad.test", "dev.example.test", "xdev.example.test", "192.0.2.0/23", "198.51.100.7", "2001:db8:1::1", "localhost", "::1"]) {
		await assert.rejects(checkTarget(bad, [lab], async () => assert.fail("out-of-scope DNS lookup")));
	}
	await assert.rejects(checkTarget("app.example.test", [lab], async () => ["192.0.2.8", "198.51.100.7"]), /outside/i);
	await assert.rejects(checkTarget("app.example.test", [lab], async () => []));
	await assert.rejects(checkTarget("app.example.test", [], dns), /expired/);
});

test("loopback needs a specific grant even when DNS or a broad CIDR matches", async () => {
	const any = { ...lab, cidrs: ["0.0.0.0/0", "::/0"] };
	for (const ip of ["127.0.2.1", "::1", "::ffff:127.0.0.1"]) {
		await assert.rejects(checkTarget(ip, [any], dns), /loopback/i);
		await assert.rejects(checkTarget(lab.hosts[0], [any], async () => [ip]), /loopback/i);
	}
	assert.ok(await checkTarget("127.7.0.1", [{ ...lab, cidrs: ["127.0.0.0/8"] }], dns));
	assert.ok(await checkTarget("localhost", [{ ...lab, hosts: ["localhost"], cidrs: [] }], async () => ["::1"]));
});

test("HEAD and DNS pin checked addresses and deny alternate destinations and shell execution", async () => {
	const head = await plan("curl -I https://app.example.test/status");
	assert.ok(head.argv.includes("app.example.test:443:192.0.2.7"));
	assert.ok(head.argv.includes("--disable"));
	assert.ok((await plan("curl -I 'https://app.example.test/status?brief=1'")).argv.includes("https://app.example.test/status?brief=1"));
	assert.ok((await plan("nslookup app.example.test 192.0.2.4")).argv.includes("192.0.2.4"));
	assert.ok(head.argv.includes("--noproxy"));
	assert.ok((await plan("dig @192.0.2.4 app.example.test AAAA")).argv.includes("@192.0.2.4"));
	for (const cmd of ["curl -I https://bad.test/", "curl -I https://app.example.test@bad.test/", "curl -I https://app.example.test/ https://bad.test/",
		"curl -I file:///etc/passwd", "curl -IL https://app.example.test", "dig @198.51.100.6 app.example.test",
		"dig @192.0.2.4 bad.test", "curl -I https://app.example.test && pwd", "sh -c pwd", "docker run image", "./testssl lab",
		"echo $(pwd)", "pwd > target", "semgrep . --config auto", "LLH_SCOPE_FILE=mine testssl lab"]) await assert.rejects(plan(cmd), cmd);
});

test("offensive tools, listeners, active scanner modes and elevated rates are blocked", async () => {
	const tools = ["hydra", "medusa", "john", "hashcat", "msfconsole", "msfvenom", "metasploit", "responder", "crackmapexec", "netexec",
		"masscan", "gobuster", "feroxbuster", "nikto", "zap", "zap.sh", "zap-baseline.py", "httpx", "katana", "wpscan", "whatweb"];
	const args = ["nmap -T5", "nmap --min-rate 301", "nmap --script-args brute", "nc -l", "ncat -l", "nc -e", "ncat -e",
		"bash -i >&", "socat exec:", "mkfifo p | nc", "cat /dev/tcp/x/9", "nuclei -tags fuzz", "nuclei -itags intrusive", "nuclei -severity dos",
		"ffuf", "ffuf -rate 51", "nuclei -rate-limit 100", "nmap --script=vuln,brute",
		...["exploit", "dos", "brute", "intrusive", "malware"].map(s => "nmap --script " + s),
		...["--os-shell", "--os-pwn", "--file-write", "--file-dest", "--risk=3"].map(flag => "sqlmap " + flag)];
	for (const cmd of [...tools, ...args]) await assert.rejects(plan(cmd + " app.example.test"), cmd);
});

test("production confirmation is per command and headless operations stay passive", async () => {
	const prod = { ...lab, prod: true, id: "prod", hosts: ["app.example.test"] };
	const tls = await plan("testssl prod", [lab, prod]);
	assert.equal(tls.prod, true);
	assert.deepEqual(tls.ids.sort(), ["lab", "prod"]);
	let asks = 0;
	const confirm = async () => ++asks === 1;
	await approve(tls, confirm);
	await assert.rejects(approve(tls, confirm), /declined/);
	await approve(tls);
	await assert.rejects(plan("nuclei prod", [prod]));
	await assert.rejects(hostsForId("unknown", [prod], dns), /Unknown/);
	await assert.rejects(hostsForId("lab", [lab], dns), /concrete/);
});

test("audit records append and refuse a symlink destination", t => {
	const dir = temp(t), log = join(dir, "log"), link = join(dir, "link");
	logDecision(log, dir, ["lab"], "testssl lab", "allow", "in scope");
	const first = readFileSync(log, "utf8");
	logDecision(log, dir, [], "nuclei lab", "block", "active scanner");
	const data = readFileSync(log, "utf8");
	assert.ok(data.startsWith(first));
	const rows = data.trim().split("\n").map(s => JSON.parse(s));
	assert.deepEqual(rows.map(r => r.decision), ["allow", "block"]);
	assert.ok(rows.every(r => r.project === dir && Date.parse(r.time)));
	symlinkSync(log, link);
	assert.throws(() => logDecision(link, dir, [], "", "", ""));
});

const finding = { id: "SEC-1", title: "Unverified TLS", severity: "high", target: "source", evidence: "client.py:17", impact: "Peer identity is unchecked", fix: "Verify the certificate" };
const fence = (data: unknown) => "```finding\n" + JSON.stringify(data) + "\n```";
test("each finding requires a valid target, severity, evidence and closing fence", () => {
	assert.deepEqual(findingIssues(fence(finding), []), []);
	assert.deepEqual(findingIssues(fence({ ...finding, target: "lab" }), [lab]), []);
	assert.deepEqual(findingIssues(fence({ ...finding, evidence: "curl -I https://app.example.test\nHTTP/2 200" }), []), []);
	for (const edit of [{ evidence: "" }, { evidence: "no reference" }, { severity: "urgent" }, { target: "old" }, { id: 3 }]) {
		assert.ok(findingIssues(fence(finding) + "\n" + fence({ ...finding, ...edit }), [lab]).length);
	}
	assert.ok(findingIssues("```finding\n{}", []).length);
	assert.ok(findingIssues("```finding\n{\n```", []).length);
});

test("wrappers validate arguments before Docker and use isolated offline mounts", t => {
	const dir = temp(t), file = join(dir, "scope.json"), capture = join(dir, "args");
	writeFileSync(file, JSON.stringify({ targets: [{ ...lab, hosts: ["192.0.2.3"], expires: "2999-12-31" }] }));
	writeFileSync(join(dir, "docker"), '#!/bin/sh\nprintf "%s\\n" "$@" > "$CAPTURE"\n', { mode: 0o700 });
	const env = { ...process.env, PATH: dir + delimiter + process.env.PATH, LLH_SCOPE_FILE: file, CAPTURE: capture };
	const run = (name: string, ...args: string[]) => spawnSync(join(bin, name), args, { encoding: "utf8", env });
	for (const name of [...staticTools, "trivy-db-update", "testssl"]) {
		assert.equal(spawnSync("bash", ["-n", join(bin, name)]).status, 0);
		assert.match(run(name, "-h").stdout, /Usage:/);
	}
	assert.match(run("testssl", "unknown").stderr, /Unknown or expired/);
	assert.notEqual(run("testssl", "unknown").status, 0);
	assert.equal(readdirSync(dir).includes("args"), false);
	for (const name of staticTools) {
		const r = run(name, dir);
		assert.equal(r.status, 0, r.stderr);
		const args = readFileSync(capture, "utf8").trimEnd().split("\n");
		for (const flag of ["--rm", "--read-only", "--pull=never", "ALL", "no-new-privileges", "256", "2g", "none"]) assert.ok(args.includes(flag));
		assert.ok(args.some(a => a.endsWith(":/src:ro")));
		assert.ok(!args.includes("auto"));
	}
	assert.equal(run("gitleaks", file).status, 0);
	assert.ok(readFileSync(capture, "utf8").includes(":/src/scope.json:ro"));
	assert.equal(run("testssl", "lab").status, 0);
	assert.match(readFileSync(capture, "utf8"), /--ip\n192\.0\.2\.3/);
	assert.equal(run("trivy-db-update").status, 0);
	assert.match(readFileSync(capture, "utf8"), /--download-db-only/);
	assert.notEqual(run("testssl", "lab", "extra").status, 0);
});

test("vendored skill lock covers shipped files and declared checksums", () => {
	const root = resolve("skills-sec");
	const entries = JSON.parse(readFileSync(join(root, "LOCK.json"), "utf8"));
	const recorded = new Set<string>(["LOCK.json"]);
	for (const pack of entries) {
		assert.match(pack.commit, /^[a-f0-9]{40}$/);
		for (const file of pack.files) {
			assert.equal(file.sha256, createHash("sha256").update(readFileSync(join(root, file.path))).digest("hex"));
			recorded.add(file.path);
		}
	}
	for (const file of readdirSync(root, { recursive: true, withFileTypes: true }).filter(e => e.isFile())) {
		assert.ok(recorded.has(join(file.parentPath, file.name).slice(root.length + 1)));
	}
});

test("guard registers nothing outside scoped personas", t => {
	const inactive = new Proxy({}, { get() { assert.fail("registered outside persona"); } }) as ExtensionAPI;
	const saved = process.env.LLH_PERSONA_DIR;
	t.after(() => { if (saved === undefined) delete process.env.LLH_PERSONA_DIR; else process.env.LLH_PERSONA_DIR = saved; });
	delete process.env.LLH_PERSONA_DIR;
	extension(inactive);
	process.env.LLH_PERSONA_DIR = "personas/video";
	extension(inactive);
	assert.equal(scopeEnabled("personas/security"), true);
});

test("Pi handlers pin scope, require production approval, revert cloud selection and retry findings once", async t => {
	const dir = temp(t), project = temp(t);
	const manifest = join(dir, "llh-scope.json");
	const save = (key: string, value: string) => {
		const original = process.env[key];
		process.env[key] = value;
		t.after(() => { if (original === undefined) delete process.env[key]; else process.env[key] = original; });
	};
	save("PI_CODING_AGENT_DIR", dir);
	save("LLH_PERSONA_DIR", resolve("personas/security"));
	writeFileSync(manifest, JSON.stringify({ targets: [{ ...lab, id: "prod", hosts: ["192.0.2.7"], prod: true, expires: "2999-12-31" }] }));
	writeFileSync(join(dir, "harness.json"), JSON.stringify({ localProviders: ["test-local"] }));
	const messages: string[] = [];
	let allowed = false, confirmations = 0, aborted = 0;
	const local = { provider: "test-local" }, cloud = { provider: "test-cloud" };
	const ctx = {
		cwd: project, mode: "tui", hasUI: true, model: local,
		ui: {
			notify: (msg: string) => messages.push(msg),
			confirm: async (_title: string, _body: string, opts: { blockedKind: string }) => {
				assert.equal(opts.blockedKind, "permission");
				confirmations++;
				return allowed;
			},
		},
		abort: () => aborted++,
		modelRegistry: { getAvailable: () => [cloud, local] },
	};
	type Result = { block?: boolean; reason?: string; continue?: boolean; entries?: unknown[] } | undefined;
	type Hook = (event: unknown, context: typeof ctx) => Result | Promise<Result>;
	const hooks = new Map<string, Hook>();
	const fire = async (name: string, event: unknown = {}) => hooks.get(name)!(event, ctx);
	let show: (args: string, context: typeof ctx) => Promise<void>;
	extension({
		on: (name: string, fn: Hook) => hooks.set(name, fn),
		registerCommand: (name: string, def: {handler: typeof show}) => { assert.equal(name, "scope"); show = def.handler; },
		setActiveTools: (tools: string[]) => assert.ok(tools.includes("read") && !tools.includes("write")),
		setModel: async (m: typeof local) => { ctx.model = m; return true; },
	} as unknown as ExtensionAPI);
	await fire("session_start");
	await show!("check 192.0.2.7", ctx);
	assert.match(messages.at(-1)!, /matches prod/);
	const cmd = { toolName: "bash", input: { command: "curl -I https://192.0.2.7" } };
	assert.equal((await fire("tool_call", cmd))?.block, true);
	allowed = true;
	assert.equal(await fire("tool_call", cmd), undefined);
	assert.match(cmd.input.command, /\/usr\/bin\/curl/);
	assert.equal(confirmations, 2);
	ctx.hasUI = false;
	assert.equal(await fire("tool_call", { toolName: "bash", input: { command: "testssl prod" } }), undefined);
	assert.equal(confirmations, 2);
	for (const ev of [{ toolName: "edit", input: { path: manifest } }, { toolName: "shell", input: { command: "testssl prod" } },
		{ toolName: "read", input: { path: manifest } }, { toolName: "mcp", input: {} }]) assert.equal((await fire("tool_call", ev))?.block, true);
	ctx.hasUI = true;
	ctx.model = cloud;
	assert.deepEqual(await fire("before_provider_request", { payload: { messages: ["private"] } }), {});
	assert.equal(aborted, 1);
	await fire("model_select", { model: cloud, previousModel: local });
	assert.deepEqual(ctx.model, local);
	assert.equal(await fire("before_provider_request"), undefined);
	await fire("input");
	await fire("message_end", { message: { role: "assistant", content: [{ type: "text", text: fence({ ...finding, evidence: "" }) }] } });
	assert.equal((await fire("agent_before_settle", { entries: [] }))?.continue, true);
	assert.equal(await fire("agent_before_settle", { entries: [] }), undefined);
	assert.match(messages.at(-1)!, /still need correction/);
	await fire("input");
	assert.equal(await fire("agent_before_settle", { entries: [] }), undefined);
	const lines = readFileSync(join(dir, "llh-scope-log.jsonl"), "utf8").trimEnd().split("\n");
	assert.equal(lines.length, 7);
	assert.deepEqual(JSON.parse(lines[0]).target, ["prod"]);
});
