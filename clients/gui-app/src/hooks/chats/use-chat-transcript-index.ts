import { useEffect, useState } from "react";
import { useStore } from "zustand";
import {
  useCourierChatSkin,
  useCourierViewWait,
} from "@/components/courier/use-courier-chat";
import type {
  ChatSessionState,
  ChatSessionStoreHandle,
} from "@/stores/chats/chat-session-store";
import {
  transcriptIndexOf,
  type TranscriptIndex,
} from "@/stores/chats/transcript-window";

/** How long a fact may take to follow the first answer that lacks it. */
const LATE_FACT_WAIT_MS = 2_000;

/**
 * The index of the view this chat shows, or `null` while the app cannot say.
 * Unknown is not Detailed: meanwhile nothing is asked of that index, and
 * nothing is drawn from it.
 *
 * The chat's first answer ends the wait. One in the full index serves either
 * view, so it is drawn as it comes. One in the Focused index is from a host
 * that has decided the history, and says so in the same answer. A fact it lacks
 * has two seconds to follow, unless the list of the task's chats is being read.
 */
export function useChatTranscriptIndex(
  handle: ChatSessionStoreHandle,
): TranscriptIndex | null {
  const courierSkin = useCourierChatSkin(handle.chatId);
  const waitsFor = useCourierViewWait(handle.chatId);
  const answeredIn = useStore(handle.store, answeredIndex);
  const [gaveUpOn, setGaveUpOn] = useState<ChatSessionStoreHandle | null>(null);
  const isLate = waitsFor === "answer" && answeredIn === "focused";
  useEffect(() => {
    if (!isLate) return;
    const timer = window.setTimeout(
      () => setGaveUpOn(handle),
      LATE_FACT_WAIT_MS,
    );
    return () => window.clearTimeout(timer);
  }, [handle, isLate]);
  const waits =
    handle.transcripts !== undefined &&
    waitsFor !== null &&
    answeredIn !== "detailed" &&
    !(isLate && gaveUpOn === handle);
  if (waits) return null;
  return courierSkin ? "focused" : "detailed";
}

/** The index of the session's first answer, or `null` before it is in. */
function answeredIndex(state: ChatSessionState): TranscriptIndex | null {
  return state.snapshotLoaded
    ? transcriptIndexOf(state.transcriptWindow)
    : null;
}
