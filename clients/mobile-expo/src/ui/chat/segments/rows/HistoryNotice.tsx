import { memo, useLayoutEffect } from "react";
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  View,
  type LayoutChangeEvent,
} from "react-native";
import { useKeyboardState } from "react-native-keyboard-controller";
import { chatNoun } from "@/lib/display-title";
import { useHostRunsOlderTraycer } from "@/lib/bots-in-tasks/older-computer";
import { useAppearance } from "../../../appearance";
import { AppText, Symbol } from "../../../parts";
import { titleKind } from "../../composer/access";
import type { TaskPeople } from "../../task-people";
import { usePublishedChat, useTranscript } from "../context";
import { useHistoryFact } from "../old-history";
import { useSession } from "../work/session";

/**
 * Says under the header that the chat's messages from before bots in tasks
 * could not be told apart. Out of the way while the person types.
 */
export const HistoryNotice = memo(function HistoryNotice({
  people,
  top,
  onHeight,
}: {
  people: TaskPeople;
  top: number;
  /** The room it takes over the messages, 0 when there is nothing to say. */
  onHeight: (height: number) => void;
}) {
  const { computer, chat, thread } = useTranscript();
  const { colors } = useAppearance();
  const state = useHistoryFact(people)?.state ?? null;
  const loaded = useSession((session) => session.snapshotLoaded) ?? false;
  const shown = loaded && (state === "pending" || state === "unavailable");
  useLayoutEffect(() => {
    if (!shown) onHeight(0);
  }, [onHeight, shown]);

  const published = usePublishedChat() !== null;
  const typing = useKeyboardState(({ isVisible }) => isVisible);
  const olderComputer = useHostRunsOlderTraycer(computer.remote?.hostId ?? "");
  const factSupported = useSession(
    (session) => session.historyFactProtocolSupported,
  );
  const retrying =
    useSession((session) => session.retryingHistoryFromRevision) !== null;
  if (!shown) return null;

  const noun = chatNoun(titleKind(chat));
  const older = !published && (olderComputer || factSupported === false);
  const canRetry = state === "pending" && !older && !published;
  const retry = () => {
    const session = thread()?.session.store.getState();
    if (session === undefined) return;
    if (session.history !== null && session.connectionStatus === "open")
      session.retryHistoryBackfill();
    else session.retryKeepingTranscript();
  };
  const text =
    state === "unavailable"
      ? `Couldn’t verify this ${noun}’s earlier history. Its messages stay readable here, and it can’t be forked or cloned.`
      : older
        ? `Couldn’t confirm this ${noun}’s earlier history because ${computer.name || "its computer"} runs an older Traycer. Update Traycer there.`
        : `Couldn’t confirm this ${noun}’s earlier history yet.`;
  return (
    <View
      pointerEvents={typing ? "none" : "box-none"}
      accessibilityElementsHidden={typing}
      onLayout={({ nativeEvent }: LayoutChangeEvent) =>
        onHeight(nativeEvent.layout.height)
      }
      style={[styles.place, { top }, typing && styles.away]}
    >
      <View
        style={[
          styles.card,
          { backgroundColor: colors.card, borderColor: colors.border },
        ]}
      >
        <Symbol
          name="exclamationmark.triangle"
          size={14}
          color={colors.notice}
        />
        <AppText kind="footnote" style={styles.text}>
          {text}
        </AppText>
        {canRetry && (
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ disabled: retrying, busy: retrying }}
            disabled={retrying}
            hitSlop={12}
            onPress={retry}
            style={({ pressed }) => [
              styles.retry,
              (pressed || retrying) && styles.pressed,
            ]}
          >
            <AppText
              kind="footnote"
              weight="600"
              style={{ color: colors.accent }}
            >
              Try again
            </AppText>
            {retrying && <ActivityIndicator size="small" />}
          </Pressable>
        )}
      </View>
    </View>
  );
});

const styles = StyleSheet.create({
  place: {
    position: "absolute",
    left: 0,
    right: 0,
    paddingHorizontal: 14,
    paddingTop: 6,
  },
  away: { opacity: 0 },
  card: {
    flexDirection: "row",
    alignItems: "center",
    gap: 9,
    paddingHorizontal: 13,
    paddingVertical: 10,
    borderRadius: 14,
    borderCurve: "continuous",
    borderWidth: StyleSheet.hairlineWidth,
  },
  text: { flex: 1 },
  retry: { flexDirection: "row", alignItems: "center", gap: 6 },
  pressed: { opacity: 0.5 },
});
