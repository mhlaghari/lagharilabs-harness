import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { applyNames, parseNames } from "../lib/names.ts";
import { recordingCommand, speechText, VoiceLoop } from "../lib/voice.ts";

function fixture(t: TestContext, idle = true) {
	const root = mkdtempSync(join(tmpdir(), "llh-voice-test-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const notices: string[] = [];
	const messages: { text: string; steer: boolean }[] = [];
	const children: {
		cmd: string; args: string[]; emit(data: string): void;
		end(code: number): void; signals: NodeJS.Signals[];
	}[] = [];
	let deadline = 0;
	let now = 0;
	let timer: (() => void) | undefined;
	const loop = new VoiceLoop({
		root, bin: "/test/bin",
		spawn(cmd, args, stderr) {
			let end!: (code: number) => void;
			const done = new Promise<number>(resolve => { end = resolve; });
			const signals: NodeJS.Signals[] = [];
			children.push({ cmd, args, signals, end, emit: data => stderr?.(data) });
			return { done, kill: signal => { signals.push(signal); } };
		},
		after(ms, fn) { deadline = now + ms; timer = fn; return () => { timer = undefined; }; },
		idle: () => idle,
		fix: text => applyNames(text, parseNames("| veksul | Vexel |", () => false).rules).text,
		send: (text, steer) => messages.push({ text, steer }),
		status() {},
		notice: text => notices.push(text),
	});
	return { root, loop, notices, children, messages, tick(ms: number) { now += ms; if (now >= deadline) timer?.(); } };
}

test("avfoundation records the selected microphone to a mono 16 kHz WAV", () => {
	for (const [mic, device] of [[undefined, ":default"], [0, ":0"], ["2", ":2"]] as const) {
		const { command, args } = recordingCommand({ mic }, "/test/output.wav");
		assert.match(command, /ffmpeg$/);
		assert.deepEqual(args.slice(args.indexOf("-f"), args.indexOf("-af")), ["-f", "avfoundation", "-i", device]);
		assert.deepEqual(args.slice(-7), ["-ar", "16000", "-ac", "1", "-c:a", "pcm_s16le", "/test/output.wav"]);
	}
});

test("leading silence is ignored, trailing silence flushes the recorder once", async t => {
	const { loop, children, tick } = fixture(t);
	const run = loop.listen({ silenceMs: 800 });
	const recorder = children[0];
	assert.match(recorder.args.join(" "), /silencedetect=noise=-40dB:d=0\.8\b/);
	recorder.emit("silence_start: 0\nsilence_end: 6.45 | silence_duration: 6.45\n");
	assert.deepEqual(recorder.signals, []);
	recorder.emit("silence_sta");
	recorder.emit("rt: 8.6\n");
	tick(90000);
	assert.deepEqual(recorder.signals, ["SIGINT"]);
	loop.interrupt();
	recorder.end(255);
	await run;
	assert.equal(children.length, 1);
});

test("max duration stops a silent recording without a silence_end", async t => {
	const { loop, children, tick } = fixture(t);
	const run = loop.listen({ maxSeconds: 2 });
	children[0].emit("silence_start: 0\n");
	tick(1999);
	assert.deepEqual(children[0].signals, []);
	tick(1);
	assert.deepEqual(children[0].signals, ["SIGINT"]);
	loop.interrupt();
	children[0].end(255);
	await run;
});

test("speech removes fenced code, tables, markup, paths and links before capping length", () => {
	const raw = ["# **Built** [it](https://example.org).", "~~~ts", "return secret", "~~~", "| a | b |",
		"Run ~/tmp/x from src/lib.ts with https://example.org now!", "Third sentence."].join("\n");
	assert.equal(speechText(raw), "Built it. Run from with now!");
	assert.equal(speechText(raw, "full"), "Built it. Run from with now! Third sentence.");
	assert.equal(speechText("a".repeat(1600)).length, 300);
	assert.equal(speechText("a".repeat(1600), "full").length, 1500);
	assert.equal(speechText("hello", "off"), "");
});

test("transcript is corrected and delivered according to current agent activity", async t => {
	for (const idle of [true, false]) {
		const { loop, root, children, messages } = fixture(t, idle);
		const run = loop.listen({ keepAudio: idle, asr: "qwen" });
		const wav = children[0].args.at(-1)!;
		writeFileSync(wav, "");
		children[0].emit("silence_start: 1.7\n");
		assert.deepEqual(children[0].signals, ["SIGINT"]);
		children[0].end(255);
		await Promise.resolve();
		const asr = children[1];
		assert.equal(loop.state, "transcribing");
		assert.equal(asr.cmd, "/test/bin/transcribe");
		assert.deepEqual(asr.args.slice(0, 4), [wav, "--engine", "qwen", "--out"]);
		writeFileSync(asr.args[4], "open\nveksul");
		asr.end(0);
		await run;
		assert.deepEqual(messages, [{ text: "open Vexel", steer: !idle }]);
		assert.equal(existsSync(wav), idle);
		assert.equal(readdirSync(root).length, Number(idle));
	}
});

test("empty and one-word transcripts are dropped", async t => {
	for (const text of ["", "Hi!"]) {
		const { loop, notices, children, messages } = fixture(t);
		const run = loop.listen({});
		children[0].end(0);
		await Promise.resolve();
		writeFileSync(children[1].args.at(-1)!, text);
		children[1].end(0);
		await run;
		assert.deepEqual(messages, []);
		assert.match(notices[0], /two words/);
	}
});

test("recording interrupts clone synthesis or playback and stale completions stay silent", async t => {
	for (const playing of [false, true]) {
		const { loop, notices, children } = fixture(t);
		const speaking = loop.speak("Hello there.", { tts: "clone" });
		assert.match(notices[0], /test reference/);
		if (playing) {
			children[0].end(0);
			await Promise.resolve();
			assert.equal(children[1].cmd, "afplay");
		}
		const interrupted = children.at(-1)!;
		const recording = loop.listen({});
		assert.deepEqual(interrupted.signals, ["SIGTERM"]);
		interrupted.end(0);
		await speaking;
		assert.equal(loop.state, "listening");
		const recorder = children.at(-1)!;
		loop.interrupt();
		assert.deepEqual(recorder.signals, ["SIGTERM"]);
		recorder.end(0);
		await recording;
		assert.equal(loop.state, "idle");
		assert.equal(notices.length, 1);
	}
});

test("microphone permission errors stop recording and notify once per session", async t => {
	const { loop, children, notices } = fixture(t);
	for (let i = 0; i < 2; i++) {
		const run = loop.listen({});
		children[i].emit("Operation not per");
		children[i].emit("mitted\n");
		assert.deepEqual(children[i].signals, ["SIGTERM"]);
		children[i].end(1);
		await run;
		assert.equal(loop.state, "idle");
	}
	assert.equal(children.length, 2);
	assert.deepEqual(notices, ["Allow your terminal in System Settings → Privacy & Security → Microphone."]);
});
