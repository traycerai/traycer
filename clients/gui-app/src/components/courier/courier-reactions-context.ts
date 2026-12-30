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
   * where they may not react here: then no bubble offers one and their own
   * mark is only a picture.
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

/** Someone other than the viewer who reacted, and how. */
export interface CourierOtherReaction {
  readonly userId: string;
  /** The name they go by, or `null` where their rows name none. */
  readonly name: string | null;
  readonly emoji: PersonReactionEmoji;
}

/** The people's reactions on one of the bot's sends, and the viewer's way to change theirs. */
export interface CourierSendReactions {
  /** The viewer's own reaction, or `null`. */
  readonly own: PersonReactionEmoji | null;
  /** Whether the host has yet to store the viewer's own: it is on its way. */
  readonly ownPending: boolean;
  /** Every other person's, in the order they reacted. */
  readonly others: ReadonlyArray<CourierOtherReaction>;
  /**
   * Picks the viewer's reaction (`null` takes it back), or `null` where they
   * may not: they may not react here, or the bubble's turn is not stored yet.
   */
  readonly pick: ((emoji: PersonReactionEmoji | null) => void) | null;
}

/**
 * The reactions on the bot's send `blockId` in the assistant row being drawn
 * (`ChatRowSendRecordContext`).
 */
export function useCourierSendReactions(
  send: string | { readonly blockId: string; readonly sourceMessageId: string },
): CourierSendReactions {
  const blockId = typeof send === "string" ? send : send.blockId;
  const { reactions, viewerUserId, react } = useCourierReactions();
  const recordOf = useChatRowSendRecord();
  const onMessageId =
    typeof send === "string"
      ? (recordOf?.(blockId) ?? null)
      : send.sourceMessageId;
  return useMemo(() => {
    const key =
      onMessageId === null ? null : courierSendKey(onMessageId, blockId);
    const byPerson =
      key === null ? undefined : reactions.personReactionsBySend.get(key);
    const pending =
      key === null ? undefined : reactions.pendingReactionsBySend.get(key);
    // The viewer's own rows name no sender; a row naming the viewer, as a
    // test or an older projection may, is theirs too.
    const isViewer = (userId: string): boolean =>
      userId === VIEWER_REACTION_KEY || userId === viewerUserId;
    const entries = [
      ...(byPerson ?? new Map<string, PersonReactionEmoji>()).entries(),
    ];
    const ownEntry = entries.findLast(([userId]) => isViewer(userId));
    const others = entries
      .filter(([userId]) => !isViewer(userId))
      .map(([userId, emoji]) => ({
        userId,
        name: reactions.personNames.get(userId) ?? null,
        emoji,
      }));
    const pick =
      react === null || onMessageId === null
        ? null
        : (emoji: PersonReactionEmoji | null) => {
            react({ onMessageId, onBlockId: blockId, emoji });
          };
    return {
      own: ownEntry?.[1] ?? null,
      ownPending: ownEntry !== undefined && pending?.has(ownEntry[0]) === true,
      others,
      pick,
    };
  }, [blockId, onMessageId, react, reactions, viewerUserId]);
}

/**
 * Whose message the bot reacted to, for the line that says so: `"viewer"`,
 * another person (their name, or `null` where none is known), or `null` when
 * the message is not loaded here.
 */
export function useCourierReactedMessageAuthor(
  messageId: string,
): "viewer" | { readonly name: string | null } | null {
  const { reactions, viewerUserId } = useCourierReactions();
  const sender = reactions.reactedMessageSenders.get(messageId);
  if (sender === undefined) return null;
  if (sender === VIEWER_REACTION_KEY || sender === viewerUserId) {
    return "viewer";
  }
  return { name: reactions.personNames.get(sender) ?? null };
}
