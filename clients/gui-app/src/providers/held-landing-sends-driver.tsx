import { useEffect, type ReactNode } from "react";
import { startHeldLandingSends } from "@/lib/epics/held-landing-sends";
import { resolveNamedHostClient } from "@/lib/host/binding-host-client";
import { getHostBindingSnapshot } from "@/lib/host/runtime";

/**
 * Settles this window's share of the held landing sends at their deadlines,
 * from load until the window goes: a deadline passed while no window was
 * open is met on load, or on its account's sign-in.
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
