import {
  Timestamp,
  type DocumentData,
  type Query,
  type QueryDocumentSnapshot,
  addDoc,
  collection,
  deleteDoc,
  doc,
  getDocs,
  limit,
  limitToLast,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  updateDoc,
  where,
  writeBatch,
} from "firebase/firestore";
import { deleteObject, getDownloadURL, getMetadata, listAll, ref as storageRef, uploadBytes } from "firebase/storage";
import { db, storage } from "../firebase/data";
import type { Backend, Command, Device } from "../types";

const OUTPUT_WINDOW_S = 3600;
const MAX_BATCH = 500;

const millis = (value: unknown) => (value instanceof Timestamp ? value.toMillis() : null);
const commands = (deviceId: string) => collection(db, "devices", deviceId, "commands");
const command = (deviceId: string, id: string) => doc(db, "devices", deviceId, "commands", id);
const file = (deviceId: string, name = "") => storageRef(storage(), `agents/${deviceId}/shared/${name}`);

/** The device checks its files rarely, so tell it when to look. */
const filesChanged = (deviceId: string) =>
  updateDoc(doc(db, "devices", deviceId), { files_changed_at: serverTimestamp() });

function toCommand(snapshot: QueryDocumentSnapshot<DocumentData>): Command {
  // Show a new command at once, before the server has set its time.
  const data = snapshot.data({ serverTimestamps: "estimate" });
  return {
    id: snapshot.id,
    type: data.type ?? "shell",
    command: data.command ?? "",
    status: data.status,
    createdAt: millis(data.created_at),
    completedAt: millis(data.completed_at),
    output: data.output ?? "",
    error: data.error ?? "",
    outputLines: data.output_lines ?? 0,
    returnCode: data.return_code ?? null,
    isStartup: data.is_startup === true,
  };
}

export function createFirebaseBackend(email: string): Backend {
  return {
    watchDevices: (onChange, onError) =>
      onSnapshot(
        // The security rules only allow queries for devices that list this account.
        query(collection(db, "devices"), where("allowed_emails", "array-contains", email)),
        (snapshot) =>
          onChange(
            snapshot.docs
              .map((d) => ({ ...d.data(), id: d.id, lastSeen: millis(d.data().last_seen) }) as Device)
              .sort((a, b) => (a.hostname ?? a.id).localeCompare(b.hostname ?? b.id)),
          ),
        onError,
      ),

    watchCommands(deviceId, count, onChange, onError) {
      // Something started days ago can be older than the recent history, so watch it separately.
      const lists: { recent?: Command[]; active?: Command[] } = {};
      const watch = (key: keyof typeof lists, commandQuery: Query) =>
        onSnapshot(
          commandQuery,
          (snapshot) => {
            lists[key] = snapshot.docs.map(toCommand);
            if (!lists.recent || !lists.active) return;
            // The recent list also has finished commands, so its copy is never the older one.
            const all = new Map([...lists.active, ...lists.recent].map((c) => [c.id, c]));
            onChange([...all.values()].sort((a, b) => (a.createdAt ?? 0) - (b.createdAt ?? 0)));
          },
          onError,
        );
      const stops = [
        watch("recent", query(commands(deviceId), orderBy("created_at"), limitToLast(count))),
        watch("active", query(commands(deviceId), where("status", "in", ["pending", "processing"]))),
      ];
      return () => stops.forEach((stop) => stop());
    },

    async send(deviceId, type, text) {
      await addDoc(commands(deviceId), { command: text, type, status: "pending", created_at: serverTimestamp() });
    },

    cancel: (deviceId, id) => updateDoc(command(deviceId, id), { kill_signal: true }),

    requestOutput: (deviceId, id, maxChars) =>
      updateDoc(command(deviceId, id), {
        output_request: {
          seconds: OUTPUT_WINDOW_S,
          request_id: crypto.randomUUID(),
          ...(maxChars && { max_chars: maxChars }),
        },
      }),

    deleteCommand: (deviceId, id) => deleteDoc(command(deviceId, id)),

    async clearHistory(deviceId) {
      const finished = query(
        commands(deviceId),
        where("status", "in", ["completed", "cancelled"]),
        limit(MAX_BATCH),
      );
      for (;;) {
        const { docs } = await getDocs(finished);
        const batch = writeBatch(db);
        for (const { ref } of docs) batch.delete(ref);
        await batch.commit();
        if (docs.length < MAX_BATCH) return;
      }
    },

    saveSettings: (deviceId, settings) => updateDoc(doc(db, "devices", deviceId), { ...settings }),

    async listFiles(deviceId) {
      const { items } = await listAll(file(deviceId));
      const files = await Promise.all(
        items.map(async (item) => {
          const { size, updated } = await getMetadata(item);
          return { name: item.name, size, updatedAt: Date.parse(updated) };
        }),
      );
      return files.sort((a, b) => a.name.localeCompare(b.name));
    },

    async readFile(deviceId, name) {
      const response = await fetch(await getDownloadURL(file(deviceId, name)));
      if (!response.ok) throw new Error(`Could not read ${name} (HTTP ${response.status}).`);
      return response.text();
    },

    async writeFile(deviceId, name, content) {
      await uploadBytes(file(deviceId, name), content);
      await filesChanged(deviceId);
    },

    async deleteFile(deviceId, name) {
      await deleteObject(file(deviceId, name));
      await filesChanged(deviceId);
    },
    fileUrl: (deviceId, name) => getDownloadURL(file(deviceId, name)),
  };
}
