import { useEffect } from "react";
import { Alert } from "react-native";
import type { ChatErrorNotice } from "@traycer/protocol/host/agent/gui/subscribe";
import { noticeCarriesOnlyCopy } from "@/stores/chats/chat-queue-reconciler";
import type { ChatSession } from "../../../client";
import { copyText } from "../../../native/clipboard";
import { toast } from "../../parts";

const seen = new WeakSet<ChatErrorNotice>();

function show(session: ChatSession, notice: ChatErrorNotice) {
  const text = notice.message || "Action failed.";
  // This notice holds the only copy left of what the person wrote.
  if (noticeCarriesOnlyCopy(notice))
    Alert.alert("Message not sent", text, [
      { text: "Copy text", onPress: () => void copyText(text) },
      { text: "OK", style: "cancel" },
    ]);
  else
    toast({
      message: text,
      tone: notice.severity === "error" ? "error" : undefined,
    });
  session.store.getState().markNoticeDelivered(notice);
}

/** Says what the computer refused, once, while the chat is on screen. */
export function useNotices(session: ChatSession | null, active: boolean): void {
  useEffect(() => {
    if (session === null || !active) return;
    let last: readonly ChatErrorNotice[] | null = null;
    const look = (notices: readonly ChatErrorNotice[]) => {
      if (notices === last) return;
      const opening = last === null;
      last = notices;
      for (const notice of notices) {
        if (seen.has(notice)) continue;
        seen.add(notice);
        // An old warning is not worth saying when the chat is opened again.
        if (
          opening &&
          notice.severity !== "error" &&
          !noticeCarriesOnlyCopy(notice)
        )
          continue;
        show(session, notice);
      }
    };
    look(session.store.getState().errorNotices);
    return session.store.subscribe((state) => look(state.errorNotices));
  }, [session, active]);
}
