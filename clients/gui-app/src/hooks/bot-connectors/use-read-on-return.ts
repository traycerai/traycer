import { use, useEffect } from "react";
import type { RefetchOptions } from "@tanstack/react-query";
import { RunnerHostContext } from "@/providers/runner-host-context";

/** Reads again when the person comes back to this window, or to the phone. */
export function useReadOnReturn(
  refetch: (options: RefetchOptions) => Promise<unknown>,
  watched: boolean,
): void {
  const runner = use(RunnerHostContext);
  useEffect(() => {
    if (!watched) return;
    const refresh = (): void => {
      void refetch({ cancelRefetch: false });
    };
    window.addEventListener("focus", refresh);
    const resumed = runner?.onSystemResumed((event) => {
      if (!event.screenLocked) refresh();
    });
    return () => {
      resumed?.dispose();
      window.removeEventListener("focus", refresh);
    };
  }, [watched, runner, refetch]);
}
