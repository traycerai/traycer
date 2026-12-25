import { useEffect, useMemo } from "react";
import type { ChatRequestSettlement } from "@traycer/protocol/persistence/epic/content-blocks";
import type { ChatMessage } from "@/stores/composer/chat-store";
import { useCourierGroupChatStore } from "@/stores/courier/courier-group-chat-store";
import { TEAMMATE } from "../../quote";
import { usePerson, useViewerId } from "../cards/people";
import { useRecordedRequest } from "../cards/recorded";
import { useChatState, useSession } from "../cards/session";
import { usePublishedChat, useTranscript } from "../context";
import { requestIdOfAnswerMessage } from "../request-answer-id";
import type { Person } from "./PersonFace";

/**
 * Whether the reader gave an answer settled `by` a role, and who did if not.
 * A settlement names no member, so a member the owner reads about is unknown.
 */
function answeredBy(
  by: ChatRequestSettlement["by"] | null,
  owner: string | null,
  viewer: string,
): "reader" | "unknown" | { readonly userId: string } {
  if (owner === null) return "reader";
  if (by === "owner" && owner !== viewer) return { userId: owner };
  return by === "member" && owner === viewer ? "unknown" : "reader";
}

/** The other person who gave this answer to a request; `null` for the reader. */
export function useAnswerer(message: ChatMessage): Person | null {
  const { chat } = useTranscript();
  const published = usePublishedChat();
  const owner = useChatState(
    useSession(),
    (state) => state.access?.ownerUserId ?? null,
    null,
  );
  const recorded = useRecordedRequest(
    requestIdOfAnswerMessage(message.id) ?? "",
  );
  const answered = answeredBy(
    recorded?.settlement.by ?? null,
    published?.ownerUserId ?? owner,
    useViewerId(),
  );
  const other = answered !== "reader";
  const userId = typeof answered === "string" ? null : answered.userId;
  const found = usePerson(userId);
  const markGroup = useCourierGroupChatStore((state) => state.markGroup);
  useEffect(() => {
    if (other) markGroup(chat.id);
  }, [chat.id, markGroup, other]);
  return useMemo(
    () =>
      other
        ? {
            userId,
            name: found?.name ?? TEAMMATE,
            picture: found?.avatarUrl ?? null,
          }
        : null,
    [found, other, userId],
  );
}
