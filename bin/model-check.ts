import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { escalationModel, localModel, probeModel } from "../lib/team-model.ts";
import type { Ask, ProbeResult } from "../lib/team-model.ts";

type BuildPatch = (options: {
	root: string;
	files: string[];
	tests: string[];
	spec: string;
	ask: Ask;
	retryAsk?: Ask;
}) => Promise<{ patch: string; attempts: number; verified: boolean; summary: string }>;

type CodingTask = { name: string; file: string; testFile: string; spec: string; source: string; tests: string };
type CodingResult = {
	name: string;
	passed: boolean;
	attempts: number;
	acceptedFirstTry: boolean;
	durationMs: number;
	summary: string;
};

const HELP = `Usage: node bin/model-check.ts [--json] [--bench] [--help]

Probe the local OpenAI-compatible model endpoint (text, tool calls, vision).
With --bench, also run three coding tasks. Coding tasks are built by
lib/team-patch.ts (imported dynamically only in this branch), which runs the
trusted Python unittest files in Docker; model output is never run on the host.

Environment:
  LLH_MODEL_URL        Local base URL ending in /v1 (default http://127.0.0.1:11434/v1).
                       Only literal loopback/RFC1918 IPv4, [::1] or localhost over
                       HTTP(S); no credentials, query, fragment or other paths.
  LLH_MODEL_ID         Required model id.
  LLH_MODEL_KEY        Optional API key.
  LLH_RETRY_MODEL_ID   Optional stronger local retry model id (opt-in;
                       requires this to be set before the retry model is used).
  LLH_RETRY_MODEL_URL  Optional retry base URL, same local /v1 rules.
  LLH_RETRY_MODEL_KEY  Optional retry API key.

Flags:
  --json   Print a single JSON report (declared context, if any, comes from
           GET /models and is never claimed as measured).
  --bench  Also run the coding benchmark.
  --help   Show this help.`;

