import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createEditTool, type ExtensionAPI, type ToolResultEvent, type ToolResultEventResult } from "@earendil-works/pi-coding-agent";
import editHints from "../extensions/edit-hints.ts";
import { editHint, failedReplacement } from "../lib/edit-hints.ts";

test("finds the closest window despite whitespace changes", () => {
	const actual = "header\nlogger(  error, count );\nreturn count;\nfooter";
	const oldText = "logger(error, count);\nreturn   count;";
	assert.equal(editHint(actual, { oldText, newText: "return 0;" }, false),
		"Closest current text (lines 2–3):\n2: logger(  error, count );\n3: return count;");
});

test("keeps the current indentation on numbered lines", () => {
	assert.equal(editHint("function f() {\n\t\treturn old;\n}", {
		oldText: "    return old;", newText: "    return next;",
	}, false), "Closest current text (lines 2–2):\n2: \t\treturn old;");
});

test("reports the exact replacement as already applied, with CRLF line numbers", () => {
	assert.equal(editHint("header\r\nconst value = 2;\r\nreturn value;\r\n", {
		oldText: "const value = 1;\nreturn value;", newText: "const value = 2;\nreturn value;",
	}, false), "This change already appears at lines 2–3; do not apply it again.");
});

test("reports at most five duplicate locations, including Pi's whitespace matches", () => {
	assert.equal(editHint("x\ncall();   \ncall();\ncall();\ncall();\ncall();\ncall();", {
		oldText: "call();\n", newText: "other();\n",
	}, true), "The old text occurs at lines 2, 3, 4, 5, 6.");
});

test("ignores unrelated windows and does not treat a deletion as already applied", () => {
	assert.equal(editHint("the quick brown fox", { oldText: "return val;", newText: "" }, false), undefined);
});

test("caps the hint at 1 KB without splitting a multibyte character", () => {
	const oldText = "🌀".repeat(600);
	const hint = editHint(" " + oldText, { oldText, newText: "next" }, false);
	assert.ok(hint?.endsWith("…"));
	assert.ok(Buffer.byteLength(hint!) <= 1024);
	assert.ok(!hint!.includes("\uFFFD"));
});

test("uses the edit index from Pi's failure text and ignores other failures", () => {
	const input = {
		path: "src/a.ts",
		edits: [{ oldText: "first", newText: "1" }, { oldText: "second", newText: "2" }],
	};
	const edit = { path: input.path, ...input.edits[1] };
	assert.deepEqual(failedReplacement(input,
		"Could not find edits[1] in src/a.ts. The oldText must match exactly including all whitespace and newlines."),
		{ ...edit, duplicate: false });
	assert.deepEqual(failedReplacement(input,
		"Found 2 occurrences of edits[1] in src/a.ts. Each oldText must be unique. Please provide more context to make it unique."),
		{ ...edit, duplicate: true });
	assert.equal(failedReplacement(input, "Could not edit file: src/a.ts. Error code: ENOENT."), undefined);
});

test("appends to a real Pi edit failure without writing the file", async () => {
	const cwd = mkdtempSync(join(tmpdir(), "llh-edit-hints-"));
	try {
		const file = join(cwd, "a.ts");
		const original = "const a = 1;\n\treturn a;\n";
		writeFileSync(file, original);
		const input = {
			path: "a.ts",
			edits: [{ oldText: "const a = 1;", newText: "const a = 2;" }, { oldText: "    return a;", newText: "return b;" }],
		};
		let handler: ((event: ToolResultEvent, ctx: { cwd: string }) => Promise<ToolResultEventResult | undefined>) | undefined;
		editHints({ on: (_name: string, callback: typeof handler) => { handler = callback; } } as unknown as ExtensionAPI);
		let message = "";
		await assert.rejects(createEditTool(cwd).execute("one", input), (error: Error) => {
			message = error.message;
			return /Could not find edits\[1\]/.test(message);
		});
		assert.ok(handler);
		const content = [{ type: "text" as const, text: message }];
		const result = await handler({ type: "tool_result", toolName: "edit", toolCallId: "one", input, content, isError: true, details: undefined }, { cwd });
		assert.deepEqual(result?.content, [...content, { type: "text", text: "Closest current text (lines 2–2):\n2: \treturn a;" }]);
		assert.equal(readFileSync(file, "utf8"), original);
	} finally {
		rmSync(cwd, { recursive: true, force: true });
	}
});
