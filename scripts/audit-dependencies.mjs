// Runs `pnpm audit --json` and fails closed on any reported advisory.
import { spawnSync } from "node:child_process";

const pnpmCli = process.env.npm_execpath;
const [cmd, args] =
  pnpmCli && /\.[cm]?js$/i.test(pnpmCli)
    ? [process.execPath, [pnpmCli, "audit", "--json"]]
    : [pnpmCli || "pnpm", ["audit", "--json"]];

const audit = spawnSync(cmd, args, {
  encoding: "utf8",
  maxBuffer: 50 * 1024 * 1024,
});

if (audit.error) {
  throw audit.error;
}
if (audit.status !== 0 && audit.status !== 1) {
  process.stderr.write(audit.stderr);
  throw new Error(`pnpm audit exited with unexpected status ${audit.status}`);
}

let report;
try {
  report = JSON.parse(audit.stdout);
} catch {
  process.stderr.write(audit.stderr);
  throw new Error("pnpm audit did not return valid JSON");
}

if (
  typeof report !== "object" ||
  report === null ||
  typeof report.advisories !== "object" ||
  report.advisories === null
) {
  throw new Error("pnpm audit returned an unsupported report shape");
}

const advisories = Object.values(report.advisories);
if (advisories.length > 0) {
  for (const advisory of advisories) {
    const id =
      typeof advisory?.github_advisory_id === "string" ? advisory.github_advisory_id : "<unknown>";
    const mod = typeof advisory?.module_name === "string" ? advisory.module_name : "<unknown>";
    const severity = typeof advisory?.severity === "string" ? advisory.severity : "unknown";
    console.error(`dependency audit: ${id} (${severity}) in ${mod}`);
  }
  process.exit(1);
}

console.log("Dependency audit passed with 0 advisories.");