const TASKS: CodingTask[] = [
	{
		name: "dedupe",
		file: "dedupe.py",
		testFile: "test_dedupe.py",
		spec: "Implement dedupe(items) in dedupe.py: return a new list with duplicates removed, preserving first-occurrence order. Items are hashable. Empty input returns []. Do not mutate the input.",
		source: "def dedupe(items):\n    raise NotImplementedError\n",
		tests: [
			"import unittest",
			"from dedupe import dedupe",
			"",
			"class TestDedupe(unittest.TestCase):",
			"    def test_order(self):",
			"        self.assertEqual(dedupe([3, 1, 3, 2, 1]), [3, 1, 2])",
			"    def test_empty(self):",
			"        self.assertEqual(dedupe([]), [])",
			"    def test_all_same(self):",
			"        self.assertEqual(dedupe(['a', 'a', 'a']), ['a'])",
			"    def test_no_mutation(self):",
			"        src = [1, 1, 2]",
			"        self.assertEqual(dedupe(src), [1, 2])",
			"        self.assertEqual(src, [1, 1, 2])",
			"    def test_strings(self):",
			"        self.assertEqual(dedupe(['b', 'a', 'b']), ['b', 'a'])",
			"",
			"if __name__ == '__main__':",
			"    unittest.main()",
			"",
		].join("\n"),
	},
	{
		name: "pagination",
		file: "pagination.py",
		testFile: "test_pagination.py",
		spec: "Implement paginate(items, page, per_page) in pagination.py. Pages are 1-based. Return a dict with exactly these keys: items (the list slice for this page), page, per_page, total, total_pages, has_next, has_prev. total is len(items). total_pages is ceil(total / per_page), or 0 when total is 0. has_next is page < total_pages. has_prev is page > 1 and total > 0. Raise ValueError if page < 1 or per_page < 1. A page beyond the last returns items=[] with the computed totals. Do not mutate the input.",
		source: "def paginate(items, page, per_page):\n    raise NotImplementedError\n",
		tests: [
			"import unittest",
			"from pagination import paginate",
			"",
			"class TestPaginate(unittest.TestCase):",
			"    def test_first_page(self):",
			"        self.assertEqual(paginate(list(range(10)), 1, 3), {'items': [0, 1, 2], 'page': 1, 'per_page': 3, 'total': 10, 'total_pages': 4, 'has_next': True, 'has_prev': False})",
			"    def test_last_partial_page(self):",
			"        self.assertEqual(paginate(list(range(10)), 4, 3), {'items': [9], 'page': 4, 'per_page': 3, 'total': 10, 'total_pages': 4, 'has_next': False, 'has_prev': True})",
			"    def test_beyond_last(self):",
			"        result = paginate(list(range(10)), 5, 3)",
			"        self.assertEqual(result['items'], [])",
			"        self.assertEqual(result['total_pages'], 4)",
			"        self.assertFalse(result['has_next'])",
			"        self.assertTrue(result['has_prev'])",
			"    def test_exact_multiple(self):",
			"        result = paginate(list(range(9)), 3, 3)",
			"        self.assertEqual(result['items'], [6, 7, 8])",
			"        self.assertEqual(result['total_pages'], 3)",
			"        self.assertFalse(result['has_next'])",
			"    def test_empty(self):",
			"        self.assertEqual(paginate([], 1, 5), {'items': [], 'page': 1, 'per_page': 5, 'total': 0, 'total_pages': 0, 'has_next': False, 'has_prev': False})",
			"    def test_invalid(self):",
			"        with self.assertRaises(ValueError):",
			"            paginate([1], 0, 3)",
			"        with self.assertRaises(ValueError):",
			"            paginate([1], 1, 0)",
			"",
			"if __name__ == '__main__':",
			"    unittest.main()",
			"",
		].join("\n"),
	},
	{
		name: "to-camel",
		file: "camel.py",
		testFile: "test_camel.py",
		spec: "Implement to_camel(obj) in camel.py: recursively convert string dict keys from snake_case to camelCase. Conversion rule: split the key on '_', drop empty parts, keep the first remaining part unchanged, and for each later part uppercase its first character and keep the rest unchanged. A key with no remaining parts becomes ''. A non-string key is kept unchanged, but its value is still converted. Dict values are converted recursively, lists and tuples are converted element-wise (tuples become lists), and other values are unchanged. Do not mutate the input.",
		source: "def to_camel(obj):\n    raise NotImplementedError\n",
		tests: [
			"import unittest",
			"from camel import to_camel",
			"",
			"class TestToCamel(unittest.TestCase):",
			"    def test_flat(self):",
			"        self.assertEqual(to_camel({'user_name': 'ada', 'home_town': 'london'}), {'userName': 'ada', 'homeTown': 'london'})",
			"    def test_nested_and_list(self):",
			"        src = {'outer_key': {'inner_key': 1}, 'items_list': [{'item_id': 2}]}",
			"        self.assertEqual(to_camel(src), {'outerKey': {'innerKey': 1}, 'itemsList': [{'itemId': 2}]})",
			"    def test_edge_keys(self):",
			"        self.assertEqual(to_camel({'_private_key': 1, 'a__b_': 2, 'plain': 3}), {'privateKey': 1, 'aB': 2, 'plain': 3})",
			"    def test_non_string_key_and_tuple(self):",
			"        self.assertEqual(to_camel({1: {'a_b': 1}, 't_pair': ({'x_y': 2},)}), {1: {'aB': 1}, 'tPair': [{'xY': 2}]})",
			"    def test_no_mutation(self):",
			"        src = {'a_b': {'c_d': 1}}",
			"        to_camel(src)",
			"        self.assertEqual(src, {'a_b': {'c_d': 1}})",
			"    def test_scalar(self):",
			"        self.assertEqual(to_camel(5), 5)",
			"",
			"if __name__ == '__main__':",
			"    unittest.main()",
			"",
		].join("\n"),
	},
];

function cleanSummary(value: unknown): string {
	return String(value ?? "").replace(/\s+/g, " ").trim().slice(0, 200);
}

async function runBenchmark(task: CodingTask, ask: Ask, retryAsk: Ask | undefined): Promise<CodingResult> {
	const start = Date.now();
	let root = "";
	try {
		root = await mkdtemp(join(tmpdir(), "llh-bench-"));
		await writeFile(join(root, task.file), task.source, "utf8");
		await writeFile(join(root, task.testFile), task.tests, "utf8");
		const specifier = "../lib/team-patch.ts";
		let buildPatch: BuildPatch;
		try {
			const mod = (await import(specifier)) as { buildPatch?: unknown };
			if (typeof mod.buildPatch !== "function") throw new Error("missing");
			buildPatch = mod.buildPatch as BuildPatch;
		} catch {
			throw new Error("coding benchmark unavailable");
		}
		const result = await buildPatch({
			root,
			files: [task.file],
			tests: [task.testFile],
			spec: task.spec,
			ask,
			...(retryAsk ? { retryAsk } : {}),
		});
		const attempts = Number.isInteger(result?.attempts) && result.attempts > 0 ? result.attempts : 0;
		const passed = result?.verified === true && typeof result.patch === "string" && result.patch.trim() !== "";
		return {
			name: task.name,
			passed,
			attempts,
			acceptedFirstTry: passed && attempts === 1,
			durationMs: Date.now() - start,
			summary: cleanSummary(result?.summary),
		};
	} catch (error) {
		const message = error instanceof Error ? error.message : "";
		return {
			name: task.name,
			passed: false,
			attempts: 0,
			acceptedFirstTry: false,
			durationMs: Date.now() - start,
			summary: message === "coding benchmark unavailable" ? message : "coding task failed",
		};
	} finally {
		if (root !== "") await rm(root, { recursive: true, force: true }).catch(() => undefined);
	}
}

