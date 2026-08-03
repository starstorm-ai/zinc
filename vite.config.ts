import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import path from "node:path";

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      "@any-harness/core": path.resolve(__dirname, "packages/oss/core/src/index.ts"),
      "@any-harness/node-schema": path.resolve(__dirname, "packages/oss/node-schema/src/index.ts"),
      "@any-harness/workflow": path.resolve(__dirname, "packages/oss/workflow/src/index.ts"),
      "@any-harness/execution-engine": path.resolve(__dirname, "packages/oss/execution-engine/src/index.ts"),
      "@any-harness/sdk": path.resolve(__dirname, "packages/oss/sdk/src/index.ts"),
    },
  },
  root: "apps/desktop/src/renderer",
  base: "./",
  build: {
    outDir: "../../dist/renderer",
    emptyOutDir: true
  },
  server: {
    port: 5173,
    strictPort: true
  }
});
