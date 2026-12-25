import { useEffect, useState, useSyncExternalStore } from "react";

/**
 * Who asks for a page: a whole screen, a card the person tapped, or a card
 * that only needs its picture taken. `none` asks for nothing.
 */
export type ViewerTurn = "screen" | "tapped" | "picture" | "none";

interface Request {
  readonly id: symbol;
  readonly turn: ViewerTurn;
}

/**
 * One artifact page is live at a time. The newest screen has it, then the card
 * tapped last, then the card that has waited longest for its picture. An
 * artifact opened from another's page covers it, and the covered one loads
 * again on the way back.
 */
let requests: readonly Request[] = [];
const listeners = new Set<() => void>();

function set(next: readonly Request[]): void {
  requests = next;
  for (const listener of listeners) listener();
}
function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function current(): symbol | undefined {
  return (
    requests.findLast(({ turn }) => turn === "screen") ??
    requests.findLast(({ turn }) => turn === "tapped") ??
    requests.find(({ turn }) => turn === "picture")
  )?.id;
}

export function useViewerSlot(turn: ViewerTurn): boolean {
  const [id] = useState(() => Symbol("viewer"));
  useEffect(() => {
    if (turn === "none") return;
    set([...requests, { id, turn }]);
    return () => set(requests.filter((request) => request.id !== id));
  }, [id, turn]);
  return useSyncExternalStore(subscribe, () => current() === id);
}
