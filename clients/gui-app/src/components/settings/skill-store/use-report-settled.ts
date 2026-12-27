import { useEffect, useEffectEvent } from "react";

/** What was to be drawn is on screen, or could not be read and says so. */
type Settled = "drawn" | "failed";
export type OnSettled = ((how: Settled) => void) | undefined;

/** Tells `onSettled` once it is known `how`; null until then. */
export function useReportSettled(
  onSettled: OnSettled,
  how: Settled | null,
): void {
  const report = useEffectEvent((known: Settled) => onSettled?.(known));
  useEffect(() => {
    if (how !== null) report(how);
  }, [how]);
}
