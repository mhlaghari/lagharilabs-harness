import { createHash } from "node:crypto";
import { closeSync, fchmodSync, mkdirSync, openSync } from "node:fs";
import { open, readdir, type FileHandle } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { stripVTControlCharacters } from "node:util";

export interface CurrentSession {
	id: string;
	path?: string;
}

export interface SearchParams {
	query?: string;
	session?: string;
	limit?: number;
}

interface ResultRow {
	id: string;
	path: string;
	label: string;
}

export interface SearchResult {
	text: string;
	rows: ResultRow[];
}

export async function openIndex(agentDir: string): Promise<DatabaseSync> {
	const { DatabaseSync } = await import("node:sqlite").catch(() => {
		throw new Error("Session search requires Node with node:sqlite and SQLite FTS5 support.");
	});
	mkdirSync(agentDir, { recursive: true, mode: 0o700 });
	const path = join(agentDir, "llh-sessions.sqlite");
	const fd = openSync(path, "a", 0o600);
	try {
		fchmodSync(fd, 0o600);
	} finally {
		closeSync(fd);
	}
	const db = new DatabaseSync(path);
	try {
		db.exec(`PRAGMA busy_timeout = 5000;
			CREATE TABLE IF NOT EXISTS files(path TEXT PRIMARY KEY, size INTEGER, mtime REAL,
				offset INTEGER, inode TEXT, fingerprint TEXT);
			CREATE TABLE IF NOT EXISTS sessions(source INTEGER PRIMARY KEY, id TEXT, path TEXT UNIQUE, cwd TEXT,
				name TEXT, started TEXT, updated TEXT);
			CREATE INDEX IF NOT EXISTS sessions_id ON sessions(id);
			CREATE VIRTUAL TABLE IF NOT EXISTS msgs USING fts5(session_id UNINDEXED,
				ts UNINDEXED, role UNINDEXED, text, source UNINDEXED, tokenize = 'unicode61 remove_diacritics 2');`);
		return db;
	} catch (error) {
		db.close();
		if (String(error).includes("no such module: fts5")) {
			throw new Error("Session search requires SQLite FTS5. Use a Node build with FTS5 enabled.");
		}
		throw error;
	}
}

async function sessionFiles(dir: string, paths: Set<string>): Promise<void> {
	const entries = await readdir(dir, { withFileTypes: true }).catch(error => {
		if (error.code === "ENOENT") return [];
		throw error;
	});
	for (const entry of entries) {
		const path = join(dir, entry.name);
		if (entry.isDirectory()) await sessionFiles(path, paths);
		else if (entry.isFile() && entry.name.endsWith(".jsonl")) paths.add(path);
	}
}

// Pi appends JSON lines. Check the file identity and two small samples of its
// previous contents before trusting a cursor after growth (including truncate + rewrite).
async function fingerprint(file: FileHandle, size: number): Promise<string> {
	const hash = createHash("sha256");
	const sample = Buffer.alloc(256);
	for (const start of new Set([0, Math.max(0, size - sample.length)])) {
		const { bytesRead } = await file.read(sample, 0, Math.min(sample.length, size - start), start);
		hash.update(sample.subarray(0, bytesRead));
	}
	return hash.digest("hex");
}

function object(value: unknown): Record<string, unknown> {
	return value && typeof value === "object" ? value as Record<string, unknown> : {};
}

function parseLine(bytes: Buffer): Record<string, unknown> | undefined {
	try {
		return object(JSON.parse(bytes.toString("utf8")));
	} catch {
		return undefined;
	}
}

// Count bytes before decoding so a split UTF-8 character never advances the cursor.
async function* lines(file: FileHandle, start: number, end: number) {
	if (start >= end) return;
	let parts: Buffer[] = [];
	let offset = start;
	for await (const chunk of file.createReadStream({ start, end: end - 1, autoClose: false })) {
		const bytes = chunk as Buffer;
		let pos = 0;
		let newline: number;
		while ((newline = bytes.indexOf(10, pos)) !== -1) {
			parts.push(bytes.subarray(pos, newline));
			const line = parts.length === 1 ? parts[0] : Buffer.concat(parts);
			offset += line.length + 1;
			yield { entry: parseLine(line), offset };
			parts = [];
			pos = newline + 1;
		}
		if (pos < bytes.length) parts.push(bytes.subarray(pos));
	}
	if (parts.length) {
		const entry = parseLine(Buffer.concat(parts));
		if (entry) yield { entry, offset: end };
	}
}

