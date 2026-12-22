"use client";

import { memo, useEffect, useMemo, useRef, useState } from "react";
import { duration, isActive, plainOutput, timeAgo } from "@/lib/format";
import type { Command } from "@/lib/types";
import { Button, IconButton, Menu } from "../ui/controls";
import { Icon } from "../ui/icons";
import { useAttempt, useToast } from "../ui/toast";
import { useBackend, useNow } from "./hooks";

const CLIPPED_LINES = 16;
// Enough for the clipped view at a comfortable line length.
const CLIPPED_CHARS = 4_000;
const FASTEST_REFRESH_MS = 2_000;
const SLOWEST_REFRESH_MS = 15_000;

const NAMES = { restart: "Restart agent", reboot: "Reboot device" };

interface Props {
  deviceId: string;
  command: Command;
  onRun: (command: string) => void;
  /** Long-running commands sit above the history and start closed. */
  isPinned?: boolean;
}

export const CommandEntry = memo(function CommandEntry({ deviceId, command, onRun, isPinned = false }: Props) {
  const backend = useBackend();
  const attempt = useAttempt();
  const toast = useToast();
  const [isOpen, setIsOpen] = useState(!isPinned);
  const [showsAll, setShowsAll] = useState(false);
  const [isStopping, setIsStopping] = useState(false);
  const active = isActive(command);
  const isShell = command.type === "shell";
  const name = command.type === "restart" || command.type === "reboot" ? NAMES[command.type] : command.command;

  useLiveOutput(deviceId, command, isOpen && isShell && command.status === "processing", showsAll);

  const copy = (text: string) =>
    attempt(async () => {
      await navigator.clipboard.writeText(text);
      toast("Copied");
    });

  async function stop() {
    setIsStopping(true);
    if (!(await attempt(() => backend.cancel(deviceId, command.id)))) setIsStopping(false);
  }

  const title = (
    <>
      <span className={`select-none ${active ? "text-accent" : "text-faint"}`}>{isShell ? "$" : "›"}</span>
      <span className="min-w-0 wrap-break-word whitespace-pre-wrap">{name}</span>
    </>
  );

  return (
    <li className={isPinned ? "rounded-xl border border-line bg-surface px-3 py-1.5" : "py-2.5"}>
      <div className="flex items-start gap-2">
        {isPinned ? (
          <button
            type="button"
            aria-expanded={isOpen}
            onClick={() => setIsOpen(!isOpen)}
            className="flex min-w-0 flex-1 gap-2.5 py-2 text-left font-mono text-sm leading-5"
          >
            <Icon
              name="ChevronDown"
              size={16}
              className={`mt-0.5 text-faint transition-transform ${isOpen ? "" : "-rotate-90"}`}
            />
            <span className={`min-w-0 ${isOpen ? "wrap-break-word whitespace-pre-wrap" : "truncate"}`}>
              {isOpen ? name : name.replace(/\S*shared\/(?=\S)/, "")}
            </span>
          </button>
        ) : (
          <div className="flex min-w-0 flex-1 gap-2.5 py-2 font-mono text-sm leading-5">{title}</div>
        )}
        <div className={`flex shrink-0 items-center gap-1 ${isPinned ? "" : "-mr-2"}`}>
          <State command={command} />
          {active && isShell && (
            <Button icon="Stop" onClick={stop} disabled={isStopping} aria-label="Stop" className="ml-1.5 h-8 px-2.5">
              <span className="max-sm:hidden">{isStopping ? "Stopping" : "Stop"}</span>
            </Button>
          )}
          {!active && isShell && (
            <IconButton icon="Repeat" label="Run again" onClick={() => onRun(command.command)} className="max-sm:hidden" />
          )}
          <Menu
            label="Command actions"
            items={[
              ...(isShell && !active
                ? [{ label: "Run again", icon: "Repeat" as const, onSelect: () => onRun(command.command) }]
                : []),
              { label: "Copy command", icon: "Copy", onSelect: () => copy(command.command) },
              {
                label: "Copy output",
                icon: "Copy",
                disabled: !command.output && !command.error,
                onSelect: () => copy(plainOutput(command.output + command.error)),
              },
              {
                label: "Delete",
                icon: "Trash",
                isDanger: true,
                disabled: command.status === "processing",
                onSelect: () => attempt(() => backend.deleteCommand(deviceId, command.id)),
              },
            ]}
          />
        </div>
      </div>
      {isOpen && (
        <div className={isPinned ? "pl-1.5" : ""}>
          <Output command={command} showsAll={showsAll} onToggle={() => setShowsAll(!showsAll)} />
        </div>
      )}
    </li>
  );
});

