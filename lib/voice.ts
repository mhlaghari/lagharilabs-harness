import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export interface VoiceConfig {
	mic?: string | number;
	silenceMs?: number;
	maxSeconds?: number;
	asr?: "whisper" | "qwen";
	keepAudio?: boolean;
	speak?: "summary" | "full" | "off";
	speakAll?: boolean;
	tts?: "say" | "clone";
	sayVoice?: string;
}

const positive = (n: number | undefined, fallback: number) => n && Number.isFinite(n) && n > 0 ? n : fallback;

export function recordingCommand(cfg: VoiceConfig, wav: string) {
	const preferred = "/opt/homebrew/opt/ffmpeg-full/bin/ffmpeg";
	const seconds = positive(cfg.silenceMs, 1500) / 1000;
	return {
		command: existsSync(preferred) ? preferred : "ffmpeg",
		args: ["-nostdin", "-nostats", "-f", "avfoundation", "-i", ":" + (cfg.mic ?? "default"),
			"-af", "asetpts=PTS-STARTPTS,silencedetect=noise=-40dB:d=" + seconds,
			"-ar", "16000", "-ac", "1", "-c:a", "pcm_s16le", wav],
	};
}

// FFmpeg reports the start timestamp only AFTER the configured duration has elapsed.
export function silenceDetector() {
	let heardSpeech = false;
	return (line: string) => {
		const match = /silence_(start|end):\s*([-\d.e+]+)/i.exec(line);
		if (!match) return false;
		if (match[1] === "end") heardSpeech = true;
		return match[1] === "start" && (heardSpeech || Number(match[2]) > 0.001);
	};
}

