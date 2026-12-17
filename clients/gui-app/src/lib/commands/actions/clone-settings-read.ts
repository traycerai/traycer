/**
 * How long a clone's settings-only retry waits on reads for the source chat's
 * run settings, counted once per computer: one deadline from the click for
 * everything asked of the source (its stored tuple, and the account list that
 * identifies its sign-in), and one from the retry for everything asked of the
 * target (its harness catalog and account list, asked together).
 *
 * The retry exists because the history copy could not be served, so these
 * reads are a bonus, never a gate. A healthy computer answers each of them
 * well under a second; one that has not answered after this long is treated
 * as having nothing to say, so a slow or half-dead computer can never hold
 * the clone.
 */
export const CLONE_SETTINGS_READ_BUDGET_MS = 5_000;

/**
 * A signal that ends {@link CLONE_SETTINGS_READ_BUDGET_MS} from now, or as soon
 * as `cancel` does: the deadline every read handed it shares.
 */
export function cloneReadDeadline(cancel: AbortSignal): AbortSignal {
  const deadline = new AbortController();
  const end = (): void => {
    clearTimeout(timer);
    cancel.removeEventListener("abort", end);
    deadline.abort();
  };
  const timer = setTimeout(end, CLONE_SETTINGS_READ_BUDGET_MS);
  cancel.addEventListener("abort", end);
  if (cancel.aborted) end();
  return deadline.signal;
}

/**
 * `read`'s answer when it settles before `deadline` ends, else `null`. Never
 * rejects: a failed or late answer is dropped, not surfaced.
 */
export function readBeforeDeadline<T>(
  read: Promise<T>,
  deadline: AbortSignal,
): Promise<T | null> {
  return new Promise<T | null>((resolve) => {
    const onEnd = (): void => resolve(null);
    deadline.addEventListener("abort", onEnd);
    // Handled before the deadline is checked, so a read that rejects after an
    // already-ended deadline settled this never surfaces as unhandled.
    read.then(
      (value) => {
        deadline.removeEventListener("abort", onEnd);
        resolve(value);
      },
      () => {
        deadline.removeEventListener("abort", onEnd);
        resolve(null);
      },
    );
    if (deadline.aborted) resolve(null);
  });
}
