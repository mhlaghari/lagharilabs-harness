// Fetches Remotion's agent skills into skills-video/ at the commit pinned in skills-video/LOCK.json.
// They are not in this repo because the upstream repo has no licence file; Remotion's licence
// terms apply to them. The `video` persona loads them on demand.
//
//   node bin/fetch-remotion-skills.ts [destination]     (default: skills-video next to this script)

import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

interface Folder {
	repo: string;
	commit: string;
	files: string[];
}

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const dest = resolve(process.argv[2] ?? join(ROOT, "skills-video"));
const lock = JSON.parse(readFileSync(join(ROOT, "skills-video", "LOCK.json"), "utf-8")) as { folders: Record<string, Folder> };
const remotion = Object.entries(lock.folders).filter(([, f]) => f.repo.includes("remotion-dev/skills"));
const commits = new Set(remotion.map(([, f]) => f.commit));
if (commits.size !== 1) throw new Error(`expected one pinned Remotion commit, found ${commits.size}`);
const [commit] = commits;

const work = mkdtempSync(join(tmpdir(), "llh-remotion-"));
const git = (...args: string[]) => {
	const r = spawnSync("git", ["-C", work, ...args], { stdio: ["ignore", "ignore", "inherit"] });
	if (r.status !== 0) throw new Error(`git ${args.join(" ")} failed`);
};
try {
	git("init", "-q");
	git("fetch", "-q", "--depth", "1", remotion[0][1].repo, commit);
	git("checkout", "-q", "FETCH_HEAD");
	let count = 0;
	for (const [name, folder] of remotion) {
		for (const file of folder.files) {
			// Upstream keeps each skill under skills/<name>/; here it lives in skills-video/<name>/.
			const target = join(dest, name, file.slice(`skills/${name}/`.length));
			mkdirSync(dirname(target), { recursive: true });
			copyFileSync(join(work, file), target);
			count++;
		}
	}
	console.log(`Fetched ${count} files in ${remotion.length} Remotion skills at ${commit.slice(0, 7)} into ${dest}`);
} finally {
	rmSync(work, { recursive: true, force: true });
}
