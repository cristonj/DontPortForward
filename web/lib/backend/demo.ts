import { isActive } from "../format";
import type { Backend, Command, CommandType, Device, SharedFile } from "../types";

const MINUTE = 60_000;
const WEATHER = `"""Log the shed temperature every few seconds."""
import random
import time

while True:
    print(f"shed {4 + random.random():.1f} C, humidity 61%")
    time.sleep(3)
`;

const ANSWERS: Record<string, string> = {
  uptime: " 14:02:11 up 3 days,  4:12,  1 user,  load average: 0.21, 0.18, 0.12",
  whoami: "pi",
  pwd: "/home/pi/DontPortForward/agent",
  "ls shared": "backup.sh\nweather.py",
  "df -h /": "Filesystem      Size  Used Avail Use% Mounted on\n/dev/mmcblk0p2  117G   19G   94G  17% /",
  "free -h":
    "               total        used        free      shared  buff/cache   available\nMem:           3.7Gi       612Mi       2.1Gi        34Mi       1.1Gi       3.1Gi\nSwap:           99Mi          0B        99Mi",
  "vcgencmd measure_temp": "temp=43.8'C",
  "bash shared/backup.sh": "photos: 214 files copied\nlogs: 12 files copied\nBackup finished",
  "git log --oneline -3": "a41c9d2 Retry uploads after a dropped connection\n88f01be Log shed temperature\n5d0e7aa First commit",
};

export const DEMO_ACCOUNT = { id: "demo", name: "Demo", email: "you@example.com" };
export const DEMO_COMMANDS = ["uptime", "df -h /", "python shared/weather.py"];

