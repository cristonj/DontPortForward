import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { createDemoBackend } from "../lib/backend/demo";
import type { Command } from "../lib/types";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

function open(count = 20) {
  const backend = createDemoBackend();
  let commands: Command[] = [];
  backend.watchCommands("cabin-pi", count, (next) => (commands = next), () => {});
  vi.advanceTimersByTime(1);
  return { backend, commands: () => commands };
}

test("a command waits, runs and completes", async () => {
  const { backend, commands } = open();
  await backend.send("cabin-pi", "shell", "uptime");
  expect(commands().at(-1)).toMatchObject({ command: "uptime", status: "pending" });
  vi.advanceTimersByTime(1000);
  expect(commands().at(-1)).toMatchObject({ status: "completed", returnCode: 0 });
});

test("a long command streams until it is stopped", async () => {
  const { backend, commands } = open();
  await backend.send("cabin-pi", "shell", "python shared/weather.py");
  vi.advanceTimersByTime(5000);
  const { id, output } = commands().at(-1)!;
  expect(output.split("\n").length).toBeGreaterThan(2);
  await backend.cancel("cabin-pi", id);
  vi.advanceTimersByTime(5000);
  expect(commands().at(-1)).toMatchObject({ status: "cancelled", output });
});

test("running commands stay when the list is short or cleared", async () => {
  const { backend, commands } = open(1);
  expect(commands().map((c) => c.status)).toEqual(["processing", "completed"]);
  await backend.clearHistory("cabin-pi");
  expect(commands().map((c) => c.status)).toEqual(["processing"]);
});
