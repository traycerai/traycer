import { act, waitFor } from "@testing-library/react";
import { expect, vi } from "vitest";
import { CHAT_READ_WAIT_MS } from "@/lib/chats/ensure-chats-held";

/**
 * Holds every timer of {@link CHAT_READ_WAIT_MS} until the returned call ends
 * the ones pending, so a wait runs out when the case says and never on its own.
 * `vi.unstubAllGlobals` restores the timers.
 */
export function holdReadWaits(): () => Promise<void> {
  const realSetTimeout = globalThis.setTimeout;
  const realClearTimeout = globalThis.clearTimeout;
  const held = new Map<number, () => void>();
  let lastHandle = 0;
  vi.stubGlobal(
    "setTimeout",
    (handler: () => void, timeout: number | undefined) => {
      if (timeout !== CHAT_READ_WAIT_MS) {
        return realSetTimeout(handler, timeout);
      }
      // Negative, so it cannot be taken for a real timer's handle.
      lastHandle -= 1;
      held.set(lastHandle, handler);
      return lastHandle;
    },
  );
  vi.stubGlobal("clearTimeout", (handle: number | undefined) => {
    if (handle !== undefined && held.delete(handle)) return;
    realClearTimeout(handle);
  });
  return async () => {
    await waitFor(() => {
      expect(held.size).toBeGreaterThan(0);
    });
    act(() => {
      const due = [...held.values()];
      held.clear();
      for (const handler of due) handler();
    });
  };
}
