const dns = require("node:dns");
const { syncBuiltinESMExports } = require("node:module");

const lookup = dns.lookup;
dns.lookup = (hostname, ...args) =>
	lookup(hostname === "llh-eval-cloud.invalid" ? "127.0.0.1" : hostname, ...args);
syncBuiltinESMExports();
