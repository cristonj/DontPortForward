import { expect, test } from "vitest";
import { duration, fileNameProblem, fileSize, isOnline, plainOutput, runCommand, timeAgo } from "../lib/format";
import type { Device } from "../lib/types";

const MINUTE = 60_000;

test("durations use at most two units", () => {
  expect(duration(420)).toBe("0.4 s");
  expect(duration(59_900)).toBe("59 s");
  expect(duration(190 * MINUTE)).toBe("3 h 10 min");
  expect(duration(76 * 60 * MINUTE)).toBe("3 d 4 h");
});

test("ages use one unit", () => {
  expect(timeAgo(null, 0)).toBe("never");
  expect(timeAgo(1000, 0)).toBe("just now");
  expect(timeAgo(0, 26 * MINUTE)).toBe("26 min ago");
  expect(timeAgo(0, 9 * 24 * 60 * MINUTE)).toBe("9 d ago");
});

test("file sizes", () => {
  expect([80, 1500, 94e9].map(fileSize)).toEqual(["80 B", "1.5 KB", "94 GB"]);
});

test("a device is offline after missing several heartbeats", () => {
  const device = { id: "pi", lastSeen: 0 } as Device;
  expect(isOnline(device, 7 * MINUTE)).toBe(true);
  expect(isOnline(device, 9 * MINUTE)).toBe(false);
  expect(isOnline({ ...device, lastSeen: null }, 0)).toBe(false);
});

test("terminal codes are removed", () => {
  expect(plainOutput("\u001b[1;32mok\u001b[0m \u001b]0;title\u0007done")).toBe("ok done");
  expect(plainOutput("10%\r50%\r100%\r\nnext\r\n")).toBe("100%\nnext\n");
});

test("files run with the right program and safe quoting", () => {
  expect(runCommand("main.py")).toBe("python shared/main.py");
  expect(runCommand("it's here; rm x.sh")).toBe("bash 'shared/it'\\''s here; rm x.sh'");
  expect(runCommand("a b.ps1", "Windows")).toBe('powershell -ExecutionPolicy Bypass -File "shared/a b.ps1"');
  expect(runCommand("notes.txt")).toBeNull();
});

test("file names must work in one flat folder", () => {
  const files = [{ name: "a.py", size: 1, updatedAt: 0 }];
  expect(fileNameProblem("b.py", files)).toBeNull();
  expect(fileNameProblem("a.py", files, "a.py")).toBeNull();
  for (const name of [" ", "a.py", "x/y.py", "..\\y", ".."]) expect(fileNameProblem(name, files)).not.toBeNull();
});
