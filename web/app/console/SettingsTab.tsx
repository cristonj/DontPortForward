"use client";

import { useEffect, useState } from "react";
import { SETTING_LIMITS } from "@/lib/format";
import type { Device, NumericSetting, SharedFile } from "@/lib/types";
import { Button } from "../ui/controls";
import { useAttempt, useToast } from "../ui/toast";
import { useBackend } from "./hooks";

const FIELDS: Record<NumericSetting, { label: string; unit: string; help: string }> = {
  heartbeat_interval: {
    label: "Status updates",
    unit: "seconds",
    help: "How often the device reports that it is online. Longer uses less data.",
  },
  polling_rate: {
    label: "Backup check",
    unit: "seconds",
    help: "Commands normally arrive at once. This finds any that a dropped connection missed.",
  },
  max_output_chars: {
    label: "Output limit",
    unit: "characters",
    help: "How much output to keep for each command. Older output is cut first.",
  },
};
const NAMES = Object.keys(FIELDS) as NumericSetting[];

export function SettingsTab({ device }: { device: Device }) {
  const backend = useBackend();
  const attempt = useAttempt();
  const toast = useToast();
  const [files, setFiles] = useState<SharedFile[]>([]);
  const [edits, setEdits] = useState<Partial<Record<NumericSetting, string>>>({});
  const [startupEdit, setStartupEdit] = useState<string>();
  const [isSaving, setIsSaving] = useState(false);

  useEffect(() => {
    // The current startup file still shows if the list cannot load.
    backend.listFiles(device.id).then(setFiles, () => {});
  }, [backend, device.id]);

  const saved = (name: NumericSetting) => String(device[name] ?? SETTING_LIMITS[name].default);
  const startup = startupEdit ?? device.startup_file ?? "";
  const names = [...new Set([...(device.startup_file ? [device.startup_file] : []), ...files.map((f) => f.name)])];
  const isChanged =
    NAMES.some((name) => edits[name] !== undefined && edits[name] !== saved(name)) ||
    startup !== (device.startup_file ?? "");

  async function save(event: React.FormEvent) {
    event.preventDefault();
    setIsSaving(true);
    const numbers = Object.fromEntries(NAMES.map((name) => [name, Number(edits[name] ?? saved(name))]));
    if (await attempt(() => backend.saveSettings(device.id, { ...numbers, startup_file: startup || null }))) {
      setEdits({});
      setStartupEdit(undefined);
      toast("Settings saved");
    }
    setIsSaving(false);
  }

  return (
    <div className="min-h-0 flex-1 overflow-y-auto px-3 py-5 sm:px-5">
      <form onSubmit={save} className="mx-auto max-w-4xl">
        <div className="divide-y divide-line rounded-xl border border-line bg-surface px-4">
          <Row label="Startup file" help="Runs each time the agent starts." id="startup_file">
            <select
              id="startup_file"
              value={startup}
              onChange={(event) => setStartupEdit(event.target.value)}
              className="field h-[38px]"
            >
              <option value="">None</option>
              {names.map((name) => (
                <option key={name}>{name}</option>
              ))}
            </select>
          </Row>
          {NAMES.map((name) => (
            <Row key={name} id={name} label={FIELDS[name].label} help={FIELDS[name].help}>
              <div className="flex items-center gap-2.5">
                <input
                  id={name}
                  type="number"
                  required
                  min={SETTING_LIMITS[name].min}
                  max={SETTING_LIMITS[name].max}
                  value={edits[name] ?? saved(name)}
                  onChange={(event) => setEdits({ ...edits, [name]: event.target.value })}
                  className="field w-28! tabular-nums"
                />
                <span className="text-sm text-muted">{FIELDS[name].unit}</span>
              </div>
            </Row>
          ))}
          {device.allowed_emails && (
            <Row label="Who has access" help="Set by ALLOWED_EMAILS on the device.">
              <ul className="text-sm leading-6 wrap-anywhere">
                {device.allowed_emails.map((email) => (
                  <li key={email}>{email}</li>
                ))}
              </ul>
            </Row>
          )}
        </div>
        <div className="mt-5 flex justify-end">
          <Button kind="primary" type="submit" disabled={!isChanged || isSaving}>
            {isSaving ? "Saving" : "Save changes"}
          </Button>
        </div>
      </form>
    </div>
  );
}

function Row({ label, help, id, children }: { label: string; help: string; id?: string; children: React.ReactNode }) {
  return (
    <div className="grid items-center gap-x-8 gap-y-3 py-4 sm:grid-cols-[1fr_16rem]">
      <div>
        <label htmlFor={id} className="text-sm font-medium">
          {label}
        </label>
        <p className="mt-0.5 text-sm text-muted">{help}</p>
      </div>
      {children}
    </div>
  );
}
