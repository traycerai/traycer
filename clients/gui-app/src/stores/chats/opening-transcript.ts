import type { ChatOpeningTranscriptState } from "@traycer/protocol/host/agent/gui/subscribe";
import type { ChatOpeningTranscriptFrame } from "@traycer-clients/shared/host-transport/chat-stream-client";
import type { ChatSessionState } from "@/stores/chats/chat-session-store";
import { namesTaskEnd } from "@/stores/chats/opening-taken-back";
import {
  applyWindowedSnapshot,
  emptyTranscriptWindow,
  hydratedRecords,
  windowInIndex,
  type TranscriptWindow,
} from "@/stores/chats/transcript-window";

/** A chat stream on another host must wait for its own access check.
 * During a handoff the established session still serves the task. */
export function isFromTaskHost(
  taskHostId: string | null,
  servingHostId: string | undefined,
): boolean {
  return taskHostId !== null && servingHostId === taskHostId;
}

type OpeningRows = Pick<
  ChatSessionState,
  "messages" | "events" | "transcriptRowContext" | "transcriptWindow"
>;

/** What the frame's access fields read as, once the session reads them. */
type OpeningAccess = Pick<
  ChatSessionState,
  | "personWrite"
  | "chatRole"
  | "accessVerdict"
  | "publication"
  | "accessVerdictEpoch"
  | "subscriberMayAct"
>;

/**
 * A chat ahead of its first snapshot, under the session's own field names. A
 * tile draws these in the session's place (`sessionWithOpening`); they are
 * never part of it, so whatever acts on the session finds a chat that has not
 * been opened yet.
 */
export interface ChatOpeningTranscript
  extends
    OpeningRows,
    OpeningAccess,
    Pick<
      ChatSessionState,
      | "transcriptDerived"
      | "chat"
      | "access"
      | "currentComposerSettings"
      | "messageDelivery"
      | "worktreeBinding"
      | "missingWorktreePaths"
    > {
  /** The frame it came in. Rows that arrive after it leave this as it is. */
  readonly frame: ChatOpeningTranscriptFrame;
  /** The host shows no more of it: a tile that has not drawn it does not. */
  readonly frozen: boolean;
}

/** The task's chats that came with a chat ahead of its first snapshot. */
export interface OpeningTaskChats {
  /**
   * Each frame's own list: a new subscription brings a new one. Once `ended`,
   * no more than the opened chat's own row.
   */
  readonly rows: ChatOpeningTranscriptFrame["taskChats"];
  /**
   * While `open`, only the viewer is known to have a part in the task.
   * When `frozen`, what is drawn stays and nothing is added. The same holds
   * while `questioned`, until the host learns why access was refused.
   * Once `ended`, only an opened chat's own row remains so its tile can
   * draw it until the task has listed it.
   */
  readonly word: "open" | "frozen" | "questioned" | "ended";
}

export type OpeningPart =
  | ChatOpeningTranscriptFrame
  | ChatOpeningTranscriptFrame["taskChats"];

const painted = new WeakSet<OpeningPart>();

/**
 * Notes that `part` of an opening is on the screen: the chat, by its frame, or
 * the task's chats, by that frame's list of them.
 */
export function noteOpeningPainted(part: OpeningPart): void {
  painted.add(part);
}

type OpeningSession = Pick<
  ChatSessionState,
  | "snapshotLoaded"
  | "openingTranscript"
  | "openingTaskChats"
  | "openingTakenBack"
>;

/**
 * `session` once the host has said `word` of what it showed ahead of its
 * snapshot. Only what is on the screen by then can stay there. What is not is
 * never drawn, and the chat opens as it does without it.
 */
export function sessionAfterWord(
  session: OpeningSession,
  word: ChatOpeningTranscriptState,
  chatId: string,
): Omit<OpeningSession, "snapshotLoaded"> {
  const { openingTranscript: opening, openingTaskChats: chats } = session;
  const hasText = opening !== null && painted.has(opening.frame);
  const hasChats = chats !== null && painted.has(chats.rows);
  const stays = word === "frozen" || word === "questioned";
  if (opening !== null && !hasText && !hasChats) {
    return {
      openingTranscript: null,
      openingTaskChats: null,
      openingTakenBack: !stays && namesTaskEnd(word) ? word : null,
    };
  }
  if (!stays) {
    return {
      ...sessionWithoutOpening(session, chatId),
      openingTakenBack: session.snapshotLoaded ? null : word,
    };
  }
  return {
    openingTranscript: hasText ? { ...opening, frozen: true } : null,
    openingTaskChats: chats === null ? null : { ...chats, word },
    openingTakenBack: session.openingTakenBack,
  };
}

/** `session` once the host shows nothing ahead of its snapshot any more. */
export function sessionWithoutOpening(
  session: Pick<ChatSessionState, "snapshotLoaded" | "openingTaskChats">,
  chatId: string,
): Pick<ChatSessionState, "openingTranscript" | "openingTaskChats"> {
  const kept = session.snapshotLoaded ? session.openingTaskChats : null;
  return {
    openingTranscript: null,
    openingTaskChats:
      kept === null || kept.word === "ended"
        ? kept
        : {
            rows: kept.rows.filter((row) => row.chatId === chatId),
            word: "ended",
          },
  };
}

function rowsOf(transcriptWindow: TranscriptWindow): OpeningRows {
  const { messages, events, rowContext } = hydratedRecords(transcriptWindow);
  return {
    messages,
    events,
    transcriptRowContext: rowContext,
    transcriptWindow,
  };
}

export function openingTranscriptOf(
  frame: ChatOpeningTranscriptFrame,
  access: OpeningAccess,
): ChatOpeningTranscript {
  const transcriptWindow = applyWindowedSnapshot(
    windowInIndex(emptyTranscriptWindow(), frame.focusedIndex),
    {
      epoch: frame.transcriptEpoch,
      rowCount: frame.rowCount,
      indexRevision: frame.indexRevision,
      tail: frame.tail,
    },
    null,
    null,
  );
  return {
    ...rowsOf(transcriptWindow),
    ...access,
    // A chat with an open question is not sent ahead of its snapshot.
    transcriptDerived: { ...frame.derived, interviewAnswerability: [] },
    chat: frame.chat,
    access: frame.access,
    currentComposerSettings: frame.chat.settings,
    messageDelivery: frame.messageDelivery ?? null,
    worktreeBinding: frame.worktreeBinding,
    missingWorktreePaths: frame.missingWorktreePaths,
    frame,
    frozen: false,
  };
}

/** `opening` with the rows `transcriptWindow` holds. */
export function openingWithRows(
  opening: ChatOpeningTranscript,
  transcriptWindow: TranscriptWindow,
): ChatOpeningTranscript {
  return { ...opening, ...rowsOf(transcriptWindow) };
}

/** `session` with that chat in its place, until its first snapshot is there. */
export function sessionWithOpening<
  Session extends Pick<
    ChatSessionState,
    "snapshotLoaded" | "openingTranscript"
  >,
>(session: Session, opening: ChatOpeningTranscript | null): Session {
  if (
    opening === null ||
    session.snapshotLoaded ||
    session.openingTranscript?.frame !== opening.frame
  ) {
    return session;
  }
  const { frame: _frame, frozen: _frozen, ...drawn } = opening;
  return { ...session, ...drawn, snapshotLoaded: true };
}
