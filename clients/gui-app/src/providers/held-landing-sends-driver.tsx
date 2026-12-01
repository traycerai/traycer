import { useEffect, type ReactNode } from "react";
import { startHeldLandingSends } from "@/lib/epics/held-landing-sends";
import { resolveNamedHostClient } from "@/lib/host/binding-host-client";
import { getHostBindingSnapshot } from "@/lib/host/runtime";

/**
 * Sends this window's share of the held landing creates, from load until the
 * window goes: on load, on its account's sign-in, and whenever another window
 * lets one go.
 */
export function HeldLandingSendsDriver(): ReactNode {
  useEffect(
    () =>
      startHeldLandingSends({
        clientFor: (hostId) =>
          resolveNamedHostClient(getHostBindingSnapshot(), hostId),
      }),
    [],
  );
  return null;
}
