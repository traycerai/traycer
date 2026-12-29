import { useEffect, useEffectEvent } from "react";
import { useRunnerHostOrNull } from "@/providers/use-runner-host";

/** Runs `onReturn` each time the person comes back to the window or phone app. */
export function useAppReturn(
  watched: boolean,
  onReturn: (event: "focus" | "resume") => void | Promise<void>,
): void {
  const runner = useRunnerHostOrNull();
  const returned = useEffectEvent(onReturn);
  useEffect(() => {
    if (!watched) return;
    const onFocus = (): void => void returned("focus");
    window.addEventListener("focus", onFocus);
    const resumed = runner?.onSystemResumed((event) => {
      if (!event.screenLocked) void returned("resume");
    });
    return () => {
      resumed?.dispose();
      window.removeEventListener("focus", onFocus);
    };
  }, [watched, runner]);
}
