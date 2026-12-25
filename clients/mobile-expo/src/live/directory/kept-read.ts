import { onForeground } from "./foreground";
import { mayRetry, type HostMethod, type Remote } from "./rpc";

const RETRY_MS = [2_000, 5_000, 15_000, 30_000];

export interface KeptRead {
  /** Reads now, in place of a read under way. Settles when it is over. */
  run(): Promise<void>;
  /** Keeps the answer current until the returned stop. */
  watch(): () => void;
}

/**
 * An answer nothing pushes. It is read when watching starts, unless it is
 * newer than `freshMs`, and again when the app or the connection comes back.
 * `read` shows its own result and failure, then rejects with the failure.
 */
export function keptRead(
  remote: Remote,
  method: HostMethod,
  freshMs: number,
  read: (signal: AbortSignal) => Promise<void>,
): KeptRead {
  let readAt = -Infinity;
  let watching = false;
  let current: AbortController | null = null;
  let retry: ReturnType<typeof setTimeout> | null = null;

  function cancel(): void {
    if (retry !== null) clearTimeout(retry);
    retry = null;
    current?.abort();
    current = null;
  }

  async function attempt(failures: number): Promise<void> {
    cancel();
    if (remote.signal.aborted) return;
    const mine = new AbortController();
    current = mine;
    const startedAt = Date.now();
    try {
      await read(mine.signal);
      if (current === mine) readAt = startedAt;
    } catch (error) {
      if (current !== mine || !watching || !mayRetry(error, method)) return;
      const wait = RETRY_MS[Math.min(failures, RETRY_MS.length - 1)];
      retry = setTimeout(() => void attempt(failures + 1), wait);
    } finally {
      if (current === mine) current = null;
    }
  }

  return {
    run: () => attempt(0),
    watch() {
      watching = true;
      let connected = remote.connection.get().state === "connected";
      const stops = [
        remote.connection.subscribe(() => {
          const now = remote.connection.get().state === "connected";
          const returned = now && !connected;
          connected = now;
          if (returned) void attempt(0);
        }),
        onForeground(() => void attempt(0)),
      ];
      if (Date.now() - readAt >= freshMs) void attempt(0);
      return () => {
        watching = false;
        for (const stop of stops) stop();
        cancel();
      };
    },
  };
}
