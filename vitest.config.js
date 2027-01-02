import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["portal/tests/**/*.test.js", "tests/**/*.test.js"],
    testTimeout: 30000,
    hookTimeout: 120000,
    fileParallelism: false,
  },
});
