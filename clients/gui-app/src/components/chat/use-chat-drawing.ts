import { courierGreetingEndRowId } from "@/lib/bots-in-tasks/bot-greeting-row";
import { withholdPersonReactionRows } from "@/components/chat/chat-special-segment";
import { type TranscriptRowView } from "@/stores/chats/transcript-list-rows";
import type { RowSkeletonEntry } from "@traycer/protocol/persistence/chat-transcript/row-skeleton";
import {
  focusedIndexLeavesOut,
  skeletonOrdinalByRowId,
  transcriptTailEnd,
} from "@/stores/chats/transcript-window";
import type { TranscriptWindow } from "@/stores/chats/transcript-window";
import {
  savedPlaceNamesRow,
  type SavedChatTabScrollState,
} from "@/stores/chats/chat-tab-state-cache";
import { type ChatMessage as ChatMessageModel } from "@/stores/composer/chat-store";
import { useHeldCourierRows } from "@/components/courier/use-held-courier-rows";
import { isTransientLiveAssistantMessageId } from "@/lib/chat/transient-live-assistant-message-id";
import type { CourierExchangePeers } from "@/components/courier/courier-bot-exchanges";
import type { WorkerSkillChangesByTurn } from "@/components/chat/worker-skill-changes";
import { joinFailuresAcrossRows } from "@/components/courier/courier-failures";
import {
  courierHidesUnloadedRow,
  courierRowsAdjacent,
  joinCourierLinesAcrossRows,
  projectActivityTranscript,
  withoutRowsLeftOut,
} from "@/components/courier/courier-transcript-projection";
import {
  finishedOutsideKeys,
  outsideTurnEvents,
} from "@/components/courier/outside-events";
import {
  createCourierOmittedRowMemory,
  type CourierOmittedRowMemory,
} from "@/components/courier/courier-omitted-row-memory";
import {
  joinSandboxesAcrossRows,
  NO_MOVED_SANDBOXES,
} from "@/components/courier/courier-sandbox-lines";
import { requestIdOfAnswerMessage } from "@/components/chat/segments/use-request-session";
import {
  requestAnswerPlacements,
  withoutHiddenRequestAnswers,
} from "@/components/chat/segments/request-answer-links";
import {
  isOldHistoryRow,
  type OldHistoryCut,
} from "@/lib/chat/old-history-cut";
import { useCallback, useLayoutEffect, useMemo, useState } from "react";
import {
  assistantRowId,
  assistantRowTurnKey,
} from "@traycer/protocol/persistence/chat-transcript/row-projection";

const NO_COURIER_ROWS: ReadonlyArray<ChatMessageModel> = [];

/**
 * What a conversation's list draws: the projection of its rows, except an
 * old chat's old part, which is drawn classic and so passes through whole.
 * The old part is a prefix in transcript order, so the two halves keep it.
 */
function courierRenderedMessages(input: {
  readonly skeleton: TranscriptWindow["skeleton"] | undefined;
  readonly outsideView: TranscriptWindow["outsideView"];
  readonly messages: readonly ChatMessageModel[];
  readonly judgingApprovalIds: ReadonlySet<string>;
  readonly exchangePeers: CourierExchangePeers;
  readonly cut: OldHistoryCut | null;
}): readonly ChatMessageModel[] {
  const { messages, judgingApprovalIds, exchangePeers, cut } = input;
  const project = (rows: readonly ChatMessageModel[]) =>
    projectActivityTranscript({
      skeleton: input.skeleton,
      outsideView: input.outsideView,
      messages: rows,
      judgingApprovalIds,
      exchangePeers,
    });
  if (cut === null) return project(messages);
  const old = messages.filter((message) => isOldHistoryRow(cut, message));
  if (old.length === messages.length) return messages;
  return [
    ...old,
    ...project(messages.filter((message) => !isOldHistoryRow(cut, message))),
  ];
}

