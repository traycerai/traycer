import { useEffect, type ReactNode } from "react";
import { startHeldLandingSends } from "@/lib/epics/held-landing-sends";
import { desktopLandingSends } from "@/lib/persist/landing-sends-port";
import { resolveNamedHostClient } from "@/lib/host/binding-host-client";
import {
  getHostBindingSnapshot,
  subscribeHostBindingSnapshot,
} from "@/lib/host/runtime";

function subscribeClientChanges(listener: () => void): () => void {
  let directorySubscription =
    getHostBindingSnapshot()?.directory.onChange(listener);
  const stop = subscribeHostBindingSnapshot(() => {
    directorySubscription?.dispose();
    directorySubscription =
      getHostBindingSnapshot()?.directory.onChange(listener);
    listener();
  });
  return () => {
    stop();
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
    const clientFor = (hostId: string) => {
      const client = resolveNamedHostClient(getHostBindingSnapshot(), hostId);
      return client?.getActiveHostId() === hostId ? client : null;
    };
    return startHeldLandingSends({
      windowStartedAt: performance.timeOrigin,
      clientFor,
      deleteClientFor: clientFor,
      subscribeClientChanges,
    });
  }, []);
  return null;
}
