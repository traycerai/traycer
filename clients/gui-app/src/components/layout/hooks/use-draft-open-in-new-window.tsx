import { loggableDesktopStateIpcError } from "@traycer-clients/shared/platform/desktop-state-fault";
import {
  prepareLandingDraftSandboxMove,
  type LandingDraftSandboxMove,
} from "@/lib/sandboxes/staged-sandbox-close";
import { endStartPageOpeningBeforeCopy } from "@/lib/sandboxes/start-page-opening";
import { withoutTabRecovery } from "@/lib/tab-recovery/history";
import { useCallback, useMemo } from "react";
import { useNavigate, useRouter } from "@tanstack/react-router";
import { LANDING_ROUTE, draftPathname } from "@/lib/routes";
import { appLogger } from "@/lib/logger";
import {
  discardDraftImageHandoff,
  draftHasIngestingImages,
  draftImageHashes,
  stageDraftImageHandoff,
} from "@/lib/composer/landing-image-move";
import { flushActiveDesktopPerWindowProjection } from "@/lib/windows/per-window-projection-debounce";
import type { DesktopWindowsBridge } from "@/lib/windows/types";
import { toast } from "sonner";
import {
  beginMarkedDraftMove,
  requestMarkedDraftMove,
  type MarkedDraftMoveScope,
} from "@/lib/windows/marked-draft-move";
import { isRefGroupedInLayout } from "@/components/layout/hooks/use-epic-open-in-new-window";
import { sameJsonContent } from "@/stores/home/landing-draft-content";
import { sameLandingDraftIntro } from "@/stores/home/landing-draft-intro";
import {
  useLandingDraftStore,
  type LandingDraftTab,
} from "@/stores/home/landing-draft-store";
import { draftRuntimeRegistry } from "@/stores/home/draft-runtime-registry";
import {
  flushDesktopTabsPersistence,
  hasPendingDesktopTabsWrite,
} from "@/stores/tabs/desktop-tabs-persistence";
import { tabCommandCoordinator } from "@/stores/tabs/tab-command-coordinator";
import { isTabStructurallyLocked } from "@/stores/tabs/tab-structural-lock";
import type { TabRef } from "@/stores/tabs/types";
import {
  accountPreferencesServedByMainProcess,
  accountWriteLifetimeCurrent,
  boundAccountPreferences,
  captureAccountWriteLifetime,
  desktopWriteAdmission,
  installedAccountPreferences,
} from "@/lib/persist/preference-storage";
import { admitsLocalPlane, useAuthStore } from "@/stores/auth/auth-store";

export interface DraftNewWindowRequest {
  readonly draftId: string;
}

export interface DraftNewWindowFlow {
  readonly requestOpenInNewWindow: (request: DraftNewWindowRequest) => void;
}

/**
 * A pasted image reaches the store as a hash roughly a debounce after
 * `LandingImageWrite.put` settles, so the barrier is bounded by that plus the write itself,
 * not by anything a user waits on. The cap only exists so a node that never
 * resolves (a store failure whose reclaim already dropped it) cannot wedge the
 * gesture forever.
 */
const INGEST_SETTLE_TIMEOUT_MS = 5_000;

/**
 * Resolve once the draft has no still-ingesting attachment, or `false` when the
 * budget runs out. A draft that has since disappeared counts as settled - the
 * move's own liveness check refuses it a moment later, and that refusal states
 * the real reason.
 */
function whenDraftImagesSettled(draftId: string): Promise<boolean> {
  const settled = (): boolean => {
    const draft = useLandingDraftStore
      .getState()
      .drafts.find((candidate) => candidate.id === draftId);
    return draft === undefined || !draftHasIngestingImages(draft.content);
  };
  if (settled()) return Promise.resolve(true);
  return new Promise<boolean>((resolve) => {
    let unsubscribe = (): void => undefined;
    const timer = window.setTimeout(() => {
      unsubscribe();
      resolve(false);
    }, INGEST_SETTLE_TIMEOUT_MS);
    unsubscribe = useLandingDraftStore.subscribe(() => {
      if (!settled()) return;
      clearTimeout(timer);
      unsubscribe();
      resolve(true);
    });
  });
}

/**
 * Whether draft `draftId` is a device-only one (New task, New factory) that
 * still holds exactly what `moved` held: its text and its marker.
 */
