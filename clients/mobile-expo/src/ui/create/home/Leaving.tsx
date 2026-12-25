import type { JsonContent } from "@traycer/protocol/common/registry";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Keyboard, ScrollView, StyleSheet, View } from "react-native";
import Animated, { FadeIn } from "react-native-reanimated";
import type { ComputerClient, Thread } from "../../../client";
import { useAppearance } from "../../appearance";
import { useBubbleColor } from "../../chat/segments/rows/Bubble";
import { useInk } from "../../chat/segments/rows/ink";
import { AppText } from "../../parts";
import { useNavigator } from "../../shell/navigator";
import { DraftWords } from "../drafts/DraftWords";
import { openLanded, type Landed } from "./landed";

/** The longest a new chat is waited for before its page opens without it. */
const WARM_MS = 1_500;

interface Leaving {
  readonly draftId: string;
  readonly content: JsonContent;
  /** The task exists, and its draft is gone. */
  readonly made: boolean;
}

/** The start page's own part in a Send: from the press to the chat. */
export interface Departure {
  /** The message to show in place of the start page, or null. */
  readonly shown: JsonContent | null;
  readonly begin: (draftId: string, content: JsonContent) => void;
  /** Nothing was made, or nobody answered: the start page is back. */
  readonly stop: () => void;
  /** Opens the chat, read ahead through `client`. */
  readonly arrive: (landed: Landed, client: ComputerClient) => Promise<void>;
}

export function useDeparture(
  servingHostId: string | null,
  draftId: string | null,
): Departure {
  const navigator = useNavigator();
  const [leaving, setLeaving] = useState<Leaving | null>(null);
  const here = useRef(false);
  useEffect(() => {
    here.current = true;
    return () => {
      here.current = false;
    };
  }, []);
  const begin = useCallback((from: string, content: JsonContent) => {
    Keyboard.dismiss();
    setLeaving({ draftId: from, content, made: false });
  }, []);
  const stop = useCallback(() => setLeaving(null), []);
  const arrive = useCallback(
    async (landed: Landed, client: ComputerClient) => {
      if (!landed.watched) {
        setLeaving(null);
        openLanded(navigator, servingHostId, landed);
        return;
      }
      setLeaving((now) => (now === null ? null : { ...now, made: true }));
      const thread = await readAhead(client, landed);
      openLanded(navigator, servingHostId, {
        ...landed,
        watched: here.current,
      });
      setLeaving(null);
      // Closed, the chat stays warm for the page that opens it now.
      thread?.close();
    },
    [navigator, servingHostId],
  );
  const shown =
    leaving !== null && (leaving.made || leaving.draftId === draftId)
      ? leaving.content
      : null;
  return useMemo(
    () => ({ shown, begin, stop, arrive }),
    [shown, begin, stop, arrive],
  );
}

/** Opens a chat before its page does, so the page has its messages at once. */
async function readAhead(
  client: ComputerClient,
  { task, chat }: Landed,
): Promise<Thread | null> {
  let thread: Thread;
  try {
    thread = client.open(task.id, chat.id);
  } catch {
    // The connection is gone. The chat's page says so itself.
    return null;
  }
  const { store } = thread.session;
  await new Promise<void>((resolve) => {
    const finish = () => {
      clearTimeout(timer);
      stop();
      resolve();
    };
    const look = () => {
      if (store.getState().snapshotLoaded) finish();
    };
    const timer = setTimeout(finish, WARM_MS);
    const stop = store.subscribe(look);
    look();
  });
  return thread;
}

/** The sent message where the chat will show it, while its task is made. */
export function LeavingMessage({ content }: { content: JsonContent }) {
  const { colors } = useAppearance();
  const backgroundColor = useBubbleColor("sent");
  const { text, quiet } = useInk("sent");
  return (
    <Animated.View
      entering={FadeIn.duration(160)}
      accessibilityViewIsModal
      style={[StyleSheet.absoluteFill, { backgroundColor: colors.background }]}
    >
      <ScrollView contentContainerStyle={styles.page}>
        <View style={[styles.bubble, { backgroundColor }]}>
          <DraftWords
            content={content}
            fallback=""
            lines={null}
            ink={{ text, quiet, chip: text }}
          />
        </View>
        <AppText
          kind="subhead"
          tone="muted"
          accessibilityLiveRegion="polite"
          style={styles.status}
        >
          Creating your task…
        </AppText>
      </ScrollView>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  page: { paddingHorizontal: 14, paddingTop: 56, paddingBottom: 24, gap: 14 },
  bubble: {
    alignSelf: "flex-end",
    maxWidth: "86%",
    minHeight: 41,
    gap: 4,
    borderRadius: 21,
    borderBottomRightRadius: 14,
    borderCurve: "continuous",
    paddingHorizontal: 14,
    paddingVertical: 8.5,
    justifyContent: "center",
  },
  status: { paddingHorizontal: 4 },
});
