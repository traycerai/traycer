import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import {
  useSurfaceHostPinByRule,
  useSurfacePinFleet,
  type SurfaceHostPin,
  type SurfacePinRule,
} from "@/hooks/host/use-surface-host-pin";
import { useMovingHost } from "@/stores/settings/move-activity";
import { useNewTaskHost } from "@/hooks/host/use-new-bot-host";
import type { NewBotHostPin } from "@/hooks/host/use-new-bot-host-pin";
import {
  composerHonorsPin,
  stageHonorsPin,
  readComposerHostIdSnapshot,
  startPageStagedAhead,
} from "@/lib/composer/composer-host-snapshot";
import { useServedByCloud } from "@/lib/host/serving-decision";
import {
  useStagedSandbox,
  useStagedSandboxStore,
} from "@/stores/composer/staged-sandbox-store";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
import { useWindowsBridge } from "@/providers/windows-bridge-context";
import {
  browserTabId,
  subscribeBrowserTabId,
} from "@/lib/browser-tab-identity";
import {
  composerSurfaceKey,
  landingDraftOwnSurfaceKey,
  useSurfaceHostSelectionStore,
} from "@/stores/host/surface-host-selection-store";

/**
 * The composer's surface key: window-scoped (M4).
 *
 * The composer is the one multi-instance surface whose instances must AGREE -
 * a window shows at most one placement composer at a time (the landing
 * composer, or the app-wide new-conversation modal opened over it), and they
 * all place new work on the same machine. Keying per component instance would
 * let the modal silently contradict the landing chip behind it.
 *
 * In a browser there is no windows bridge, so the TAB is the window - and it
 * has to be identified, not assumed. This used to fold every browser
 * tab onto the literal key `"browser"`, and because the pin store persists to
 * localStorage (origin-wide, not per-tab) a pin chosen in one tab was hydrated
 * by the next one opened or reloaded. The composer is PLACEMENT, so that tab's
 * new epics and chats were created on a machine another tab had picked, for
 * life. The doc here said it folded "the whole browser tab onto one key"; it
 * folded every tab onto one key, which is the bug.
 *
 * There, `browserTabId()` is the shared claim protocol, not a `sessionStorage`
 * read - see its module for why the difference matters (a duplicated tab inherits
 * its origin's `sessionStorage`). Desktop keeps its bridge `windowId`, which is
 * already stable and finite.
 *
 * The installed mobile app has no bridge either, and is not a tab: there
 * `browserTabId()` itself returns one id per install (`lib/browser-tab-identity.ts`
 * says why). That id never rotates, so the migration effect below never fires.
 */
export function useComposerSurfaceHostKey(): string {
  const bridgeWindowId = useWindowsBridge()?.windowId ?? null;
  // SUBSCRIBED, not resolved once. The tab id is NOT stable for a tab's
  // lifetime, which is what an earlier version of this comment claimed: when a
  // tab is duplicated, the tab that observes the collision - the one already
  // holding the id, i.e. the ORIGINAL - regenerates, asynchronously and off
  // any render. Resolving it straight into the memo below left this key on the
  // superseded id, so the original kept reading the pin its duplicate was also
  // reading, until an unrelated render happened to move it.
  //
  // Desktop is untouched: `readWindowId` short-circuits on the bridge, so a
  // desktop window still mints no tab identity and opens no claim channel.
  const readWindowId = useCallback(
    () => bridgeWindowId ?? browserTabId(),
    [bridgeWindowId],
  );
  const windowId = useSyncExternalStore(subscribeBrowserTabId, readWindowId);
  const surfaceKey = useMemo(() => composerSurfaceKey(windowId), [windowId]);
  // THE PIN MOVES WITH THE KEY. Rotating the id without carrying the selection
  // loses the placement of the tab that rotates - which is the ORIGINAL, the
  // one that observed the collision - at the exact moment of a duplication it
  // did not initiate. Clearing the source is the other half: the duplicate is
  // now reading the old key, and a fresh tab inheriting a pin it never chose is
  // the cross-tab bleed the per-tab identity exists to prevent.
  //
  // Idempotent by construction, which matters because a window can mount this
  // hook twice (the landing composer and the new-conversation modal over it):
  // the migration is a no-op once the source key is gone, and it refuses to
  // overwrite a selection already made under the new identity.
  const previousSurfaceKeyRef = useRef<string | null>(null);
  useEffect(() => {
    const previous = previousSurfaceKeyRef.current;
    previousSurfaceKeyRef.current = surfaceKey;
    // First resolution is not a rotation - there is nothing to carry, and
    // treating it as one would move a pin on every mount.
    if (previous === null || previous === surfaceKey) return;
    useSurfaceHostSelectionStore
      .getState()
      .migrateSelection(previous, surfaceKey);
  }, [surfaceKey]);
  return surfaceKey;
}

