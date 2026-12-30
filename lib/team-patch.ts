import type { Ask } from "./team-model.ts";
import { constants } from "node:fs";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
	chmod,
	lstat,
	mkdir,
	mkdtemp,
	readdir,
	open,
	realpath,
	rm,
	writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, sep } from "node:path";

const MAX_FILES = 10;
const MAX_TOTAL_BYTES = 48 * 1024;
const MAX_ATTEMPTS = 2;
const INSIDE_TIMEOUT_SEC = 10;
const OUTSIDE_TIMEOUT_MS = 15_000;
const GIT_TIMEOUT_MS = 10_000;
const MAX_OUTPUT_BYTES = 16 * 1024;
const MAX_DIFF_BYTES = 256 * 1024;
const MAX_REPAIR_CHARS = 4_000;
const DOCKER_IMAGE = "python:3.12-alpine";
const SAFE_SEGMENT = /^[A-Za-z0-9_][A-Za-z0-9._-]*$/;

const SYSTEM_PROMPT = [
	"You are a precise Python patch generator.",
	"Modify only a subset of the listed editable source files to satisfy the spec and make the tests pass.",
	"Never modify test files.",
	'Return ONLY valid JSON with exact shape {"files":[{"path":"relative/file.py","content":"full file content"}]}.',
	"No markdown prose or explanations.",
].join(" ");

export type TestRunResult = {
	exitCode: number | null;
	stdout: string;
	stderr: string;
	timedOut: boolean;
	dockerUnavailable?: boolean;
	error?: string;
};

export type TestRunner = (workDir: string, tests: string[]) => Promise<TestRunResult>;

export type BuildPatchOptions = {
	root: string;
	files: string[];
	tests: string[];
	spec: string;
	ask: Ask;
	retryAsk?: Ask;
	runner?: TestRunner;
};

export type BuildPatchResult = {
	patch: string;
	attempts: number;
	verified: boolean;
	summary: string;
};

export type TestClassification = {
	status: "pass" | "fail" | "zero_tests" | "timeout" | "docker_unavailable";
	testsRan: number;
	detail: string;
	suite?: string;
};

type FileSnapshot = {
	path: string;
	content: string;
	bytes: number;
	sha256: string;
};

const utf8Decoder = new TextDecoder("utf-8", { fatal: true });

export function validateRelPath(relPath: string): string {
	if (typeof relPath !== "string" || relPath.length === 0 || relPath.length > 255) {
		throw new Error(`Invalid relative path: ${String(relPath)}`);
	}
	if (
		relPath.startsWith("/") ||
		relPath.endsWith("/") ||
		relPath.includes("\\") ||
		relPath.includes("..") ||
		!relPath.endsWith(".py")
	) {
		throw new Error(`Unsafe Python relative path: ${relPath}`);
	}
	const parts = relPath.split("/");
	for (const part of parts) {
		if (!SAFE_SEGMENT.test(part) || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(part) || part.endsWith(".")) {
			throw new Error(`Unsafe path segment in ${relPath}`);
		}
	}
	return relPath;
}

function sha256(buf: Buffer): string {
	return createHash("sha256").update(buf).digest("hex");
}

function filteredEnv(): NodeJS.ProcessEnv {
	const env: NodeJS.ProcessEnv = {};
	const allow = [
		"PATH",
		"HOME",
		"USER",
		"TMPDIR",
		"DOCKER_HOST",
		"DOCKER_CONFIG",
		"DOCKER_CONTEXT",
		"XDG_RUNTIME_DIR",
	];
	for (const key of allow) {
		if (process.env[key] !== undefined) {
			env[key] = process.env[key];
		}
	}
	return env;
}

