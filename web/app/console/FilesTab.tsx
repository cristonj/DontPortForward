"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { errorMessage, fileNameProblem, fileSize, runCommand, timeAgo } from "@/lib/format";
import type { Device, SharedFile } from "@/lib/types";
import { Button, Confirm, Dialog, IconButton, Menu, Notice } from "../ui/controls";
import { Icon } from "../ui/icons";
import { useAttempt, useToast } from "../ui/toast";
import { useBackend, useNow } from "./hooks";

const LARGEST_EDIT = 1_000_000;

type Open = { kind: "editor"; file?: SharedFile; content: string } | { kind: "delete"; file: SharedFile } | null;

export function FilesTab({ device, onRun }: { device: Device; onRun: (command: string) => void }) {
  const backend = useBackend();
  const attempt = useAttempt();
  const toast = useToast();
  const now = useNow();
  const picker = useRef<HTMLInputElement>(null);
  const [files, setFiles] = useState<SharedFile[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [open, setOpen] = useState<Open>(null);
  const [uploading, setUploading] = useState(0);
  const [isDropTarget, setIsDropTarget] = useState(false);

  const refresh = useCallback(
    () =>
      backend.listFiles(device.id).then(
        (list) => {
          setFiles(list);
          setError(null);
        },
        (reason: unknown) => setError(reason),
      ),
    [backend, device.id],
  );
  useEffect(() => {
    refresh();
  }, [refresh]);

  async function upload(list: FileList | null) {
    const chosen = [...(list ?? [])];
    if (!chosen.length) return;
    setUploading(chosen.length);
    const worked = await attempt(() =>
      Promise.all(chosen.map((file) => backend.writeFile(device.id, file.name, file))),
    );
    setUploading(0);
    if (worked) toast(chosen.length === 1 ? `Uploaded ${chosen[0].name}` : `Uploaded ${chosen.length} files`);
    refresh();
  }

  async function edit(file: SharedFile) {
    await attempt(async () =>
      setOpen({ kind: "editor", file, content: await backend.readFile(device.id, file.name) }),
    );
  }

  async function save(name: string, content: string, original?: string) {
    await backend.writeFile(device.id, name, new Blob([content], { type: "text/plain" }));
    if (original && original !== name) {
      if (device.startup_file === original) await backend.saveSettings(device.id, { startup_file: name });
      await backend.deleteFile(device.id, original);
    }
    refresh();
  }

  async function remove(file: SharedFile) {
    await attempt(async () => {
      if (device.startup_file === file.name) await backend.saveSettings(device.id, { startup_file: null });
      await backend.deleteFile(device.id, file.name);
    });
    refresh();
  }

  const download = (file: SharedFile) =>
    attempt(async () => {
      const link = document.createElement("a");
      link.href = await backend.fileUrl(device.id, file.name);
      link.download = file.name;
      link.target = "_blank";
      link.rel = "noreferrer";
      link.click();
    });

  const setStartup = (name: string | null) =>
    attempt(async () => {
      await backend.saveSettings(device.id, { startup_file: name });
      toast(name ? `${name} will start with the agent` : "Startup file cleared");
    });

  return (
    <div
      onDragOver={(event) => {
        if (!event.dataTransfer.types.includes("Files")) return;
        event.preventDefault();
        setIsDropTarget(true);
      }}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setIsDropTarget(false);
      }}
      onDrop={(event) => {
        event.preventDefault();
        setIsDropTarget(false);
        upload(event.dataTransfer.files);
      }}
      className={`flex min-h-0 flex-1 flex-col overflow-y-auto px-3 pb-6 sm:px-5 ${isDropTarget ? "bg-accent/5 ring-2 ring-accent ring-inset" : ""}`}
    >
      <div className="mx-auto flex w-full max-w-4xl flex-wrap items-center justify-between gap-3 py-4">
        <p className="text-sm text-muted">
          Copied to <code className="font-mono text-[13px] text-ink">shared/</code> on the device.
        </p>
        <div className="flex gap-2">
          <Button icon="Upload" disabled={uploading > 0} onClick={() => picker.current?.click()}>
            {uploading ? "Uploading" : "Upload"}
          </Button>
          <Button icon="Plus" onClick={() => setOpen({ kind: "editor", content: "" })}>
            New file
          </Button>
          <input
            ref={picker}
            type="file"
            multiple
            hidden
            onChange={(event) => {
              upload(event.target.files);
              event.target.value = "";
            }}
          />
        </div>
      </div>

      {error !== null && <p className="mx-auto w-full max-w-4xl pb-3 text-sm text-bad">{errorMessage(error)}</p>}
      {files?.length === 0 && (
        <Notice title="No files yet">Drop scripts here, or write one in the browser and run it on the device.</Notice>
      )}
      {files && files.length > 0 && (
        <ul className="mx-auto w-full max-w-4xl divide-y divide-line rounded-xl border border-line bg-surface">
          {files.map((file) => {
            const command = runCommand(file.name, device.platform);
            const isStartup = device.startup_file === file.name;
            const isEditable = file.size <= LARGEST_EDIT;
            return (
              <li key={file.name} className="flex items-center gap-3 py-2 pr-2 pl-4">
                <Icon name="File" className="text-faint max-sm:hidden" />
                <div className="min-w-0 flex-1">
                  <button
                    type="button"
                    disabled={!isEditable}
                    onClick={() => edit(file)}
                    className="block max-w-full truncate rounded font-mono text-sm leading-5 enabled:hover:text-accent"
                  >
                    {file.name}
                  </button>
                  <p className="mt-0.5 flex flex-wrap items-center gap-x-2 text-xs text-faint">
                    {fileSize(file.size)}
                    <span>{timeAgo(file.updatedAt, now)}</span>
                    {isStartup && (
                      <span className="flex items-center gap-1 text-accent">
                        <Icon name="Startup" size={12} />
                        Starts with the agent
                      </span>
                    )}
                  </p>
                </div>
                {command && (
                  <Button icon="Play" onClick={() => onRun(command)} className="h-8 px-2.5">
                    Run
                  </Button>
                )}
                <IconButton
                  icon="Download"
                  label={`Download ${file.name}`}
                  onClick={() => download(file)}
                  className="max-sm:hidden"
                />
                <Menu
                  label={`Actions for ${file.name}`}
                  items={[
                    { label: "Edit", icon: "Pencil", disabled: !isEditable, onSelect: () => edit(file) },
                    { label: "Download", icon: "Download", onSelect: () => download(file) },
                    {
                      label: isStartup ? "Stop running at startup" : "Run at startup",
                      icon: "Startup",
                      onSelect: () => setStartup(isStartup ? null : file.name),
                    },
                    {
                      label: "Delete",
                      icon: "Trash",
                      isDanger: true,
                      onSelect: () => setOpen({ kind: "delete", file }),
                    },
                  ]}
                />
              </li>
            );
          })}
        </ul>
      )}

      {open?.kind === "delete" && (
        <Confirm
          title={`Delete ${open.file.name}?`}
          body={`The device removes its copy too.${device.startup_file === open.file.name ? " It will no longer run at startup." : ""}`}
          action="Delete"
          isDanger
          onConfirm={() => remove(open.file)}
          onClose={() => setOpen(null)}
        />
      )}
      {open?.kind === "editor" && (
        <Editor
          files={files ?? []}
          original={open.file?.name}
          initialContent={open.content}
          onSave={(name, content) => save(name, content, open.file?.name)}
          onClose={() => setOpen(null)}
        />
      )}
    </div>
  );
}

