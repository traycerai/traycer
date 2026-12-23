import { useCallback, useState } from "react";
import type { ConnectorServiceActionSnapshot } from "@traycer/protocol/environment/connector-installs";

interface ReconnectProgress {
  /** The install the visit began with, which a finished reconnect replaces. */
  readonly before:
    | ConnectorServiceActionSnapshot["install"]
    | "unconnected"
    | "unread";
  /** The service's page was opened by the press that asked for the visit. */
  readonly opened: boolean;
}

export interface ConnectorReconnect extends ReconnectProgress {
  readonly update: (step: Partial<ReconnectProgress>) => void;
}

/**
 * How far a visit that connects a service again has come. The visit's owner
 * holds it: a failed read takes the connectors page down, and the page that
 * Retry brings back is still the same visit.
 */
export function useConnectorReconnect(
  wanted: boolean,
): ConnectorReconnect | undefined {
  const [progress, setProgress] = useState<ReconnectProgress>({
    before: "unread",
    opened: false,
  });
  const update = useCallback((step: Partial<ReconnectProgress>): void => {
    setProgress((current) => ({ ...current, ...step }));
  }, []);
  return wanted ? { ...progress, update } : undefined;
}