async function readSafeFile(
	realRoot: string,
	relPath: string,
	seenInodes: Set<string>,
): Promise<FileSnapshot> {
	const parts = relPath.split("/");
	let cur = realRoot;
	for (let i = 0; i < parts.length; i++) {
		const part = parts[i]!;
		const entries = await readdir(cur);
		if (!entries.includes(part)) {
			throw new Error(`Missing or aliased path: ${relPath}`);
		}
		cur = join(cur, part);
		const st = await lstat(cur);
		if (st.isSymbolicLink()) {
			throw new Error(`Symlink rejected: ${relPath}`);
		}
		if (i < parts.length - 1) {
			if (!st.isDirectory()) {
				throw new Error(`Non-directory parent rejected: ${relPath}`);
			}
		} else {
			if (!st.isFile()) {
				throw new Error(`Non-regular file rejected: ${relPath}`);
			}
			if (st.nlink !== 1) {
				throw new Error(`Hardlink rejected: ${relPath}`);
			}
			const inodeKey = `${st.dev}:${st.ino}`;
			if (seenInodes.has(inodeKey)) {
				throw new Error(`File alias rejected: ${relPath}`);
			}
			seenInodes.add(inodeKey);
			const realFile = await realpath(cur);
			if (!realFile.startsWith(realRoot + sep) || realFile !== join(realRoot, ...parts)) {
				throw new Error(`Path escapes root: ${relPath}`);
			}
			if (st.size > MAX_TOTAL_BYTES) {
				throw new Error(`Total file size exceeds ${MAX_TOTAL_BYTES} bytes`);
			}
			const fd = await open(cur, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
			let buf: Buffer;
			try {
				const actual = await fd.stat();
				if (actual.ino !== st.ino || actual.dev !== st.dev || actual.size !== st.size ||
					actual.nlink !== 1 || !actual.isFile()) throw new Error("File changed before opening");
				buf = Buffer.alloc(st.size + 1);
				const { bytesRead } = await fd.read(buf, 0, buf.length, 0);
				buf = buf.subarray(0, bytesRead);
			} finally {
				await fd.close();
			}
			if (buf.subarray(0, 3).equals(Buffer.from([239, 187, 191]))) throw new Error("Remove the UTF-8 BOM before patching");
			if (buf.length !== st.size) {
				throw new Error(`File changed while reading: ${relPath}`);
			}
			if (buf.includes(0)) {
				throw new Error(`NUL byte rejected in file: ${relPath}`);
			}
			let content: string;
			try {
				content = utf8Decoder.decode(buf);
			} catch {
				throw new Error(`Invalid UTF-8 in file: ${relPath}`);
			}
			return { path: relPath, content, bytes: buf.length, sha256: sha256(buf) };
		}
	}
	throw new Error(`Failed to read path: ${relPath}`);
}

async function loadValidatedWorkspace(
	root: string,
	files: string[],
	tests: string[],
): Promise<{
	realRoot: string;
	sources: Map<string, FileSnapshot>;
	testFiles: Map<string, FileSnapshot>;
	totalTestBytes: number;
}> {
	if (!Array.isArray(files) || files.length < 1) {
		throw new Error("At least 1 source file is required");
	}
	if (!Array.isArray(tests) || tests.length < 1) {
		throw new Error("At least 1 test file is required");
	}
	if (files.length + tests.length > MAX_FILES) {
		throw new Error(`Too many files selected (max ${MAX_FILES})`);
	}

	const rootStat = await lstat(root);
	if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
		throw new Error("Root must be a real directory");
	}
	const realRoot = await realpath(root);

	const seenLower = new Set<string>();
	const seenInodes = new Set<string>();
	const sources = new Map<string, FileSnapshot>();
	const testFiles = new Map<string, FileSnapshot>();
	let totalBytes = 0;
	let totalTestBytes = 0;

	for (const raw of files) {
		const rel = validateRelPath(raw);
		const lower = rel.toLowerCase();
		if (seenLower.has(lower)) {
			throw new Error(`Duplicate path rejected: ${rel}`);
		}
		seenLower.add(lower);
		const snap = await readSafeFile(realRoot, rel, seenInodes);
		totalBytes += snap.bytes;
		if (totalBytes > MAX_TOTAL_BYTES) {
			throw new Error(`Total file size exceeds ${MAX_TOTAL_BYTES} bytes`);
		}
		sources.set(rel, snap);
	}

	for (const raw of tests) {
		const rel = validateRelPath(raw);
		const lower = rel.toLowerCase();
		if (seenLower.has(lower)) {
			throw new Error(`Duplicate or overlapping path rejected: ${rel}`);
		}
		seenLower.add(lower);
		const snap = await readSafeFile(realRoot, rel, seenInodes);
		totalBytes += snap.bytes;
		totalTestBytes += snap.bytes;
		if (totalBytes > MAX_TOTAL_BYTES) {
			throw new Error(`Total file size exceeds ${MAX_TOTAL_BYTES} bytes`);
		}
		testFiles.set(rel, snap);
	}

	return { realRoot, sources, testFiles, totalTestBytes };
}

