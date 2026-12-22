"use client";

import { useMemo, useState } from "react";
import { type Learned, learn, loadLearned, saveLearned, suggest } from "@/lib/suggestions";
import { Icon } from "../ui/icons";

interface Props {
  accountId: string;
  /** Oldest first. */
  history: string[];
  onSend: (command: string) => Promise<boolean>;
}

export function Composer({ accountId, history, onSend }: Props) {
  const [text, setText] = useState("");
  const [learned, setLearned] = useState<Learned>(() => loadLearned(accountId));
  const [isSending, setIsSending] = useState(false);
  // How far back the arrow keys have gone, and what was typed before.
  const [recall, setRecall] = useState<{ steps: number; draft: string } | null>(null);

  const suggestions = useMemo(() => (recall ? [] : suggest(learned, text)), [learned, text, recall]);

  function edit(value: string) {
    setText(value);
    setRecall(null);
  }

  async function send() {
    const command = text.trim();
    if (!command || isSending) return;
    setIsSending(true);
    if (await onSend(command)) {
      edit("");
      const next = learn(learned, command);
      setLearned(next);
      saveLearned(accountId, next);
    }
    setIsSending(false);
  }

  function step(by: 1 | -1): boolean {
    const steps = (recall?.steps ?? 0) + by;
    if (steps < 0 || steps > history.length) return false;
    const draft = recall?.draft ?? text;
    setRecall(steps ? { steps, draft } : null);
    setText(steps ? history[history.length - steps] : draft);
    return true;
  }

  function onKeyDown(event: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (event.nativeEvent.isComposing) return;
    const field = event.currentTarget;
    const plain = !event.shiftKey && !event.altKey && !event.ctrlKey && !event.metaKey;
    let handled = false;
    if (event.key === "Enter" && !event.shiftKey) {
      send();
      handled = true;
    } else if (event.key === "Tab" && plain && suggestions.length) {
      edit(suggestions[0]);
      handled = true;
    } else if (event.key === "ArrowUp" && plain && !field.value.slice(0, field.selectionStart).includes("\n")) {
      handled = step(1);
    } else if (event.key === "ArrowDown" && plain && recall && !field.value.slice(field.selectionEnd).includes("\n")) {
      handled = step(-1);
    }
    if (handled) event.preventDefault();
  }

  return (
    <div className="border-t border-line bg-surface px-3 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:px-5">
      <div className="mx-auto max-w-4xl">
        {suggestions.length > 0 && (
          <div className="mb-2.5 flex gap-1.5 overflow-x-auto [scrollbar-width:none]">
            {suggestions.map((suggestion, i) => (
              <button
                key={suggestion}
                type="button"
                // Keep the keyboard open and the caret in the field.
                onPointerDown={(event) => event.preventDefault()}
                onClick={() => edit(suggestion)}
                className="flex h-8 shrink-0 items-center gap-2 rounded-lg bg-raised px-3 font-mono text-xs text-muted hover:text-ink"
              >
                {suggestion}
                {i === 0 && <span className="font-sans text-faint pointer-coarse:hidden">Tab</span>}
              </button>
            ))}
          </div>
        )}
        <form
          onSubmit={(event) => {
            event.preventDefault();
            send();
          }}
          className="flex items-end gap-2 rounded-xl border border-edge bg-well p-1.5 pl-3.5 focus-within:border-accent"
        >
          <span aria-hidden="true" className="py-2 font-mono text-sm leading-5 text-accent">
            $
          </span>
          <textarea
            aria-label="Command"
            placeholder="Run a command"
            value={text}
            rows={Math.min(8, text.split("\n").length)}
            onChange={(event) => edit(event.target.value)}
            onKeyDown={onKeyDown}
            autoCapitalize="none"
            autoComplete="off"
            autoCorrect="off"
            spellCheck={false}
            enterKeyHint="send"
            className="min-w-0 flex-1 resize-none bg-transparent py-2 font-mono text-sm leading-5 field-sizing-content max-h-44 outline-none placeholder:text-faint"
          />
          <button
            type="submit"
            aria-label="Run"
            disabled={!text.trim() || isSending}
            className="grid size-9 shrink-0 place-items-center rounded-lg bg-accent text-on-accent transition-colors hover:bg-accent/85 disabled:bg-raised disabled:text-faint"
          >
            <Icon name="ArrowUp" />
          </button>
        </form>
      </div>
    </div>
  );
}
