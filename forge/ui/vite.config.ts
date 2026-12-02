import { defineConfig } from "vite";

export default defineConfig({
  root: "ui",
  base: "./",
  envDir: false,
  oxc: { jsx: { runtime: "automatic" } },
  build: {
    outDir: "../static/lookback",
    emptyOutDir: true,
    target: "es2023",
  },
});
