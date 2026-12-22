"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { errorMessage, isOnline, timeAgo } from "@/lib/format";
import type { Account, Backend, CommandType, Device } from "@/lib/types";
import { Confirm, IconButton, Menu, type MenuItem, Notice } from "../ui/controls";
import { useAttempt } from "../ui/toast";
import { ConsoleTab, hasHistory } from "./ConsoleTab";
import { FilesTab } from "./FilesTab";
import { SettingsTab } from "./SettingsTab";
import { StatusTab } from "./StatusTab";
import { BackendContext, TABS, type Tab, useBackend, useCommands, useDevices, useLocation, useNow } from "./hooks";

const DOCS = "https://github.com/cristonj/DontPortForward/blob/main/docs/setup.md";
const HISTORY_PAGE = 20;
const EXAMPLES = ["uptime", "df -h", "whoami"];
const TAB_NAMES: Record<Tab, string> = { console: "Console", files: "Files", status: "Status", settings: "Settings" };

interface Props {
  backend: Backend;
  account: Account;
  onExit: () => void;
  exitLabel?: string;
  examples?: string[];
}

export function App({ backend, ...props }: Props) {
  return (
    <BackendContext value={backend}>
      <Shell {...props} />
    </BackendContext>
  );
}

function Shell({ account, onExit, exitLabel = "Sign out", examples = EXAMPLES }: Omit<Props, "backend">) {
  const { data: devices, error } = useDevices();
  const { deviceId, tab, go } = useLocation();
  const now = useNow();
  const drawer = useRef<HTMLDialogElement>(null);

  const device =
    devices?.find((d) => d.id === deviceId) ?? devices?.find((d) => isOnline(d, now)) ?? devices?.[0] ?? null;

  const sidebar = (
    <Sidebar
      devices={devices ?? []}
      selectedId={device?.id}
      onSelect={(id) => {
        go(id, tab);
        drawer.current?.close();
      }}
      account={account}
      onExit={onExit}
      exitLabel={exitLabel}
    />
  );

  return (
    <div className="flex h-dvh overflow-hidden pt-[env(safe-area-inset-top)]">
      <aside className="w-60 shrink-0 border-r border-line bg-surface max-md:hidden">{sidebar}</aside>
      <dialog
        ref={drawer}
        aria-label="Devices"
        onClick={(event) => event.target === event.currentTarget && event.currentTarget.close()}
        className="drawer m-0 h-dvh max-h-none w-72 max-w-[85vw] border-r border-edge bg-surface text-ink md:hidden"
      >
        {sidebar}
      </dialog>
      <main className="flex min-w-0 flex-1 flex-col">
        {device ? (
          <DeviceView
            key={device.id}
            device={device}
            account={account}
            tab={tab}
            onTab={(next) => go(device.id, next)}
            onOpenDevices={() => drawer.current?.showModal()}
            examples={examples}
          />
        ) : error !== null ? (
          <Notice title="Could not load your devices">{errorMessage(error)}</Notice>
        ) : !devices ? (
          <Notice title="Loading your devices" />
        ) : (
          <Notice title="No devices yet">
            <p>
              No device lists <span className="text-ink">{account.email}</span> in its allowed emails.
            </p>
            <p className="mt-4 flex justify-center gap-5 font-medium">
              <a href={DOCS} className="text-accent hover:underline">
                Set up a device
              </a>
              <button type="button" onClick={onExit} className="text-accent hover:underline">
                Use another account
              </button>
            </p>
          </Notice>
        )}
      </main>
    </div>
  );
}

interface SidebarProps {
  devices: Device[];
  selectedId?: string;
  onSelect: (id: string) => void;
  account: Account;
  onExit: () => void;
  exitLabel: string;
}

function Sidebar({ devices, selectedId, onSelect, account, onExit, exitLabel }: SidebarProps) {
  const now = useNow();
  return (
    <div className="flex h-full flex-col">
      <div className="flex h-14 shrink-0 items-center gap-2.5 px-4 text-sm font-semibold">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/logo.svg" alt="" width={26} height={26} />
        DontPortForward
      </div>
      <nav aria-label="Devices" className="min-h-0 flex-1 overflow-y-auto px-2 py-2">
        <ul className="flex flex-col gap-0.5">
          {devices.map((device) => (
            <li key={device.id}>
              <button
                type="button"
                aria-current={device.id === selectedId || undefined}
                onClick={() => onSelect(device.id)}
                className="flex h-10 w-full items-center gap-3 rounded-lg px-3 text-left text-sm text-muted hover:bg-raised hover:text-ink aria-[current]:bg-raised aria-[current]:font-medium aria-[current]:text-ink"
              >
                <Dot online={isOnline(device, now)} />
                <span className="truncate">{device.hostname ?? device.id}</span>
              </button>
            </li>
          ))}
        </ul>
      </nav>
      <div className="flex items-center gap-2 border-t border-line py-2 pr-2 pl-4 pb-[max(0.5rem,env(safe-area-inset-bottom))]">
        <span title={account.email} className="min-w-0 flex-1 truncate text-sm text-muted">
          {account.name || account.email}
        </span>
        <IconButton icon="LogOut" label={exitLabel} onClick={onExit} />
      </div>
    </div>
  );
}

