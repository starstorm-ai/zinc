import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["packages/**/*.e2e.test.ts", "apps/**/*.e2e.test.ts"],
    exclude: ["**/node_modules/**", "**/dist/**"],
    fileParallelism: false,
    testTimeout: 120_000,
    hookTimeout: 120_000,
  },
});
