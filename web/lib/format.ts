import type { Command, Device, SharedFile } from "./types";

/** Matches LIMITS in agent/dpf/settings.py. */
export const SETTING_LIMITS = {
  polling_rate: { default: 30, min: 1, max: 600 },
  heartbeat_interval: { default: 60, min: 10, max: 3600 },
  max_output_chars: { default: 50_000, min: 1_000, max: 500_000 },
} as const;

/** Slow connections can miss several heartbeats in a row. */
const OFFLINE_AFTER_MS = 8 * 60_000;

export function isOnline(device: Device, now: number): boolean {
  return device.lastSeen !== null && now - device.lastSeen < OFFLINE_AFTER_MS;
}

export function isActive(command: Command): boolean {
  return command.status === "pending" || command.status === "processing";
}

export function duration(ms: number): string {
  const seconds = Math.max(0, ms) / 1000;
  if (seconds < 10) return `${seconds.toFixed(1)} s`;
  if (seconds < 60) return `${Math.floor(seconds)} s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} h ${minutes % 60} min`;
  return `${Math.floor(hours / 24)} d ${hours % 24} h`;
}

export function timeAgo(time: number | null, now: number): string {
  if (time === null) return "never";
  const minutes = Math.round((now - time) / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  if (minutes < 24 * 60) return `${Math.floor(minutes / 60)} h ago`;
  return `${Math.floor(minutes / 60 / 24)} d ago`;
}

export function fileSize(bytes: number): string {
  if (bytes < 1000) return `${bytes} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let value = bytes;
  let unit = -1;
  while (value >= 1000 && unit < units.length - 1) {
    value /= 1000;
    unit++;
  }
  return `${value < 10 ? value.toFixed(1) : Math.round(value)} ${units[unit]}`;
}

/** Remove terminal colors and keep what a progress bar shows last on each line. */
export function plainOutput(text: string): string {
  return text
    .replace(/\u001b(?:\[[0-?]*[ -/]*[@-~]|\][^\u0007\u001b]*(?:\u0007|\u001b\\)|[@-Z\\-_])/g, "")
    .replace(/\r\n/g, "\n")
    .replace(/[^\n]*\r(?=[^\n])/g, "")
    .replace(/\r/g, "");
}

export function shellQuote(value: string, platform?: string): string {
  if (/^[\w./-]+$/.test(value)) return value;
  return platform === "Windows" ? `"${value}"` : `'${value.replaceAll("'", `'\\''`)}'`;
}

/** How to run a shared file. Mirrors startup_command in agent/dpf/device.py. */
export function runCommand(name: string, platform?: string): string | null {
  const path = shellQuote(`shared/${name}`, platform);
  const suffix = name.toLowerCase().match(/\.[^.]+$/)?.[0];
  if (suffix === ".py") return `python ${path}`;
  if (suffix === ".sh" || suffix === ".bash") return `bash ${path}`;
  if (suffix === ".ps1") return `powershell -ExecutionPolicy Bypass -File ${path}`;
  if (suffix === ".bat" || suffix === ".cmd") return path.replaceAll("/", "\\");
  return null;
}

/** Files live in one flat folder, so a slash would create something nobody can see. */
export function fileNameProblem(name: string, files: SharedFile[], original?: string): string | null {
  if (!name.trim()) return "Enter a name.";
  if (/[\\/]/.test(name)) return "Names cannot contain slashes.";
  if (name === "." || name === "..") return "Choose another name.";
  if (name !== original && files.some((file) => file.name === name)) return "A file with this name exists.";
  return null;
}

export function errorMessage(error: unknown): string {
  const { code, message } = (error ?? {}) as { code?: string; message?: string };
  if (code?.includes("permission-denied") || code?.includes("unauthorized")) return "This account is not allowed to do that.";
  if (code?.includes("unavailable") || code?.includes("network")) return "No connection. Check your network and try again.";
  return message || "Something went wrong.";
}
