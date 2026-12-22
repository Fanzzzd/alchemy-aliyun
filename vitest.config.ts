import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    include: ["test/**/*.test.ts"],
    // Some tests read the whole repository or wait for real retries. They take up to
    // 4 seconds here and passed the default of 5 seconds on a busy CI runner.
    testTimeout: 30_000,
  },
});
