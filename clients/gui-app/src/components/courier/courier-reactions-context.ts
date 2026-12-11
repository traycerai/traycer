import { createContext, useContext, useMemo } from "react";
import type {
  PersonReactionEmoji,
  PersonReactionWrite,
} from "@traycer/protocol/host/courier/person-reaction";
import {
  courierSendKey,
  NO_COURIER_REACTIONS,
  VIEWER_REACTION_KEY,
  type CourierReactions,
} from "@/components/courier/courier-reaction-pairing";
import { useChatRowSendRecord } from "@/components/chat/chat-row-turn-context";

/** A chat's reactions, and the person's way to leave one, for its bubbles to read. */
export interface CourierReactionsValue {
  readonly reactions: CourierReactions;
  /** The signed-in person, whose reaction under a bot's bubble is their own. */
  readonly viewerUserId: string | null;
  /**
   * Sends the person's reaction (`emoji: null` takes it back), or `null`
   * where they may not write to this chat: then no bubble offers one and their
   * own mark is only a picture.
   */
  readonly react: ((reaction: PersonReactionWrite) => void) | null;
}

const NO_REACTIONS_VALUE: CourierReactionsValue = {
  reactions: NO_COURIER_REACTIONS,
  viewerUserId: null,
  react: null,
};

export const CourierReactionsContext =
  createContext<CourierReactionsValue>(NO_REACTIONS_VALUE);

export function useCourierReactions(): CourierReactionsValue {
  return useContext(CourierReactionsContext);
}

/** The people's reactions on one of the bot's sends, and the viewer's way to change theirs. */
export interface CourierSendReactions {
  /** The viewer's own reaction, or `null`. */
  readonly own: PersonReactionEmoji | null;
  /** Every other person's, in the order they reacted. */
  readonly others: ReadonlyArray<PersonReactionEmoji>;
  /**
   * Picks the viewer's reaction (`null` takes it back), or `null` where they
   * may not: they may not write here, or the bubble's turn is not stored yet.
   */
  readonly pick: ((emoji: PersonReactionEmoji | null) => void) | null;
}

/**
 * The reactions on the bot's send `blockId` in the assistant row being drawn
 * (`ChatRowSendRecordContext`).
 */
export function useCourierSendReactions(blockId: string): CourierSendReactions {
  const { reactions, viewerUserId, react } = useCourierReactions();
  const recordOf = useChatRowSendRecord();
  const onMessageId = recordOf === null ? null : recordOf(blockId);
  return useMemo(() => {
    const byPerson =
      onMessageId === null
        ? undefined
        : reactions.personReactionsBySend.get(
            courierSendKey(onMessageId, blockId),
          );
    // The viewer's own rows name no sender; a row naming the viewer, as a
    // test or an older projection may, is theirs too.
    const isViewer = (userId: string): boolean =>
      userId === VIEWER_REACTION_KEY || userId === viewerUserId;
    const entries = [
      ...(byPerson ?? new Map<string, PersonReactionEmoji>()).entries(),
    ];
    const own = entries.findLast(([userId]) => isViewer(userId))?.[1] ?? null;
    const others = entries
      .filter(([userId]) => !isViewer(userId))
      .map(([, emoji]) => emoji);
    const pick =
      react === null || onMessageId === null
        ? null
        : (emoji: PersonReactionEmoji | null) => {
            react({ onMessageId, onBlockId: blockId, emoji });
          };
    return { own, others, pick };
  }, [blockId, onMessageId, react, reactions, viewerUserId]);
}
