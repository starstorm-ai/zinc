import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import path from "node:path";

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      "@zinc/core": path.resolve(__dirname, "packages/oss/core/src/index.ts"),
      "@zinc/node-schema": path.resolve(__dirname, "packages/oss/node-schema/src/index.ts"),
      "@zinc/workflow": path.resolve(__dirname, "packages/oss/workflow/src/index.ts"),
      "@zinc/execution-engine": path.resolve(__dirname, "packages/oss/execution-engine/src/index.ts"),
      "@zinc/sdk": path.resolve(__dirname, "packages/oss/sdk/src/index.ts"),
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
