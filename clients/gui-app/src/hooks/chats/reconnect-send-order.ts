import { scopedPersistKey } from "@/lib/persist/keys";

export interface ReconnectTurn {
  readonly active: () => boolean;
  readonly finish: (outcome: "accepted" | "refused" | "removed") => void;
}

interface LocalQueue {
  tail: Promise<void>;
  generation: number;
}

const localQueues = new Map<string, LocalQueue>();

// The first parked press reserves a token. A refusal removes it under the
// lock, even if quota is full. Never reuse a token for a later batch.
function readGeneration(name: string, reserve: boolean): string | null {
  try {
    const current = window.localStorage.getItem(name);
    if (current !== null || !reserve) return current;
    const generation = crypto.randomUUID();
    window.localStorage.setItem(name, generation);
    return generation;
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

/** A live send need not wait for a lock. Its unanswered interval must, however,
 * precede a waiting turn requested in another window, even before a saved
 * copy exists there. A waiting sender re-reads those copies at grant. */
export function holdLiveSend(
  key: OrderKey,
  settled: () => Promise<"release" | "return">,
): void {
  const browser: { readonly locks?: LockManager } = navigator;
  if (!browser.locks) return;
  const name = orderName(key);
  // A read retry can clear a terminal refusal while another send still
  // holds the lock. Observe now, but invalidate only on our own turn.
  const decision = settled();
  void browser.locks
    .request(name, async () => {
      if ((await decision) === "return") window.localStorage.removeItem(name);
    })
    .catch(() => {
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
  let finished = false;
  const onHide = (): void => finish("refused");

  const finish: ReconnectTurn["finish"] = (outcome) => {
    if (finished) return;
    finished = true;
    window.removeEventListener("pagehide", onHide);
    if (!active) request.abort();
    const refused = active && outcome === "refused";
    active = false;
    try {
      if (refused) {
        if (locks === undefined) {
          const local = localQueues.get(name);
          if (local !== undefined) local.generation++;
        } else window.localStorage.removeItem(name);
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
    const generation = readGeneration(name, true);
    try {
      void locks
        .request(name, { signal: request.signal }, () =>
          grant(
            generation !== null && readGeneration(name, false) === generation,
          ),
        )
        .catch(() => grant(false));
    } catch {
      void grant(false);
    }
  }

  return { active: () => active, finish };
}