/** The source chat and a restored activity tab must agree on every line boundary. */
export function useChatDrawing(input: {
  readonly messages: readonly ChatMessageModel[];
  readonly transcriptWindow: TranscriptWindow | null;
  readonly courierSkin: boolean;
  readonly exchangePeers: CourierExchangePeers;
  readonly oldHistoryCutNow: OldHistoryCut | null;
  readonly judgingApprovalIds: ReadonlySet<string>;
  readonly workerChanges: WorkerSkillChangesByTurn;
}) {
  const {
    messages,
    transcriptWindow,
    courierSkin,
    exchangePeers,
    oldHistoryCutNow,
    judgingApprovalIds,
    workerChanges,
  } = input;
  const projectForBotView = useCallback(
    () =>
      courierRenderedMessages({
        skeleton: transcriptWindow?.skeleton,
        outsideView: transcriptWindow?.outsideView,
        messages,
        judgingApprovalIds,
        exchangePeers,
        cut: oldHistoryCutNow,
      }),
    [
      exchangePeers,
      judgingApprovalIds,
      messages,
      oldHistoryCutNow,
      transcriptWindow?.skeleton,
      transcriptWindow?.outsideView,
    ],
  );
  // The rows this view draws, before the answers that draw nothing are taken
  // out: a bot view draws its projection, the detailed view every row. A
  // person's reaction leaves only here, after the projection has read it as
  // the end of a turn: it is never drawn, but it is still a boundary.
  const projectedMessages = useMemo(
    () =>
      withholdPersonReactionRows(courierSkin ? projectForBotView() : messages),
    [courierSkin, messages, projectForBotView],
  );
  const heldMessages = useHeldCourierRows(
    courierSkin ? projectedMessages : NO_COURIER_ROWS,
  );
  const viewMessages = courierSkin ? heldMessages : projectedMessages;
  // Where each person's answer to a request sits against the request in what
  // this view draws, which decides whether the answer draws and whether the
  // request links to it.
  const requestAnswers = useMemo(
    () =>
      requestAnswerPlacements(
        viewMessages,
        transcriptWindow === null
          ? null
          : skeletonOrdinalByRowId(transcriptWindow.skeleton).keys(),
      ),
    [viewMessages, transcriptWindow],
  );
  const rowsInView = useMemo(
    () =>
      courierSkin
        ? withoutRowsLeftOut(viewMessages, transcriptWindow)
        : viewMessages,
    [courierSkin, transcriptWindow, viewMessages],
  );
  // What the list draws. Every part-key lookup (the reader anchor, block
  // jumps, activity-group reveal) reads this same sequence so a bot view's
  // split turns resolve to the parts the list actually built.
  // A bot view joins its lines last, once the answers it does not draw have
  // left, so a hidden answer between two lines does not keep them apart.
  // Sandboxes join first: a turn that leaves nothing behind no longer stands
  // between two lines. An old chat's old part is drawn classic, so none joins
  // there.
  // Nothing done for one outside message joins what stands outside its fold.
  const outsideEvents = useMemo(() => outsideTurnEvents(messages), [messages]);
  const { renderedMessages, movedSandboxes } = useMemo(() => {
    const shown = withoutHiddenRequestAnswers(rowsInView, requestAnswers);
    if (!courierSkin) {
      return { renderedMessages: shown, movedSandboxes: NO_MOVED_SANDBOXES };
    }
    const loadedNextToEachOther = courierRowsAdjacent(
      messages,
      transcriptWindow,
      exchangePeers,
    );
    const adjacent = (earlier: ChatMessageModel, later: ChatMessageModel) =>
      outsideEvents.get(earlier.id)?.at(-1) ===
        outsideEvents.get(later.id)?.at(-1) &&
      loadedNextToEachOther(earlier, later);
    const adjacentNow = (earlier: ChatMessageModel, later: ChatMessageModel) =>
      (oldHistoryCutNow === null ||
        !isOldHistoryRow(oldHistoryCutNow, earlier)) &&
      adjacent(earlier, later);
    const sandboxesJoined = joinSandboxesAcrossRows(shown, adjacentNow);
    return {
      renderedMessages: joinFailuresAcrossRows(
        joinCourierLinesAcrossRows(sandboxesJoined.rows, adjacent),
        adjacentNow,
      ),
      movedSandboxes: sandboxesJoined.moved,
    };
  }, [
    courierSkin,
    exchangePeers,
    messages,
    oldHistoryCutNow,
    outsideEvents,
    requestAnswers,
    rowsInView,
    transcriptWindow,
  ]);
  const [omittedRowMemory] = useState<CourierOmittedRowMemory>(() =>
    createCourierOmittedRowMemory(),
  );
  const projectBotRows = courierSkin && oldHistoryCutNow?.kind !== "whole";
  useLayoutEffect(() => {
    if (!projectBotRows) return;
    omittedRowMemory.observe({
      transcript: transcriptWindow,
      messages,
      keptBeforeJoin: viewMessages,
      exchangePeers,
      workerChanges,
      cut: oldHistoryCutNow,
    });
  }, [
    exchangePeers,
    messages,
    oldHistoryCutNow,
    omittedRowMemory,
    projectBotRows,
    transcriptWindow,
    viewMessages,
    workerChanges,
  ]);
  return {
    projectForBotView,
    viewMessages,
    rowsInView,
    requestAnswers,
    outsideEvents,
    renderedMessages,
    movedSandboxes,
    omittedRowMemory,
    projectBotRows,
  };
}

/**
 * The bot view's {@link TranscriptRowView}: the rows its projection dropped,
 * and the index's word on a row not loaded yet. An old chat's old part is
 * drawn classic, so every row of it is drawn.
 */
