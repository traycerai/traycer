import { useEffect } from "react";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import {
  type ChatLiveMoveState,
  clearChatLiveMove,
  useChatLiveMove,
} from "@/lib/chats/chat-live-move-state";
import type { ChatSession } from "../../../client";
import { useNavigator } from "../../shell/navigator";
import type { Source } from "../../task/place/ChangeComputer";
import { Banner, BannerButton } from "../pickers/Banner";
import { useChatState } from "../segments/cards/session";
import { openChangeComputer } from "./ClosedNotice";

export interface ChatMove {
  /** In words while the chat is on its way to another computer, else null. */
  readonly moving: string | null;
  readonly failed: ChatLiveMoveState | null;
}

/**
 * The move of this chat to another computer that was started on this phone. It
 * is over once the chat has opened there, or has said why it can't.
 */
export function useChatMove(
  session: ChatSession | null,
  epicId: string,
  chatId: string,
  hostId: string,
): ChatMove {
  const move = useChatLiveMove(epicId, chatId);
  const settled = useChatState(
    session,
    (state) =>
      state.fatalClose !== null ||
      (state.snapshotLoaded &&
        (session?.servingHostId === POOL_HOST_ID ||
          state.connectionStatus === "open")),
    false,
  );
  const landed =
    move?.phase === "moving" && move.accepted && move.targetHostId === hostId;
  useEffect(() => {
    if (landed && settled) clearChatLiveMove(epicId, chatId);
  }, [landed, settled, epicId, chatId]);
  return {
    moving:
      move?.phase === "moving"
        ? `Moving to ${move.targetLabel || "another computer"}…`
        : null,
    failed: move?.phase === "failed" ? move : null,
  };
}

/** Says a move did not work out, and what to do about it. */
export function MoveFailed({
  move,
  source,
}: {
  move: ChatLiveMoveState;
  source: Source;
}) {
  const go = useNavigator();
  const { retry, errorMessage, targetLabel } = move;
  return (
    <Banner
      tone="error"
      title={
        targetLabel
          ? `Couldn’t move to ${targetLabel}.`
          : "Couldn’t move this chat."
      }
      text={errorMessage ?? undefined}
      onDismiss={() => clearChatLiveMove(move.epicId, move.chatId)}
    >
      {retry !== null && <BannerButton label="Retry" onPress={retry} />}
      <BannerButton
        label="Change computer"
        onPress={() => openChangeComputer(go, source)}
      />
    </Banner>
  );
}
