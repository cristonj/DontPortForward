"use client";

import { useCallback, useLayoutEffect, useMemo, useRef } from "react";
import { errorMessage, isActive } from "@/lib/format";
import type { Command } from "@/lib/types";
import { Notice } from "../ui/controls";
import { CommandEntry } from "./CommandEntry";
import { Composer } from "./Composer";
import { useNow } from "./hooks";

const PIN_AFTER_MS = 10 * 60_000;

interface Props {
  deviceId: string;
  accountId: string;
  commands: Command[] | null;
  error: unknown;
  examples: string[];
  hasMore: boolean;
  onMore: () => void;
  onRun: (command: string) => Promise<boolean>;
}

export function ConsoleTab({ deviceId, accountId, commands, error, examples, hasMore, onMore, onRun }: Props) {
  const now = useNow();
  const scroller = useRef<HTMLDivElement>(null);
  const followsEnd = useRef(true);

  const isPinned = (c: Command) =>
    c.status === "processing" && (c.isStartup || (c.createdAt !== null && now - c.createdAt > PIN_AFTER_MS));
  const pinned = commands?.filter(isPinned) ?? [];
  const feed = commands?.filter((c) => !isPinned(c)) ?? [];

  const hasFeed = feed.length > 0;

  const history = useMemo(() => {
    const typed = commands?.filter((c) => c.type === "shell" && !c.isStartup).map((c) => c.command) ?? [];
    return typed.filter((text, i) => text !== typed[i - 1]);
  }, [commands]);

  // Stay at the newest output unless the reader has scrolled up. The box also shrinks
  // when the keyboard or suggestions open, and the feed grows when an entry expands.
  useLayoutEffect(() => {
    const box = scroller.current;
    if (!box) return;
    const observer = new ResizeObserver(() => {
      if (followsEnd.current) box.scrollTop = box.scrollHeight;
    });
    observer.observe(box);
    for (const child of box.children) observer.observe(child);
    return () => observer.disconnect();
  }, [hasFeed]);

  const run = useCallback(
    (command: string) => {
      followsEnd.current = true;
      return onRun(command);
    },
    [onRun],
  );

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {pinned.length > 0 && (
        <section
          aria-label="Long-running commands"
          className="max-h-[50%] shrink-0 overflow-y-auto border-b border-line px-3 py-3 sm:px-5"
        >
          <ul className="mx-auto flex max-w-4xl flex-col gap-2">
            {pinned.map((command) => (
              <CommandEntry key={command.id} deviceId={deviceId} command={command} onRun={run} isPinned />
            ))}
          </ul>
        </section>
      )}
      <div
        ref={scroller}
        onScroll={({ currentTarget: box }) => {
          followsEnd.current = box.scrollHeight - box.scrollTop - box.clientHeight < 40;
        }}
        className="flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain px-3 sm:px-5"
      >
        {error !== null && <p className="mx-auto w-full max-w-4xl pt-4 text-sm text-bad">{errorMessage(error)}</p>}
        {commands && !hasFeed && (
          <Notice title="Nothing here yet">
            <p>Commands you run show up here with their output.</p>
            <div className="mt-4 flex flex-wrap justify-center gap-2">
              {examples.map((example) => (
                <button
                  key={example}
                  type="button"
                  onClick={() => run(example)}
                  className="h-9 rounded-lg border border-edge bg-raised px-3 font-mono text-[13px] text-ink hover:bg-edge/70"
                >
                  {example}
                </button>
              ))}
            </div>
          </Notice>
        )}
        {hasMore && (
          <button
            type="button"
            onClick={onMore}
            className="mx-auto mt-auto h-10 shrink-0 rounded-lg px-3 text-sm font-medium text-accent hover:underline"
          >
            Show earlier commands
          </button>
        )}
        <ul className="mx-auto mt-auto w-full max-w-4xl shrink-0 divide-y divide-line py-2">
          {feed.map((command) => (
            <CommandEntry key={command.id} deviceId={deviceId} command={command} onRun={run} />
          ))}
        </ul>
      </div>
      <Composer accountId={accountId} history={history} onSend={run} />
    </div>
  );
}

export const hasHistory = (commands: Command[] | null) => commands?.some((c) => !isActive(c)) ?? false;
