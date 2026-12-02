import { useEffect, type ReactNode } from "react";
import { startHeldLandingSends } from "@/lib/epics/held-landing-sends";
import { desktopLandingSends } from "@/lib/persist/landing-sends-port";
import { resolveNamedHostClient } from "@/lib/host/binding-host-client";
import { getHostBindingSnapshot } from "@/lib/host/runtime";

/**
 * Settles the desktop's stamped landing Sends at their deadlines, from load
 * until the window goes: a deadline passed while no window was open is met
 * on load.
 */
export function HeldLandingSendsDriver(): ReactNode {
  useEffect(() => {
    if (!desktopLandingSends()) return undefined;
    const clientFor = (hostId: string) =>
      resolveNamedHostClient(getHostBindingSnapshot(), hostId);
    return startHeldLandingSends({ clientFor, deleteClientFor: clientFor });
  }, []);
  return null;
}
