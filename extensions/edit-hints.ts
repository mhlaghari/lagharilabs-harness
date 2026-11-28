import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isEditToolResult, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { editHint, failedReplacement } from "../lib/edit-hints.ts";

export default function (pi: ExtensionAPI) {
	pi.on("tool_result", async (event, ctx) => {
		if (!isEditToolResult(event) || !event.isError) return;
		const error = event.content.find((item) => item.type === "text")?.text ?? "";
		const edit = failedReplacement(event.input, error);
		if (!edit) return;

		let text: string;
		try {
			let path = edit.path.replace(/^@/, "").replace(/[\u00a0\u2000-\u200a\u202f\u205f\u3000]/g, " ");
			if (path === "~" || path.startsWith("~/")) path = homedir() + path.slice(1);
			if (path.startsWith("file://")) path = fileURLToPath(path);
			text = await readFile(resolve(ctx.cwd, path), "utf8");
		} catch {
			return;
		}
		const hint = editHint(text, edit, edit.duplicate);
		if (hint) return { content: [...event.content, { type: "text", text: hint }] };
	});
}
