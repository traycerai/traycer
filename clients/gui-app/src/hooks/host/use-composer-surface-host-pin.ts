import {
  useCallback,
  useEffect,
  useLayoutEffect,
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
  heldLandingComputer,
  stageHonorsPin,
  readComposerHostIdSnapshot,
  startPageStagedAhead,
} from "@/lib/composer/composer-host-snapshot";
import { useServedByCloud } from "@/lib/host/serving-decision";
import {
  useStagedSandbox,
  useStagedSandboxStore,
} from "@/stores/composer/staged-sandbox-store";
import { useShallow } from "zustand/react/shallow";
import { draftCanHoldHost } from "@/lib/composer/new-bot-draft-host";
import type { NewBotHostAnswer } from "@/lib/composer/new-bot-host";
import {
  captureAccountWriteLifetime,
  accountWriteLifetimeCurrent,
} from "@/lib/persist/preference-storage";
import {
  servingComputerHostIdOf,
  useSelectionAuthorityStore,
} from "@/stores/host/selection-authority-store";
import { dispatchRefusesHost } from "@/hooks/host/use-pool-computer-unavailable";
import { useReactiveLocalHostId } from "@/hooks/host/use-reactive-local-host-id";
import { draftRuntimeRegistry } from "@/stores/home/draft-runtime-registry";
import { isEmptyLandingDraftContent } from "@/lib/composer/landing-draft-empty";
import {
  isLandingDraftEmpty,
  useLandingDraftStore,
} from "@/stores/home/landing-draft-store";
import { useWindowsBridge } from "@/providers/windows-bridge-context";
import {
  browserTabId,
  subscribeBrowserTabId,
} from "@/lib/browser-tab-identity";
import {
  composerSurfaceKey,
  type SurfacePinFleetView,
  landingDraftOwnSurfaceKey,
  useSurfaceHostSelectionStore,
} from "@/stores/host/surface-host-selection-store";

/**
 * Share one placement key per window so the landing chip and conversation
 * modal agree.
 *
 * In a browser there is no windows bridge, so the TAB is the window - and it
 * needs its own key because localStorage spans tabs.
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
  // Subscribe because the original tab rotates its ID asynchronously when
  // it detects a duplicate. A memo alone can keep reading the shared pin.
  //
  // Desktop is untouched: `readWindowId` short-circuits on the bridge, so a
  // desktop window still mints no tab identity and opens no claim channel.
  const readWindowId = useCallback(
    () => bridgeWindowId ?? browserTabId(),
    [bridgeWindowId],
  );
  const windowId = useSyncExternalStore(subscribeBrowserTabId, readWindowId);
  const surfaceKey = useMemo(() => composerSurfaceKey(windowId), [windowId]);
  // Try to move the original tab's pin on rotation so the duplicate does
  // not inherit it. Multiple composers may try. Preserve an existing choice
  // at the new key and ignore a missing source.
  const previousSurfaceKeyRef = useRef<string | null>(null);
  useEffect(() => {
    const previous = previousSurfaceKeyRef.current;
    previousSurfaceKeyRef.current = surfaceKey;
    // Only a rotation has a previous key to migrate.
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

interface LandingHostPin extends NewBotHostPin {
  readonly connecting: boolean;
}

/** A message holds a settled answer. A folder or model the person chose
 * there can hold it sooner. Seeded defaults alone leave an empty page free. */
function useHeldComputer(
  draftId: string | null,
  answer: NewBotHostAnswer,
  fleet: SurfacePinFleetView,
  following: boolean,
): string | null {
  // The editor publishes before the debounced write to the draft store.
  const runtime =
    draftId !== null && draftRuntimeRegistry.hasRuntime(draftId)
      ? draftRuntimeRegistry.getOrHydrate(draftId)
      : null;
  const editing = useSyncExternalStore(
    useCallback(
      (notify) => runtime?.store.subscribe(notify) ?? (() => {}),
      [runtime],
    ),
    () =>
      runtime === null
        ? null
        : !isEmptyLandingDraftContent(runtime.store.getState().content),
  );
  const facts = useLandingDraftStore(
    useShallow((state) => {
      const draft =
        draftId === null
          ? undefined
          : state.drafts.find((row) => row.id === draftId);
      if (!draft || draft.namedHostId !== null) return null;
      const choseThere =
        draft.computerChoice === "model" ||
        (draft.computerChoice === "folder" &&
          draft.workspace.folders.length > 0);
      return {
        held: draft.heldComputerId,
        choseThere,
        occupied: choseThere || (editing ?? !isLandingDraftEmpty(draft)),
      };
    }),
  );
  const held = heldLandingComputer(facts?.held, fleet, answer.foreignHostId);
  const lifetime = captureAccountWriteLifetime();
  useLayoutEffect(() => {
    if (!facts || draftId === null || !accountWriteLifetimeCurrent(lifetime))
      return;
    if (runtime === null && draftRuntimeRegistry.hasRuntime(draftId)) return;
    let next = held;
    if (!following || !facts.occupied) next = null;
    else if (
      held === null &&
      !answer.onSandbox &&
      draftCanHoldHost(answer, facts.choseThere)
    )
      next = heldLandingComputer(
        answer.hostId ?? undefined,
        fleet,
        answer.foreignHostId,
      );
    if ((facts.held ?? null) !== next) {
      useLandingDraftStore.getState().setHeldComputer(draftId, next);
    }
  }, [answer, draftId, facts, fleet, following, held, lifetime, runtime]);
  return following && facts?.occupied ? held : null;
}

/**
 * This window's composer host pin for `draftId`, or for a page with no draft
 * yet (`null`). Without a pick or a draft holding a computer, the one
 * order for a new bot answers (`newBotHost`). `resolvedHostId` is what the
 * chip renders and what every create the composer performs must address (the
 * composer is placement, and its resolved host decides where a chat/epic
 * lives for life). A picked computer is never swapped for another
 * ({@link composerHonorsPin}).
 *
 * A pick affects only this window's composer.
 */
export function useLandingDraftHostPin(draftId: string | null): LandingHostPin {
  const pick = useComposerSurfacePick();
  const windowStage = useStagedSandbox(useComposerSurfaceHostKey());
  const draftStage = useStagedSandboxStore((state) =>
    draftId === null
      ? null
      : (state.bySurface[landingDraftOwnSurfaceKey(draftId)] ?? null),
  );
  const staged = startPageStagedAhead(windowStage, draftStage);
  const answer = useNewTaskHost(staged);
  const fleet = useSurfacePinFleet();
  const servedByCloud = useServedByCloud();
  const held = useHeldComputer(
    draftId,
    answer,
    fleet,
    pick.selection === null && !staged,
  );
  const honoredSelection = pick.honoredSelection ?? held;
  const local = useReactiveLocalHostId();
  const connecting = useSelectionAuthorityStore((state) => {
    if (held === null || !state.attached) return false;
    // The serving computer holds a session even without a return watch.
    // An idle remote computer can instead be dialled on demand.
    if (servingComputerHostIdOf(state) === held)
      return !state.leases.some(
        (lease) => lease.hostId === held && lease.status === "ready",
      );
    return dispatchRefusesHost(state, held, () => local);
  });
  const current = honoredSelection ?? answer.hostId;
  const { resolvedHostId, hold } = useShownDraftHost(
    draftId,
    pick.selection,
    current,
  );
  return {
    ...pick,
    connecting,
    honoredSelection,
    isPinned: pick.isPinned || held !== null,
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
export function useComposerSurfaceHostPin(): LandingHostPin {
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
