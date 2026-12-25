import { useEffect, useRef } from "react";
import { useWindowAttended } from "@/hooks/ui/use-window-attended";

const WATCH_MS = 15_000;

/**
 * Reads the connectors again every few seconds while `watching` and the
 * person is at this window, and at once when they come back to it. A teammate
 * or the service's own admin can connect one, and nothing tells the app.
 */
export function useConnectorServicesWatch(
  refetch: () => Promise<void>,
  watching: boolean,
): void {
  const attended = useWindowAttended();
  const wasAway = useRef(false);
  useEffect(() => {
    if (!attended) {
      wasAway.current = true;
      return undefined;
    }
    const returned = wasAway.current;
    wasAway.current = false;
    if (!watching) return undefined;
    if (returned) void refetch();
    const timer = window.setInterval(() => void refetch(), WATCH_MS);
    return () => window.clearInterval(timer);
  }, [attended, watching, refetch]);
}
