import { defineConfig } from "@playwright/test";
import base from "./playwright.config";

export default defineConfig({
  testDir: "./tests/ui",
  testMatch: "**/visual.audit.ts",
  projects: [{ name: "before" }, { name: "current" }],
  timeout: 120_000,
  use: { ...base.use, actionTimeout: 15000, contextOptions: { reducedMotion: "reduce" }, baseURL: "http://127.0.0.1:1429" },
  webServer: {
    command: "npm run dev -- --host 127.0.0.1 --port 1429",
    url: "http://127.0.0.1:1429",
    reuseExistingServer: false,
  },
});
