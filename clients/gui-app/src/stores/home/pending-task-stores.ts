import type { JsonContent } from "@traycer/protocol/common/registry";
import {
  retireNewTaskOpening,
  selectInitialChatHandoff,
  useInitialChatHandoffStore,
  withdrawInitialChatHandoff,
} from "@/stores/epics/initial-chat-handoff-store";
import {
  composerDraftRowIsForeign,
  readComposerDraftSnapshot,
  recordComposerAuthoredEdit,
  useComposerDraftStore,
} from "@/stores/composer/composer-draft-store";
import {
  prepareGuardedEpicTab,
  useEpicCanvasStore,
} from "@/stores/epics/canvas/store";
import { contentHasInput } from "@/lib/composer/composer-content";
import { draftWithBoxBelow } from "@/components/chat/composer/draft-with-box-below";
import { plainTextParagraphs } from "@/lib/composer/plain-text-paragraphs";
import { reportableErrorToast } from "@/lib/reportable-error-toast";
import {
  retireAdoptedTaskReservation,
  taskReservationsSnapshot,
  type ReservedTask,
  type TaskReservationStores,
} from "./pending-task";

// A background tab can close before its task route has ever rendered.
useEpicCanvasStore.subscribe((state, previous) => {
  if (state.openTabOrder === previous.openTabOrder) return;
  const reservations = taskReservationsSnapshot();
  if (reservations.size === 0) return;
  const open = new Set(state.openTabOrder);
  for (const { tabId, state: phase } of reservations.values()) {
    if (phase === "adopted" && !open.has(tabId))
      retireAdoptedTaskReservation(tabId);
  }
});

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
  keepTyped: (task, typed, selection) => {
    if (!contentHasInput(typed)) return;
    const address = { epicId: task.ids.epicId, chatId: task.ids.chatId };
    const prior = readComposerDraftSnapshot(address);
    const joined = draftWithBoxBelow(prior.content, typed, selection);
    try {
      const store = useComposerDraftStore.getState();
      if (
        prior.draftId !== null &&
        composerDraftRowIsForeign(prior, task.hostId)
      )
        store.detachDraftIdentity(address);
      store.replaceDraft(address, joined.content, joined.selection);
      recordComposerAuthoredEdit(address);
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