/** Invented devices that live in this tab. Nothing is sent anywhere. */
export function createDemoBackend(now = Date.now()): Backend {
  let nextId = 1;
  const listeners = new Set<() => void>();
  const running = new Map<string, ReturnType<typeof setInterval>>();

  const device = (id: string, extra: Partial<Device>): Device => ({
    id,
    hostname: id,
    platform: "Linux",
    agent_version: "1.0.0",
    lastSeen: now,
    polling_rate: 30,
    heartbeat_interval: 60,
    max_output_chars: 50_000,
    allowed_emails: [DEMO_ACCOUNT.email],
    git: { branch: "main", commit: "a41c9d2", is_dirty: false, last_commit_date: "2026-12-18 09:12:40 -0600" },
    ...extra,
  });
  const devices: Device[] = [
    device("cabin-pi", {
      release: "6.12.34-v8",
      ip: "192.168.1.40",
      startup_file: "weather.py",
      stats: {
        cpu_percent: 12,
        memory_percent: 16.4,
        disk_percent: 17.2,
        disk_free: 94e9,
        disk_total: 117e9,
        boot_time: (now - 76.2 * 60 * MINUTE) / 1000,
      },
    }),
    device("garage-server", {
      release: "6.8.0-79-generic",
      ip: "10.0.0.12",
      stats: {
        cpu_percent: 34,
        memory_percent: 58.1,
        disk_percent: 81.5,
        disk_free: 185e9,
        disk_total: 1e12,
        boot_time: (now - 41 * 24 * 60 * MINUTE) / 1000,
      },
    }),
    device("studio-pc", {
      platform: "Windows",
      release: "11",
      ip: "10.0.0.31",
      lastSeen: now - 190 * MINUTE,
      stats: { cpu_percent: 3, memory_percent: 41, disk_percent: 63, disk_free: 372e9, disk_total: 1e12 },
    }),
  ];

  const make = (type: CommandType, command: string, extra: Partial<Command> = {}): Command => ({
    id: `demo-${nextId++}`,
    type,
    command,
    status: "completed",
    createdAt: now,
    completedAt: now,
    output: "",
    error: "",
    outputLines: 0,
    returnCode: 0,
    isStartup: false,
    ...extra,
  });
  const past = (minutes: number, command: string, extra: Partial<Command> = {}) =>
    make("shell", command, {
      createdAt: now - minutes * MINUTE,
      completedAt: now - minutes * MINUTE + 420,
      output: ANSWERS[command] ? `${ANSWERS[command]}\n` : "",
      ...extra,
    });
  const history: Record<string, Command[]> = {
    "cabin-pi": [
      past(190, "python shared/weather.py", {
        status: "processing",
        completedAt: null,
        returnCode: null,
        isStartup: true,
        output: "shed 4.6 C, humidity 61%\nshed 4.4 C, humidity 61%\nshed 4.5 C, humidity 61%\n",
        outputLines: 3800,
      }),
      past(26, "df -h /"),
      past(25, "bash shared/backup.sh", { completedAt: now - 25 * MINUTE + 8_400 }),
      past(9, "systemctl status camera", {
        error: "Unit camera.service could not be found.\n",
        returnCode: 4,
      }),
      past(2, "vcgencmd measure_temp"),
    ],
    "garage-server": [past(300, "uptime")],
    "studio-pc": [],
  };
  const files: Record<string, Map<string, { content: Blob; updatedAt: number }>> = {
    "cabin-pi": new Map([
      ["weather.py", { content: new Blob([WEATHER]), updatedAt: now - 3 * 24 * 60 * MINUTE }],
      [
        "backup.sh",
        {
          content: new Blob(["#!/bin/bash\nset -e\nrsync -a ~/photos ~/logs /mnt/backup/\necho 'Backup finished'\n"]),
          updatedAt: now - 9 * 24 * 60 * MINUTE,
        },
      ],
    ]),
    "garage-server": new Map(),
    "studio-pc": new Map(),
  };

  const changed = () => listeners.forEach((listener) => listener());
  const change = (deviceId: string, id: string, update: Partial<Command>) => {
    history[deviceId] = history[deviceId].map((c) => (c.id === id ? { ...c, ...update } : c));
    changed();
  };
  const watch = (emit: () => void) => {
    const first = setTimeout(emit, 0);
    listeners.add(emit);
    return () => {
      clearTimeout(first);
      listeners.delete(emit);
    };
  };
  const reading = () => `shed ${(4 + Math.random()).toFixed(1)} C, humidity 61%\n`;
  const find = (deviceId: string, id: string) => history[deviceId].find((c) => c.id === id);

  function run(deviceId: string, item: Command) {
    if (item.command.startsWith("python shared/weather.py")) {
      const timer = setInterval(() => {
        const current = find(deviceId, item.id);
        if (!current) return clearInterval(timer);
        change(deviceId, item.id, { output: current.output + reading(), outputLines: current.outputLines + 1 });
      }, 1500);
      running.set(item.id, timer);
      return change(deviceId, item.id, { status: "processing" });
    }
    const answer = ANSWERS[item.command];
    const reply =
      item.type === "shell"
        ? answer
          ? { output: `${answer}\n`, returnCode: 0 }
          : { error: `The demo only knows a few commands. Try ${DEMO_COMMANDS.join(", ")}.\n`, returnCode: 127 }
        : { output: item.type === "reboot" ? "Device rebooting..." : "Agent restarting..." };
    change(deviceId, item.id, { status: "completed", completedAt: Date.now(), ...reply });
  }

  return {
    watchDevices: (onChange) =>
      watch(() => onChange(devices.map((d) => (d.lastSeen === now ? { ...d, lastSeen: Date.now() } : d)))),
    watchCommands: (deviceId, count, onChange) =>
      watch(() => onChange(history[deviceId].filter((c, i, all) => isActive(c) || i >= all.length - count))),
    async send(deviceId, type, command) {
      const item = make(type, command, {
        status: "pending",
        createdAt: Date.now(),
        completedAt: null,
        returnCode: null,
      });
      history[deviceId] = [...history[deviceId], item];
      changed();
      if (deviceId !== "studio-pc") setTimeout(() => find(deviceId, item.id) && run(deviceId, item), 450);
    },
    async cancel(deviceId, id) {
      clearInterval(running.get(id));
      change(deviceId, id, { status: "cancelled", completedAt: Date.now(), returnCode: -15 });
    },
    async requestOutput(deviceId, id) {
      const item = find(deviceId, id);
      if (item?.isStartup)
        change(deviceId, id, { output: item.output + reading(), outputLines: item.outputLines + 1 });
    },
    async deleteCommand(deviceId, id) {
      history[deviceId] = history[deviceId].filter((c) => c.id !== id);
      changed();
    },
    async clearHistory(deviceId) {
      history[deviceId] = history[deviceId].filter(isActive);
      changed();
    },
    async saveSettings(deviceId, settings) {
      Object.assign(devices.find((d) => d.id === deviceId) ?? {}, settings);
      changed();
    },
    listFiles: async (deviceId) =>
      [...files[deviceId]]
        .map(([name, { content, updatedAt }]): SharedFile => ({ name, size: content.size, updatedAt }))
        .sort((a, b) => a.name.localeCompare(b.name)),
    readFile: async (deviceId, name) => files[deviceId].get(name)?.content.text() ?? "",
    async writeFile(deviceId, name, content) {
      files[deviceId].set(name, { content, updatedAt: Date.now() });
    },
    async deleteFile(deviceId, name) {
      files[deviceId].delete(name);
    },
    fileUrl: async (deviceId, name) => URL.createObjectURL(files[deviceId].get(name)?.content ?? new Blob()),
  };
}
