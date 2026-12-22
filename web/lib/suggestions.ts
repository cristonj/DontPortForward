/**
 * Command suggestions learned from what this person has run.
 *
 * Whole commands match by prefix. Shorter guesses come from a Markov chain, which counts
 * how often one word follows another. The data stays in this browser.
 */
export interface Learned {
  transitions: Record<string, Record<string, number>>;
  commandCounts: Record<string, number>;
}

const START = "__START__";
const storageKey = (accountId: string) => `dpf_markov_chain_${accountId}`;

export const nothingLearned: Learned = { transitions: {}, commandCounts: {} };

const words = (text: string) => text.split(/\s+/).filter(Boolean);

// Object.hasOwn keeps a word such as "constructor" from finding a built-in property.
const read = <T>(record: Record<string, T>, key: string): T | undefined =>
  Object.hasOwn(record, key) ? record[key] : undefined;

export function learn(learned: Learned, command: string): Learned {
  const text = command.trim();
  // A pasted script is not worth suggesting.
  if (!text || text.includes("\n")) return learned;
  const transitions = { ...learned.transitions };
  let previous = START;
  for (const word of words(text)) {
    const next = read(transitions, previous) ?? {};
    transitions[previous] = { ...next, [word]: (read(next, word) ?? 0) + 1 };
    previous = word;
  }
  return {
    transitions,
    commandCounts: { ...learned.commandCounts, [text]: (read(learned.commandCounts, text) ?? 0) + 1 },
  };
}

export function suggest(learned: Learned, input: string, limit = 5): string[] {
  const text = input.trim();
  if (!text || text.includes("\n")) return [];
  const scores = new Map<string, number>();
  const offer = (command: string, score: number) => {
    if (command !== text && !scores.has(command)) scores.set(command, score);
  };

  for (const [command, count] of Object.entries(learned.commandCounts)) {
    if (command.toLowerCase().startsWith(text.toLowerCase())) offer(command, count * 100);
  }

  const typed = words(text);
  const last = typed.at(-1)!;
  const before = typed.slice(0, -1);
  if (!input.endsWith(" ")) {
    for (const [word, count] of Object.entries(read(learned.transitions, before.at(-1) ?? START) ?? {})) {
      if (word.toLowerCase().startsWith(last.toLowerCase())) offer([...before, word].join(" "), count * 10);
    }
  }
  for (const [word, count] of Object.entries(read(learned.transitions, last) ?? {})) {
    offer([...typed, word].join(" "), count);
  }

  return [...scores]
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit)
    .map(([command]) => command);
}

export function loadLearned(accountId: string): Learned {
  try {
    const stored = JSON.parse(localStorage.getItem(storageKey(accountId)) ?? "null");
    if (stored?.transitions && stored.commandCounts) return stored;
  } catch {
    // Storage can be blocked or damaged. Suggestions are optional.
  }
  return nothingLearned;
}

export function saveLearned(accountId: string, learned: Learned): void {
  try {
    localStorage.setItem(storageKey(accountId), JSON.stringify(learned));
  } catch {
    // Same as above.
  }
}
