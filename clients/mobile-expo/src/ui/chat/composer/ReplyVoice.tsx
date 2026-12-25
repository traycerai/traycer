import {
  useEffect,
  useEffectEvent,
  useMemo,
  useState,
  useSyncExternalStore,
} from "react";
import { AccessibilityInfo } from "react-native";
import { projectCourierTranscript } from "@/components/courier/courier-transcript-projection";
import { displayTitle } from "@/lib/display-title";
import {
  type ChatAnnouncementKind,
  useChatAnnouncements,
} from "@/stores/chats/chat-announcements";
import type { Chat, Thread } from "../../../client";
import { useScreenActive } from "../../shell/stack";
import { useLiveTranscript } from "../segments/context";
import { useScope } from "../TranscriptScope";
import { titleKind } from "./access";
import { ReplyWatch, withoutSilentTurns } from "./reply-watch";

const SPOKEN: Readonly<Record<ChatAnnouncementKind, string>> = {
  "turn-completed": "finished responding.",
  "background-update": "received a background update.",
  "background-completion": "received a background completion.",
};

/** Whether VoiceOver is on. */
function useScreenReader(): boolean {
  const [on, setOn] = useState(false);
  useEffect(() => {
    let current = true;
    const listener = AccessibilityInfo.addEventListener(
      "screenReaderChanged",
      (next) => {
        current = false;
        setOn(next);
      },
    );
    void AccessibilityInfo.isScreenReaderEnabled().then((now) => {
      if (current) setOn(now);
    });
    return () => {
      current = false;
      listener.remove();
    };
  }, []);
  return on;
}

/**
 * VoiceOver hears that a reply or background work ended, while the chat is on
 * screen. What was already there when it opened or reconnected is not news.
 */
export function ReplyVoice({
  thread,
  chat,
  focused,
}: {
  thread: Thread | null;
  chat: Chat;
  focused: boolean;
}) {
  const on = useScreenReader();
  const active = useScreenActive();
  if (!on || !active || thread === null) return null;
  return (
    <Voice
      key={focused ? "focused" : "detailed"}
      thread={thread}
      name={displayTitle(chat.title, titleKind(chat))}
      focused={focused}
    />
  );
}

function Voice({
  thread,
  name,
  focused,
}: {
  thread: Thread;
  name: string;
  focused: boolean;
}) {
  const live = useLiveTranscript();
  const { peers } = useScope().people;
  const [watch] = useState(() => new ReplyWatch());
  const { store } = thread.session;
  const { messages, baselineEpoch, hydrationSequence } = useSyncExternalStore(
    live.subscribe,
    () => {
      const { transcriptBaselineEpoch, transcriptHydrationSequence } =
        store.getState();
      return watch.read(live.get().messages, {
        epoch: transcriptBaselineEpoch,
        hydration: transcriptHydrationSequence,
      });
    },
  );
  const rows = useMemo(
    () =>
      withoutSilentTurns(
        focused
          ? projectCourierTranscript({
              messages,
              judgingApprovalIds:
                thread.records.getSnapshot().judgingApprovalIds,
              exchangePeers: peers,
            })
          : messages,
      ),
    [focused, messages, peers, thread],
  );
  const news = useChatAnnouncements({
    messages: rows,
    baselineEpoch,
    hydrationSequence,
    coldRewrittenMessageIds: store.getState().coldRewrittenMessageIds,
  });
  const say = useEffectEvent((kind: ChatAnnouncementKind) =>
    AccessibilityInfo.announceForAccessibilityWithOptions(
      `${name} ${SPOKEN[kind]}`,
      { queue: true },
    ),
  );
  useEffect(() => {
    if (news !== null) say(news.kind);
  }, [news]);
  return null;
}