// Keep this draft on the computer it showed at the press through a fleet
// reset. Another draft or an explicit choice still takes effect immediately.
function useShownDraftHost(
  draftId: string | null,
  selection: string | null,
  current: string | null,
) {
  const [last, setLast] = useState({
    draftId,
    hostId: current,
    selection,
  });
  const moving = useMovingHost(last.hostId);
  const hold =
    moving !== null && last.draftId === draftId && last.selection === selection;
  const resolvedHostId = hold ? last.hostId : current;
  if (
    !hold &&
    (current !== last.hostId ||
      draftId !== last.draftId ||
      last.selection !== selection)
  )
    setLast({ draftId, hostId: current, selection });
  return { resolvedHostId, hold };
}

/**
 * This window's composer host pin for `draftId`, or for a page with no draft
 * yet (`null`). While nothing is picked, or a picked sandbox sleeps, the one
 * order for a new bot answers (`newBotHost`). `resolvedHostId` is what the
 * chip renders and what every create the composer performs must address (the
 * composer is placement, and its resolved host decides where a chat/epic
 * lives for life). A picked computer is never swapped for another
 * ({@link composerHonorsPin}).
 *
 * A pick affects only this window's composer.
 */
export function useLandingDraftHostPin(draftId: string | null): NewBotHostPin {
  const pick = useComposerSurfacePick();
  const windowStage = useStagedSandbox(useComposerSurfaceHostKey());
  const draftStage = useStagedSandboxStore((state) =>
    draftId === null
      ? null
      : (state.bySurface[landingDraftOwnSurfaceKey(draftId)] ?? null),
  );
  const answer = useNewTaskHost(startPageStagedAhead(windowStage, draftStage));
  const fleet = useSurfacePinFleet();
  const servedByCloud = useServedByCloud();
  const { honoredSelection } = pick;
  const current = honoredSelection ?? answer.hostId;
  const { resolvedHostId, hold } = useShownDraftHost(
    draftId,
    pick.selection,
    current,
  );
  return {
    ...pick,
    resolvedHostId,
    readResolvedHostId: () => readComposerHostIdSnapshot(draftId),
    followingHostId: answer.hostId,
    computerNeeded: resolvedHostId === null && servedByCloud,
    resolvedFrom: hold || honoredSelection !== null ? "pin" : answer.tier,
    answer,
    nothingCanTake:
      !hold &&
      honoredSelection === null &&
      answer.none &&
      fleet.authorityAttached &&
      fleet.membership?.complete === true,
  };
}

/** {@link useLandingDraftHostPin} for the draft the window shows. */
export function useComposerSurfaceHostPin(): NewBotHostPin {
  return useLandingDraftHostPin(
    useLandingDraftStore((state) => state.activeDraftId),
  );
}

/**
 * The host picked on the Start page, else the one that serves, for what must
 * not move because a sandbox is awake.
 */
export function useComposerSurfacePick(): SurfaceHostPin {
  const surfaceKey = useComposerSurfaceHostKey();
  const stage = useStagedSandbox(surfaceKey);
  const honors = useCallback<SurfacePinRule>(
    (pinnedHostId, fleet) => stageHonorsPin(stage, pinnedHostId, fleet),
    [stage],
  );
  // A press can arrive between the store write and the next render.
  const readHonors = useCallback<SurfacePinRule>(
    (pinnedHostId, fleet) => composerHonorsPin(surfaceKey, pinnedHostId, fleet),
    [surfaceKey],
  );
  return useSurfaceHostPinByRule(surfaceKey, honors, readHonors);
}
