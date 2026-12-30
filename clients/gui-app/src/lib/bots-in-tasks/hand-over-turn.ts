import { isWebApp } from "@/lib/mobile-app";

/**
 * On the website several browser tabs can show the box of one sent draft. Only
 * the one where Send was pressed has everything typed since, so it alone gives
 * the text to the chat. It holds a lock from the press until that is done; the
 * browser lets go of it when the tab closes or crashes, and another tab goes
 * on from what the draft has saved. Everywhere else one window shows a draft.
 */
const held = new Map<string, () => void>();

const lockName = (draftId: string): string =>
  `traycer-chat-draft-hand-over:${draftId}`;

/** Resolves once this tab has the turn. */
export function takeHandOverTurn(draftId: string): Promise<void> {
  if (!isWebApp() || held.has(draftId)) return Promise.resolve();
  return new Promise((taken, refused) => {
    navigator.locks
      .request(
        lockName(draftId),
        () =>
          new Promise<void>((release) => {
            held.set(draftId, release);
            taken();
          }),
      )
      .catch(refused);
  });
}

export function endHandOverTurn(draftId: string): void {
  held.get(draftId)?.();
  held.delete(draftId);
}

/** Runs `run` in this tab's turn, or once no other tab has it. */
export async function inHandOverTurn(
  draftId: string,
  run: () => Promise<void>,
): Promise<void> {
  if (!isWebApp() || held.has(draftId)) await run();
  else await navigator.locks.request(lockName(draftId), run);
}