function messageRows(message: Record<string, unknown>) {
	const role = message.role;
	if (role !== "user" && role !== "assistant") return [];
	const content = message.content;
	const blocks = Array.isArray(content) ? content.map(object) : [];
	const calls = role === "assistant" ? blocks.filter(b => b.type === "toolCall") : [];
	const rows = calls.map(call => ({
		role: "tool",
		text: String(call.name ?? "") + " " + JSON.stringify(call.arguments ?? {}).slice(0, 200),
	}));
	const text = typeof content === "string" ? content : blocks
		.filter(b => b.type === "text" && typeof b.text === "string").map(b => b.text).join("\n");
	if (text.trim()) {
		const interim = calls.length > 0 || ["toolUse", "pending", "deferred", "aborted", "error"].includes(String(message.stopReason));
		rows.unshift({ role: role === "assistant" && interim ? "assistant (intermediate)" : role, text });
	}
	return rows;
}

function forget(db: DatabaseSync, path: string) {
	db.prepare("DELETE FROM msgs WHERE source = (SELECT source FROM sessions WHERE path = ?)").run(path);
	db.prepare("DELETE FROM sessions WHERE path = ?").run(path);
	db.prepare("DELETE FROM files WHERE path = ?").run(path);
}

async function indexFile(db: DatabaseSync, path: string, current: CurrentSession, signal?: AbortSignal) {
	const file = await open(path, "r").catch(error => {
		if (error.code === "ENOENT") return undefined;
		throw error;
	});
	if (!file) {
		forget(db, path);
		return;
	}
	try {
		const { size, mtimeMs, dev, ino } = await file.stat();
		const inode = dev + "/" + ino;
		const old = db.prepare("SELECT f.*, s.id, s.source FROM files f JOIN sessions s USING(path) WHERE path = ?").get(path);
		if (old?.inode === inode && old.size === size && old.mtime === mtimeMs) return;
		const append = old && old.inode === inode && size > Number(old.size)
			&& old.fingerprint === await fingerprint(file, Number(old.size));
		if (append && old.id === current.id) return;
		let id = append ? String(old.id) : "";
		let source = append ? Number(old.source) : 0;
		let offset = append ? Number(old.offset) : 0;
		if (old && !append) forget(db, path);
		let name: string | undefined;
		let updated = "";
		const start = offset;
		const insert = db.prepare("INSERT INTO msgs(session_id, ts, role, text, source) VALUES (?, ?, ?, ?, ?)");
		for await (const line of lines(file, start, size)) {
			signal?.throwIfAborted();
			const entry = line.entry;
			offset = line.offset;
			if (!entry) continue;
			const ts = typeof entry.timestamp === "string" ? entry.timestamp : "";
			if (!id) {
				if (entry.type !== "session" || typeof entry.id !== "string" || !entry.id || entry.id === current.id) break;
				id = entry.id;
				source = Number(db.prepare("INSERT INTO sessions(id, path, cwd, started, updated) VALUES (?, ?, ?, ?, ?)")
					.run(id, path, String(entry.cwd ?? ""), ts, ts).lastInsertRowid);
			}
			if (ts > updated) updated = ts;
			if (entry.type === "session_info") name = String(entry.name ?? "");
			if (entry.type === "message") {
				for (const row of messageRows(object(entry.message))) insert.run(id, ts, row.role, row.text.slice(0, 4000), source);
			}
		}
		if (id) {
			db.prepare("UPDATE sessions SET name = coalesce(?, name), updated = max(updated, ?) WHERE source = ?")
				.run(name ?? null, updated, source);
			db.prepare("INSERT OR REPLACE INTO files(path,size,mtime,offset,inode,fingerprint) VALUES (?,?,?,?,?,?)")
				.run(path, size, mtimeMs, offset, inode, await fingerprint(file, size));
			return size - start;
		}
	} finally {
		await file.close();
	}
}

export async function refreshIndex(db: DatabaseSync, agentDir: string, current: CurrentSession, rebuild = false, signal?: AbortSignal) {
	const paths = new Set<string>();
	const currentPath = current.path && resolve(current.path);
	const stats = { bytesParsed: 0, filesRead: 0 };

	db.exec("BEGIN IMMEDIATE");
	try {
		await sessionFiles(resolve(agentDir, "sessions"), paths);
		if (rebuild) db.exec("DELETE FROM msgs; DELETE FROM sessions; DELETE FROM files");
		for (const row of db.prepare("SELECT path FROM files").all()) {
			if (!paths.has(String(row.path))) forget(db, String(row.path));
		}
		for (const path of paths) {
			signal?.throwIfAborted();
			if (path === currentPath) continue;
			const bytes = await indexFile(db, path, current, signal);
			if (bytes !== undefined) {
				stats.bytesParsed += bytes;
				stats.filesRead++;
			}
		}
		signal?.throwIfAborted();
		db.exec("COMMIT");
		return stats;
	} catch (error) {
		db.exec("ROLLBACK");
		throw error;
	}
}

