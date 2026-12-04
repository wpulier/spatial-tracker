import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import tailwindcssPostcss from "@tailwindcss/postcss";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const pkgRoot = path.resolve(__dirname, "..");

export default defineConfig({
  root: __dirname,
  base: "/studio/",
  esbuild: {
    jsx: "automatic",
  },
  css: {
    postcss: {
      plugins: [tailwindcssPostcss()],
    },
  },
  resolve: {
    dedupe: ["react", "react-dom"],
    alias: {
      "@spatial-tracker/sdk/provider": path.resolve(pkgRoot, "src/provider.ts"),
      "@spatial-tracker/sdk/overlay": path.resolve(pkgRoot, "src/overlay.ts"),
      "@spatial-tracker/sdk/avatar": path.resolve(pkgRoot, "src/avatar.ts"),
      "@spatial-tracker/sdk/phone": path.resolve(pkgRoot, "src/phone.ts"),
      "@spatial-tracker/sdk/capture": path.resolve(pkgRoot, "src/capture.ts"),
      "@spatial-tracker/sdk/gpu": path.resolve(pkgRoot, "src/gpu.ts"),
      "@spatial-tracker/sdk": path.resolve(pkgRoot, "src/index.ts"),
    },
  },
  server: {
    host: "127.0.0.1",
    port: 8775,
    strictPort: false,
    fs: {
      allow: [pkgRoot],
    },
  },
  build: {
    outDir: path.resolve(__dirname, "dist"),
    emptyOutDir: true,
    sourcemap: false,
    rollupOptions: {
      onwarn(warning, warn) {
        if (warning.code === "MODULE_LEVEL_DIRECTIVE" && warning.message.includes('"use client"')) {
          return;
        }
        warn(warning);
      },
    },
  },
  worker: {
    format: "es",
  },
});
