import { useMemo } from "react";
import { useStore, type StoreApi } from "zustand";
import { useShallow } from "zustand/react/shallow";
import { approvalAwaitingJudge } from "@/components/epic-canvas/renderers/chat-approval-visibility";
import { useKnownWorkerSkillChanges } from "@/hooks/skill-store/use-worker-skill-changes";
import { foldBackgroundEventRows } from "@/stores/chats/background-event-fold";
import { foldTraycerNoticeRows } from "@/stores/chats/traycer-notice-fold";
import type { ChatSessionState } from "@/stores/chats/chat-session-store";
import type { TranscriptWindow } from "@/stores/chats/transcript-window";
import type { ChatMessage } from "@/stores/composer/chat-store";
import { buildPinnedTodoRenderState } from "./chat-pinned-todos";
import { withholdUnpaintedRows } from "./chat-special-segment";
import {
  withWorkerSkillChanges,
  workerSkillChangesByTurn,
} from "./worker-skill-changes";

export function useJudgingApprovalIds(
  store: StoreApi<ChatSessionState>,
): ReadonlySet<string> {
  const judgingApprovalIdList = useStore(
    store,
    useShallow((s) =>
      s.pendingApprovals
        .filter(approvalAwaitingJudge)
        .map((approval) => approval.approvalId),
    ),
  );
  return useMemo(() => new Set(judgingApprovalIdList), [judgingApprovalIdList]);
}

/** A hidden row between two events must not split a line when only the activity tab remains. */
export function usePaintedChatRows(input: {
  readonly taskId: string;
  readonly chatId: string;
  readonly displayedMessages: readonly ChatMessage[];
  readonly foldWindow: TranscriptWindow | null;
  readonly transcriptDerived: ChatSessionState["transcriptDerived"];
  readonly activeTurnId: string | null;
  readonly courierSkin: boolean;
}) {
  const {
    taskId,
    chatId,
    displayedMessages,
    foldWindow,
    transcriptDerived,
    activeTurnId,
    courierSkin,
  } = input;
  const workerChanges = useKnownWorkerSkillChanges({ taskId, chatId });
  const workerSkillChanges = useMemo(
    () =>
      workerSkillChangesByTurn(
        workerChanges ?? [],
        displayedMessages,
        foldWindow,
        courierSkin,
      ),
    [displayedMessages, foldWindow, courierSkin, workerChanges],
  );
  // A silent turn with a worker skill change has something to draw. Attach it before filtering empty rows.
  const unfoldedPaintedMessages = useMemo(
    () =>
      withholdUnpaintedRows(
        withWorkerSkillChanges(
          displayedMessages,
          workerSkillChanges,
          foldWindow,
          courierSkin,
        ),
      ),
    [displayedMessages, foldWindow, courierSkin, workerSkillChanges],
  );
  // Folding background events first can make notices adjacent. The window proves which rows are neighbours.
  const paintedMessages = useMemo(
    () =>
      foldTraycerNoticeRows(
        foldBackgroundEventRows(unfoldedPaintedMessages, foldWindow),
        foldWindow,
      ),
    [unfoldedPaintedMessages, foldWindow],
  );
  // A window holds only part of the transcript. Its pinned todo comes from the host even when the row is absent.
  const pinnedTodoRenderState = useMemo(
    () =>
      buildPinnedTodoRenderState(
        paintedMessages,
        transcriptDerived === null
          ? { kind: "derive" }
          : {
              kind: "host",
              todo: transcriptDerived.pinnedTodo,
              taskItems: transcriptDerived.pinnedTaskTodoItems,
              activeTurnId,
            },
      ),
    [paintedMessages, transcriptDerived, activeTurnId],
  );
  return { workerSkillChanges, pinnedTodoRenderState };
}
