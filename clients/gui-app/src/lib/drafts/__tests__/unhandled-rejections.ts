/**
 * Rejections are asserted through Node's own `process` event, mirroring
 * `epic-title-write-settlement.test.ts`'s helper: the suite's config ignores
 * unhandled errors, so a stray rejection fails nothing unless a test looks.
 */
export function captureUnhandledRejections(): {
  readonly seen: unknown[];
  readonly stop: () => void;
} {
  const seen: unknown[] = [];
  const onUnhandled = (reason: unknown): void => {
    seen.push(reason);
  };
  process.on("unhandledRejection", onUnhandled);
  return {
    seen,
    stop: () => {
      process.off("unhandledRejection", onUnhandled);
    },
  };
}

/** Two macrotasks: one for a stray `.then` to run, one for Node to judge it. */
export async function drainRejections(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
  await new Promise((resolve) => setTimeout(resolve, 0));
}
