import { homedir } from "node:os";
import { join } from "node:path";
import { activeTargets, hostsForId } from "../../lib/scope.ts";

try {
	const agentDir = process.env.PI_CODING_AGENT_DIR?.replace(/^~(?=\/|$)/, homedir()) || join(homedir(), ".pi", "agent");
	const file = process.env.LLH_SCOPE_FILE || join(agentDir, "llh-scope.json");
	const hosts = await hostsForId(process.argv[2], activeTargets(file));
	if (process.env.LLH_TLS_APPROVAL && JSON.stringify(hosts) !== process.env.LLH_TLS_APPROVAL) {
		throw new Error("Scope or DNS changed after authorization; request a new check");
	}
	for (const host of hosts) console.log(host.host + "\t" + host.ips[0]);
} catch (err) {
	console.error(String(err) + ". Check the owner scope file.");
	process.exitCode = 1;
}
