import {
  useCallback,
  useLayoutEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from "react";
import { useShallow } from "zustand/react/shallow";
import { useViewBehind } from "@/hooks/chats/use-view-behind";
import type { OpenMessage } from "@traycer/protocol/host/agent/gui/open-harness-wire";
import {
  resolveRevertScope,
  type RevertScope,
} from "@/lib/chat/file-edits-below-message";
import {
  editClearsLaterMessages,
  editClearsQuotedMessage,
  messageFollows,
  messagesInEditOrder,
  quotedMessageCleared,
} from "@/lib/chat/person-edit-gate";
import {
  isWindowedTranscript,
  type ChatSessionState,
} from "@/stores/chats/chat-session-store";
import type { ChatTranscriptViews } from "@/stores/chats/chat-transcript-views";
import {
  DETAILED_ROWS_WAIT_MS,
  detailedRowsAreOld,
  loadDetailedFromMessage,
} from "@/stores/chats/load-detailed-from-message";
import {
  emptyTranscriptWindow,
  skeletonOrdinalByRowId,
  type TranscriptWindow,
} from "@/stores/chats/transcript-window";
import type { CourierQuotedMessage } from "@/stores/courier/courier-reply-store";

/** A window's records, in stored order, and what is known of the rest. */
interface TranscriptRecords {
  readonly messages: ChatSessionState["messages"];
  readonly events: ChatSessionState["events"];
  /** `null` where the records are the whole transcript. */
  readonly transcriptWindow: TranscriptWindow | null;
}

export interface EditFactsInput extends TranscriptRecords {
  /** The chat's two windows; the records above are of the one on screen. */
  readonly transcripts: ChatTranscriptViews | undefined;
  /** The message an open edit rewrites, or `null` with none open. */
  readonly editedMessageId: string | null;
}

/** What an edit does to the messages after the one it rewrites. */
export interface EditFacts {
  /** What a revert from the edited message would touch; `null` with no edit. */
  readonly revertScope: RevertScope | null;
  /**
   * Whether to warn that the edit clears later messages. With the Focused view
   * on screen, only once one is known to follow: a warning never shows and
   * then goes.
   */
  readonly clearsLaterMessages: boolean;
  /**
   * Whether `revertScope` is unknown only until the rows on their way are in.
   * A send waits for it.
   */
  readonly loading: boolean;
  /** Whether an edit clears the message a held reply quotes. */
  readonly clearsQuotedMessage: (
    editedMessageId: string,
    quoted: CourierQuotedMessage,
  ) => boolean;
}

const NOTHING_LOADED: TranscriptRecords = {
  messages: [],
  events: [],
  transcriptWindow: emptyTranscriptWindow(),
};

const nothingToStop = (): void => undefined;

function detailedRecordsOf(state: ChatSessionState | null): TranscriptRecords {
  if (state === null || !state.snapshotLoaded) return NOTHING_LOADED;
  return {
    messages: state.messages,
    events: state.events,
    transcriptWindow: isWindowedTranscript(state)
      ? state.transcriptWindow
      : null,
  };
}

/**
 * The Detailed window's records, followed while `views` is not `null`. None
 * while they are old.
 */
function useDetailedRecords(
  views: ChatTranscriptViews | null,
): TranscriptRecords {
  const subscribe = useCallback(
    (listener: () => void) => {
      if (views === null) return nothingToStop;
      let stopStore = views.storeOf("detailed").subscribe(listener);
      const stopViews = views.subscribe(() => {
        stopStore();
        stopStore = views.storeOf("detailed").subscribe(listener);
        listener();
      });
      return () => {
        stopViews();
        stopStore();
      };
    },
    [views],
  );
  const select = useShallow(detailedRecordsOf);
  return useSyncExternalStore(subscribe, () => {
    if (views === null) return select(null);
    const state = views.storeOf("detailed").getState();
    return select(detailedRowsAreOld(views, state) ? null : state);
  });
}

/** The wait alone, for rows their own view is bringing back. */
function waitForDetailedRows(onUnanswerable: () => void): () => void {
  const timer = window.setTimeout(onUnanswerable, DETAILED_ROWS_WAIT_MS);
  return () => window.clearTimeout(timer);
}

/** The records in the order an edit clears them. */
function inEditOrder(records: TranscriptRecords): ReadonlyArray<OpenMessage> {
  return records.transcriptWindow === null
    ? records.messages
    : messagesInEditOrder(records.messages, records.transcriptWindow.skeleton);
}

/**
 * Whether a message is known to follow the edited one in the chat, drawn or
 * not. The Focused window lists the edited message; Detailed's index places it
 * among the rows held there before its own body is in.
 */
function messageFollowsUnderFocused(
  onScreen: TranscriptRecords,
  detailed: TranscriptRecords,
  editedMessageId: string,
): boolean {
  if (messageFollows(inEditOrder(onScreen), editedMessageId) === true) {
    return true;
  }
  const isEdited = (message: OpenMessage): boolean =>
    message.role === "user" && message.messageId === editedMessageId;
  const edited = onScreen.messages.find(isEdited);
  const placed =
    detailed.transcriptWindow !== null &&
    skeletonOrdinalByRowId(detailed.transcriptWindow.skeleton).has(
      editedMessageId,
    );
  const messages =
    edited === undefined || !placed || detailed.messages.some(isEdited)
      ? detailed.messages
      : [...detailed.messages, edited];
  return (
    messageFollows(inEditOrder({ ...detailed, messages }), editedMessageId) ===
    true
  );
}

/**
 * What sending an edit does to the messages after it, for the questions and
 * the warning the edit shows.
 *
 * The Focused view's window lists only the rows that view draws, so the turns
 * an edit clears unseen are not in it. While it is on screen the answers come
 * from the Detailed window, whose rows from the edited message down are loaded
 * for as long as the edit is open.
 *
 * A Detailed window that is behind answers nothing, on screen or not, until its
 * next snapshot is in or the wait for it runs out; off screen, so does one
 * whose connection came back with no snapshot yet.
 */
export function useEditFacts(input: EditFactsInput): EditFacts {
  const { editedMessageId, events, messages, transcriptWindow, transcripts } =
    input;
  const focusedOnScreen =
    transcriptWindow !== null && transcriptWindow.focused !== null;
  const editViews = editedMessageId !== null ? (transcripts ?? null) : null;
  const detailedBehind = useViewBehind(editViews, "detailed");
  const answersFromDetailed = focusedOnScreen || detailedBehind;
  const views = answersFromDetailed ? editViews : null;
  const detailed = useDetailedRecords(views);

  const [unanswerable, setUnanswerable] = useState(false);
  // Layout-timed: its stop puts back Detailed's viewport, and a Detailed list
  // mounting in the same commit then reports its own.
  useLayoutEffect(() => {
    if (views === null || editedMessageId === null) return;
    const onUnanswerable = (): void => setUnanswerable(true);
    // Detailed on screen asks for its own rows.
    const stop = focusedOnScreen
      ? loadDetailedFromMessage(views, editedMessageId, onUnanswerable)
      : waitForDetailedRows(onUnanswerable);
    return () => {
      stop();
      setUnanswerable(false);
    };
  }, [editedMessageId, focusedOnScreen, views]);

  const onScreen = useMemo<TranscriptRecords>(
    () => ({ messages, events, transcriptWindow }),
    [events, messages, transcriptWindow],
  );
  const answering = answersFromDetailed ? detailed : onScreen;
  const revertScope = useMemo<RevertScope | null>(
    () =>
      editedMessageId === null
        ? null
        : resolveRevertScope({
            messages: inEditOrder(answering),
            events: answering.events,
            transcriptWindow: answering.transcriptWindow,
            fromMessageId: editedMessageId,
          }),
    [answering, editedMessageId],
  );
  const clearsLaterMessages = useMemo(() => {
    if (editedMessageId === null) return false;
    return focusedOnScreen
      ? messageFollowsUnderFocused(onScreen, detailed, editedMessageId)
      : editClearsLaterMessages({
          messages: inEditOrder(onScreen),
          transcriptWindow: onScreen.transcriptWindow,
          messageId: editedMessageId,
        });
  }, [detailed, editedMessageId, focusedOnScreen, onScreen]);
  const clearsQuotedMessage = useCallback(
    (editedId: string, quoted: CourierQuotedMessage): boolean =>
      quotedMessageCleared({
        ...answering,
        editedMessageId: editedId,
        quoted,
      }) ??
      // Focused's own index still places two messages it lists.
      editClearsQuotedMessage({
        ...onScreen,
        editedMessageId: editedId,
        quoted,
      }),
    [answering, onScreen],
  );

  return {
    revertScope,
    clearsLaterMessages,
    loading:
      views !== null &&
      revertScope !== null &&
      !revertScope.known &&
      !unanswerable,
    clearsQuotedMessage,
  };
}
