"use client";

import { duration, fileSize, isOnline, timeAgo } from "@/lib/format";
import type { Device } from "@/lib/types";
import { useNow } from "./hooks";

export function StatusTab({ device }: { device: Device }) {
  const now = useNow();
  const { stats = {}, git } = device;
  const details: [string, React.ReactNode][] = [
    ["Last seen", timeAgo(device.lastSeen, now)],
    ["Up for", stats.boot_time && isOnline(device, now) ? duration(now - stats.boot_time * 1000) : null],
    ["System", [device.platform, device.release].filter(Boolean).join(" ")],
    ["Local address", device.ip && <span className="font-mono text-[13px]">{device.ip}</span>],
    ["Device ID", <span key="id" className="font-mono text-[13px]">{device.id}</span>],
    ["Agent", device.agent_version ?? "Older than 1.0"],
    [
      "Code",
      git && (
        <>
          <span className="font-mono text-[13px]">
            {git.branch} {git.commit}
          </span>
          {git.is_dirty && <span className="text-warn"> with local changes</span>}
        </>
      ),
    ],
  ];
  const free = stats.disk_free !== undefined ? `${fileSize(stats.disk_free)} free` : undefined;

  return (
    <div className="min-h-0 flex-1 overflow-y-auto px-3 py-5 sm:px-5">
      <div className="mx-auto max-w-4xl">
        <div className="grid gap-px overflow-hidden rounded-xl border border-line bg-line sm:grid-cols-3">
          <Meter label="CPU" value={stats.cpu_percent} />
          <Meter label="Memory" value={stats.memory_percent} />
          <Meter label="Disk" value={stats.disk_percent} detail={free} />
        </div>
        <dl className="mt-5 divide-y divide-line rounded-xl border border-line bg-surface px-4">
          {details.map(
            ([label, value]) =>
              value && (
                <div key={label} className="flex justify-between gap-6 py-3 text-sm">
                  <dt className="shrink-0 text-muted">{label}</dt>
                  <dd className="min-w-0 text-right wrap-anywhere">{value}</dd>
                </div>
              ),
          )}
        </dl>
      </div>
    </div>
  );
}

function Meter({ label, value, detail }: { label: string; value?: number; detail?: string }) {
  const color = value === undefined || value < 75 ? "bg-accent" : value < 90 ? "bg-warn" : "bg-bad";
  return (
    <div className="bg-surface p-4">
      <div className="flex items-baseline justify-between text-sm text-muted">
        {label}
        {detail && <span className="text-xs text-faint">{detail}</span>}
      </div>
      <p className="mt-1 text-2xl font-semibold tabular-nums">
        {value === undefined ? "–" : Math.round(value)}
        {value !== undefined && <span className="ml-0.5 text-base font-normal text-muted">%</span>}
      </p>
      <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-line">
        <div className={`h-full rounded-full ${color}`} style={{ width: `${Math.min(100, value ?? 0)}%` }} />
      </div>
    </div>
  );
}
