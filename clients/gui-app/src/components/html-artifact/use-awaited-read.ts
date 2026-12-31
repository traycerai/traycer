import {
  createContext,
  use,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
} from "react";
import { useTabBodySelected } from "@/components/epic-canvas/canvas/tab-body-selected-context";
import { useMaybeEpicStoreWhen } from "@/hooks/use-epic-store";
import { useOnScreen } from "@/hooks/ui/use-on-screen";

/** A board outside the viewport can use a spare place for its first read. */
export const ReadAheadContext = createContext(false);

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
  const retrying = failures !== null && failures > 0;
  const ahead = use(ReadAheadContext);
  const connection = useReadConnection(retrying && !ahead);
  const canRetry = !ahead && (connection === null || connection === "open");
  const selected = useTabBodySelected();
  const admitted = useOnScreen() && selected;
  const ask = useEffectEvent(read);
  useEffect(() => {
    if (failures === null || !admitted || (failures > 0 && !canRetry)) return;
    const delay =
      failures === 0 ? 0 : Math.min(15_000, 1000 * 2 ** (failures - 1));
    const remaining = settledAt + delay - Date.now();
    if (remaining <= 0) {
      ask();
      return;
    }
    const timer = window.setTimeout(() => ask(), remaining);
    return () => window.clearTimeout(timer);
  }, [failures, settledAt, admitted, canRetry]);
  return admitted;
}

type AwaitedShown = "nothing" | "loading" | "slow" | "failed";

/** A preload counts against its loading slot but leaves the notice clock paused. */
export function useReadDeadline(
  press: number,
  when: "always" | "admitted" | "visible",
  onDue: () => void,
): void {
  const expire = useEffectEvent(onDue);
  const selected = useTabBodySelected();
  const ahead = use(ReadAheadContext);
  const admitted = useOnScreen() && selected;
  // A closed transport needs a gesture, so its notice must still offer Retry.
  const connection = useReadConnection(true);
  const counting =
    connection !== "connecting" &&
    connection !== "reconnecting" &&
    (when === "always" || (admitted && (when === "admitted" || !ahead)));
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
 * A board's wait pauses when the board leaves the viewport. */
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
  useReadDeadline(
    press,
    props.pauseWhileHidden === true ? "visible" : "always",
    () => setLate(true),
  );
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
