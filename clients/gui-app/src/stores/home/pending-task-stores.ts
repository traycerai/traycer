import type { ExternalToast } from "sonner";
import { afterPhoneDraftSave } from "@/lib/persist/phone-draft-commits";
import { withFollowUpNotice } from "@/lib/persist/phone-draft-journal";
import type { JsonContent } from "@traycer/protocol/common/registry";
import {
  openingStopFor,
  retireNewTaskOpening,
  selectInitialChatHandoff,
  taskFollowUpBlocks,
  useInitialChatHandoffStore,
  withdrawInitialChatHandoff,
} from "@/stores/epics/initial-chat-handoff-store";
import {
  composerDraftRowIsForeign,
  readComposerDraftSnapshot,
  replaceForeignComposerDraft,
  useComposerDraftStore,
  type DraftSelection,
} from "@/stores/composer/composer-draft-store";
import {
  prepareGuardedEpicTab,
  useEpicCanvasStore,
} from "@/stores/epics/canvas/store";
import { contentHasInput } from "@/lib/composer/composer-content";
import { draftWithBoxBelow } from "@/components/chat/composer/draft-with-box-below";
import { reportableErrorToast } from "@/lib/reportable-error-toast";
import type { ReservedTask, TaskReservationStores } from "./pending-task";

function scopeOf(task: ReservedTask) {
  return { hostId: task.hostId, userId: task.userId, epicId: task.ids.epicId };
}

/** The task's queued follow-ups, as its record holds them. */
function queuedFollowUps(task: ReservedTask) {
  const handoff = selectInitialChatHandoff(
    useInitialChatHandoffStore.getState(),
    scopeOf(task),
  );
  return handoff?.clientActionId === task.ids.clientActionId
    ? (handoff.followUps ?? [])
    : [];
}

/** What this window's box held, as blocks; a stored draft is never read. */
function heldBlocks(held: JsonContent | null): JsonContent[] {
  return held !== null && contentHasInput(held) ? (held.content ?? []) : [];
}

/** The task was created; what was typed in its box meanwhile was not stored. */
function reportFollowUpNotSaved(options: ExternalToast | undefined): void {
  reportableErrorToast(
    "Couldn't save your follow-up.",
    {
      ...options,
      description:
        "It is still in the message box. Send it before you close this window.",
    },
    {
      title: "Could not save follow-up",
      message:
        "A follow-up typed while the task was created could not be saved.",
      code: null,
      source: "Task creation",
    },
  );
}

/**
 * Adds `typed` below the chat's draft, on the computer the chat runs on.
 * `onSaved` runs once a reload would find it there: at once, after a Retry of
 * a refused write, or never.
 */
export function addTypedToChatDraft(
  chat: {
    readonly epicId: string;
    readonly chatId: string;
    readonly hostId: string;
    readonly userId: string | null;
  },
  typed: JsonContent,
  selection: DraftSelection | null,
  onSaved: () => void,
): void {
  if (!contentHasInput(typed)) {
    onSaved();
    return;
  }
  const address = { epicId: chat.epicId, chatId: chat.chatId };
  const prior = readComposerDraftSnapshot(address);
  const joined = draftWithBoxBelow(prior.content, typed, selection);
  try {
    const store = useComposerDraftStore.getState();
    const replace = () => {
      if (
        prior.draftId !== null &&
        composerDraftRowIsForeign(prior, chat.hostId)
      )
        replaceForeignComposerDraft(address, joined.content, joined.selection);
      else store.replaceDraft(address, joined.content, joined.selection);
    };
    if (chat.userId === null) replace();
    else
      withFollowUpNotice(chat.userId, address, reportFollowUpNotSaved, replace);
  } catch {
    // The task exists, so a storage error must not undo its placement. The
    // draft's row in memory is written before it is stored, so the box
    // still shows the text; only a reload would lose it.
    reportFollowUpNotSaved(undefined);
    return;
  }
  const { draftId } = readComposerDraftSnapshot(address);
  if (draftId !== null) afterPhoneDraftSave(draftId, onSaved);
}

/** Withdraws the record of a task that does not exist, and its names' marks. */
function forgetTask(task: ReservedTask): void {
  const { ids } = task;
  try {
    withdrawInitialChatHandoff(scopeOf(task), ids.chatId, ids.clientActionId);
  } finally {
    useEpicCanvasStore.getState().unmarkArtifactPendingCreate(ids.chatId);
    useEpicCanvasStore.getState().clearEpicTitlePending(ids.epicId);
    useEpicCanvasStore.getState().clearChatTitlePending(ids.chatId);
  }
}

/** The app's stores, as a Send's task reservation acts on them. */
export const pendingTaskStores: TaskReservationStores = {
  reserveTab: (ids) => {
    const claim = prepareGuardedEpicTab(ids.tabId, ids.epicId, undefined);
    const canvas = useEpicCanvasStore.getState();
    canvas.reserveEpicTab(claim);
    // The task's name is being made from the press, as it is once created.
    canvas.markEpicTitlePending(ids.epicId, "");
    canvas.markChatTitlePending(ids.chatId, "");
    return claim.tab;
  },
  takeBack: (task, taskMayExist, held) => {
    const stop = openingStopFor(useInitialChatHandoffStore.getState(), {
      ...scopeOf(task),
      chatId: task.ids.chatId,
    });
    if (
      !taskMayExist &&
      stop?.target.clientActionId === task.ids.clientActionId
    )
      stop.finish(false);
    if (taskMayExist) {
      const row = selectInitialChatHandoff(
        useInitialChatHandoffStore.getState(),
        scopeOf(task),
      );
      if (
        row?.opening !== undefined &&
        row.clientActionId === task.ids.clientActionId &&
        row.status !== "failed"
      ) {
        // A lost answer leaves the queue with this opening, including across restart.
        if (held !== null) pendingTaskStores.keepTyped(task, held, null);
        return [];
      }
    }
    const queued = queuedFollowUps(task);
    const paragraphs = taskFollowUpBlocks(queued);
    try {
      // A task that may exist keeps its record, minus the queue.
      if (taskMayExist && queued.length > 0)
        useInitialChatHandoffStore
          .getState()
          .attachFollowUps(
            scopeOf(task),
            task.ids.chatId,
            task.ids.messageId,
            [],
          );
      if (!taskMayExist) forgetTask(task);
    } finally {
      paragraphs.push(...heldBlocks(held));
    }
    return paragraphs;
  },
  retireIssuedStop: (clientActionId) => {
    const entry = useInitialChatHandoffStore
      .getState()
      .openingStops.find(
        ({ stop }) =>
          stop.target.clientActionId === clientActionId && !stop.reserved,
      );
    entry?.stop.finish(false);
  },
  moveTask: (task, ids) => {
    const queued = queuedFollowUps(task);
    if (queued.length > 0)
      useInitialChatHandoffStore
        .getState()
        .attachFollowUps(
          scopeOf({ ...task, ids }),
          ids.chatId,
          ids.messageId,
          queued,
        );
    forgetTask(task);
  },
  keepTyped: (task, typed, selection) => {
    addTypedToChatDraft(
      {
        epicId: task.ids.epicId,
        chatId: task.ids.chatId,
        hostId: task.hostId,
        userId: task.userId,
      },
      typed,
      selection,
      () => undefined,
    );
  },
  retireOpening: retireNewTaskOpening,
  isTabOpen: (tabId) =>
    useEpicCanvasStore.getState().openTabOrder.includes(tabId),
  releaseTab: (tab) => {
    useEpicCanvasStore.getState().releaseReservedEpicTab(tab);
  },
};