function State({ command }: { command: Command }) {
  const now = useNow();
  const { status, createdAt, completedAt, returnCode } = command;
  const started = createdAt ?? now;
  let label = timeAgo(createdAt, now);
  let color = "text-faint";
  if (status === "pending") label = "Waiting";
  else if (status === "processing") label = duration(now - started);
  else if (status === "cancelled") label = `Stopped ${label}`;
  else if (returnCode) {
    label = `Exit ${returnCode}`;
    color = "text-bad";
  }
  const took = completedAt && createdAt ? `, took ${duration(completedAt - createdAt)}` : "";
  return (
    <span
      title={createdAt ? new Date(createdAt).toLocaleString() + took : undefined}
      className={`flex items-center gap-2 text-xs whitespace-nowrap tabular-nums ${color}`}
    >
      {isActive(command) && (
        <span className={`busy size-2 rounded-full ${status === "pending" ? "bg-warn" : "bg-accent"}`} />
      )}
      {label}
    </span>
  );
}

interface OutputProps {
  command: Command;
  showsAll: boolean;
  onToggle: () => void;
}

function Output({ command, showsAll, onToggle }: OutputProps) {
  const output = useMemo(() => lines(command.output), [command.output]);
  const error = useMemo(() => lines(command.error), [command.error]);
  const total = output.length + error.length;

  if (!total) {
    if (command.type !== "shell" || command.status === "pending") return null;
    const text = command.status === "processing" ? "No output yet" : "No output";
    return <p className="pb-2 pl-5 text-sm text-faint">{text}</p>;
  }

  const hidden = showsAll ? 0 : Math.max(0, total - CLIPPED_LINES);
  return (
    <div className="pb-2 pl-5 font-mono text-[13px] leading-5 wrap-anywhere whitespace-pre-wrap">
      {(total > CLIPPED_LINES || output[0] === "... (truncated)") && (
        <button
          type="button"
          onClick={onToggle}
          className="mb-1 rounded font-sans text-xs font-medium text-accent hover:underline"
        >
          {showsAll ? "Show less" : "Show all output"}
        </button>
      )}
      <div className="text-muted">{output.slice(hidden).join("\n")}</div>
      <div className="text-bad">{error.slice(Math.max(0, hidden - output.length)).join("\n")}</div>
    </div>
  );
}

function lines(text: string): string[] {
  const plain = plainOutput(text).replace(/\s+$/, "");
  return plain ? plain.split("\n") : [];
}

/** Agents send output on request, so ask while someone is looking. Slow down when nothing changes. */
function useLiveOutput(deviceId: string, command: Command, isLive: boolean, wantsAll: boolean) {
  const backend = useBackend();
  const lineCount = useRef(command.outputLines);
  useEffect(() => {
    lineCount.current = command.outputLines;
  }, [command.outputLines]);

  const { id } = command;
  useEffect(() => {
    if (!isLive) return;
    let delay = FASTEST_REFRESH_MS;
    let seen = -1;
    let timer: ReturnType<typeof setTimeout>;
    const refresh = () => {
      if (document.visibilityState === "visible") {
        // A missed refresh is not worth a message. The next one will do.
        backend.requestOutput(deviceId, id, wantsAll ? undefined : CLIPPED_CHARS).catch(() => {});
        delay = lineCount.current === seen ? Math.min(delay * 1.5, SLOWEST_REFRESH_MS) : FASTEST_REFRESH_MS;
        seen = lineCount.current;
      }
      timer = setTimeout(refresh, delay);
    };
    timer = setTimeout(refresh, wantsAll ? 0 : 600);
    return () => clearTimeout(timer);
  }, [backend, deviceId, id, isLive, wantsAll]);
}
