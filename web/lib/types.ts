import type { SETTING_LIMITS } from "./format";

export type CommandType = "shell" | "api" | "restart" | "reboot";
export type CommandStatus = "pending" | "processing" | "completed" | "cancelled";

/** Times are milliseconds since 1970. docs/protocol.md describes the stored fields. */
export interface Command {
  id: string;
  type: CommandType;
  command: string;
  status: CommandStatus;
  createdAt: number | null;
  completedAt: number | null;
  output: string;
  error: string;
  outputLines: number;
  returnCode: number | null;
  isStartup: boolean;
}

export type NumericSetting = keyof typeof SETTING_LIMITS;

export type DeviceSettings = Partial<Record<NumericSetting, number>> & { startup_file?: string | null };

export interface Device extends DeviceSettings {
  id: string;
  hostname?: string;
  platform?: string;
  release?: string;
  ip?: string;
  /** Missing on agents older than 1.0. */
  agent_version?: string;
  lastSeen: number | null;
  allowed_emails?: string[];
  stats?: {
    cpu_percent?: number;
    memory_percent?: number;
    disk_percent?: number;
    disk_free?: number;
    disk_total?: number;
    boot_time?: number;
  };
  git?: { branch: string; commit: string; is_dirty: boolean; last_commit_date: string };
}

export interface SharedFile {
  name: string;
  size: number;
  updatedAt: number;
}

export interface Account {
  id: string;
  name: string;
  email: string;
}

type Unsubscribe = () => void;

/** Everything the console needs from a server. The demo implements it in memory. */
export interface Backend {
  watchDevices(onChange: (devices: Device[]) => void, onError: (error: unknown) => void): Unsubscribe;
  /** The most recent commands and everything still running. Newest last. */
  watchCommands(
    deviceId: string,
    count: number,
    onChange: (commands: Command[]) => void,
    onError: (error: unknown) => void,
  ): Unsubscribe;
  send(deviceId: string, type: CommandType, command: string): Promise<void>;
  cancel(deviceId: string, commandId: string): Promise<void>;
  /** Ask a running command for recent output. It arrives through watchCommands. */
  requestOutput(deviceId: string, commandId: string, maxChars?: number): Promise<void>;
  deleteCommand(deviceId: string, commandId: string): Promise<void>;
  /** Delete every command that is not waiting or running. */
  clearHistory(deviceId: string): Promise<void>;
  saveSettings(deviceId: string, settings: DeviceSettings): Promise<void>;
  listFiles(deviceId: string): Promise<SharedFile[]>;
  readFile(deviceId: string, name: string): Promise<string>;
  writeFile(deviceId: string, name: string, content: Blob): Promise<void>;
  deleteFile(deviceId: string, name: string): Promise<void>;
  fileUrl(deviceId: string, name: string): Promise<string>;
}