function stillHoldsMovedDeviceOnlyDraft(
  draftId: string,
  moved: LandingDraftTab | undefined,
): boolean {
  const draft = useLandingDraftStore
    .getState()
    .drafts.find((candidate) => candidate.id === draftId);
  if (draft?.intro === undefined || moved?.intro === undefined) return false;
  return (
    sameJsonContent(draft.content, moved.content) &&
    sameLandingDraftIntro(draft.intro, moved.intro)
  );
}

type RequestMove = NonNullable<
  DesktopWindowsBridge["requestOpenDraftInNewWindow"]
>;
type FinishMove = NonNullable<DesktopWindowsBridge["finishMarkedDraftMove"]>;

/** What one draft move has committed to; its cleanup reads this after any exit. */
interface DraftMoveState {
  /**
   * Set the instant the move is confirmed, so the failure handler can tell
   * "the bytes are still ours to clean up" from "the destination owns them
   * now" - a throw AFTER the move (the local close, a navigation) must not
   * delete a handoff the new window has not adopted yet.
   */
  confirmed: boolean;
  /** A lost reply can follow an accepted transfer; only main's answer settles it. */
  uncertain: boolean;
  sandbox: LandingDraftSandboxMove | null;
}

/** One requested move of one draft, as the steps below need it. */
interface DraftMove {
  readonly draftId: string;
  readonly accountCurrent: () => boolean;
  readonly sourceCurrent: () => boolean;
  readonly state: DraftMoveState;
  /** The draft's own route is the one showing. */
  readonly showing: () => boolean;
  readonly leave: () => void;
}

/** A marked draft's move scope and finish IPC; `null` for an unmarked draft. */
function beginMarkedMoveFor(
  bridge: DesktopWindowsBridge,
  draftId: string,
  scoped: boolean,
):
  | { readonly scope: MarkedDraftMoveScope; readonly finish: FinishMove }
  | "refused"
  | null {
  const markedSource =
    scoped &&
    useLandingDraftStore
      .getState()
      .drafts.some(
        (draft) => draft.id === draftId && draft.intro !== undefined,
      );
  if (!markedSource) return null;
  const finish = bridge.finishMarkedDraftMove?.bind(bridge);
  const scope = beginMarkedDraftMove(draftId, bridge.windowId);
  if (scope === null || finish === undefined) {
    scope?.end();
    return "refused";
  }
  return { scope, finish };
}

/** Steps 1-5, everything before the move IPC. `null` once the move is abandoned. */
async function prepareDraftMove(
  windowId: string,
  move: DraftMove,
): Promise<{ readonly moved: LandingDraftTab | undefined } | null> {
  const { draftId, sourceCurrent, state } = move;
  const ref: TabRef = { kind: "draft", id: draftId };
  // Step 1: drain the live editor's debounced writer so the content the
  // projection carries includes the last keystrokes.
  draftRuntimeRegistry.flush(draftId);
  // Step 2: wait out any attachment still ingesting. Before the tab is
  // separated, so a barrier that times out leaves the strip untouched.
  if (!(await whenDraftImagesSettled(draftId)) || !sourceCurrent()) return null;
  // Step 3: a grouped draft cannot be handed over still paired -
  // separate first, and let step 5's revalidation catch a refused
  // separation, exactly as the epic move does.
  tabCommandCoordinator.separateBeforeMove(ref);
  // Step 4: the durability barriers. Tab-strip separation first, then
  // the per-window projection (which carries the draft's content) so the
  // main process's source snapshot is current when the IPC reads it.
  if (hasPendingDesktopTabsWrite()) {
    const flushed = await flushDesktopTabsPersistence().then(
      () => true,
      () => false,
    );
    if (!flushed) return null;
  }
  if (!sourceCurrent()) return null;
  const draft = useLandingDraftStore
    .getState()
    .drafts.find((candidate) => candidate.id === draftId);
  if (draft === undefined) return null;
  // Stage bytes BEFORE the IPC: the destination adopts on its first
  // projection, which can run the moment the window exists.
  const preparation = prepareLandingDraftSandboxMove(
    windowId,
    draftId,
    sourceCurrent,
  );
  if (preparation === "already-moving") return null;
  state.sandbox = preparation;
  await stageDraftImageHandoff(draftId, draftImageHashes(draft.content));
  if (!sourceCurrent()) return null;
  // What the new window gets: the row as the flush below projects it,
  // which the main process hands over when the move IPC arrives.
  const moved = useLandingDraftStore
    .getState()
    .drafts.find((candidate) => candidate.id === draftId);
  const projected = await flushActiveDesktopPerWindowProjection().then(
    () => true,
    () => false,
  );
  // Step 5: revalidate after the awaits - still open, unlocked,
  // ungrouped.
  if (!projected || !stillMovable(move, ref)) {
    if (sourceCurrent()) await discardDraftImageHandoff(draftId);
    return null;
  }
  return { moved };
}

