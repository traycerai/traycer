import { useMemo } from "react";
import { useHostBinding } from "@/lib/host";
import { resolveSubtreeHostClient } from "@/lib/host/binding-host-client";
import { useEffectiveHostId } from "@/hooks/host/use-effective-host-id";
import { useReactiveHostReadiness } from "@/hooks/host/use-reactive-host-readiness";

/**
 * Reactively projects the app-wide host id, resolved against the directory.
 *
 * Resolve the effective host through a pinned requester and recheck on
 * registry changes. Return null until the directory contains its row.
 *
 * It is therefore NOT `useEffectiveHostId()`, and the difference is the whole
 * reason this hook still exists: `useEffectiveHostId()` names the computer that
 * serves (`null` there means Traycer cloud serves, or nothing does), while this
 * answers whether that host is addressable YET. Consumers gating on "can I talk to a
 * host" want this one. useEffectiveHostId names the serving computer. The
 * selected one may still be connecting.
 *
 * "App-wide" above means the DEFAULT, not an override of the subtree: beneath a
 * host-scoped panel this answers that panel's host, because it resolves through
 * the same client resolver as the panel's RPCs. Mixing the ambient ID with a
 * pinned client would attribute readiness to the wrong host.
 */
export function useAddressableHostId(): string | null {
  const binding = useHostBinding();
  const effectiveHostId = useEffectiveHostId();
  // Allow tests without a HostRuntimeProvider to receive null.
  const client = useMemo(
    () => resolveSubtreeHostClient(binding, effectiveHostId),
    [binding, effectiveHostId],
  );
  return useReactiveHostReadiness(client).hostId;
}
