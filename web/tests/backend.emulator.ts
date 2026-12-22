// The console's own Firebase code, held to the published rules.
import { readFileSync } from "node:fs";
import { type RulesTestEnvironment, initializeTestEnvironment } from "@firebase/rules-unit-testing";
import { doc, getDoc, setDoc, updateDoc } from "firebase/firestore";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import type { Command, Device } from "../lib/types";

const OWNER = "owner@example.com";
const firebase = vi.hoisted(() => ({ db: undefined as unknown, storage: () => undefined as unknown }));
vi.mock("../lib/firebase/data", () => firebase);

let env: RulesTestEnvironment;
const read = (name: string) => readFileSync(new URL(`../../${name}`, import.meta.url), "utf8");

/** Act as the agent, which skips the rules. */
const asAgent = (path: string, data: object) =>
  env.withSecurityRulesDisabled((admin) => setDoc(doc(admin.firestore(), path), data, { merge: true }));

beforeAll(async () => {
  env = await initializeTestEnvironment({
    projectId: "demo-dpf",
    firestore: { rules: read("firestore.rules") },
    storage: { rules: read("storage.rules") },
  });
  await env.clearFirestore();
  await env.clearStorage();
  const owner = env.authenticatedContext("owner", { email: OWNER, email_verified: true });
  firebase.db = owner.firestore();
  const storage = owner.storage();
  firebase.storage = () => storage;
  await asAgent("devices/pi", { allowed_emails: [OWNER], hostname: "pi", last_seen: new Date() });
  await asAgent("devices/other", { allowed_emails: ["someone@example.com"] });
});
afterAll(() => env.cleanup());

test("everything the console does is allowed and arrives", async () => {
  const { createFirebaseBackend } = await import("../lib/backend/firebase");
  const backend = createFirebaseBackend(OWNER);
  const failed = vi.fn();

  let devices: Device[] = [];
  let commands: Command[] = [];
  const stops = [
    backend.watchDevices((next) => (devices = next), failed),
    backend.watchCommands("pi", 2, (next) => (commands = next), failed),
  ];
  await vi.waitFor(() => expect(devices.map((d) => d.id)).toEqual(["pi"]));
  expect(devices[0].lastSeen).toBeGreaterThan(0);

  await backend.send("pi", "shell", "sleep 9");
  await vi.waitFor(() => expect(commands).toMatchObject([{ command: "sleep 9", status: "pending" }]));
  const { id } = commands[0];
  await asAgent(`devices/pi/commands/${id}`, { status: "processing" });
  await backend.requestOutput("pi", id, 100);
  await backend.cancel("pi", id);
  const stored = await getDoc(doc(firebase.db as never, `devices/pi/commands/${id}`));
  expect(stored.data()).toMatchObject({ kill_signal: true, output_request: { max_chars: 100 } });

  // The running command stays, although it is older than the two most recent ones.
  for (const name of ["one", "two", "three"]) {
    await backend.send("pi", "shell", name);
    await vi.waitFor(() => expect(commands.at(-1)?.command).toBe(name));
    await asAgent(`devices/pi/commands/${commands.at(-1)!.id}`, { status: "completed", output: name });
  }
  await vi.waitFor(() => expect(commands.map((c) => c.command)).toEqual(["sleep 9", "two", "three"]));
  await backend.deleteCommand("pi", commands[1].id);
  await backend.clearHistory("pi");
  await vi.waitFor(() => expect(commands.map((c) => c.command)).toEqual(["sleep 9"]));

  await backend.saveSettings("pi", { polling_rate: 45, startup_file: null });
  await vi.waitFor(() => expect(devices[0].polling_rate).toBe(45));

  await backend.writeFile("pi", "a.py", new Blob(["print(1)"]));
  expect(await backend.listFiles("pi")).toMatchObject([{ name: "a.py", size: 8 }]);
  expect(await backend.readFile("pi", "a.py")).toBe("print(1)");
  await backend.deleteFile("pi", "a.py");
  expect(await backend.listFiles("pi")).toEqual([]);
  await vi.waitFor(() => expect(devices[0]).toHaveProperty("files_changed_at"));

  await expect(updateDoc(doc(firebase.db as never, "devices/other"), { polling_rate: 1 })).rejects.toThrow();
  expect(failed).not.toHaveBeenCalled();
  stops.forEach((stop) => stop());
}, 20_000);