async function verifyOriginalsUnchanged(
	realRoot: string,
	allSnapshots: Map<string, FileSnapshot>,
): Promise<void> {
	const seenInodes = new Set<string>();
	for (const [rel, expected] of allSnapshots) {
		let current: FileSnapshot;
		try {
			current = await readSafeFile(realRoot, rel, seenInodes);
		} catch (err) {
			const msg = err instanceof Error ? err.message : String(err);
			throw new Error(`Original file changed during verification (${rel}): ${msg}`);
		}
		if (current.sha256 !== expected.sha256) {
			throw new Error(`Original file changed during verification: ${rel}`);
		}
	}
}

export function parseModelResponse(
	raw: string,
	originals: Map<string, string>,
	totalTestBytes: number,
): Map<string, string> {
	if (typeof raw !== "string") {
		throw new Error("Model response must be a string");
	}
	let text = raw.trim();
	if (text.startsWith("```")) {
		const fenceMatch = /^```(?:json)?\r?\n([\s\S]*?)\r?\n```$/i.exec(text);
		if (!fenceMatch) {
			throw new Error("Invalid markdown fencing in model response");
		}
		text = fenceMatch[1]!.trim();
	}
	if (text.includes("\0")) {
		throw new Error("NUL byte rejected in model response");
	}

	let parsed: unknown;
	try {
		parsed = JSON.parse(text);
	} catch {
		throw new Error("Model response is not valid JSON");
	}
	if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
		throw new Error("Model JSON root must be an object");
	}
	const rootObj = parsed as Record<string, unknown>;
	const rootKeys = Object.keys(rootObj);
	if (rootKeys.length !== 1 || rootKeys[0] !== "files" || !Array.isArray(rootObj.files)) {
		throw new Error('Model JSON must have exact shape {"files":[...]}');
	}
	if (rootObj.files.length === 0) {
		throw new Error("Model returned no file edits");
	}

	const updates = new Map<string, string>();
	const seenLower = new Set<string>();
	let changedCount = 0;

	for (const entry of rootObj.files) {
		if (typeof entry !== "object" || entry === null || Array.isArray(entry)) {
			throw new Error("Each file entry must be an object");
		}
		const obj = entry as Record<string, unknown>;
		const keys = Object.keys(obj);
		if (
			keys.length !== 2 ||
			typeof obj.path !== "string" ||
			typeof obj.content !== "string"
		) {
			throw new Error("Each file entry must have string path and content only");
		}
		if (!originals.has(obj.path)) {
			throw new Error(`Model attempted to edit non-allowlisted file: ${obj.path}`);
		}
		const lower = obj.path.toLowerCase();
		if (seenLower.has(lower)) {
			throw new Error(`Duplicate file in model output: ${obj.path}`);
		}
		seenLower.add(lower);
		if (obj.content.includes("\0")) {
			throw new Error(`NUL byte rejected in edited file: ${obj.path}`);
		}
		updates.set(obj.path, obj.content);
		if (obj.content !== originals.get(obj.path)) {
			changedCount++;
		}
	}

	if (changedCount === 0) {
		throw new Error("Model output made no changes to source files");
	}

	let totalBytes = totalTestBytes;
	for (const [path, orig] of originals) {
		const content = updates.get(path) ?? orig;
		totalBytes += Buffer.byteLength(content, "utf8");
	}
	if (totalBytes > MAX_TOTAL_BYTES) {
		throw new Error(`Patched workspace exceeds ${MAX_TOTAL_BYTES} bytes`);
	}

	return updates;
}

