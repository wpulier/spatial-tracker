import path from "node:path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    testTimeout: 15_000,
    include: ["src/**/*.test.ts", "src/**/*.test.tsx"],
  },
  resolve: {
    alias: {
      "@spatial-tracker/sdk/provider": path.resolve(__dirname, "./src/provider.ts"),
      "@spatial-tracker/sdk/overlay": path.resolve(__dirname, "./src/overlay.ts"),
      "@spatial-tracker/sdk/avatar": path.resolve(__dirname, "./src/avatar.ts"),
      "@spatial-tracker/sdk/phone": path.resolve(__dirname, "./src/phone.ts"),
      "@spatial-tracker/sdk": path.resolve(__dirname, "./src/index.ts"),
    },
  },
});
