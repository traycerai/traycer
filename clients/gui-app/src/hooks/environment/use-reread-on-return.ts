import { useEffect } from "react";
import type { ConnectorServicesResult } from "@/hooks/environment/use-connector-services";
import { useRunnerHostOrNull } from "@/providers/use-runner-host";

/**
 * While `active`, rereads the services each time the person returns to the app.
 * One reread isn't enough: the server can hear of the change after the person
 * is back.
 */
export function useRereadOnReturn(
  active: boolean,
  refetch: ConnectorServicesResult["refetch"],
): void {
  const runner = useRunnerHostOrNull();
  useEffect(() => {
    if (!active) return;
    const reread = () => void refetch();
    window.addEventListener("focus", reread);
    const resumed = runner?.onSystemResumed((event) => {
      if (!event.screenLocked) reread();
    });
    return () => {
      resumed?.dispose();
      window.removeEventListener("focus", reread);
    };
  }, [active, runner, refetch]);
}