// The harness owns test discovery and records the IDs that actually ran. Results
// are evidence for review, not an attestation against malicious Python code.
const TEST_DRIVER = `
import contextlib, hashlib, json, os, sys, unittest
sys.path.append("/work")
class Record(unittest.TextTestResult):
    def startTest(self, test):
        ids.append(test.id())
        super().startTest(test)
ids = []
names = [p[:-3].replace("/", ".") for p in sys.argv[1:]]
with open(os.devnull, "w") as sink, contextlib.redirect_stdout(sink):
    suite = unittest.defaultTestLoader.loadTestsFromNames(names)
    result = unittest.TextTestRunner(resultclass=Record).run(suite)
invalid = (not ids or result.skipped or result.expectedFailures or
           result.unexpectedSuccesses or len(ids) != result.testsRun or
           any("_FailedTest" in name for name in ids))
if invalid:
    sys.exit(3)
digest = hashlib.sha256(json.dumps(sorted(ids)).encode()).hexdigest()
print("LLH", len(ids), digest, "OK" if result.wasSuccessful() else "FAILED")
sys.exit(0 if result.wasSuccessful() else 1)
`;

export function buildDockerArgs(workDir: string, tests: string[]): string[] {
	return [
		"run",
		"--pull=never",
		"--rm",
		"--network",
		"none",
		"--read-only",
		"--cap-drop=ALL",
		"--security-opt",
		"no-new-privileges",
		"--pids-limit",
		"48",
		"--cpus",
		"1",
		"--memory",
		"128m",
		"--user",
		"65534:65534",
		"-v",
		`${workDir}:/work:ro`,
		"-w",
		"/work",
		DOCKER_IMAGE,
		"timeout",
		String(INSIDE_TIMEOUT_SEC),
		"python",
		"-I", "-B", "-c", TEST_DRIVER,
		...tests,
	];
}

export function classifyTestRun(res: TestRunResult): TestClassification {
	const combined = `${res.stderr}\n${res.stdout}`;
	if (
		res.dockerUnavailable ||
		res.exitCode === 125 ||
		res.exitCode === 126 ||
		res.exitCode === 127 ||
		/cannot connect to the docker daemon|unable to find image|is the docker daemon running/i.test(
			combined,
		)
	) {
		return {
			status: "docker_unavailable",
			testsRan: 0,
			detail: res.error || "Docker unavailable or image missing",
		};
	}
	if (res.timedOut || res.exitCode === 124 || res.exitCode === 143) {
		return { status: "timeout", testsRan: 0, detail: "Test execution timed out" };
	}

	const report = /^LLH ([1-9]\d*) ([a-f0-9]{64}) (OK|FAILED)$/.exec(res.stdout.trim());
	if (!report || res.exitCode !== (report[3] === "OK" ? 0 : 1)) {
		return { status: "zero_tests", testsRan: 0, detail: "Missing, skipped or invalid test results" };
	}
	const testsRan = Number(report[1]);
	return {
		status: res.exitCode ? "fail" : "pass",
		testsRan, suite: report[2],
		detail: res.exitCode ? "Tests failed" : "Tests passed",
	};
}

function runBoundedProcess(
	cmd: string,
	args: string[],
	opts: { cwd?: string; timeoutMs: number; maxBytes: number; env?: NodeJS.ProcessEnv },
): Promise<{
	exitCode: number | null;
	stdout: string;
	stderr: string;
	timedOut: boolean;
	spawnError?: NodeJS.ErrnoException;
}> {
	return new Promise((resolve) => {
		const child = spawn(cmd, args, {
			cwd: opts.cwd,
			env: opts.env,
			stdio: ["ignore", "pipe", "pipe"],
			shell: false,
		});

		const outChunks: Buffer[] = [];
		const errChunks: Buffer[] = [];
		let captured = 0;
		let timedOut = false;
		let settled = false;

		const append = (chunks: Buffer[], data: Buffer): void => {
			const remain = opts.maxBytes - captured;
			if (remain <= 0) {
				return;
			}
			if (data.length <= remain) {
				chunks.push(data);
				captured += data.length;
			} else {
				chunks.push(data.subarray(0, remain));
				captured += remain;
			}
		};

		child.stdout.on("data", (d: Buffer) => append(outChunks, d));
		child.stderr.on("data", (d: Buffer) => append(errChunks, d));

		const timer = setTimeout(() => {
			timedOut = true;
			child.kill("SIGTERM");
			setTimeout(() => child.kill("SIGKILL"), 1_000).unref();
		}, opts.timeoutMs);

		const finish = (exitCode: number | null, spawnError?: NodeJS.ErrnoException): void => {
			if (settled) {
				return;
			}
			settled = true;
			clearTimeout(timer);
			resolve({
				exitCode,
				stdout: Buffer.concat(outChunks).toString("utf8"),
				stderr: Buffer.concat(errChunks).toString("utf8"),
				timedOut,
				spawnError,
			});
		};

		child.on("error", (err: NodeJS.ErrnoException) => finish(null, err));
		child.on("close", (code) => finish(code));
	});
}

