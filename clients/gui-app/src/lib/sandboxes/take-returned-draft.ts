import type { JsonContent } from "@traycer/protocol/common/registry";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import { pendingSandboxRecoveryDraftId } from "@traycer-clients/shared/sandboxes/pending-sandbox-recovery-id";
import { appendBlocks } from "@/components/chat/quote/append-quote-to-draft";
import type { ExplicitTilePlacement } from "@/lib/canvas/tile-open/intent";
import { contentHasInput } from "@/lib/composer/composer-content";
import { jsonValuesEqual } from "@/lib/json-values-equal";
import {
  captureDraftOwnerLifetime,
  draftOwnerLifetimeCurrent,
} from "@/lib/persist/draft-owner";
import { saveRestoredDraft } from "@/lib/persist/restored-draft-save";
import {
  giveBackToNewChat,
  isNewConversationDraftOccupied,
  newChatDraftTakeSource,
  recordNewChatAuthoredEdit,
  useNewConversationModalStore,
  type NewConversationModalDraftPatch,
} from "@/stores/epics/new-conversation-modal-store";
import { draftRuntimeRegistry } from "@/stores/home/draft-runtime-registry";
import {
  draftHasWorkInFlight,
  useLandingDraftStore,
  type LandingDraftTab,
} from "@/stores/home/landing-draft-store";
import { moveReturnedSendToTask } from "@/stores/sandboxes/stopped-sandbox-send-receipt-store";

/** What became of a message that desktop returned to a Start-page draft. */
type ReturnedDraftMove =
  /** The task's New bot draft holds it, on disk. */
  | "moved"
  /** Still in the Start-page draft alone: the New bot draft holds another message. */
  | "occupied"
  /**
   * Still in the Start-page draft alone: it could not be saved in the New bot
   * draft, or it carries a setup log, which has no place there.
   */
  | "failed"
  /**
   * In the Start-page draft, and in the New bot draft with `typed`: that draft
   * was edited, or the account changed, before the save was on disk.
   */
  | "both"
  /** No Start-page draft came in time. One that comes later stays there until the next call. */
  | "absent";

const RETURNED_DRAFT_WAIT_MS = 10_000;
const DELETE_RETRY_MS = 500;
const DELETE_ATTEMPTS = 3;

/**
 * Takes a returned message out of its Start-page draft into its task's New bot
 * draft, with `typed` below it. The Start-page draft goes only once the New bot
 * draft is on disk, so a quit at any point leaves the message in one of them or
 * in both. On "moved" and "both" the New bot draft has `typed`; otherwise it is
 * still the caller's to keep.
 *
 * Call it once the pending send is gone: main ends that record only while the
 * Start-page draft is still there. It waits for the disk as long as main takes,
 * with no limit of its own.
 */
export async function takeReturnedDraft(message: {
  readonly sendId: string;
  readonly userId: string;
  readonly epicId: string;
  readonly parentId: string | null;
  readonly placement: ExplicitTilePlacement | null;
  readonly settings: ChatRunSettings;
  readonly typed: JsonContent;
}): Promise<ReturnedDraftMove> {
  const { sendId, epicId, parentId, placement } = message;
  const lifetime = captureDraftOwnerLifetime();
  if (lifetime?.owner !== message.userId) return "absent";
  const draft = await returnedDraft(pendingSandboxRecoveryDraftId(sendId));
  if (draft === null || !draftOwnerLifetimeCurrent(lifetime)) return "absent";
  if (draft.sandboxSetupFixFile !== undefined) return "failed";
  // `giveBackToNewChat` refuses only text of another window.
  if (
    isNewConversationDraftOccupied(newChatDraft(epicId), message.userId) ||
    !giveBackToNewChat(epicId, withTyped(draft, message.typed), undefined)
  )
    return "occupied";
  const modal = useNewConversationModalStore.getState();
  modal.setSettings(epicId, message.settings);
  modal.clearSelection(epicId);
  modal.setReturnedSandbox(epicId, draft.returnedSandbox);
  recordNewChatAuthoredEdit(epicId);
  const placed = newChatDraft(epicId);
  const source =
    placed === undefined ? undefined : newChatDraftTakeSource(epicId, placed);
  // Main rejects an edit of a record it cannot write this launch.
  const saved =
    source !== undefined &&
    (await saveRestoredDraft(source).catch(() => false));
  if (!draftOwnerLifetimeCurrent(lifetime)) return "both";
  if (!saved) {
    // Main deletes the draft whatever its latest edit is, so newer text stays.
    if (newChatDraft(epicId)?.draftEditId !== placed?.draftEditId)
      return "both";
    // Two copies could both be sent.
    modal.clearDraft(epicId, null);
    return "failed";
  }
  moveReturnedSendToTask(sendId, {
    kind: "task",
    draftId: source.draftId,
    epicId,
    parentId,
    placement,
  });
  await deleteReturnedDraft(draft);
  return "moved";
}

function newChatDraft(
  epicId: string,
): NewConversationModalDraftPatch | undefined {
  return useNewConversationModalStore.getState().draftPatchesByEpicId[epicId];
}

function withTyped(draft: LandingDraftTab, typed: JsonContent): JsonContent {
  return contentHasInput(typed)
    ? appendBlocks(draft.content, typed.content ?? [])
    : draft.content;
}

function startPageDraft(draftId: string): LandingDraftTab | null {
  return (
    useLandingDraftStore
      .getState()
      .drafts.find((draft) => draft.id === draftId) ?? null
  );
}

/** The returned draft once main has shown it to this window, or `null` in time. */
async function returnedDraft(draftId: string): Promise<LandingDraftTab | null> {
  if (startPageDraft(draftId) === null) await draftShown(draftId);
  // An edit its open editor has not written yet is part of it.
  draftRuntimeRegistry.flush(draftId);
  return startPageDraft(draftId);
}

/** Resolves once `draftId` is in this window's Start page, or in time. */
function draftShown(draftId: string): Promise<void> {
  return new Promise((resolve) => {
    const settle = (): void => {
      stop();
      clearTimeout(timer);
      resolve();
    };
    const stop = useLandingDraftStore.subscribe(() => {
      if (startPageDraft(draftId) !== null) settle();
    });
    const timer = setTimeout(settle, RETURNED_DRAFT_WAIT_MS);
  });
}

/**
 * Deletes the Start-page draft while it is still what was moved: text changed
 * there since, or work on its way into it, is in no other draft. A deletion
 * that main could not save leaves the row and says nothing.
 */
async function deleteReturnedDraft(moved: LandingDraftTab): Promise<void> {
  for (let attempt = 1; stillAsMoved(moved); attempt += 1) {
    useLandingDraftStore.getState().deleteDraft(moved.id);
    if (attempt === DELETE_ATTEMPTS || startPageDraft(moved.id) === null)
      return;
    await new Promise((next) => setTimeout(next, DELETE_RETRY_MS));
  }
}

function stillAsMoved(moved: LandingDraftTab): boolean {
  draftRuntimeRegistry.flush(moved.id);
  const draft = startPageDraft(moved.id);
  return (
    draft !== null &&
    !draftHasWorkInFlight(draft) &&
    jsonValuesEqual(draft.content, moved.content)
  );
}
