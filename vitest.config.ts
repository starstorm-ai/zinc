import { defineConfig } from "vitest/config";
import path from "node:path";

export default defineConfig({
  resolve: {
    alias: [
      ["core", "packages/oss/core"],
      ["node-schema", "packages/oss/node-schema"],
      ["workflow", "packages/oss/workflow"],
      ["execution-engine", "packages/oss/execution-engine"],
      ["sdk", "packages/oss/sdk"],
      ["platform-node", "packages/oss/platform-node"],
      ["testing", "packages/oss/testing"],
    ].map(([name, directory]) => ({
      find: new RegExp(`^@any-harness/${name}$`),
      replacement: path.resolve(__dirname, directory, "src/index.ts"),
    })),
  },
  test: {
    root: ".",
    include: ["packages/**/*.test.ts", "apps/**/*.test.ts", "apps/**/*.test.tsx"],
    exclude: ["**/*.e2e.test.ts", "**/node_modules/**", "**/dist/**"],
    environment: "node"
  }
});
