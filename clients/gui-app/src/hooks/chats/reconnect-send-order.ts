import { scopedPersistKey } from "@/lib/persist/keys";

export interface ReconnectTurn {
  readonly active: () => boolean;
  readonly mayDispatch: () => boolean;
  readonly finish: (outcome: "accepted" | "refused" | "removed") => void;
}

interface LocalQueue {
  tail: Promise<void>;
  generation: number;
}

const localQueues = new Map<string, LocalQueue>();

// Reserve room for a refusal before allowing the first send, even when
// local storage is nearly full. Only the lock holder initializes the slot.
const initialGeneration = "00000000-0000-0000-0000-000000000000";

function readGeneration(name: string, holding: boolean): string | null {
  try {
    const current = window.localStorage.getItem(name);
    if (current !== null) return current;
    if (holding) window.localStorage.setItem(name, initialGeneration);
    return initialGeneration;
  } catch {
    // Without the generation we cannot rule out a refusal in another window.
    return null;
  }
}

interface OrderKey {
  readonly userId: string;
  readonly epicId: string;
  readonly chatId: string;
}

function orderName(key: OrderKey): string {
  return scopedPersistKey(
    "reconnect-send",
    JSON.stringify([key.userId, key.epicId, key.chatId]),
  );
}

// A window can already hold the ordinary send turn when another window
// drains an earlier opening. Keep those dispatches on their own lock.
function openingName(key: OrderKey): string {
  return scopedPersistKey(
    "opening-send",
    JSON.stringify([key.userId, key.epicId, key.chatId]),
  );
}

export function holdOpeningFollowUp(
  key: OrderKey,
  settled: () => Promise<"accepted" | "refused">,
): void {
  const browser: { readonly locks?: LockManager } = navigator;
  if (!browser.locks) return;
  void browser.locks.request(openingName(key), settled).catch(() => {
    // The dispatching window also follows the pending action locally.
  });
}

/** A live send need not wait for a lock. Its unanswered interval must, however,
 * precede a waiting turn requested in another window, even before a saved
 * copy exists there. A waiting sender re-reads those copies at grant. */
export function holdLiveSend(
  key: OrderKey,
  settled: () => Promise<void>,
): void {
  const browser: { readonly locks?: LockManager } = navigator;
  if (!browser.locks) return;
  void browser.locks.request(orderName(key), settled).catch(() => {
    // The session's own pending actions still order sends in this window.
  });
}

/** Request at press time, before any asynchronous preparation can reorder sends. */
export function reserveReconnectTurn(
  key: OrderKey,
  ready: (canSend: boolean) => void,
): ReconnectTurn {
  const name = orderName(key);
  const browser: { readonly locks?: LockManager } = navigator;
  const locks = browser.locks;
  const released = Promise.withResolvers<void>();
  const request = new AbortController();
  let active = false;
  let opening: "unchecked" | "waiting" | "clear" = "unchecked";
  let finished = false;
  const onHide = (): void => finish("refused");

  const finish: ReconnectTurn["finish"] = (outcome) => {
    if (finished) return;
    finished = true;
    window.removeEventListener("pagehide", onHide);
    if (!active || opening === "waiting") request.abort();
    const refused = active && outcome === "refused";
    active = false;
    try {
      if (refused) {
        if (locks === undefined) {
          const local = localQueues.get(name);
          if (local !== undefined) local.generation++;
        } else window.localStorage.setItem(name, crypto.randomUUID());
      }
    } finally {
      released.resolve();
    }
  };

  function grant(allowed: boolean): Promise<void> {
    queueMicrotask(() => {
      if (finished) return;
      active = allowed;
      if (allowed) window.addEventListener("pagehide", onHide);
      else finish("removed");
      try {
        ready(allowed);
      } catch (error) {
        finish("refused");
        throw error;
      }
    });
    return released.promise;
  }

  if (locks === undefined) {
    const queue = localQueues.get(name) ?? {
      tail: Promise.resolve(),
      generation: 0,
    };
    localQueues.set(name, queue);
    const generation = queue.generation;
    // A cancelled middle ticket must still wait for its predecessor.
    const tail = queue.tail.then(() => grant(queue.generation === generation));
    queue.tail = tail;
    void tail.finally(() => {
      if (queue.tail === tail) localQueues.delete(name);
    });
  } else {
    // Only a refusal advances the generation, before releasing the lock.
    // Presses after it belong to a new batch, even if old tickets remain.
    const generation = readGeneration(name, false);
    try {
      void locks
        .request(name, { signal: request.signal }, () =>
          grant(
            generation !== null && readGeneration(name, true) === generation,
          ),
        )
        .catch(() => grant(false));
    } catch {
      void grant(false);
    }
  }

  // Ask only after the handoff has emptied. At press time an earlier
  // follow-up can still be preparing its files with no dispatch to wait on.
  function mayDispatch(): boolean {
    if (!active || opening === "waiting") return false;
    if (!locks || opening === "clear") return true;
    opening = "waiting";
    void locks
      .request(openingName(key), { signal: request.signal }, () => {
        if (finished) return;
        opening = "clear";
        ready(true);
      })
      .catch(() => {
        if (!finished) ready(false);
      });
    return false;
  }

  return { active: () => active && opening !== "waiting", mayDispatch, finish };
}