function Dot({ online }: { online: boolean }) {
  return (
    <span className={`size-2 shrink-0 rounded-full ${online ? "bg-good" : "border-[1.5px] border-faint"}`}>
      <span className="sr-only">{online ? "Online" : "Offline"}</span>
    </span>
  );
}

interface DeviceViewProps {
  device: Device;
  account: Account;
  tab: Tab;
  onTab: (tab: Tab) => void;
  onOpenDevices: () => void;
  examples: string[];
}

interface Question {
  title: string;
  body: string;
  action: string;
  isDanger?: boolean;
  onConfirm: () => void;
}

function DeviceView({ device, account, tab, onTab, onOpenDevices, examples }: DeviceViewProps) {
  const backend = useBackend();
  const attempt = useAttempt();
  const now = useNow();
  const [count, setCount] = useState(HISTORY_PAGE);
  const commands = useCommands(device.id, count);
  const [question, setQuestion] = useState<Question | null>(null);
  const online = isOnline(device, now);
  const name = device.hostname ?? device.id;
  const deviceId = device.id;

  const send = useCallback(
    (type: CommandType, command: string) => attempt(() => backend.send(deviceId, type, command)),
    [attempt, backend, deviceId],
  );
  const run = useCallback((command: string) => send("shell", command), [send]);

  useEffect(() => {
    document.title = `${name} · DontPortForward`;
  }, [name]);

  const items: MenuItem[] = [
    {
      label: "Restart agent",
      icon: "Restart",
      onSelect: () =>
        setQuestion({
          title: "Restart the agent?",
          body: "This stops running commands, including the startup file, and starts the agent again. The startup file runs again when it is back.",
          action: "Restart",
          onConfirm: () => {
            send("restart", "restart");
            onTab("console");
          },
        }),
    },
    // Agents older than 1.0 do not know this command.
    ...(device.agent_version
      ? [
          {
            label: "Reboot device",
            icon: "Power" as const,
            onSelect: () =>
              setQuestion({
                title: `Reboot ${name}?`,
                body: "Everything running on it stops. It comes back by itself only if the agent is set to start at boot.",
                action: "Reboot",
                isDanger: true,
                onConfirm: () => {
                  send("reboot", "reboot");
                  onTab("console");
                },
              }),
          },
        ]
      : []),
    {
      label: "Clear history",
      icon: "Trash",
      isDanger: true,
      disabled: !hasHistory(commands.data),
      onSelect: () =>
        setQuestion({
          title: "Clear the history?",
          body: "This deletes every finished command and its output for everyone who uses this device. Running commands stay.",
          action: "Clear",
          isDanger: true,
          onConfirm: () => attempt(() => backend.clearHistory(deviceId)),
        }),
    },
  ];

  return (
    <>
      <header className="grid shrink-0 grid-cols-[auto_1fr_auto] items-center border-b border-line bg-surface px-2 md:px-5">
        <IconButton icon="Menu" label="Devices" onClick={onOpenDevices} className="md:hidden" />
        <div className="flex h-14 min-w-0 items-center gap-2.5 px-2 md:px-0">
          <Dot online={online} />
          <h1 className="truncate text-[15px] font-semibold">{name}</h1>
        </div>
        <Menu label="Device actions" items={items} />
        <nav
          aria-label="Views"
          className="col-span-3 flex max-md:-mx-1 lg:col-span-1 lg:col-start-2 lg:row-start-1 lg:mx-auto"
        >
          {TABS.map((id) => (
            <button
              key={id}
              type="button"
              aria-current={tab === id ? "page" : undefined}
              onClick={() => onTab(id)}
              className="relative h-10 px-3 text-sm text-muted hover:text-ink aria-[current]:font-medium aria-[current]:text-ink aria-[current]:after:absolute aria-[current]:after:inset-x-3 aria-[current]:after:-bottom-px aria-[current]:after:h-0.5 aria-[current]:after:rounded-full aria-[current]:after:bg-accent max-md:flex-1 lg:h-14"
            >
              {TAB_NAMES[id]}
            </button>
          ))}
        </nav>
      </header>
      {!online && (
        <p role="status" className="shrink-0 border-b border-line bg-warn/10 px-4 py-2 text-center text-sm text-warn">
          Offline. Last seen {timeAgo(device.lastSeen, now)}.
        </p>
      )}
      {tab === "console" && (
        <ConsoleTab
          deviceId={device.id}
          accountId={account.id}
          commands={commands.data}
          error={commands.error}
          examples={examples}
          hasMore={(commands.data?.length ?? 0) >= count}
          onMore={() => setCount(count + 2 * HISTORY_PAGE)}
          onRun={run}
        />
      )}
      {tab === "files" && (
        <FilesTab
          device={device}
          onRun={(command) => {
            run(command);
            onTab("console");
          }}
        />
      )}
      {tab === "status" && <StatusTab device={device} />}
      {tab === "settings" && <SettingsTab device={device} />}
      {question && <Confirm {...question} onClose={() => setQuestion(null)} />}
    </>
  );
}
