import { useSyncExternalStore } from "react";
import { speech } from "../../native/speech";
import { onAccountLeft } from "../auth/account-scope";
import { spokenParagraphs } from "./markdown/spoken";

interface Reading {
  readonly blockId: string;
  /** The last paragraph's utterance: the reading ends with it. */
  readonly last: string;
}

let reading: Reading | null = null;
let run = 0;
const listeners = new Set<() => void>();

function set(next: Reading | null) {
  reading = next;
  for (const listener of listeners) listener();
}

for (const event of [
  "Exponent.speakingDone",
  "Exponent.speakingError",
] as const)
  speech?.addListener(event, ({ id }) => {
    if (id === reading?.last) set(null);
  });

export const canReadAloud = speech !== null;

export function stopReading() {
  if (reading === null) return;
  set(null);
  void speech?.stop();
}

/** Reads one reply, in place of whatever is being read. */
export async function readAloud(blockId: string, markdown: string) {
  const paragraphs = spokenParagraphs(markdown);
  if (speech === null || paragraphs.length === 0) return;
  const own = ++run;
  const idOf = (index: number) => `${own}:${index}`;
  set({ blockId, last: idOf(paragraphs.length - 1) });
  try {
    await speech.stop();
    for (const [index, paragraph] of paragraphs.entries()) {
      if (own !== run || reading === null) return;
      await speech.speak(idOf(index), paragraph, {
        useApplicationAudioSession: false,
      });
    }
  } catch {
    if (own === run) stopReading();
  }
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useIsRead(blockId: string): boolean {
  return useSyncExternalStore(subscribe, () => reading?.blockId === blockId);
}

export function isRead(blockId: string): boolean {
  return reading?.blockId === blockId;
}

onAccountLeft(stopReading);
