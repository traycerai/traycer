import { subscribeDraftOwnerLifetime } from "@/lib/persist/draft-owner";
import { scopedPersistKey } from "@/lib/persist/keys";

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

/**
 * One lock per message, held until the store settles the attempt, even when
 * its controls return at the deadline. Only the owning store can use that
 * grant again. A dialog still open when the grant ends cannot use a later one.
 */
export function createMessageRecovery(
  settled: (messageId: string) => Promise<"accepted" | "refused">,
) {
  interface Grant {
    operation: Promise<boolean> | null;
    revision: number;
  }
  const held = new Map<string, Grant>();
  return (
    messageId: string,
    act: (owns: () => boolean) => boolean | Promise<boolean>,
  ): Promise<boolean> => {
    const invoke = (grant: Grant): Promise<boolean> => {
      if (grant.operation) return Promise.resolve(false);
      const operation = Promise.withResolvers<boolean>();
      grant.revision++;
      grant.operation = operation.promise;
      const owns = () =>
        held.get(messageId) === grant && grant.operation === operation.promise;
      // A consent dialog can outlive sign-out. Revoke its dispatch grant
      // without waiting for an answer from the former account.
      const unsubscribe = subscribeDraftOwnerLifetime(() => {
        grant.operation = null;
        operation.resolve(false);
      });
      try {
        const answer = act(owns);
        if (typeof answer === "boolean") operation.resolve(answer);
        else void answer.then(operation.resolve, operation.reject);
      } catch (error) {
        operation.reject(error);
      }
      return operation.promise.finally(() => {
        unsubscribe();
        if (owns()) grant.operation = null;
      });
    };
    const current = held.get(messageId);
    if (current) return invoke(current);

    // Answer at dispatch. If this store starts another operation while
    // settlement is being delivered, its work and its own answer count too.
    const result = Promise.withResolvers<boolean>();
    void runExclusiveRecovery(messageId, async () => {
      const grant: Grant = { operation: null, revision: 0 };
      held.set(messageId, grant);
      try {
        result.resolve(await invoke(grant));
        // Keep custody until the last operation started under this grant settles.
        for (;;) {
          const revision = grant.revision;
          // A failed operation reports to its own caller. It cannot release
          // a still outstanding earlier attempt in this window.
          if (grant.operation) await grant.operation.catch(() => false);
          await settled(messageId);
          if (revision === grant.revision) break;
        }
      } finally {
        held.delete(messageId);
      }
    }).then(() => result.resolve(false), result.reject);
    return result.promise;
  };
}
