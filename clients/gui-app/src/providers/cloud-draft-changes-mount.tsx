import { useEffect, useLayoutEffect } from "react";
import { readProcessHostRpcTierPlan } from "@traycer-clients/shared/host-client/host-rpc-routing";
import { useRoutedStreamClient } from "@/hooks/host/use-pool-tier";
import { useSurfaceHostStreamBinding } from "@/hooks/host/use-surface-host-stream-binding";
import { cloudDraftChanges } from "@/lib/drafts/cloud-draft-changes";
import { useStreamMethodSupportFor } from "@/lib/host/stream-runtime-context";
import { useAuthStore } from "@/stores/auth/auth-store";

/**
 * Gives {@link cloudDraftChanges} the client it opens its stream on: none in a
 * build with no pool, and none once the pool's handshake says it does not
 * serve the stream. Drafts in the cloud are then listed every 30 s.
 */
export function CloudDraftChangesMount(): null {
  const userId = useAuthStore((state) => state.contextMetadata?.userId ?? null);
  const binding = useSurfaceHostStreamBinding(null);
  const routed = useRoutedStreamClient(
    "drafts.subscribeChanges",
    binding?.hostId ?? null,
    binding?.wsStreamClient ?? null,
    { userId, computerScope: "app-serving-peer" },
  ).client;
  const poolClient = readProcessHostRpcTierPlan().pool === null ? null : routed;
  const support = useStreamMethodSupportFor(
    poolClient,
    "drafts.subscribeChanges",
  );
  const client = support === "unsupported" ? null : poolClient;
  // Before paint, as another account's drafts must not follow this one's stream.
  useLayoutEffect(() => {
    cloudDraftChanges.setStreamClient(client, userId);
  }, [client, userId]);
  useEffect(() => () => cloudDraftChanges.setStreamClient(null, null), []);
  return null;
}
