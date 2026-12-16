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
import { contentIsSubmittable } from "@/lib/composer/composer-content";
import { plainTextParagraphs } from "@/lib/composer/plain-text-paragraphs";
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

function addressOf(task: ReservedTask) {
  return { epicId: task.ids.epicId, chatId: task.ids.chatId };
}

/** Takes the unfinished text out of the task's message box. */
function takeTyped(
  task: ReservedTask,
  held: JsonContent | null,
): JsonContent[] {
  const address = addressOf(task);
  const typed = held ?? readComposerDraftSnapshot(address).content;
  if (!contentIsSubmittable(typed)) return [];
  if (held === null) useComposerDraftStore.getState().clearDraft(address);
  return typed.content ?? [];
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
      paragraphs.push(...takeTyped(task, held));
    }
    return paragraphs;
  },
  moveTask: (task, ids) => {
    const queued = queuedFollowUps(task);
    const typed = takeTyped(task, null);
    if (queued.length > 0)
      useInitialChatHandoffStore
        .getState()
        .attachFollowUps(
          scopeOf({ ...task, ids }),
          ids.chatId,
          ids.messageId,
          queued,
        );
    if (typed.length > 0)
      useComposerDraftStore
        .getState()
        .replaceDraft(
          addressOf({ ...task, ids }),
          { type: "doc", content: typed },
          null,
        );
    forgetTask(task);
  },
  keepTyped: (task, typed) => {
    if (contentIsSubmittable(typed))
      useComposerDraftStore
        .getState()
        .replaceDraft(addressOf(task), typed, null);
  },
  retireOpening: retireNewTaskOpening,
  isTabOpen: (tabId) =>
    useEpicCanvasStore.getState().openTabOrder.includes(tabId),
  releaseTab: (tab) => {
    useEpicCanvasStore.getState().releaseReservedEpicTab(tab);
  },
};