async function runDockerTests(workDir: string, tests: string[]): Promise<TestRunResult> {
	const args = buildDockerArgs(workDir, tests);
	const res = await runBoundedProcess("docker", args, {
		timeoutMs: OUTSIDE_TIMEOUT_MS,
		maxBytes: MAX_OUTPUT_BYTES,
		env: filteredEnv(),
	});
	if (res.spawnError) {
		return {
			exitCode: null,
			stdout: res.stdout,
			stderr: res.stderr,
			timedOut: false,
			dockerUnavailable: true,
			error: res.spawnError.message,
		};
	}
	return {
		exitCode: res.exitCode,
		stdout: res.stdout,
		stderr: res.stderr,
		timedOut: res.timedOut,
	};
}

async function writeTree(baseDir: string, contents: Map<string, string>): Promise<void> {
	await rm(baseDir, { recursive: true, force: true });
	await mkdir(baseDir, { recursive: true, mode: 0o755 });
	await chmod(baseDir, 0o755);

	const createdDirs = new Set<string>([baseDir]);
	for (const [rel, content] of contents) {
		const target = join(baseDir, rel);
		const parent = dirname(target);
		if (!createdDirs.has(parent)) {
			await mkdir(parent, { recursive: true, mode: 0o755 });
			let cur = parent;
			while (cur.startsWith(baseDir) && !createdDirs.has(cur)) {
				await chmod(cur, 0o755);
				createdDirs.add(cur);
				cur = dirname(cur);
			}
		}
		await writeFile(target, content, { encoding: "utf8", mode: 0o644 });
		await chmod(target, 0o644);
	}
}

async function generateGitPatch(tmpDir: string): Promise<string> {
	const res = await runBoundedProcess(
		"git",
		[
			"-c",
			"diff.mnemonicPrefix=false",
			"-c",
			"core.quotepath=false",
			"diff",
			"--no-index",
			"--no-ext-diff",
			"--no-textconv",
			"--no-color",
			"--no-prefix",
			"--",
			"a",
			"b",
		],
		{
			cwd: tmpDir,
			timeoutMs: GIT_TIMEOUT_MS,
			maxBytes: MAX_DIFF_BYTES,
			env: filteredEnv(),
		},
	);
	if (res.spawnError) {
		throw new Error(`git diff failed to start: ${res.spawnError.message}`);
	}
	if (res.timedOut) {
		throw new Error("git diff timed out");
	}
	if (res.exitCode === 0 || res.stdout.length === 0) {
		throw new Error("Generated patch is empty");
	}
	if (res.exitCode !== 1) {
		throw new Error(`git diff failed (exit ${res.exitCode ?? "null"})`);
	}
	return res.stdout;
}

function boundFeedback(text: string): string {
	const trimmed = text.trim();
	if (trimmed.length <= MAX_REPAIR_CHARS) {
		return trimmed;
	}
	return `${trimmed.slice(0, MAX_REPAIR_CHARS)}\n[truncated]`;
}

function buildPrompt(
	spec: string,
	sources: Map<string, FileSnapshot>,
	previousFailure?: string,
): string {
	const parts: string[] = [
		"Approved specification:",
		spec.trim(),
		"",
		"Editable source files (you may modify a subset of these only):",
	];
	for (const [path, snap] of sources) {
		parts.push(`--- SOURCE: ${path} ---`, snap.content, `--- END SOURCE: ${path} ---`);
	}
	if (previousFailure) {
		parts.push("", "Previous attempt failed with:", boundFeedback(previousFailure));
	}
	return parts.join("\n");
}

