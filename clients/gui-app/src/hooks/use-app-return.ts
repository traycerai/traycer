import { useEffect, useEffectEvent } from "react";
import { useRunnerHostOrNull } from "@/providers/use-runner-host";

/** Runs `onReturn` each time the person comes back to the window or phone app. */
export function useAppReturn(
  watched: boolean,
  onReturn: () => void | Promise<void>,
): void {
  const runner = useRunnerHostOrNull();
  const returned = useEffectEvent(onReturn);
  useEffect(() => {
    if (!watched) return;
    const onFocus = (): void => void returned();
    window.addEventListener("focus", onFocus);
    const resumed = runner?.onSystemResumed((event) => {
      if (!event.screenLocked) onFocus();
    });
    return () => {
      resumed?.dispose();
      window.removeEventListener("focus", onFocus);
    };
  }, [watched, runner]);
}
