import type { JsonContent } from "@traycer/protocol/common/registry";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import { pendingSandboxRecoveryDraftId } from "@traycer-clients/shared/sandboxes/pending-sandbox-recovery-id";
import { appendBlocks } from "@/components/chat/quote/append-quote-to-draft";
import type { ExplicitTilePlacement } from "@/lib/canvas/tile-open/intent";
import { contentHasInput } from "@/lib/composer/composer-content";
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
import {
  useLandingDraftStore,
  type LandingDraftTab,
} from "@/stores/home/landing-draft-store";
import { moveReturnedSendToTask } from "@/stores/sandboxes/stopped-sandbox-send-receipt-store";

/** What became of a message that desktop returned to a Start-page draft. */
type ReturnedDraftMove =
  /** The task's New bot draft holds it, on disk. */
  | "moved"
  /** Still in the Start-page draft: the New bot draft holds another message. */
  | "occupied"
  /** Still in the Start-page draft: it could not be saved in the New bot draft. */
  | "failed"
  /** No Start-page draft came in time. One that comes later stays there until the next call. */
  | "absent";

const RETURNED_DRAFT_WAIT_MS = 10_000;
const DELETE_RETRY_MS = 500;
const DELETE_ATTEMPTS = 3;

/**
 * Takes a returned message out of its Start-page draft into its task's New bot
 * draft, with `typed` below it. The Start-page draft goes only once the New bot
 * draft is on disk, so a quit at any point leaves the message in one of them or
 * in both. Unless it answers "moved", `typed` is still the caller's to keep.
 *
 * Call it once the pending send is gone: main ends that record only while the
 * Start-page draft is still there.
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
  const saved = source !== undefined && (await saveRestoredDraft(source));
  if (!draftOwnerLifetimeCurrent(lifetime)) return "failed";
  if (!saved) {
    // Two copies could both be sent.
    if (newChatDraft(epicId)?.draftEditId === placed?.draftEditId)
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
  await deleteReturnedDraft(draft.id);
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
function returnedDraft(draftId: string): Promise<LandingDraftTab | null> {
  const here = startPageDraft(draftId);
  if (here !== null) return Promise.resolve(here);
  return new Promise((resolve) => {
    const settle = (draft: LandingDraftTab | null): void => {
      stop();
      clearTimeout(timer);
      resolve(draft);
    };
    const stop = useLandingDraftStore.subscribe(() => {
      const draft = startPageDraft(draftId);
      if (draft !== null) settle(draft);
    });
    const timer = setTimeout(() => settle(null), RETURNED_DRAFT_WAIT_MS);
  });
}

/** A deletion that main could not save leaves the row and says nothing. */
async function deleteReturnedDraft(draftId: string): Promise<void> {
  for (let attempt = 1; startPageDraft(draftId) !== null; attempt += 1) {
    if (attempt > 1)
      await new Promise((next) => setTimeout(next, DELETE_RETRY_MS));
    useLandingDraftStore.getState().deleteDraft(draftId);
    if (attempt === DELETE_ATTEMPTS) return;
  }
}
