"use client";

import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { errorMessage } from "@/lib/format";

interface Toast {
  text: string;
  isError: boolean;
}

const ToastContext = createContext<(text: string, isError?: boolean) => void>(() => {});

export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [toast, setToast] = useState<Toast | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const box = useRef<HTMLDivElement>(null);

  const show = useCallback((text: string, isError = false) => {
    clearTimeout(timer.current);
    setToast({ text, isError });
    timer.current = setTimeout(() => setToast(null), isError ? 7000 : 3000);
  }, []);

  // A popover stays above an open dialog.
  useEffect(() => {
    if (toast) box.current?.showPopover?.();
    else box.current?.hidePopover?.();
  }, [toast]);

  return (
    <ToastContext value={show}>
      {children}
      <div
        ref={box}
        popover="manual"
        role="status"
        className="fixed inset-x-0 top-auto bottom-28 mx-auto w-fit max-w-[calc(100vw-2rem)] rounded-lg border border-edge bg-raised px-4 py-2.5 text-sm text-ink shadow-xl shadow-well/60"
      >
        {toast && (
          <span className="flex items-center gap-2.5">
            <span className={`size-2 shrink-0 rounded-full ${toast.isError ? "bg-bad" : "bg-good"}`} />
            {toast.text}
          </span>
        )}
      </div>
    </ToastContext>
  );
}

export const useToast = () => useContext(ToastContext);

/** Run something that can fail. Resolves to whether it worked and shows the reason if not. */
export function useAttempt() {
  const toast = useToast();
  return useCallback(
    async (action: () => Promise<unknown>): Promise<boolean> => {
      try {
        await action();
        return true;
      } catch (error) {
        toast(errorMessage(error), true);
        return false;
      }
    },
    [toast],
  );
}
