// Runs the test suite in UTC and in Asia/Shanghai. Signatures, session expiry
// and presigned URLs depend on UTC dates, and a developer in China is eight
// hours ahead of CI.
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";

const require = createRequire(import.meta.url);
const vitest = resolve(dirname(require.resolve("vitest/package.json")), "vitest.mjs");
for (const TZ of ["UTC", "Asia/Shanghai"]) {
  console.log(`test-timezones: TZ=${TZ}`);
  const { status, error } = spawnSync(process.execPath, [vitest, "run"], {
    stdio: "inherit",
    env: { ...process.env, TZ },
  });
  if (error) throw error;
  if (status !== 0) process.exit(status ?? 1);
}
