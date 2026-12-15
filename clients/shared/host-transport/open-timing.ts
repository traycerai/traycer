export type OpenStreamMark = (
  event: "enqueue" | "grant" | "state" | "snapshot" | "failed",
) => void;

type OpenObserver = (
  epicId: string,
  chatId: string | null,
) => OpenStreamMark | undefined;

let observer: OpenObserver | null = null;
let dialing: OpenStreamMark | undefined;

export function observeOpenStreams(next: OpenObserver | null): void {
  observer = next;
}

// Only a socket created inside this subscribe belongs to it. Reused connections
// and asynchronous dials have no attributable queue sample.
export function timeOpenStream<T>(
  epicId: string | null,
  chatId: string | null,
  subscribe: () => T,
): { session: T; mark: OpenStreamMark | undefined } {
  const mark = epicId === null ? undefined : observer?.(epicId, chatId);
  const previous = dialing;
  dialing = mark;
  try {
    return { session: subscribe(), mark };
  } catch (error) {
    mark?.("failed");
    throw error;
  } finally {
    dialing = previous;
  }
}

export function enqueueOpenDial(): (() => void) | undefined {
  let mark = dialing;
  if (mark === undefined) return;
  dialing = undefined;
  mark("enqueue");
  return () => {
    mark?.("grant");
    // The socket keeps the gate ticket (and its callback) until close.
    mark = undefined;
  };
}
