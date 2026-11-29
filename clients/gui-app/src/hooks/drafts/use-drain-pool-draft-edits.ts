import { useEffect, useSyncExternalStore } from "react";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { subscribeNegotiatedManifests } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { landingDraftsAreReady } from "@/lib/drafts/stash-migration";
import { drainPoolDraftEdits } from "@/lib/drafts/pool-drafts";
import { readNegotiatedMethodVersion } from "@/lib/host/read-negotiated-method-version";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";

function poolCanSaveWholeDrafts(): boolean {
  return Boolean(
    readNegotiatedMethodVersion(POOL_HOST_ID, "drafts.mutateWhole"),
  );
}

/** Give this account's persisted pool edits a save opportunity without an editor. */
export function useDrainPoolDraftEdits(enabled: boolean): void {
  const viewer = useAuthStore((state) =>
    authorizesCloudCapability(state.status)
      ? (state.contextMetadata?.userId ?? null)
      : null,
  );
  const poolReady = useSyncExternalStore(
    subscribeNegotiatedManifests,
    poolCanSaveWholeDrafts,
    poolCanSaveWholeDrafts,
  );
  useEffect(() => {
    if (!enabled || viewer === null) return;
    let cancelled = false;
    const drain = async () => {
      if (!(await landingDraftsAreReady()) || cancelled) return;
      await drainPoolDraftEdits(viewer);
    };
    // An offline scope leaves the persisted edit available for the next drain.
    void drain().catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [enabled, poolReady, viewer]);
}
