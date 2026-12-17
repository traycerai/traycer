/**
 * How long a clone waits on the SOURCE chat's computer for one small read: its
 * stored run settings, or the account list that identifies its sign-in.
 *
 * A clone is offered exactly when that computer may be gone or too old to
 * serve the chat, so the read is a bonus, never a gate. A healthy computer
 * answers either read well under a second; one that has not answered after
 * this long is treated as having nothing to say, so a slow or half-dead
 * source can never hold the clone.
 */
export const CLONE_SOURCE_READ_BUDGET_MS = 5_000;

/**
 * `read`'s answer when it settles within {@link CLONE_SOURCE_READ_BUDGET_MS},
 * else `null`. Never rejects: a failed or late answer is dropped, not
 * surfaced. `abort` settles it early with `null`, for a clone that was
 * cancelled while the read was still out.
 */
export function readWithinCloneSourceBudget<T>(
  read: Promise<T>,
  abort: AbortSignal,
): Promise<T | null> {
  return new Promise<T | null>((resolve) => {
    if (abort.aborted) {
      resolve(null);
      return;
    }
    const finish = (value: T | null): void => {
      clearTimeout(timer);
      abort.removeEventListener("abort", onAbort);
      resolve(value);
    };
    const onAbort = (): void => finish(null);
    const timer = setTimeout(() => finish(null), CLONE_SOURCE_READ_BUDGET_MS);
    abort.addEventListener("abort", onAbort);
    read.then(
      (value) => finish(value),
      () => finish(null),
    );
  });
}
