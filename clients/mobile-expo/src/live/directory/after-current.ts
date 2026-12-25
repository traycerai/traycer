/**
 * Runs `run` at each call. Calls made while it runs become one more run after
 * it, so a burst of changes neither restarts a read nor misses the last one.
 * `run` must not reject.
 */
export function afterCurrent(run: () => Promise<void>): () => void {
  let running = false;
  let again = false;
  return function next(): void {
    if (running) {
      again = true;
      return;
    }
    running = true;
    void run().then(() => {
      running = false;
      if (!again) return;
      again = false;
      next();
    });
  };
}
