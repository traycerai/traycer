import { useMemo } from "react";
import { useStore, type StoreApi } from "zustand";
import type {
  ChatSessionState,
  ChatSessionStoreHandle,
} from "@/stores/chats/chat-session-store";
import {
  chatTranscriptJumpForTile,
  chatTranscriptJumpKey,
  useChatTranscriptJumpStore,
} from "@/stores/chats/chat-transcript-jump-store";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import type { ViewOpening } from "@/stores/chats/opening-screen";
import {
  isFromTaskHost,
  sessionWithOpening,
  type ChatOpeningTranscript,
} from "@/stores/chats/opening-transcript";
import {
  transcriptIndexOf,
  type TranscriptIndex,
} from "@/stores/chats/transcript-window";
import { holdsFirstScreen } from "@/stores/chats/use-first-screen-loaded";
import { useBotServiceNeedsStore } from "@/stores/task-bots/bot-service-needs-store";

interface OpeningTextInput {
  readonly handle: ChatSessionStoreHandle;
  readonly hostId: string;
  readonly tileInstanceId: string;
  /** The view the chat shows, or `null` while that is not known. */
  readonly wanted: TranscriptIndex | null;
  /** Where that view opens. */
  readonly opening: ViewOpening;
  /** Rows carried from another computer are drawn already. */
  readonly carried: boolean;
  /** The chat the tile's last render drew ahead of its snapshot. */
  readonly drawn: ChatOpeningTranscript | null;
  readonly visible: boolean;
}

/**
 * The chat ahead of its first snapshot, once this tile draws it.
 *
 * It is drawn only where the snapshot leaves it as it is: it fills the screen
 * the view opens on, its whole index is here, nothing is to be jumped to, it is
 * no thread that quotes the message it started from, which only its bot's chat
 * has, and no service keeps its bot out, whose line under the text offers what
 * the reader's role in the task allows.
 * Otherwise the tile loads as it does without it. What is on screen is not
 * taken away again by where the person goes from there.
 *
 * A hidden tile keeps the one it drew, for its transcript is kept as well.
 */
export function useOpeningText(
  input: OpeningTextInput,
): ChatOpeningTranscript | null {
  const { handle, hostId, tileInstanceId, wanted, opening, carried, drawn } =
    input;
  const text = useStore(handle.store, (state) => state.openingTranscript);
  const jumps = useChatTranscriptJumpStore((state) => {
    const jump = chatTranscriptJumpForTile(
      state.requestsByChatId[chatTranscriptJumpKey(hostId, handle.chatId)],
      tileInstanceId,
    );
    return jump !== undefined && jump.target.kind !== "end";
  });
  const keptOut = useBotServiceNeedsStore(({ byTask }) =>
    (byTask.get(handle.epicId) ?? []).some(
      ({ chatId }) => chatId === handle.chatId,
    ),
  );
  const taskHost = useMaybeOpenEpicHandle()?.hostId ?? null;
  if (!isFromTaskHost(taskHost, handle.servingHostId)) return null;
  const isDrawn = text !== null && text.frame === drawn?.frame;
  const draws =
    isDrawn ||
    (text !== null &&
      !text.frozen &&
      !carried &&
      !jumps &&
      !keptOut &&
      wanted !== null &&
      !quotesItsStart(text) &&
      opens(text, wanted, opening));
  const kept = input.visible ? null : drawn;
  return draws ? text : kept;
}

function quotesItsStart({ frame }: ChatOpeningTranscript): boolean {
  return frame.taskChats.some(
    (row) => row.chatId === frame.chatId && row.anchorMessageId !== undefined,
  );
}

/** Whether `text` holds all the rows the view `index` opens on. */
function opens(
  { transcriptWindow }: ChatOpeningTranscript,
  index: TranscriptIndex,
  opening: ViewOpening,
): boolean {
  return (
    transcriptWindow.skeletonComplete &&
    (index === "focused" ||
      transcriptIndexOf(transcriptWindow) === "detailed") &&
    holdsFirstScreen({ snapshotLoaded: true, transcriptWindow }, index, opening)
  );
}

/** A chat's session as the tile draws it. */
export type DrawnSession = Pick<
  StoreApi<ChatSessionState>,
  "getState" | "getInitialState" | "subscribe"
>;

/** `store` with `opening` in the session's place until its first snapshot. */
export function useDrawnSession(
  store: StoreApi<ChatSessionState>,
  opening: ChatOpeningTranscript | null,
): DrawnSession {
  return useMemo(() => {
    if (opening === null) return store;
    let last = store.getState();
    let drawn = sessionWithOpening(last, opening);
    return {
      getState: () => {
        const session = store.getState();
        if (session !== last) {
          last = session;
          drawn = sessionWithOpening(session, opening);
        }
        return drawn;
      },
      getInitialState: store.getInitialState,
      subscribe: store.subscribe,
    };
  }, [opening, store]);
}
