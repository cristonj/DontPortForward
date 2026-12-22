import { expect, test } from "vitest";
import { learn, nothingLearned, suggest } from "../lib/suggestions";

const from = (...commands: string[]) => commands.reduce(learn, nothingLearned);

test("whole commands come first, most used on top", () => {
  const learned = from("git status", "git pull", "git pull");
  expect(suggest(learned, "git p")[0]).toBe("git pull");
  expect(suggest(learned, "GIT")).toEqual(expect.arrayContaining(["git pull", "git status"]));
});

test("words combine in ways not typed before", () => {
  const learned = from("sudo systemctl restart nginx", "systemctl status camera");
  expect(suggest(learned, "sudo systemctl st")).toContain("sudo systemctl status");
});

test("nothing to suggest", () => {
  expect(suggest(from("ls"), "")).toEqual([]);
  expect(suggest(from("ls"), "ls")).toEqual([]);
  expect(suggest(from("cat <<E\nsecret\nE"), "cat")).toEqual([]);
});

test("words that match built-in property names are safe", () => {
  const learned = from("constructor toString", "__proto__ x");
  expect(suggest(learned, "constructor")).toEqual(["constructor toString"]);
  expect(suggest(nothingLearned, "constructor ")).toEqual([]);
});

test("learning does not change the earlier value", () => {
  const first = from("ls -la");
  const copy = structuredClone(first);
  learn(first, "ls -la");
  expect(first).toEqual(copy);
});
