import {
  holdStagedSandboxMove,
  readStagedSandbox,
  useStagedSandboxStore,
} from "@/stores/composer/staged-sandbox-store";
import { useNewConversationModalStore } from "@/stores/epics/new-conversation-modal-store";
import {
  composerSurfaceKey,
  landingDraftOwnSurfaceKey,
  landingDraftSurfaceKey,
  newConversationSurfaceKey,
} from "@/stores/host/surface-host-selection-store";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
import {
  sameStoredReturnedSandbox,
  storeReturnedSandbox,
} from "@/lib/sandboxes/returned-sandbox";
import { stagedCreateOrigin } from "@/lib/sandboxes/returned-sandbox-target";

/** A dismissed dialog keeps its draft and shape, so its next send starts fresh. */
export function closeNewConversationSandboxStage(
  epicId: string,
  tabId: string,
): void {
  const shape = useStagedSandboxStore
    .getState()
    .close(newConversationSurfaceKey(epicId), tabId);
  if (shape !== null) {
    useNewConversationModalStore.getState().setReturnedSandbox(epicId, {
      target: shape,
      clientRequestId: null,
    });
  }
}

/** A dismissed terminal picker withdraws its launch request, even after pinning. */
export function dismissNewTerminalSandboxStage(surfaceKey: string): void {
  const store = useStagedSandboxStore.getState();
  if (readStagedSandbox(surfaceKey)?.phase === "handoff") {
    store.clear(surfaceKey);
    return;
  }
  store.close(surfaceKey, null);
}

export interface LandingDraftSandboxMove {
  readonly releaseReturned: (ownershipEpoch: string) => void;
  readonly current: () => boolean;
  readonly finish: (moved: boolean) => void;
}

/** Carries the sandbox choice in the same snapshot as the draft's text. */
export function prepareLandingDraftSandboxMove(
  windowId: string,
  draftId: string,
  accountCurrent: () => boolean,
): LandingDraftSandboxMove | "already-moving" | null {
  const drafts = useLandingDraftStore.getState();
  const draft = drafts.drafts.find((entry) => entry.id === draftId);
  if (draft === undefined) return null;
  const ownKey = landingDraftOwnSurfaceKey(draftId);
  const ownStage = readStagedSandbox(ownKey);
  const surfaceKey =
    ownStage === null
      ? landingDraftSurfaceKey(
          composerSurfaceKey(windowId),
          draftId,
          draft.namedHostId,
        )
      : ownKey;
  const stage = ownStage ?? readStagedSandbox(surfaceKey);
  if (
    stage === null ||
    stage.phase === "handoff" ||
    (ownStage === null && (stage.ownerId ?? drafts.activeDraftId) !== draftId)
  )
    return null;
  const hold = holdStagedSandboxMove(surfaceKey, stage);
  if (hold === null) return "already-moving";
  const destination = storeReturnedSandbox({
    target: stage.target,
    clientRequestId: stage.clientRequestId,
    ...stagedCreateOrigin(stage),
  });
  const destinationStillCurrent = (): boolean =>
    sameStoredReturnedSandbox(
      useLandingDraftStore
        .getState()
        .drafts.find((entry) => entry.id === draftId)?.returnedSandbox ?? null,
      destination,
    );
  const finish = (moved: boolean): void => {
    hold.finish(moved);
    if (!moved && accountCurrent() && destinationStillCurrent()) {
      useLandingDraftStore
        .getState()
        .setDraftReturnedSandbox(draftId, draft.returnedSandbox);
    }
  };
  try {
    drafts.setDraftReturnedSandbox(draftId, destination);
  } catch (error: unknown) {
    finish(false);
    throw error;
  }
  return {
    current: () => hold.current() && destinationStillCurrent(),
    // Main restored the draft under `ownershipEpoch`; its notice may still be
    // on the way. Any other local incarnation keeps the hold.
    releaseReturned: (ownershipEpoch) => {
      const rows = useLandingDraftStore
        .getState()
        .drafts.filter((entry) => entry.id === draftId);
      if (
        rows.length === 0 ||
        (rows.length === 1 && rows[0].ownershipEpoch === ownershipEpoch)
      )
        hold.releaseReturned();
    },
    finish,
  };
}
