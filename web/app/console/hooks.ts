"use client";

import { createContext, useCallback, useContext, useEffect, useState, useSyncExternalStore } from "react";
import type { Backend, Command, Device } from "@/lib/types";

export const BackendContext = createContext<Backend | null>(null);

export function useBackend(): Backend {
  const backend = useContext(BackendContext);
  if (!backend) throw new Error("No backend was provided.");
  return backend;
}

// One clock for every "2 min ago" on the page.
let now = Date.now();
let clock: ReturnType<typeof setInterval> | undefined;
const clockListeners = new Set<() => void>();

function watchClock(listener: () => void) {
  if (!clockListeners.size) {
    now = Date.now();
    clock = setInterval(() => {
      now = Date.now();
      clockListeners.forEach((tell) => tell());
    }, 1000);
  }
  clockListeners.add(listener);
  return () => {
    clockListeners.delete(listener);
    if (!clockListeners.size) clearInterval(clock);
  };
}

export const useNow = () => useSyncExternalStore(watchClock, () => now, () => 0);

interface Loaded<T> {
  data: T | null;
  error: unknown;
}

export function useDevices(): Loaded<Device[]> {
  const backend = useBackend();
  const [state, setState] = useState<Loaded<Device[]>>({ data: null, error: null });
  useEffect(
    () =>
      backend.watchDevices(
        (data) => setState({ data, error: null }),
        (error) => setState((old) => ({ ...old, error })),
      ),
    [backend],
  );
  return state;
}

/** Remount with a key when the device changes. */
export function useCommands(deviceId: string, count: number): Loaded<Command[]> {
  const backend = useBackend();
  const [state, setState] = useState<Loaded<Command[]>>({ data: null, error: null });
  useEffect(
    () =>
      backend.watchCommands(
        deviceId,
        count,
        (data) => setState({ data, error: null }),
        (error) => setState((old) => ({ ...old, error })),
      ),
    [backend, deviceId, count],
  );
  return state;
}

export const TABS = ["console", "files", "status", "settings"] as const;
export type Tab = (typeof TABS)[number];

function watchHash(listener: () => void) {
  window.addEventListener("hashchange", listener);
  return () => window.removeEventListener("hashchange", listener);
}

/** The device and tab live in the address, so reload and the back button work. */
export function useLocation() {
  const hash = useSyncExternalStore(watchHash, () => window.location.hash, () => "");
  const [device = "", tab = ""] = hash.slice(1).split("/");
  const go = useCallback((deviceId: string, next: Tab) => {
    window.location.hash = `${encodeURIComponent(deviceId)}/${next}`;
  }, []);
  return {
    deviceId: decode(device),
    tab: TABS.find((name) => name === tab) ?? "console",
    go,
  };
}

function decode(text: string) {
  try {
    return decodeURIComponent(text);
  } catch {
    return "";
  }
}
