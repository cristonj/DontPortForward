"use client";

import { useEffect, useId, useRef, useState } from "react";
import { Icon, type IconName } from "./icons";

const KINDS = {
  primary: "bg-accent text-on-accent hover:bg-accent/85 disabled:bg-raised disabled:text-faint",
  plain: "border border-edge bg-raised text-ink hover:bg-edge/70 disabled:text-faint disabled:hover:bg-raised",
  danger: "bg-bad text-well hover:bg-bad/85 disabled:opacity-50",
};

interface ButtonProps extends React.ComponentProps<"button"> {
  kind?: keyof typeof KINDS;
  icon?: IconName;
}

export function Button({ kind = "plain", icon, className = "", children, ...props }: ButtonProps) {
  return (
    <button
      type="button"
      className={`inline-flex h-9 shrink-0 items-center justify-center gap-2 rounded-lg px-3.5 text-sm font-medium whitespace-nowrap transition-colors ${KINDS[kind]} ${className}`}
      {...props}
    >
      {icon && <Icon name={icon} size={16} />}
      {children}
    </button>
  );
}

interface IconButtonProps extends React.ComponentProps<"button"> {
  icon: IconName;
  label: string;
}

export function IconButton({ icon, label, className = "", ...props }: IconButtonProps) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      className={`grid size-9 shrink-0 place-items-center rounded-lg text-muted transition-colors hover:bg-raised hover:text-ink disabled:text-faint/50 disabled:hover:bg-transparent ${className}`}
      {...props}
    >
      <Icon name={icon} />
    </button>
  );
}

export interface MenuItem {
  label: string;
  icon: IconName;
  onSelect: () => void;
  isDanger?: boolean;
  disabled?: boolean;
}

export function Menu({ label, items }: { label: string; items: MenuItem[] }) {
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const [isOpen, setIsOpen] = useState(false);

  function place(event: React.ToggleEvent<HTMLDivElement>) {
    if (event.newState !== "open" || !trigger.current || !list.current) return;
    const button = trigger.current.getBoundingClientRect();
    const height = items.length * 40 + 10;
    const fitsBelow = button.bottom + 4 + height < window.innerHeight;
    list.current.style.top = `${fitsBelow ? button.bottom + 4 : button.top - 4 - height}px`;
    list.current.style.right = `${document.documentElement.clientWidth - button.right}px`;
  }

  function move(event: React.KeyboardEvent) {
    const options = [...(list.current?.querySelectorAll<HTMLButtonElement>("button:enabled") ?? [])];
    const at = options.indexOf(document.activeElement as HTMLButtonElement);
    const target = {
      ArrowDown: options[(at + 1) % options.length],
      ArrowUp: options.at(at <= 0 ? -1 : at - 1),
      Home: options[0],
      End: options.at(-1),
    }[event.key];
    if (event.key === "Tab") list.current?.hidePopover();
    if (!target) return;
    event.preventDefault();
    target.focus();
  }

  return (
    <>
      <IconButton
        ref={trigger}
        icon="Ellipsis"
        label={label}
        popoverTarget={id}
        aria-haspopup="menu"
        aria-expanded={isOpen}
        className="aria-expanded:bg-raised aria-expanded:text-ink"
      />
      <div
        ref={list}
        id={id}
        popover="auto"
        role="menu"
        aria-label={label}
        onBeforeToggle={place}
        onToggle={(event) => {
          setIsOpen(event.newState === "open");
          if (event.newState === "open") list.current?.querySelector<HTMLButtonElement>("button:enabled")?.focus();
        }}
        onKeyDown={move}
        className="fixed inset-auto m-0 min-w-48 rounded-xl border border-edge bg-raised p-1 text-ink shadow-xl shadow-well/60"
      >
        {items.map((item) => (
          <button
            key={item.label}
            type="button"
            role="menuitem"
            tabIndex={-1}
            disabled={item.disabled}
            onClick={() => {
              list.current?.hidePopover();
              item.onSelect();
            }}
            className={`flex h-10 w-full items-center gap-3 rounded-lg px-3 text-left text-sm whitespace-nowrap outline-none hover:bg-edge/60 focus-visible:bg-edge/60 disabled:text-faint disabled:hover:bg-transparent ${item.isDanger ? "text-bad" : ""}`}
          >
            <Icon name={item.icon} size={16} />
            {item.label}
          </button>
        ))}
      </div>
    </>
  );
}

interface DialogProps {
  title: string;
  onClose: () => void;
  children: React.ReactNode;
  className?: string;
}

/** Render it to open it. */
export function Dialog({ title, onClose, children, className = "w-md" }: DialogProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useEffect(() => {
    dialog.current?.showModal();
    // showModal focuses the first control, which is not always the one to type in.
    dialog.current?.querySelector<HTMLElement>("[data-autofocus]")?.focus();
  }, []);
  return (
    <dialog
      ref={dialog}
      aria-labelledby={titleId}
      onClose={onClose}
      className={`m-auto max-h-[calc(100dvh-2rem)] max-w-[calc(100vw-2rem)] rounded-2xl border border-edge bg-surface p-5 text-ink shadow-2xl shadow-well ${className}`}
    >
      <h2 id={titleId} className="text-base font-semibold">
        {title}
      </h2>
      {children}
    </dialog>
  );
}

interface ConfirmProps {
  title: string;
  body: string;
  action: string;
  isDanger?: boolean;
  onConfirm: () => void;
  onClose: () => void;
}

export function Confirm({ title, body, action, isDanger, onConfirm, onClose }: ConfirmProps) {
  return (
    <Dialog title={title} onClose={onClose}>
      <p className="mt-2 text-sm leading-relaxed text-muted">{body}</p>
      <div className="mt-6 flex justify-end gap-2">
        <Button onClick={onClose}>Cancel</Button>
        <Button
          kind={isDanger ? "danger" : "primary"}
          onClick={() => {
            onConfirm();
            onClose();
          }}
        >
          {action}
        </Button>
      </div>
    </Dialog>
  );
}

export function Notice({ title, children }: { title: string; children?: React.ReactNode }) {
  return (
    <div className="m-auto flex max-w-sm flex-col items-center gap-2 p-6 text-center">
      <p className="font-medium">{title}</p>
      {children && <div className="text-sm leading-relaxed text-muted">{children}</div>}
    </div>
  );
}
