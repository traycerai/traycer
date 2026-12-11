import { useEffect, useSyncExternalStore, type ReactNode } from "react";
import { useComposerSurfaceHostPin } from "@/hooks/host/use-composer-surface-host-pin";
import { useDerivedEffectiveHostId } from "@/hooks/host/use-effective-host-id";
import { useHostClientForHostId } from "@/hooks/host/use-host-client-for-host-id";
import { useDraftMirrorForHost } from "./use-draft-mirror-for-host";
import { useDraftMirrorFlush } from "./use-draft-mirror-flush";
import { useCloudDraftsIngest } from "./use-cloud-drafts-ingest";
import { bindLandingAdoptionHost } from "@/lib/drafts/draft-mirror-coordinator";
import { startLocalStashMigration } from "@/lib/drafts/stash-migration";
import {
  accountPlacementReady,
  subscribeAccountPlacement,
} from "@/lib/persist/preference-storage";
import { useAuthStore } from "@/stores/auth/auth-store";

export function LandingDraftMirrorMount(): ReactNode {
  // The drafts' home host: the window's composer pin while it is honoured,
  // else the authority's pick - not the computer that serves the app. A
  // failover alone must not move it: every draft adopted on the pick would
  // read as foreign and fork onto the stand-in at its next edit, retiring the
  // original and its staged choices, and the pick's mirror session would drop.
  const pin = useComposerSurfaceHostPin();
  const pickHostId = useDerivedEffectiveHostId();
  const hostId = pin.honoredSelection ?? pickHostId;
  const client = useHostClientForHostId(hostId);
  const accountId = useAuthStore((state) => state.profile?.userId ?? null);
  const placementReady = useSyncExternalStore(subscribeAccountPlacement, () =>
    accountPlacementReady(accountId),
  );
  const reachable = hostId !== null && client !== null;
  const adoptionHostId = reachable && placementReady ? hostId : null;
  // Bind before `useDraftMirrorForHost`'s acquire effect so bootstrap's
  // `upsertDirty(null)` can adopt drafts that already exist. New drafts
  // adopt on the first debounced sync, not on this mount.
  useEffect(() => {
    bindLandingAdoptionHost(adoptionHostId);
    return () => {
      bindLandingAdoptionHost(null);
    };
  }, [adoptionHostId]);
  // One-shot stash conversion. App-wide like this mount, and guarded by
  // its own module-level flag, so a re-render or a placement change cannot
  // start it twice; it waits for the landing store's own ready gate itself.
  useEffect(() => {
    startLocalStashMigration();
  }, []);
  useDraftMirrorForHost(adoptionHostId);
  useCloudDraftsIngest(client, adoptionHostId);
  useDraftMirrorFlush();
  return null;
}