export function speechText(text: string, mode: VoiceConfig["speak"] = "summary"): string {
	if (mode === "off") return "";
	const cleaned = text
		.replace(/^[ \t]*(\x60{3,}|~{3,})[^\n]*\n[\s\S]*?(?:^[ \t]*\1[ \t]*$|(?![\s\S]))/gm, " ")
		.replace(/^[^\n]*\|[^\n]*\n[ \t|:-]*---[ \t|:-]*(?:\n[^\n]*\|[^\n]*)*/gm, " ")
		.replace(/^[ \t]*\|[^\n]*$/gm, " ")
		.replace(/!?\[([^\]]*)\]\([^)]+\)/g, "$1")
		.replace(/(?:https?:\/\/|www\.)[^\s<>]*[^\s<>.,!?;:)]/gi, "")
		.replace(/(?:^|[\s(\x60])(?:[~.]?\/|\.\.\/|[\w.-]+\/|[A-Za-z]:\\)[^\s)\x60]*[^\s)\x60.,!?;:]/g, " ")
		.replace(/^[ \t]*(?:#{1,6}|>|[-*+]|\d+[.)])\s+/gm, "")
		.replace(/[*_\x60~#]/g, "").replace(/\s+/g, " ").trim();
	if (mode === "full") return cleaned.slice(0, 1500).trimEnd();
	const summary = cleaned.split(/(?<=[.!?])\s+/u, 2).join(" ");
	return summary.slice(0, 300).trimEnd();
}

export interface VoiceProcess {
	done: Promise<number | null>;
	kill(signal: NodeJS.Signals): void;
}
type Spawn = (command: string, args: string[], stderr?: (data: string) => void) => VoiceProcess;
export const spawnVoice: Spawn = (command, args, stderr) => {
	const child = spawn(command, args, { detached: true, stdio: ["ignore", "ignore", "pipe"] });
	child.stderr.setEncoding("utf8").on("data", (data: string) => stderr?.(data));
	return {
		done: new Promise((resolve, reject) => {
			child.once("error", reject);
			child.once("close", resolve);
		}),
		kill(signal) {
			// The wrappers launch ffmpeg and MLX children. Stop the entire process group.
			if (child.pid) {
				try { process.kill(-child.pid, signal); }
				catch (err) { if ((err as NodeJS.ErrnoException).code !== "ESRCH") throw err; }
			}
		},
	};
};

type State = "idle" | "listening" | "transcribing" | "speaking";
interface Ports {
	root: string;
	bin: string;
	spawn: Spawn;
	after(ms: number, fn: () => void): () => void;
	fix(text: string): string;
	idle(): boolean;
	send(text: string, steer: boolean): void;
	status(state: State): void;
	notice(text: string): void;
}

interface Job {
	process?: VoiceProcess;
	cancelTimer?: () => void;
	finishing?: boolean;
}

export class VoiceLoop {
	private ports: Ports;
	private current?: Job;
	private permissionNotice = false;
	private cloneNotice = false;
	state: State = "idle";

	constructor(ports: Ports) { this.ports = ports; }

	private set(state: State) {
		this.state = state;
		this.ports.status(state);
	}

	interrupt() {
		const job = this.current;
		if (!job) return;
		this.current = undefined;
		job.cancelTimer?.();
		job.process?.kill("SIGTERM");
		this.set("idle");
	}

	finishRecording() {
		const job = this.current;
		if (!job || this.state !== "listening" || job.finishing) return;
		job.finishing = true;
		job.process?.kill("SIGINT"); // Flush the WAV header before ASR opens it.
	}

	private async work(state: State, fn: (job: Job, dir: string) => Promise<void>) {
		this.interrupt();
		const job: Job = {};
		this.current = job;
		this.set(state);
		let dir: string | undefined;
		try {
			mkdirSync(this.ports.root, { recursive: true, mode: 0o700 });
			dir = mkdtempSync(join(this.ports.root, "voice-"));
			await fn(job, dir);
		} catch (err) {
			if (this.current === job) this.ports.notice("Voice failed. " + (err instanceof Error ? err.message : String(err)));
		} finally {
			job.cancelTimer?.();
			if (this.current === job) {
				this.current = undefined;
				this.set("idle");
			}
			if (dir) rmSync(dir, { recursive: true, force: true });
		}
	}

	listen(cfg: VoiceConfig) {
		return this.work("listening", async (job, dir) => {
			const wav = cfg.keepAudio ? dir + ".wav" : join(dir, "input.wav");
			const { command, args } = recordingCommand(cfg, wav);
			const stopOnSilence = silenceDetector();
			let pending = "";
			let diagnostic = "";
			job.process = this.ports.spawn(command, args, data => {
				if (this.current !== job) return;
				diagnostic = (diagnostic + data).slice(-4096);
				const lines = (pending + data).split(/[\r\n]/);
				pending = lines.pop()!.slice(-1024);
				if (lines.some(stopOnSilence)) this.finishRecording();
				if (/permission denied|not (?:authorized|permitted)|access (?:denied|restricted)|authorization denied/i.test(diagnostic)) {
					this.interrupt();
					if (!this.permissionNotice) this.ports.notice("Allow your terminal in System Settings → Privacy & Security → Microphone.");
					this.permissionNotice = true;
				}
			});
			job.cancelTimer = this.ports.after(positive(cfg.maxSeconds, 90) * 1000, () => {
				if (this.current === job) this.finishRecording();
			});
			const code = await job.process.done;
			job.cancelTimer();
			if (this.current !== job) return;
			if (code !== 0 && !job.finishing) throw new Error(diagnostic.trim().split(/[\r\n]/).pop() || "Microphone recording failed.");
			this.set("transcribing");
			const output = join(dir, "transcript.txt");
			job.process = this.ports.spawn(join(this.ports.bin, "transcribe"), [wav, "--engine", cfg.asr ?? "whisper", "--out", output]);
			const result = await job.process.done;
			if (this.current !== job) return;
			if (result !== 0) throw new Error("Local transcription failed. Check the ASR engine and its cached model.");
			const text = readFileSync(output, "utf8").trim().replace(/\s+/g, " ");
			if ((text.match(/[\p{L}\p{N}]+(?:['’\-][\p{L}\p{N}]+)*/gu)?.length ?? 0) < 2) {
				this.ports.notice("Heard fewer than two words. Try again.");
				return;
			}
			job.process = undefined;
			this.ports.send(this.ports.fix(text), !this.ports.idle());
		});
	}

	speak(answer: string, cfg: VoiceConfig) {
		const text = speechText(answer, cfg.speak);
		if (!text || this.state !== "idle") return;
		return this.work("speaking", async (job, dir) => {
			const script = join(dir, "answer.txt");
			writeFileSync(script, text);
			const engine = cfg.tts ?? "say";
			if (engine === "clone" && !this.cloneNotice) {
				this.cloneNotice = true;
				this.ports.notice("The voice clone uses a test reference recording.");
			}
			// The wrapper supports the default system voice. Named voices require say -v.
			const named = engine === "say" && cfg.sayVoice;
			const audio = join(dir, named ? "answer.aiff" : "answer.wav");
			job.process = named
				? this.ports.spawn("/usr/bin/say", ["-v", named, "-o", audio, "-f", script])
				: this.ports.spawn(join(this.ports.bin, "tts"), ["--file", script, "--engine", engine, "--out", audio]);
			const code = await job.process.done;
			if (this.current !== job) return;
			if (code !== 0) throw new Error("Local speech synthesis failed. Check the selected voice.");
			job.process = this.ports.spawn("afplay", [audio]);
			if (await job.process.done !== 0 && this.current === job) throw new Error("Audio playback failed.");
		});
	}
}