type Report = ProbeResult & {
	testsPassed: number;
	testsTotal: number;
	coding?: CodingResult[];
	codingAttempts?: number;
	codingAcceptedFirstTry?: boolean;
};

function buildReport(probe: ProbeResult, coding: CodingResult[] | undefined): Report {
	const codingList = coding ?? [];
	const codingPassed = codingList.filter((c) => c.passed).length;
	const probePassed = [probe.tests.text.passed, probe.tests.toolCall.passed, probe.tests.vision.passed].filter(Boolean).length;
	const report: Report = {
		...probe,
		ok: probe.ok && codingList.every((c) => c.passed),
		testsPassed: probePassed + codingPassed,
		testsTotal: 3 + codingList.length,
	};
	if (coding !== undefined) {
		report.coding = codingList;
		report.codingAttempts = codingList.reduce((sum, c) => sum + c.attempts, 0);
		report.codingAcceptedFirstTry = codingList.length > 0 && codingList.every((c) => c.acceptedFirstTry);
	}
	return report;
}

function yesNo(value: boolean): string {
	return value ? "yes" : "no";
}

function printHuman(report: Report): void {
	const lines = [
		`model: ${report.id}`,
		`text: ${yesNo(report.observed.text)}`,
		`tool-call: ${yesNo(report.observed.toolCall)}`,
		`vision: ${yesNo(report.observed.vision)}`,
		report.declaredContext !== undefined
			? `declared context: ${report.declaredContext} (from GET /models; not measured)`
			: "declared context: unknown",
		`tests: ${report.testsPassed}/${report.testsTotal} passed`,
		`duration: ${report.durationMs}ms attempts: ${report.attempts} accepted-first-try: ${yesNo(report.acceptedFirstTry)}`,
	];
	if (report.coding) {
		lines.push(`coding attempts: ${report.codingAttempts ?? 0} accepted-first-try: ${yesNo(report.codingAcceptedFirstTry ?? false)}`);
		for (const item of report.coding) {
			const suffix = item.summary !== "" ? ` - ${item.summary}` : "";
			lines.push(`  ${item.name}: ${item.passed ? "pass" : "fail"} (attempts=${item.attempts}, ${item.durationMs}ms)${suffix}`);
		}
	}
	lines.push(`ok: ${yesNo(report.ok)}`);
	process.stdout.write(`${lines.join("\n")}\n`);
}

async function main(argv: string[]): Promise<number> {
	let json = false;
	let bench = false;
	for (const arg of argv) {
		if (arg === "--json") json = true;
		else if (arg === "--bench") bench = true;
		else if (arg === "--help" || arg === "-h") {
			process.stdout.write(`${HELP}\n`);
			return 0;
		} else {
			process.stderr.write(`model-check: unknown argument\n${HELP}\n`);
			return 2;
		}
	}
	try {
		const probe = await probeModel();
		let coding: CodingResult[] | undefined;
		if (bench) {
			const primary = localModel();
			const retry = escalationModel();
			coding = [];
			for (const task of TASKS) coding.push(await runBenchmark(task, primary.ask, retry?.ask));
		}
		const report = buildReport(probe, coding);
		if (json) process.stdout.write(`${JSON.stringify(report)}\n`);
		else printHuman(report);
		return report.ok ? 0 : 1;
	} catch (error) {
		const message = error instanceof Error ? error.message : "model-check failed";
		if (json) process.stderr.write(`${JSON.stringify({ ok: false, error: message })}\n`);
		else process.stderr.write(`model-check failed: ${message}\n`);
		return 1;
	}
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
	process.exitCode = await main(process.argv.slice(2));
}
