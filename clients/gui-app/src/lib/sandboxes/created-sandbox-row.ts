import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";

const CREATING_POLL_INTERVAL_MS = 2_000;

/**
 * A create's answer can come while its sandbox is still being created, and
 * then only the row says how that ends. `answer` is the row once it has left
 * `creating`, or `null` once a list that held it no longer does. `readRow`
 * answers `null` for a list without the row and `undefined` for a failed
 * read; its rejection ends the reading without an answer.
 */
export function watchCreatedRow(
  answered: SandboxSummary,
  readRow: () => Promise<SandboxSummary | null | undefined>,
): {
  readonly answer: Promise<SandboxSummary | null>;
  readonly stop: () => void;
} {
  const left = Promise.withResolvers<SandboxSummary | null>();
  let stopped = false;
  let listed = false;
  let timer: number | undefined;
  const check = (row: SandboxSummary | null | undefined): void => {
    if (stopped) return;
    // A list read just after the create may not hold the row yet.
    const creating = row === null ? !listed : row?.state === "creating";
    if (row !== undefined && !creating) {
      left.resolve(row);
      return;
    }
    listed ||= row !== null && row !== undefined;
    readLater();
  };
  const readLater = (): void => {
    timer = window.setTimeout(() => {
      void readRow().then(check, () => undefined);
    }, CREATING_POLL_INTERVAL_MS);
  };
  if (answered.state === "creating") readLater();
  else left.resolve(answered);
  return {
    answer: left.promise,
    stop: () => {
      stopped = true;
      clearTimeout(timer);
    },
  };
}
