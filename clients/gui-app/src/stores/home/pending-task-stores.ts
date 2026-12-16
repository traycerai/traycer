import type { JsonContent } from "@traycer/protocol/common/registry";
import {
  retireNewTaskOpening,
  selectInitialChatHandoff,
  useInitialChatHandoffStore,
  withdrawInitialChatHandoff,
} from "@/stores/epics/initial-chat-handoff-store";
import {
  readComposerDraftSnapshot,
  useComposerDraftStore,
} from "@/stores/composer/composer-draft-store";
import {
  prepareGuardedEpicTab,
  useEpicCanvasStore,
} from "@/stores/epics/canvas/store";
import { contentHasInput } from "@/lib/composer/composer-content";
import { appendBlocks } from "@/components/chat/quote/append-quote-to-draft";
import { plainTextParagraphs } from "@/lib/composer/plain-text-paragraphs";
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
function reportFollowUpNotSaved(): void {
  reportableErrorToast(
    "Couldn't save your follow-up.",
    {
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

/** Withdraws the record of a task that does not exist, and its names' marks. */
function forgetTask(task: ReservedTask): void {
  const { ids } = task;
  try {
    withdrawInitialChatHandoff(scopeOf(task), ids.chatId, ids.clientActionId);
  } finally {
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
    const queued = queuedFollowUps(task);
    const paragraphs = queued.flatMap((item) => plainTextParagraphs(item.text));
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
  keepTyped: (task, typed) => {
    const blocks = heldBlocks(typed);
    if (blocks.length === 0) return;
    // Below whatever the chat's draft holds: another window may have written
    // it, and this window owns only what its box held.
    const address = { epicId: task.ids.epicId, chatId: task.ids.chatId };
    const prior = readComposerDraftSnapshot(address).content;
    try {
      useComposerDraftStore
        .getState()
        .replaceDraft(address, appendBlocks(prior, blocks), null);
    } catch {
      // The task exists, so a storage error must not undo its placement. The
      // draft's row in memory is written before it is stored, so the box
      // still shows the text; only a reload would lose it.
      reportFollowUpNotSaved();
    }
  },
  retireOpening: retireNewTaskOpening,
  isTabOpen: (tabId) =>
    useEpicCanvasStore.getState().openTabOrder.includes(tabId),
  releaseTab: (tab) => {
    useEpicCanvasStore.getState().releaseReservedEpicTab(tab);
  },
};