function plain(text: string) {
	return stripVTControlCharacters(text).replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, "");
}

function capped(text: string, maxBytes = 8192) {
	const bytes = Buffer.from(text);
	if (bytes.length <= maxBytes) return text;
	let end = maxBytes - Buffer.byteLength("…");
	while ((bytes[end] & 0xc0) === 0x80) end--;
	return bytes.toString("utf8", 0, end) + "…";
}

export function searchIndex(db: DatabaseSync, current: CurrentSession, params: SearchParams = {}, selectedPath?: string): SearchResult {
	const limit = Math.min(25, Math.max(1, Math.trunc(params.limit ?? 8)));
	const visible = "s.id <> ? AND s.path <> ?";
	const exclude = [current.id, current.path ? resolve(current.path) : ""];
	const result = (text: string, rows: ResultRow[] = []) => ({ text: capped(plain(text)), rows });
	const prefix = params.session?.trim();
	if (prefix) {
		const matches = db.prepare(`SELECT id, source FROM sessions s WHERE ${visible}
			AND substr(id,1,length(?)) = ? AND (? IS NULL OR s.path = ?)
			ORDER BY (id = ?) DESC, s.updated DESC, s.path LIMIT 3`).all(...exclude, prefix, prefix, selectedPath ?? null, selectedPath ?? null, prefix);
		if (!matches.length) return result("Session not found.");
		const id = String(matches[0].id);
		if (matches.length > 1 && prefix !== id) {
			return result("Ambiguous session prefix. Use a longer ID, for example " + matches.map(m => m.id).join(", "));
		}
		const messages = db.prepare("SELECT role, text FROM msgs WHERE source = ? AND role IN ('user','assistant') ORDER BY rowid");
		let transcript = "";
		for (const row of messages.iterate(matches[0].source)) {
			transcript += (transcript ? "\n\n" : "") + row.role + ": " + row.text;
			if (transcript.length >= 6000) break;
		}
		return result(transcript.slice(0, 6000) || "No prompts or final answers in this session.");
	}
	const query = params.query?.trim();
	const words = query?.match(/[\p{L}\p{N}\p{M}]+/gu);
	if (query && !words?.length) return result("Enter a word to search for.");
	const hits = words ? db.prepare(`SELECT s.id, s.path, s.cwd, msgs.ts, msgs.role,
			snippet(msgs, 3, '[', ']', '…', 30) AS summary FROM msgs JOIN sessions s ON s.source = msgs.source
			WHERE msgs MATCH ? AND ${visible} ORDER BY msgs.ts DESC, msgs.rowid DESC LIMIT ?`)
		.all(words.map(word => '"' + word + '"').join(" AND "), ...exclude, limit)
		: db.prepare(`SELECT s.id, s.path, s.cwd, s.updated AS ts, '' AS role, coalesce(nullif(s.name, ''),
			(SELECT text FROM msgs WHERE msgs.source = s.source AND role = 'user' ORDER BY rowid LIMIT 1), '') AS summary
			FROM sessions s WHERE ${visible} ORDER BY s.updated DESC, s.id LIMIT ?`).all(...exclude, limit);
	const rows = hits.map(hit => {
		const id = String(hit.id);
		const summary = plain(String(hit.summary)).replace(/\s+/g, " ").trim();
		const label = [words ? id.slice(0, 8) : id, String(hit.ts).slice(0, 10), basename(String(hit.cwd)),
			hit.role, words ? summary : summary.slice(0, 80)].filter(Boolean).join(" · ");
		return { id, path: String(hit.path), label: plain(label) };
	});
	// Reserve room for each result even when FTS returns a very long single token.
	let remaining = 8192 - Math.max(0, rows.length - 1);
	for (const [i, row] of rows.entries()) {
		row.label = capped(row.label, Math.floor(remaining / (rows.length - i)));
		remaining -= Buffer.byteLength(row.label);
	}
	return result(rows.map(row => row.label).join("\n") || (query ? "No matches." : "No earlier sessions."), rows);
}