function stillMovable(move: DraftMove, ref: TabRef): boolean {
  const live = useLandingDraftStore
    .getState()
    .drafts.some((candidate) => candidate.id === move.draftId);
  const sandbox = move.state.sandbox;
  return (
    move.sourceCurrent() &&
    live &&
    (sandbox === null || sandbox.current()) &&
    !isTabStructurallyLocked(ref) &&
    !isRefGroupedInLayout(ref)
  );
}

/** Step 6 for a marked draft: only main's answer releases what the move holds. */
async function moveMarkedDraft(
  move: DraftMove,
  marked: { readonly scope: MarkedDraftMoveScope; readonly finish: FinishMove },
  requestMove: RequestMove,
): Promise<void> {
  const { draftId, state } = move;
  state.uncertain = true;
  // The restored source is a new incarnation. It keeps its stage and
  // restored choice; only the old move hold is released.
  const outcome = await requestMarkedDraftMove(
    marked.scope,
    requestMove,
    marked.finish,
    (ownershipEpoch) => {
      state.sandbox?.releaseReturned(ownershipEpoch);
    },
  );
  switch (outcome) {
    case "refused":
      if (!move.sourceCurrent()) return;
      state.uncertain = false;
      await discardDraftImageHandoff(draftId);
      return;
    case "returned":
      return;
    case "rolled-back":
      if (marked.scope.accountCurrent())
        toast.error("Couldn't open a new window. The draft was returned.");
      return;
    case "held":
      if (move.accountCurrent())
        toast.error("Couldn't verify the draft move or save all edits.");
      return;
    case "moved":
      state.confirmed = true;
      state.sandbox?.finish(true);
      // The source change already reconciled the tab strip. A rollback
      // can have placed a new draft under the original ID.
      if (
        move.accountCurrent() &&
        move.showing() &&
        !useLandingDraftStore
          .getState()
          .drafts.some((draft) => draft.id === draftId)
      )
        move.leave();
  }
}

/** Steps 6-7 for an unmarked draft: move it, then remove the local copy. */
async function moveUnmarkedDraft(
  move: DraftMove,
  requestMove: RequestMove,
  admissionId: number | undefined,
  moved: LandingDraftTab | undefined,
): Promise<void> {
  const { draftId, state } = move;
  // Main does not check structural lock or grouping, so the last check
  // runs with no await before the move IPC.
  if (!stillMovable(move, { kind: "draft", id: draftId })) {
    if (move.sourceCurrent()) await discardDraftImageHandoff(draftId);
    return;
  }
  const result = await requestMove(draftId, admissionId, undefined);
  if (result.result !== "moved") {
    if (move.sourceCurrent()) await discardDraftImageHandoff(draftId);
    return;
  }
  state.confirmed = true;
  state.sandbox?.finish(true);
  if (!move.accountCurrent()) return;
  // Step 7: remove the local copy. The coordinator routes the removal
  // through the same source mutation an ordinary close uses (layout
  // entry + draft record + runtime teardown + image GC), with its echo
  // suppression around it. Active-ness is read NOW, not captured before
  // the awaits: the user may have navigated elsewhere mid-flow, and
  // yanking them back to the landing page over a stale capture is worse
  // than leaving them where they are.
  const wasActive = move.showing();
  // A device-only draft (New task, New factory) has no mirror row
  // tying the two windows' copies together: the destination's is the
  // draft now. A close keeps typed text as a closed draft, which here
  // would be a second, sendable copy, so it goes, but only while it
  // holds exactly what was moved. Typed into since (the window can be
  // slow to open), it is kept closed, as a close keeps it, and nothing
  // typed is lost, though that leaves two drafts. What the editor still
  // holds is written to the row first, so it is counted.
  draftRuntimeRegistry.flush(draftId);
  const onlyWhatMoved = stillHoldsMovedDeviceOnlyDraft(draftId, moved);
  withoutTabRecovery(() =>
    tabCommandCoordinator.removeMovedDraftAfterConfirmed(draftId),
  );
  if (onlyWhatMoved) {
    useLandingDraftStore.getState().deleteDraft(draftId);
  }
  if (wasActive) {
    move.leave();
  }
}

