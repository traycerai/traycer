import { loggableDesktopStateIpcError } from "@traycer-clients/shared/platform/desktop-state-fault";
import {
  prepareLandingDraftSandboxMove,
  type LandingDraftSandboxMove,
} from "@/lib/sandboxes/staged-sandbox-close";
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
import { beginMarkedDraftMove, requestMarkedDraftMove } from "@/lib/windows/marked-draft-move";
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
      const ref: TabRef = { kind: "draft", id: draftId };
      // Set the instant the move is confirmed, so the failure handler can tell
      // "the bytes are still ours to clean up" from "the destination owns them
      // now" - a throw AFTER the move (the local close, a navigation) must not
      // delete a handoff the new window has not adopted yet.
      const markedSource = scoped && useLandingDraftStore.getState().drafts.some(
        (draft) => draft.id === draftId && draft.intro !== undefined,
      );
      const finishMove = bridge.finishMarkedDraftMove?.bind(bridge);
      const marked = markedSource ? beginMarkedDraftMove(draftId, bridge.windowId) : null;
      if (markedSource && (marked === null || finishMove === undefined)) {
        marked?.end();
        toast.error("Couldn't move this draft.");
        return;
      }
      const sourceCurrent = (): boolean => accountCurrent() && (marked === null || marked.sourceCurrent());
      let moveConfirmed = false;
      let uncertain = false;
      let sandboxMove: LandingDraftSandboxMove | null = null;
      // An unmarked move releases its stage on every exit. A marked one does
      // so only on a normal exit before the transfer, never from a throw.
      const settle = (threw: boolean): void => {
        try {
          if (!moveConfirmed && !uncertain &&
              (marked === null || (!threw && marked.sourceCurrent())))
            sandboxMove?.finish(false);
        } finally {
          marked?.end();
        }
      };
      void (async () => {
        // Step 1: drain the live editor's debounced writer so the content the
        // projection carries includes the last keystrokes.
        draftRuntimeRegistry.flush(draftId);
        // Step 2: wait out any attachment still ingesting. Before the tab is
        // separated, so a barrier that times out leaves the strip untouched.
        if (!(await whenDraftImagesSettled(draftId)) || !sourceCurrent())
          return;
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
          if (!flushed) return;
        }
        if (!sourceCurrent()) return;
        const draft = useLandingDraftStore
          .getState()
          .drafts.find((candidate) => candidate.id === draftId);
        if (draft === undefined) return;
        // Stage bytes BEFORE the IPC: the destination adopts on its first
        // projection, which can run the moment the window exists.
        const preparation = prepareLandingDraftSandboxMove(
          bridge.windowId,
          draftId,
          sourceCurrent,
        );
        if (preparation === "already-moving") return;
        sandboxMove = preparation;
        const hashes = draftImageHashes(draft.content);
        await stageDraftImageHandoff(draftId, hashes);
        if (!sourceCurrent()) return;
        // What the new window gets: the row as the flush below projects it,
        // which the main process hands over when the move IPC arrives.
        const moved = useLandingDraftStore
          .getState()
          .drafts.find((candidate) => candidate.id === draftId);
        const projected = await flushActiveDesktopPerWindowProjection().then(
          () => true,
          () => false,
        );
        if (!projected) {
          if (sourceCurrent()) await discardDraftImageHandoff(draftId);
          return;
        }
        // Step 5: revalidate after the awaits - still open, unlocked,
        // ungrouped.
        const live = useLandingDraftStore
          .getState()
          .drafts.some((candidate) => candidate.id === draftId);
        if (
          !sourceCurrent() ||
          !live ||
          (sandboxMove !== null && !sandboxMove.current()) ||
          isTabStructurallyLocked(ref) ||
          isRefGroupedInLayout(ref)
        ) {
          if (sourceCurrent()) await discardDraftImageHandoff(draftId);
          return;
        }
        // Step 6: the move IPC.
        if (marked !== null && finishMove !== undefined) {
          // A lost reply can follow an accepted transfer. Only an explicit
          // pre-transfer refusal makes these resources ours to discard.
          uncertain = true;
          // The restored source is a new incarnation. It keeps its stage and
          // restored choice; only the old move hold is released.
          const outcome = await requestMarkedDraftMove(
            marked, requestMove, finishMove,
            (ownershipEpoch) => { sandboxMove?.releaseRollback(ownershipEpoch); },
          );
          if (outcome === "refused") {
            if (!sourceCurrent()) return;
            uncertain = false;
            await discardDraftImageHandoff(draftId);
            return;
          }
          if (outcome === "rolled-back") {
            if (marked.accountCurrent())
              toast.error("Couldn't open a new window. The draft was returned.");
            return;
          }
          if (outcome === "held") {
            if (accountCurrent()) toast.error("Couldn't verify the draft move or save all edits.");
            return;
          }
          moveConfirmed = true;
          sandboxMove?.finish(true);
          // The source change already reconciled the tab strip. A rollback
          // can have placed a new draft under the original ID.
          if (accountCurrent() && router.state.location.pathname === draftPathname(draftId) &&
              !useLandingDraftStore.getState().drafts.some((draft) => draft.id === draftId))
            void navigate(LANDING_ROUTE);
          return;
        }
        const result = await requestMove(draftId, admissionId, undefined);
        if (result.result !== "moved") {
          if (sourceCurrent()) await discardDraftImageHandoff(draftId);
          return;
        }
        moveConfirmed = true;
        sandboxMove?.finish(true);
        if (!accountCurrent()) return;
        // Step 7: remove the local copy. The coordinator routes the removal
        // through the same source mutation an ordinary close uses (layout
        // entry + draft record + runtime teardown + image GC), with its echo
        // suppression around it. Active-ness is read NOW, not captured before
        // the awaits: the user may have navigated elsewhere mid-flow, and
        // yanking them back to the landing page over a stale capture is worse
        // than leaving them where they are.
        const wasActive =
          router.state.location.pathname === draftPathname(draftId);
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
          void navigate(LANDING_ROUTE);
        }
      })()
        .then(
          () => settle(false),
          (error: unknown) => {
            settle(true);
            throw error;
          },
        )
        .catch((error: unknown) => {
          appLogger.warn("[windows] open draft in new window failed", {
            draftId,
            error: loggableDesktopStateIpcError(error),
          });
          // The refusal returns above each clean up their own staging; a THROW
          // is the one path that would otherwise strand the staged bytes in a
          // handoff DB no window will ever adopt or delete.
          if (moveConfirmed || !accountCurrent()) return;
          if (uncertain || marked !== null) {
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