export function courierRowView({
  messages,
  drawn,
  cut,
  transcript,
  tailStart,
  fetchStart,
  saved,
  exchangePeers,
  workerChanges,
  omittedRowMemory,
}: {
  readonly messages: readonly ChatMessageModel[];
  readonly drawn: readonly ChatMessageModel[];
  readonly cut: OldHistoryCut | null;
  readonly transcript: TranscriptWindow | null;
  readonly tailStart: number;
  /** The store fetches the rows from here on without the viewport. */
  readonly fetchStart: number;
  readonly saved: SavedChatTabScrollState | null;
  readonly exchangePeers: CourierExchangePeers;
  readonly workerChanges: WorkerSkillChangesByTurn;
  readonly omittedRowMemory: CourierOmittedRowMemory;
}): TranscriptRowView {
  const drawnIds = new Set(drawn.map((message) => message.id));
  const withheldRowIds = new Set<string>();
  const silentLiveRowIds = new Set<string>();
  for (const message of messages) {
    if (drawnIds.has(message.id)) continue;
    // A turn's transient live copy is not its body: the stored turn can hold
    // a send the copy missed, so it must still load.
    if (
      message.persistentMessageId !== null &&
      isTransientLiveAssistantMessageId(message.persistentMessageId)
    ) {
      silentLiveRowIds.add(message.id);
      continue;
    }
    withheldRowIds.add(message.id);
  }
  // The row that ends the greeting turn decides how the rows after it are
  // drawn, so it loads even when it is a message the bot view hides.
  const greetingEndRowId = courierGreetingEndRowId(transcript);
  // A complete index can otherwise make restore declare a saved row gone
  // before its body arrives. A saved part needs its owner too.
  const holdsSavedPlace = (entry: RowSkeletonEntry | null): boolean =>
    entry !== null && savedPlaceNamesRow(saved, entry.rowId);
  const canHide = (entry: RowSkeletonEntry | null): boolean =>
    entry === null ||
    (entry.rowId !== greetingEndRowId &&
      (cut?.kind !== "fold" || entry.createdAt >= cut.before));
  const finishedOutside = finishedOutsideKeys(messages);
  const rememberedOmitted = (entry: RowSkeletonEntry): boolean =>
    omittedRowMemory.isOmitted({
      entry,
      transcript,
      exchangePeers,
      workerChanges,
      finishedOutside,
    });
  const isSilentLiveRow = (rowId: string): boolean => {
    if (silentLiveRowIds.has(rowId)) return true;
    // The index can name the slices of a turn whose live copy is still whole.
    const turnKey = assistantRowTurnKey(rowId);
    return turnKey !== null && silentLiveRowIds.has(assistantRowId(turnKey));
  };
  // The store fetches the last rows without the viewport, and a void index
  // fetches nothing until it is replaced, so in both a placeholder for a turn
  // whose live copy draws nothing loads no sooner and only flashes.
  const hidesSilentLiveRow = (
    entry: RowSkeletonEntry,
    ordinal: number,
  ): boolean =>
    drawn.length > 0 &&
    isSilentLiveRow(entry.rowId) &&
    transcript !== null &&
    (transcript.invalidated ||
      ordinal >= fetchStart ||
      ordinal === transcriptTailEnd(transcript) - 1);
  const inFocusedIndex = transcript !== null && transcript.focused !== null;
  // Such a row has no body to wait for, so neither a saved place nor the
  // greeting keeps its space.
  const leftTheView = (entry: RowSkeletonEntry): boolean =>
    inFocusedIndex && entry.focusedClass === "none";
  const indexHides = (entry: RowSkeletonEntry): boolean =>
    courierHidesUnloadedRow(entry) ||
    (inFocusedIndex && focusedIndexLeavesOut(entry, exchangePeers));
  const hidesIndexedRow = (entry: RowSkeletonEntry): boolean =>
    leftTheView(entry) ||
    (canHide(entry) && (indexHides(entry) || rememberedOmitted(entry)));
  return {
    withheldRowIds,
    hidesIndexedRow,
    hidesUnloadedRow: (entry, ordinal) => {
      if (entry !== null && leftTheView(entry)) return true;
      if (!canHide(entry)) return false;
      // Its body came and drew nothing, so not even a saved place waits for it.
      // As a placeholder it would load again, and under memory pressure be
      // dropped again, with no end.
      if (entry !== null && rememberedOmitted(entry)) return true;
      if (
        ordinal >= tailStart &&
        (entry === null ||
          entry.role === "assistant" ||
          requestIdOfAnswerMessage(entry.rowId) !== null)
      ) {
        return !holdsSavedPlace(entry);
      }
      if (entry === null) return false;
      if (indexHides(entry)) return true;
      return !holdsSavedPlace(entry) && hidesSilentLiveRow(entry, ordinal);
    },
  };
}