/**
 * Move a landing DRAFT into its own window - the epic move flow minus what a
 * draft does not have (no ownership registry, no cloud sync, so no
 * unsynced-edits dialog). A draft's substance is per-window local state, so
 * the move is: flush that state so the main process's snapshot is current,
 * wait out any attachment mid-ingest, stage the image bytes for
 * cross-partition handoff, relocate the per-window record via the move IPC,
 * then remove the local copy.
 *
 * `requestOpenDraftInNewWindow` is capability-probed: an older desktop shell
 * without the IPC silently no-ops, the same degradation contract as
 * `perWindowState.clear`.
 */
export function useDraftOpenInNewWindowFlow(
  bridge: DesktopWindowsBridge | null,
): DraftNewWindowFlow {
  const navigate = useNavigate();
  const router = useRouter();

  const requestOpenInNewWindow = useCallback(
    (request: DraftNewWindowRequest) => {
      // Bound at the probe: the capability check and the eventual call must
      // name the same function, and binding keeps the bridge's `this`.
      const requestMove = bridge?.requestOpenDraftInNewWindow?.bind(bridge);
      if (bridge === null || requestMove === undefined) return;
      const draftId = request.draftId;
      const lifetime = captureAccountWriteLifetime();
      const owner = useAuthStore.getState().contextMetadata?.userId ?? null;
      const admission = desktopWriteAdmission();
      const admissionId = admission?.writeAdmissionId ?? admission?.admissionId;
      const scoped = accountPreferencesServedByMainProcess();
      const accountCurrent = (): boolean => {
        const auth = useAuthStore.getState();
        const currentAdmission = desktopWriteAdmission();
        return (
          accountWriteLifetimeCurrent(lifetime) &&
          (auth.contextMetadata?.userId ?? null) === owner &&
          (!scoped ||
            (owner !== null &&
              admitsLocalPlane(auth.status) &&
              admissionId !== undefined &&
              currentAdmission?.accountId === owner &&
              (currentAdmission.writeAdmissionId ??
                currentAdmission.admissionId) === admissionId &&
              boundAccountPreferences()?.accountId === owner &&
              installedAccountPreferences() === owner))
        );
      };
      if (!accountCurrent()) return;
      const marked = beginMarkedMoveFor(bridge, draftId, scoped);
      if (marked === "refused") {
        toast.error("Couldn't move this draft.");
        return;
      }
      const scope = marked?.scope ?? null;
      // Only now: a refused move leaves the start running.
      if (!endStartPageOpeningBeforeCopy(draftId)) {
        scope?.end();
        return;
      }
      const state: DraftMoveState = {
        confirmed: false,
        uncertain: false,
        sandbox: null,
      };
      const move: DraftMove = {
        draftId,
        accountCurrent,
        sourceCurrent: () =>
          accountCurrent() && (scope === null || scope.sourceCurrent()),
        state,
        showing: () =>
          router.state.location.pathname === draftPathname(draftId),
        leave: () => {
          void navigate(LANDING_ROUTE);
        },
      };
      void (async () => {
        const prepared = await prepareDraftMove(bridge.windowId, move);
        if (prepared === null) return;
        // Step 6: the move IPC.
        if (marked !== null) await moveMarkedDraft(move, marked, requestMove);
        else
          await moveUnmarkedDraft(
            move,
            requestMove,
            admissionId,
            prepared.moved,
          );
      })()
        .finally(() => {
          try {
            if (
              !state.confirmed &&
              !state.uncertain &&
              (scope === null || scope.sourceCurrent())
            )
              state.sandbox?.finish(false);
          } finally {
            scope?.end();
          }
        })
        .catch((error: unknown) => {
          appLogger.warn("[windows] open draft in new window failed", {
            draftId,
            error: loggableDesktopStateIpcError(error),
          });
          // The refusal returns above each clean up their own staging; a THROW
          // is the one path that would otherwise strand the staged bytes in a
          // handoff DB no window will ever adopt or delete.
          if (state.confirmed || !accountCurrent()) return;
          if (state.uncertain || scope !== null) {
            toast.error("Couldn't verify the draft move or save all edits.");
            return;
          }
          void discardDraftImageHandoff(draftId).catch(
            (cleanupError: unknown) => {
              appLogger.warn("[windows] draft-move handoff cleanup failed", {
                draftId,
                error: loggableDesktopStateIpcError(cleanupError),
              });
            },
          );
        });
    },
    [bridge, navigate, router],
  );

  return useMemo(() => ({ requestOpenInNewWindow }), [requestOpenInNewWindow]);
}
