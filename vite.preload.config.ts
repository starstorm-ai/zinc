import path from "node:path";
import { defineConfig } from "vite";

export default defineConfig({
  build: {
    target: "node22",
    outDir: path.resolve(__dirname, "apps/desktop/dist/preload"),
    emptyOutDir: true,
    sourcemap: true,
    minify: false,
    lib: {
      entry: path.resolve(__dirname, "apps/desktop/src/preload/preload.ts"),
      formats: ["cjs"],
      fileName: () => "preload.js",
    },
    rollupOptions: {
      external: ["electron"],
      output: {
        exports: "named",
      },
    },
  },
});