interface EditorProps {
  files: SharedFile[];
  original?: string;
  initialContent: string;
  onSave: (name: string, content: string) => Promise<void>;
  onClose: () => void;
}

function Editor({ files, original, initialContent, onSave, onClose }: EditorProps) {
  const [name, setName] = useState(original ?? "");
  const [content, setContent] = useState(initialContent);
  const [problem, setProblem] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);

  async function save() {
    const invalid = fileNameProblem(name, files, original);
    setProblem(invalid);
    if (invalid) return;
    setIsSaving(true);
    try {
      await onSave(name, content);
      onClose();
    } catch (error) {
      setProblem(errorMessage(error));
      setIsSaving(false);
    }
  }

  return (
    <Dialog title={original ? "Edit file" : "New file"} onClose={onClose} className="w-3xl">
      <form
        onSubmit={(event) => {
          event.preventDefault();
          save();
        }}
        onKeyDown={(event) => {
          if (event.key !== "s" || !(event.ctrlKey || event.metaKey)) return;
          event.preventDefault();
          save();
        }}
        className="mt-4 flex flex-col gap-3"
      >
        <input
          aria-label="File name"
          aria-invalid={problem !== null}
          placeholder="script.py"
          value={name}
          onChange={(event) => {
            setName(event.target.value);
            setProblem(null);
          }}
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          data-autofocus={original ? undefined : true}
          className="field font-mono"
        />
        <textarea
          aria-label="Contents"
          value={content}
          onChange={(event) => setContent(event.target.value)}
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          data-autofocus={original ? true : undefined}
          className="field h-[min(26rem,55dvh)] resize-none font-mono text-[13px]!"
        />
        <div className="mt-1 flex items-center justify-end gap-2">
          <p role="alert" className="mr-auto text-sm text-bad">
            {problem}
          </p>
          <Button onClick={onClose}>Cancel</Button>
          <Button kind="primary" type="submit" disabled={isSaving}>
            {isSaving ? "Saving" : "Save"}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
