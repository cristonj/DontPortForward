// Runs inside the Firebase emulators: npm run test:rules
import { readFileSync } from "node:fs";
import {
  type RulesTestEnvironment,
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
} from "@firebase/rules-unit-testing";
import {
  addDoc,
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
} from "firebase/firestore";
import { deleteObject, getBytes, ref, uploadString } from "firebase/storage";
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "vitest";

let env: RulesTestEnvironment;
const OWNER = "owner@example.com";

const read = (name: string) => readFileSync(new URL(`../../${name}`, import.meta.url), "utf8");
const as = (email: string, verified = true) => env.authenticatedContext(email, { email, email_verified: verified });
const newCommand = (extra = {}) => ({
  command: "uptime",
  type: "shell",
  status: "pending",
  created_at: serverTimestamp(),
  ...extra,
});

beforeAll(async () => {
  env = await initializeTestEnvironment({
    projectId: "demo-dpf",
    firestore: { rules: read("firestore.rules") },
    storage: { rules: read("storage.rules") },
  });
});
afterAll(() => env.cleanup());

beforeEach(async () => {
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async (admin) => {
    const db = admin.firestore();
    await setDoc(doc(db, "devices/pi"), { allowed_emails: [OWNER], polling_rate: 30 });
    await setDoc(doc(db, "devices/open"), { hostname: "no list" });
    await setDoc(doc(db, "devices/empty"), { allowed_emails: [] });
    await setDoc(doc(db, "devices/pi/commands/one"), { command: "ls", status: "completed", output: "x" });
    for (const id of ["pi", "open", "empty", "unknown"]) {
      await uploadString(ref(admin.storage(), `agents/${id}/shared/a.py`), "print()");
    }
  });
});

describe("the owner can do what the console does", () => {
  test("devices", async () => {
    const db = as(OWNER).firestore();
    const mine = await assertSucceeds(
      getDocs(query(collection(db, "devices"), where("allowed_emails", "array-contains", OWNER))),
    );
    expect(mine.size).toBe(1);
    await assertSucceeds(
      updateDoc(doc(db, "devices/pi"), {
        polling_rate: 60,
        heartbeat_interval: 60,
        max_output_chars: 5000,
        startup_file: null,
      }),
    );
    await assertSucceeds(updateDoc(doc(db, "devices/pi"), { files_changed_at: serverTimestamp() }));
  });

  test("commands", async () => {
    const db = as(OWNER).firestore();
    const commands = collection(db, "devices/pi/commands");
    await assertSucceeds(getDocs(query(commands, where("status", "in", ["pending", "processing"]))));
    for (const type of ["shell", "restart", "reboot"]) await assertSucceeds(addDoc(commands, newCommand({ type })));
    const one = doc(db, "devices/pi/commands/one");
    await assertSucceeds(updateDoc(one, { kill_signal: true }));
    await assertSucceeds(updateDoc(one, { output_request: { seconds: 60, request_id: "a", max_chars: 100 } }));
    await assertSucceeds(deleteDoc(one));
  });

  test("files", async () => {
    const file = ref(as(OWNER).storage(), "agents/pi/shared/a.py");
    await assertSucceeds(uploadString(file, "print(1)"));
    await assertSucceeds(getBytes(file));
    await assertSucceeds(deleteObject(file));
  });
});

describe("the owner cannot forge what the device reports", () => {
  test("device", async () => {
    const pi = doc(as(OWNER).firestore(), "devices/pi");
    await assertFails(updateDoc(pi, { allowed_emails: [OWNER, "friend@example.com"] }));
    await assertFails(updateDoc(pi, { last_seen: serverTimestamp() }));
    await assertFails(deleteDoc(pi));
    await assertFails(setDoc(doc(as(OWNER).firestore(), "devices/new"), { allowed_emails: [OWNER] }));
  });

  test("commands", async () => {
    const db = as(OWNER).firestore();
    const commands = collection(db, "devices/pi/commands");
    await assertFails(addDoc(commands, newCommand({ status: "completed" })));
    await assertFails(addDoc(commands, newCommand({ type: "other" })));
    await assertFails(addDoc(commands, newCommand({ created_at: new Date(0) })));
    await assertFails(addDoc(commands, newCommand({ output: "forged" })));
    await assertFails(updateDoc(doc(db, "devices/pi/commands/one"), { output: "forged" }));
    await assertFails(updateDoc(doc(db, "devices/pi/commands/one"), { command: "rm", status: "pending" }));
  });
});

describe.each([
  ["a stranger", () => as("stranger@example.com")],
  ["an unverified copy of the owner's address", () => as(OWNER, false)],
  ["someone signed out", () => env.unauthenticatedContext()],
])("%s has no access", (_who, context) => {
  test("firestore", async () => {
    const db = context().firestore();
    for (const id of ["pi", "open", "empty"]) {
      await assertFails(getDoc(doc(db, `devices/${id}`)));
      await assertFails(getDocs(collection(db, `devices/${id}/commands`)));
      await assertFails(addDoc(collection(db, `devices/${id}/commands`), newCommand()));
      await assertFails(updateDoc(doc(db, `devices/${id}`), { polling_rate: 1 }));
    }
  });

  test("storage", async () => {
    for (const id of ["pi", "open", "empty", "unknown"]) {
      const file = ref(context().storage(), `agents/${id}/shared/a.py`);
      await assertFails(getBytes(file));
      await assertFails(uploadString(file, "bad"));
      await assertFails(deleteObject(file));
    }
  });
});