export async function buildPatch(options: BuildPatchOptions): Promise<BuildPatchResult> {
	if (typeof options.spec !== "string" || options.spec.trim().length === 0) {
		throw new Error("Specification must be a non-empty string");
	}

	const { realRoot, sources, testFiles, totalTestBytes } = await loadValidatedWorkspace(
		options.root,
		options.files,
		options.tests,
	);
	const runner = options.runner ?? runDockerTests;
	const testList = [...testFiles.keys()];

	const allSnapshots = new Map<string, FileSnapshot>([...sources, ...testFiles]);
	const originalContents = new Map<string, string>();
	const sourceContents = new Map<string, string>();
	for (const [path, snap] of allSnapshots) {
		originalContents.set(path, snap.content);
	}
	for (const [path, snap] of sources) {
		sourceContents.set(path, snap.content);
	}

	const tmpDir = await mkdtemp(join(tmpdir(), "team-patch-"));
	try {
		const dirA = join(tmpDir, "a");
		const dirB = join(tmpDir, "b");
		await writeTree(dirA, originalContents);

		const baseRes = await runner(dirA, testList);
		const baseClass = classifyTestRun(baseRes);
		if (baseClass.status === "docker_unavailable") {
			throw new Error(`Docker unavailable: ${baseClass.detail}`);
		}
		if (baseClass.status === "timeout") {
			throw new Error("Baseline test run timed out");
		}
		if (baseClass.status === "zero_tests" || !baseClass.testsRan) {
			throw new Error("Baseline must run the selected tests with no skips or discovery errors");
		}
		if (baseClass.status === "pass") {
			throw new Error("Baseline tests already pass; refusing to patch");
		}

		let previousFailure: string | undefined;
		let lastReason = "unknown failure";

		for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
			const askFn = attempt === 2 && options.retryAsk ? options.retryAsk : options.ask;
			const prompt = buildPrompt(options.spec, sources, previousFailure);
			let rawResponse: string;
			try {
				rawResponse = await askFn(SYSTEM_PROMPT, prompt, "patch");
			} catch {
				lastReason = "Model unavailable";
				continue;
			}

			let updates: Map<string, string>;
			try {
				updates = parseModelResponse(rawResponse, sourceContents, totalTestBytes);
			} catch (err) {
				lastReason = "Invalid patch response";
				previousFailure = err instanceof Error ? err.message : lastReason;
				continue;
			}

			const candidateContents = new Map<string, string>(originalContents);
			let changedFiles = 0;
			for (const [path, content] of updates) {
				if (content !== sourceContents.get(path)) {
					changedFiles++;
				}
				candidateContents.set(path, content);
			}

			await writeTree(dirB, candidateContents);
			const testRes = await runner(dirB, testList);
			const testClass = classifyTestRun(testRes);

			if (testClass.status === "docker_unavailable") {
				throw new Error(`Docker unavailable: ${testClass.detail}`);
			}
			if (testClass.status === "pass" && testClass.testsRan === baseClass.testsRan && testClass.suite === baseClass.suite) {
				const patch = await generateGitPatch(tmpDir);
				await verifyOriginalsUnchanged(realRoot, allSnapshots);
				return {
					patch,
					attempts: attempt,
					verified: true,
					summary: `Verified after ${attempt} attempt(s): ${changedFiles} file(s) changed, ${testClass.testsRan} test(s) passed.`,
				};
			}

			lastReason = testClass.status === "pass" ? "Test identities changed" : testClass.detail;
			const failureOutput = `${testClass.detail}\n${testRes.stderr}\n${testRes.stdout}`.trim();
			previousFailure = failureOutput;
		}

		return {
			patch: "",
			attempts: MAX_ATTEMPTS,
			verified: false,
			summary: `Unverified after ${MAX_ATTEMPTS} attempts: ${lastReason}.`,
		};
	} finally {
		await rm(tmpDir, { recursive: true, force: true });
	}
}
