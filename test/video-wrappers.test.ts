import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { accessSync, constants, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const bin = fileURLToPath(new URL("../bin/video/", import.meta.url));
for (const name of ["yt-dlp", "transcribe", "tts", "scenes", "captions", "qc"]) {
	test(`${name} is executable, parses in bash and prints one usage line`, () => {
		const script = join(bin, name);
		accessSync(script, constants.X_OK);
		execFileSync("bash", ["-n", script]);
		assert.match(execFileSync(script, ["-h"], { encoding: "utf8" }), new RegExp(`^Usage: ${name} [^\\n]+\\n$`));
	});
}

test("forwards yt-dlp arguments intact and selects the local clone with its paired reference", (t) => {
	const home = mkdtempSync(join(tmpdir(), "video-wrapper-"));
	t.after(() => rmSync(home, { recursive: true, force: true }));
	const projects = join(home, "Documents/Documents/MyProjects");
	function fake(relative: string) {
		const tool = join(projects, relative);
		mkdirSync(dirname(tool), { recursive: true });
		writeFileSync(tool, '#!/bin/bash\nprintf "%s\\n" "$@"\n', { mode: 0o755 });
	}
	fake("video-scriber/.venv/bin/yt-dlp");
	fake("voice-clone/.venv/bin/python");
	const opts = { encoding: "utf8" as const, env: { ...process.env, HOME: home } };
	const args = ["-o", "out/a b.mov", "source"];
	assert.deepEqual(execFileSync(join(bin, "yt-dlp"), args, opts).trimEnd().split("\n"), args);
	const voice = join(projects, "voice-clone");
	const script = join(home, "script with spaces.txt");
	writeFileSync(script, "Narrate this.");
	const result = execFileSync(join(bin, "tts"), ["--file", script, "--out", "out/take 1.wav"], opts);
	assert.deepEqual(result.trimEnd().split("\n"), [join(voice, "clone.py"), "--reference", join(voice, "samples/my-voice-reference-middle.wav"),
		"--reference-text-file", join(voice, "samples/my-voice-reference-middle.txt"), "--text-file", script, "--output", "out/take 1.wav"]);
});

test("local ASR converts audio and emits both transcript formats after a single model invocation", (t) => {
	const ffmpeg = "/opt/homebrew/opt/ffmpeg-full/bin/ffmpeg";
	if (spawnSync(ffmpeg, ["-version"]).error) return t.skip("ffmpeg-full is unavailable");
	const home = mkdtempSync(join(tmpdir(), "video-asr-"));
	t.after(() => rmSync(home, { recursive: true, force: true }));
	const voice = join(home, "Documents/Documents/MyProjects/voice-clone");
	const python = join(voice, ".venv/bin/python");
	mkdirSync(dirname(python), { recursive: true });
	writeFileSync(python, [
		"#!/bin/bash", "set -eu",
		'[[ $1 == -m && $2 == mlx_audio.stt.generate && $3 == --model && $5 == --language ]]',
		'[[ $7 == --audio && $9 == --output-path && ${11} == --format && ${12} == srt ]]',
		'printf "%s\\n" "$4" "$HF_HOME" "$HF_HUB_OFFLINE" >> "$HOME/calls"',
		'/opt/homebrew/opt/ffmpeg-full/bin/ffprobe -v error -show_entries stream=sample_rate,channels -of csv=p=0 "$8" >> "$HOME/calls"',
		'printf "1\\n00:00:00,000 --> 00:00:01,000\\n123\\nNext line\\n\\n" > "${10}.srt"',
	].join("\n"), { mode: 0o755 });
	const input = join(home, "a test.wav");
	execFileSync(ffmpeg, ["-v", "error", "-f", "lavfi", "-i", "anullsrc=r=44100:cl=stereo", "-t", "0.2", input]);
	const out = join(home, "out", "a test");
	for (const engine of ["whisper", "qwen"]) {
		execFileSync(join(bin, "transcribe"), [input, "--engine", engine, "--out", out + ".srt"], { env: { ...process.env, HOME: home } });
		assert.equal(readFileSync(out + ".txt", "utf8"), "123\nNext line\n");
		assert.match(readFileSync(out + ".srt", "utf8"), /00:00:00,000 --> 00:00:01,000/);
	}
	assert.deepEqual(readFileSync(join(home, "calls"), "utf8").trimEnd().split("\n"), [
		"mlx-community/whisper-large-v3-turbo-asr-fp16", join(voice, ".cache/huggingface"), "1", "16000,1",
		"mlx-community/Qwen3-ASR-0.6B-bf16", join(home, ".cache/huggingface"), "1", "16000,1",
	]);
});

test("QC reports its frame-check dependency when Python cannot import NumPy", (t) => {
	const dir = mkdtempSync(join(tmpdir(), "video-qc-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const input = join(dir, "render.mp4");
	writeFileSync(input, "");
	writeFileSync(join(dir, "python3"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
	const run = spawnSync(join(bin, "qc"), [input], { env: { ...process.env, PATH: dir + ":" + process.env.PATH }, encoding: "utf8" });
	assert.equal(run.status, 1);
	assert.match(run.stderr, /require Python 3 with NumPy/);
});
