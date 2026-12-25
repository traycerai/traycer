import type { Readable } from "./directory/plane";

const listeners = new Set<() => void>();
let active = true;

/** Whether this app is on screen, as the operating system last said. */
export const appPresence: Readable<boolean> = {
  get: () => active,
  subscribe(listener) {
    const entry = () => listener();
    listeners.add(entry);
    return () => {
      listeners.delete(entry);
    };
  },
};

export function setAppPresent(next: boolean): void {
  if (next === active) return;
  active = next;
  for (const listener of [...listeners]) listener();
}
