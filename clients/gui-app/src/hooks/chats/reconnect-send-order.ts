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

/** Request at press time, before any asynchronous preparation can reorder sends. */
export function reserveReconnectTurn(
  key: {
    readonly userId: string;
    readonly epicId: string;
    readonly chatId: string;
  },
  ready: (canSend: boolean) => void,
): ReconnectTurn {
  const name = scopedPersistKey(
    "reconnect-send",
    JSON.stringify([key.userId, key.epicId, key.chatId]),
  );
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

  return { active: () => active, finish };
}

const localRetries = new Set<string>();

/** Retry, Edit and Remove compete for the same saved copy. Never queue
 * a losing press to run after a different window has already used it. */
export async function runExclusiveRecovery(
  messageId: string,
  act: () => Promise<void> | void,
): Promise<void> {
  const browser: { readonly locks?: LockManager } = navigator;
  if (browser.locks !== undefined) {
    await browser.locks.request(
      scopedPersistKey("retry-unsent", messageId),
      { ifAvailable: true },
      async (lock) => {
        if (lock !== null) await act();
      },
    );
    return;
  }
  if (localRetries.has(messageId)) return;
  localRetries.add(messageId);
  try {
    await act();
  } finally {
    localRetries.delete(messageId);
  }
}
