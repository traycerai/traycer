import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import { pendingSandboxRecoveryDraftId } from "@traycer-clients/shared/sandboxes/pending-sandbox-recovery-id";
import type { ExplicitTilePlacement } from "@/lib/canvas/tile-open/intent";
import { jsonValuesEqual } from "@/lib/json-values-equal";
import {
  captureDraftOwnerLifetime,
  draftOwnerLifetimeCurrent,
} from "@/lib/persist/draft-owner";
import { saveRestoredDraft } from "@/lib/persist/restored-draft-save";
import { addMessageChoices } from "@/lib/sandboxes/pending-sandbox-send";
import { closeEmptyNewBotBox } from "@/stores/epics/new-conversation-modal-open-store";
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
  /**
   * The task's New bot draft holds it, on disk. A Start-page draft that was
   * edited during the move may remain.
   */
  | "moved"
  /**
   * In the Start-page draft: the New bot draft holds another message, or this
   * one with a part of it edited or gone, or the account changed.
   */
  | "occupied"
  /**
   * Still in the Start-page draft alone: it could not be saved in the New bot
   * draft, or it carries a setup log, which has no place there.
   */
  | "failed"
  /**
   * In both drafts, whole: the New bot draft was edited while its save, which
   * failed, was out.
   */
  | "both"
  /**
   * No Start-page draft came in time, or the one here is being sent. One that
   * is there later stays until the next call.
   */
  | "absent";

/** How long a window waits to hear of a draft main put a message back in. */
export const RETURNED_DRAFT_WAIT_MS = 10_000;
const DELETE_RETRY_MS = 500;
const DELETE_ATTEMPTS = 3;

/**
 * Takes a returned message out of its Start-page draft into its task's New bot
 * draft. The Start-page draft goes only once the New bot draft is on disk, so a
 * quit at any point leaves the message in one of them or in both.
 *
 * Call it once for each send. It closes an empty New bot dialog of the task,
 * which would not show the message; one opened later has to be mounted again
 * for what its caller adds. Call it once the pending send is gone: main ends
 * that record only while the Start-page draft is still there. It waits for the
 * disk as long as main takes, with no limit of its own.
 */
export async function takeReturnedDraft(message: {
  readonly sendId: string;
  readonly userId: string;
  readonly epicId: string;
  readonly parentId: string | null;
  readonly placement: ExplicitTilePlacement | null;
  readonly settings: ChatRunSettings;
  /** As `PendingSandboxSend.accountFollowsDefault`. */
  readonly accountFollowsDefault?: true;
  /** When it was sent: a sandbox picked in the box since then stays. */
  readonly createdAt: number;
}): Promise<ReturnedDraftMove> {
  const { sendId, epicId, parentId, placement } = message;
  const lifetime = captureDraftOwnerLifetime();
  if (lifetime?.owner !== message.userId) return "absent";
  const draft = await returnedStartPageDraft(sendId);
  if (draft === null || !draftOwnerLifetimeCurrent(lifetime)) return "absent";
  if (draft.sandboxSetupFixFile !== undefined) return "failed";
  // `giveBackToNewChat` refuses only text of another window.
  if (isNewConversationDraftOccupied(newChatDraft(epicId), message.userId))
    return "occupied";
  // It can have been opened during the wait for the Start-page draft.
  closeEmptyNewBotBox(epicId, message.userId);
  const own = newChatDraft(epicId);
  if (!giveBackToNewChat(epicId, draft.content, undefined)) return "occupied";
  const modal = useNewConversationModalStore.getState();
  addMessageChoices(message, draft.returnedSandbox, own);
  recordNewChatAuthoredEdit(epicId);
  const placed = newChatDraft(epicId);
  const source =
    placed === undefined ? undefined : newChatDraftTakeSource(epicId, placed);
  // Main rejects an edit of a record it cannot write this launch.
  const saved =
    source !== undefined &&
    (await saveRestoredDraft(source).catch(() => false));
  const now = placedMessageNow(newChatDraft(epicId), placed);
  // Also after a save that reached the disk: it may be replaced there by now.
  // An account change empties the drafts, which reads the same.
  if (now === "replaced") return "occupied";
  if (!saved) {
    if (now === "added-to") return "both";
    // Two copies could both be sent.
    modal.clearDraft(epicId, null);
    const after = newChatDraft(epicId);
    if (after !== undefined)
      return placedMessageNow(after, placed) === "added-to"
        ? "both"
        : "occupied";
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

/**
 * What became of the message since it was `placed` in the New bot draft, now
 * `draft`. "added-to" only while the draft has every placed block, side by
 * side. Another window's first key replaces the whole draft when it had not
 * heard of the message yet. One edited block is enough for "replaced": text
 * kept twice can be deleted.
 */
function placedMessageNow(
  draft: NewConversationModalDraftPatch | undefined,
  placed: NewConversationModalDraftPatch | undefined,
): "unchanged" | "added-to" | "replaced" {
  if (draft?.draftEditId === placed?.draftEditId) return "unchanged";
  const blocks = draft?.content?.content ?? [];
  const before = placed?.content?.content ?? [];
  const whole = blocks.some((_, at) =>
    jsonValuesEqual(blocks.slice(at, at + before.length), before),
  );
  return whole && before.length > 0 ? "added-to" : "replaced";
}

/** The Start-page draft of a returned message, if this window has it. */
export function readReturnedStartPageDraft(
  sendId: string,
): LandingDraftTab | null {
  return startPageDraft(pendingSandboxRecoveryDraftId(sendId));
}

function startPageDraft(draftId: string): LandingDraftTab | null {
  return (
    useLandingDraftStore
      .getState()
      .drafts.find((draft) => draft.id === draftId) ?? null
  );
}

/**
 * The Start-page draft of a returned message, once this window has it and
 * nothing is under way in it. `null` after 10 s, or as soon as a draft that
 * was there has changed or gone: look again then.
 */
export async function returnedStartPageDraft(
  sendId: string,
): Promise<LandingDraftTab | null> {
  const draftId = pendingSandboxRecoveryDraftId(sendId);
  const draft = settledStartPageDraft(draftId);
  if (draft !== null) return draft;
  await draftMoves(draftId);
  return settledStartPageDraft(draftId);
}

/** Not a draft that is being sent: its text would then be in two places. */
function settledStartPageDraft(draftId: string): LandingDraftTab | null {
  // An edit its open editor has not written yet is part of it.
  draftRuntimeRegistry.flush(draftId);
  const draft = startPageDraft(draftId);
  return draft === null || draftHasWorkInFlight(draft) ? null : draft;
}

/** Resolves once `draftId` comes to, changes in or leaves this window's Start page, or in time. */
function draftMoves(draftId: string): Promise<void> {
  const before = startPageDraft(draftId);
  return new Promise((resolve) => {
    const settle = (): void => {
      stop();
      clearTimeout(timer);
      resolve();
    };
    const stop = useLandingDraftStore.subscribe(() => {
      if (startPageDraft(draftId) !== before) settle();
    });
    const timer = setTimeout(settle, RETURNED_DRAFT_WAIT_MS);
  });
}

/**
 * Deletes the Start-page draft while it is still what was moved: text changed
 * there since, or work on its way into it, is in no other draft. A deletion
 * that main could not save leaves the row and says nothing. Main may finish
 * such a deletion later by itself, whatever the draft holds by then.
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
