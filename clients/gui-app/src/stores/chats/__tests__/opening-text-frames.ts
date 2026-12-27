import type {
  ChatOpeningTranscriptFrame,
  ChatOpeningTranscriptStateFrame,
  ChatStreamCallbacks,
} from "@traycer-clients/shared/host-transport/chat-stream-client";

type TaskChats = ChatOpeningTranscriptFrame["taskChats"];
type SnapshotFrame = Parameters<ChatStreamCallbacks["onWindowedSnapshot"]>[0];

/** What a session reads of a snapshot that does not state one of these. */
const UNSTATED = { kind: "unavailable", reason: "missing-chat-facts" } as const;

/** What a host sends ahead of the snapshot `frame` while it asks the cloud. */
export function openingTextOf(
  frame: SnapshotFrame,
  taskChats: TaskChats,
): ChatOpeningTranscriptFrame {
  const { snapshot } = frame;
  const { interviewAnswerability: _judged, ...derived } = snapshot.derived;
  return {
    kind: "openingTranscript",
    hasBinaryPayload: false,
    epicId: frame.epicId,
    chatId: frame.chatId,
    chat: snapshot.chat,
    access: snapshot.access,
    chatKind: snapshot.chatKind ?? null,
    personWriteRefusal: snapshot.personWriteRefusal ?? null,
    chatRole: snapshot.chatRole ?? UNSTATED,
    accessVerdict: snapshot.accessVerdict ?? UNSTATED,
    publication: snapshot.publication ?? UNSTATED,
    messageDelivery: snapshot.messageDelivery ?? null,
    worktreeBinding: snapshot.worktreeBinding,
    missingWorktreePaths: snapshot.missingWorktreePaths,
    transcriptEpoch: snapshot.transcriptEpoch,
    rowCount: snapshot.rowCount,
    indexRevision: snapshot.indexRevision,
    tail: snapshot.tail,
    derived,
    taskChats,
    ...(snapshot.history === undefined ? {} : { history: snapshot.history }),
    ...(snapshot.focusedIndex === undefined
      ? {}
      : { focusedIndex: snapshot.focusedIndex }),
  };
}

/** Hands `frame` to a store as its stream does; a store that cannot draw it takes nothing. */
export function emitOpeningText(
  callbacks: ChatStreamCallbacks,
  frame: SnapshotFrame,
  taskChats: TaskChats,
): void {
  callbacks.openingTranscript?.onFrame(openingTextOf(frame, taskChats));
}

/** Says what the host may still show of that text and those chats. */
export function emitOpeningState(
  callbacks: ChatStreamCallbacks,
  chat: { readonly epicId: string; readonly chatId: string },
  state: ChatOpeningTranscriptStateFrame["state"],
): void {
  callbacks.openingTranscript?.onState({
    kind: "openingTranscriptState",
    hasBinaryPayload: false,
    ...chat,
    state,
  });
}
