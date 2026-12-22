import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: { alias: { "@": fileURLToPath(new URL(".", import.meta.url)) } },
  test: {
    include: [process.env.FIRESTORE_EMULATOR_HOST ? "tests/*.emulator.ts" : "tests/*.test.ts"],
    // The emulator tests share one project.
    fileParallelism: !process.env.FIRESTORE_EMULATOR_HOST,
  },
});
