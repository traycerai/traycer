import { useEffect, type ReactNode } from "react";
import { subscribeRemoteSessionReadiness } from "@traycer-clients/shared/host-transport/remote/index";
import { startHeldChatDraftTakes } from "@/lib/epics/held-chat-draft-takes";
import { startHeldLandingSends } from "@/lib/epics/held-landing-sends";
import { desktopLandingSends } from "@/lib/persist/landing-sends-port";
import { resolveNamedHostClient } from "@/lib/host/binding-host-client";
import { dialableHostEndpoint } from "@/lib/host/transport-key";
import {
  getHostBindingSnapshot,
  subscribeHostBindingSnapshot,
} from "@/lib/host/runtime";

import { useWindowsBridgeHydrated } from "@/providers/windows-bridge-context";

function clientFor(hostId: string) {
  const client = resolveNamedHostClient(getHostBindingSnapshot(), hostId);
  return dialableHostEndpoint(client?.getActiveHost() ?? null) === null
    ? null
    : client;
}

function subscribeClientChanges(listener: () => void): () => void {
  let directorySubscription =
    getHostBindingSnapshot()?.directory.onChange(listener);
  const stop = subscribeHostBindingSnapshot(() => {
    directorySubscription?.dispose();
    directorySubscription =
      getHostBindingSnapshot()?.directory.onChange(listener);
    listener();
  });
  const stopRemoteReadiness = subscribeRemoteSessionReadiness(listener);
  return () => {
    stop();
    stopRemoteReadiness();
    directorySubscription?.dispose();
  };
}

/**
 * Settles the desktop's stamped landing Sends at their deadlines, from load
 * until the window goes: a deadline passed while no window was open is met
 * on load.
 */
export function HeldLandingSendsDriver(): ReactNode {
  useEffect(() => {
    if (!desktopLandingSends()) return undefined;
    return startHeldLandingSends({
      windowStartedAt: performance.timeOrigin,
      clientFor,
      deleteClientFor: clientFor,
      subscribeClientChanges,
    });
  }, []);
  const hydrated = useWindowsBridgeHydrated();
  useEffect(() => {
    if (!desktopLandingSends() || !hydrated) return undefined;
    return startHeldChatDraftTakes({
      windowStartedAt: performance.timeOrigin,
      clientFor,
      subscribeClientChanges,
    });
  }, [hydrated]);
  return null;
}
