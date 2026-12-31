import { useEffect, useEffectEvent, useRef, useState } from "react";
import { useTabBodySelected } from "@/components/epic-canvas/canvas/tab-body-selected-context";
import { useMaybeEpicStoreWhen } from "@/hooks/use-epic-store";
import { useOnScreen } from "@/hooks/ui/use-on-screen";

const SAY_LOADING_AFTER_MS = 1_000;
const LATE_AFTER_MS = 15_000;

// The span reader exposes no transport, so use the task's when available.
function useReadConnection(enabled: boolean) {
  return useMaybeEpicStoreWhen(
    (state) => state.hostTransportStatus,
    null,
    enabled,
  );
}

/** A due read waits for the reader and the connection. Hiding a tab doesn't
 * move the deadline, and a running read has no deadline for another one. */
export function useReadRetries(
  failures: number | null,
  settledAt: number,
  read: () => void,
): boolean {
  const connection = useReadConnection(failures !== null && failures > 0);
  const canRetry = connection === null || connection === "open";
  const selected = useTabBodySelected();
  const visible = useOnScreen() && selected;
  const ask = useEffectEvent(read);
  useEffect(() => {
    if (failures === null || !visible || (failures > 0 && !canRetry)) return;
    const delay =
      failures === 0 ? 0 : Math.min(15_000, 1000 * 2 ** (failures - 1));
    const remaining = settledAt + delay - Date.now();
    if (remaining <= 0) {
      ask();
      return;
    }
    const timer = window.setTimeout(() => ask(), remaining);
    return () => window.clearTimeout(timer);
  }, [failures, settledAt, visible, canRetry]);
  return visible;
}

type AwaitedShown = "nothing" | "loading" | "slow" | "failed";

/** Count connected time across breaks. Boards count only visible time. */
export function useReadDeadline(
  press: number,
  pauseWhileHidden: boolean,
  onDue: () => void,
): void {
  const expire = useEffectEvent(onDue);
  const selected = useTabBodySelected();
  const visible = useOnScreen() && selected;
  // A closed transport needs a gesture, so its notice must still offer Retry.
  const connection = useReadConnection(true);
  const counting =
    connection !== "connecting" &&
    connection !== "reconnecting" &&
    (!pauseWhileHidden || visible);
  const elapsed = useRef(0);
  useEffect(() => {
    elapsed.current = 0;
  }, [press]);
  useEffect(() => {
    if (!counting) return;
    const start = Date.now();
    const timer = window.setTimeout(
      () => expire(),
      LATE_AFTER_MS - elapsed.current,
    );
    return () => {
      window.clearTimeout(timer);
      elapsed.current += Date.now() - start;
    };
  }, [counting, press]);
}

/** Only the reader can restart the clock for the same page and bytes.
 * Boards also pause it while hidden: it governs admission of other boards. */
export function useAwaitedRead(props: {
  readonly failed: boolean;
  readonly pauseWhileHidden?: boolean;
  readonly onRetry: () => void;
}): { readonly shown: AwaitedShown; readonly retry: () => void } {
  const [said, setSaid] = useState(false);
  const [late, setLate] = useState(false);
  const [press, setPress] = useState(0);
  useEffect(() => {
    const timer = window.setTimeout(() => setSaid(true), SAY_LOADING_AFTER_MS);
    return () => window.clearTimeout(timer);
  }, []);
  useReadDeadline(press, props.pauseWhileHidden === true, () => setLate(true));
  let shown: AwaitedShown = said ? "loading" : "nothing";
  if (late) shown = props.failed ? "failed" : "slow";
  return {
    shown,
    retry: () => {
      setPress((count) => count + 1);
      setLate(false);
      setSaid(true);
      props.onRetry();
    },
  };
}
