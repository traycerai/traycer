import type { StreamCloseReason } from "@traycer-clients/shared/host-transport/i-stream-session";
import { useEffect, useEffectEvent, useState } from "react";
import { useScreenActive } from "../../shell/stack";
import type { Live } from "../read";

export interface Connection {
  close(): void;
}

/**
 * Holds one stream open while the caller's screen is in front. `initial` is
 * shown again only for a different subject, so coming back to the screen keeps
 * the last answer until a new one.
 */
export function useConnection<T, C extends Connection>({
  remote,
  subject,
  open,
  initial,
}: {
  remote: Live | null;
  /** Names what is being read. `null` reads nothing. */
  subject: string | null;
  open: (remote: Live, emit: (value: T) => void) => C;
  initial: T;
}): { value: T; connection: C | null; reconnect: () => void } {
  const inUse = useScreenActive();
  const [attempt, setAttempt] = useState(0);
  const [held, setHeld] = useState<{ subject: string; value: T } | null>(null);
  const [connection, setConnection] = useState<C | null>(null);
  const start = useEffectEvent(open);
  useEffect(() => {
    if (!remote || remote.signal.aborted || subject === null || !inUse) return;
    let active = true;
    const live = start(remote, (value) => {
      if (active) setHeld({ subject, value });
    });
    setConnection(live);
    function stop() {
      if (!active) return;
      active = false;
      live.close();
      setConnection(null);
    }
    remote.signal.addEventListener("abort", stop);
    return () => {
      remote.signal.removeEventListener("abort", stop);
      stop();
    };
  }, [remote, subject, inUse, attempt]);
  return {
    value: held !== null && held.subject === subject ? held.value : initial,
    connection,
    reconnect: () => setAttempt((n) => n + 1),
  };
}

/**
 * Null when the transport is already reconnecting: the last answer stays, and
 * the next one replaces it.
 */
export function closeMessage(
  reason: StreamCloseReason | null,
  what: string,
): string | null {
  if (reason?.kind === "fatalError") {
    return reason.details.retryable === true
      ? null
      : `${what} stopped: ${reason.details.reason}`;
  }
  return `${what} stopped unexpectedly.`;
}
