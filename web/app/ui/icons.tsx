// Drawings from https://github.com/cristonj/shared-icons (vibe-line and vibe).

const DRAWINGS = {
  ArrowUp: (
    <>
      <path d="M12 20V4M5.5 10.5 12 4l6.5 6.5"/>
    </>
  ),
  Check: (
    <>
      <path d="M4.5 12.5l5 5L19.5 7"/>
    </>
  ),
  ChevronDown: (
    <>
      <path d="M6 9l6 6 6-6"/>
    </>
  ),
  Copy: (
    <>
      <rect fill="currentColor" height="11.5" opacity="0.24" rx="2" stroke="none" width="11.5" x="9" y="9"/>
      <rect height="11.5" rx="2" width="11.5" x="9" y="9"/>
      <path d="M5.5 15a2 2 0 0 1-2-2V5.5a2 2 0 0 1 2-2H13a2 2 0 0 1 2 2"/>
    </>
  ),
  Download: (
    <>
      <path d="M12 3.5v11.5M7 10l5 5 5-5M3.5 15.5v3a2 2 0 0 0 2 2h13a2 2 0 0 0 2-2v-3"/>
    </>
  ),
  Ellipsis: (
    <>
      <path d="M5 12h0M12 12h0M19 12h0" strokeWidth="2.8"/>
    </>
  ),
  File: (
    <>
      <path d="M13.5 3.5H7a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V9z" fill="currentColor" opacity="0.24" stroke="none"/>
      <path d="M13.5 3.5H7a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V9z"/>
      <path d="M13.5 3.5V9H19"/>
    </>
  ),
  Menu: (
    <>
      <rect fill="currentColor" height="15" opacity="0.24" rx="2.5" stroke="none" width="6" x="3.5" y="4.5"/>
      <rect height="15" rx="2.5" width="17" x="3.5" y="4.5"/>
      <path d="M9.5 4.5v15"/>
    </>
  ),
  Pencil: (
    <>
      <path d="M4 20l1-4.2L16.2 4.6a2 2 0 0 1 2.8 0l.4.4a2 2 0 0 1 0 2.8L8.2 19z" fill="currentColor" opacity="0.24" stroke="none"/>
      <path d="M4 20l1-4.2L16.2 4.6a2 2 0 0 1 2.8 0l.4.4a2 2 0 0 1 0 2.8L8.2 19z"/>
      <path d="M13.6 7.2l3.2 3.2"/>
    </>
  ),
  Play: (
    <>
      <path d="M7.5 5v14l11.5-7z" fill="currentColor"/>
    </>
  ),
  Plus: (
    <>
      <path d="M12 4.5v15M4.5 12h15"/>
    </>
  ),
  Repeat: (
    <>
      <path d="M16.5 3.5 20 7l-3.5 3.5M4 11.5V10a3 3 0 0 1 3-3h13M7.5 13.5 4 17l3.5 3.5M20 12.5V14a3 3 0 0 1-3 3H4"/>
    </>
  ),
  Stop: (
    <>
      <rect fill="currentColor" height="11" rx="0.5" width="11" x="6.5" y="6.5"/>
    </>
  ),
  Trash: (
    <>
      <path d="M5 6.5l.7 12a2 2 0 0 0 2 2h8.6a2 2 0 0 0 2-2l.7-12z" fill="currentColor" opacity="0.24" stroke="none"/>
      <path d="M5 6.5l.7 12a2 2 0 0 0 2 2h8.6a2 2 0 0 0 2-2l.7-12z"/>
      <path d="M3.5 6.5h17M9 6.5V5a1.5 1.5 0 0 1 1.5-1.5h3A1.5 1.5 0 0 1 15 5v1.5M10 11v5.5M14 11v5.5"/>
    </>
  ),
  X: (
    <>
      <path d="M6 6l12 12M18 6 6 18"/>
    </>
  ),
  LogOut: (
    <>
      <path d="M10.5 3H7a4 4 0 0 0-4 4v10a4 4 0 0 0 4 4h3.5z" fill="currentColor" opacity="0.4" stroke="none"/>
      <path d="M9.5 12h8.5" strokeWidth="2.6"/>
      <path d="M22.1 12c0 .4-.2.7-.5.9l-4.3 3.6c-.7.6-1.8.1-1.8-.8V8.3c0-.9 1.1-1.4 1.8-.8l4.3 3.6c.3.2.5.5.5.9z" fill="currentColor" stroke="none"/>
    </>
  ),
  Power: (
    <>
      <path d="M7 6.6a8 8 0 1 0 10 0" opacity="0.45" strokeWidth="2.6"/>
      <rect fill="currentColor" height="10" rx="1.4" stroke="none" width="2.8" x="10.6" y="2"/>
    </>
  ),
  Restart: (
    <>
      <path d="M5.5 13a7 7 0 1 0 2-5.5" strokeWidth="2.6"/>
      <path d="M3.6 4.2c0-.9 1.1-1.4 1.8-.7l4 4c.6.6.2 1.7-.7 1.7h-4a1.1 1.1 0 0 1-1.1-1.1z" fill="currentColor" stroke="none"/>
    </>
  ),
  Startup: (
    <>
      <path d="M9.5 5.4c.3-1.2 1.8-1.2 2.1 0 1.1 4.4 2.5 5.8 6.8 6.9 1.1.3 1.1 1.7 0 2-4.3 1.1-5.7 2.6-6.8 6.9-.3 1.2-1.8 1.2-2.1 0-1.1-4.3-2.5-5.8-6.8-6.9-1.1-.3-1.1-1.7 0-2 4.3-1.1 5.7-2.5 6.8-6.9Z" fill="currentColor" stroke="none"/>
      <path d="M18 1.5c.3-.7 1.1-.7 1.4 0 .5 1.7 1.2 2.5 3 3 .8.2.8 1.2 0 1.4-1.8.5-2.5 1.3-3 3-.3.8-1.1.8-1.4 0-.6-1.7-1.3-2.5-3-3-.8-.2-.8-1.2 0-1.4 1.7-.5 2.4-1.3 3-3Z" fill="currentColor" opacity="0.65" stroke="none"/>
    </>
  ),
  Upload: (
    <>
      <path d="M12 16V6.5" strokeWidth="2.6"/>
      <path d="M12 2.3c.4 0 .7.2 1 .4l4.3 4.6c.7.8.1 2-.9 2H7.6c-1 0-1.6-1.2-.9-2L11 2.7c.3-.2.6-.4 1-.4z" fill="currentColor" stroke="none"/>
      <rect fill="currentColor" height="3.5" opacity="0.4" rx="1.75" stroke="none" width="18" x="3" y="18.5"/>
    </>
  ),
};

export type IconName = keyof typeof DRAWINGS;

/** Decorative. Give the control around it a name. */
export function Icon({ name, size = 18, className }: { name: IconName; size?: number; className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={`shrink-0 ${className ?? ""}`}
    >
      {DRAWINGS[name]}
    </svg>
  );
}
