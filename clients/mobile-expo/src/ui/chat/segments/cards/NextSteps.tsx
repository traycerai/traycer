import { setStringAsync } from "expo-clipboard";
import { memo, useState } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import { extractPlainTextFromComposerJSONContent } from "@traycer/protocol/common/composer-plain-text";
import type { ChatSessionState } from "@/stores/chats/chat-session-store";
import { AppText, haptic, MenuButton, Symbol, toast } from "../../../parts";
import { useTranscript, useTranscriptState } from "../context";
import { useCardControl } from "./clearance";
import { commit, refused, useCardColors } from "./kit";
import { useChatState, useSession } from "./session";

type Messages = ChatSessionState["messages"];
const sent = new WeakMap<Messages, ReadonlyMap<string, number>>();

/** When a person last sent each text, read once per message list. */
function lastSent(messages: Messages): ReadonlyMap<string, number> {
  const known = sent.get(messages);
  if (known !== undefined) return known;
  const times = new Map<string, number>();
  for (const message of messages) {
    if (message.role !== "user") continue;
    const text = extractPlainTextFromComposerJSONContent(
      message.message.content,
    ).trim();
    const before = times.get(text);
    if (text !== "" && (before === undefined || message.timestamp > before))
      times.set(text, message.timestamp);
  }
  sent.set(messages, times);
  return times;
}

/**
 * What the person may answer a reply with, as buttons. A tap sends the words
 * as their own message; a step they have sent stays dim.
 */
export const ReplyNextSteps = memo(function ReplyNextSteps({
  blockId,
  steps,
}: {
  blockId: string;
  steps: readonly string[];
  streaming: boolean;
}) {
  const session = useSession();
  const { canAct } = useTranscriptState();
  const [tapped, setTapped] = useState<ReadonlySet<string>>(() => new Set());
  const taken = useChatState(
    session,
    (state) => stepsTaken(state.messages, blockId, steps),
    "",
  );
  return (
    <View style={styles.steps}>
      {steps.map((step, index) => (
        <Step
          key={step}
          text={step}
          used={tapped.has(step) || taken[index] === "1"}
          disabled={!canAct}
          onSent={() => setTapped(new Set([...tapped, step]))}
        />
      ))}
    </View>
  );
});

const replied = new WeakMap<Messages[number], ReadonlyMap<string, number>>();

function replyTime(messages: Messages, blockId: string): number | null {
  for (const message of messages) {
    if (message.role !== "assistant") continue;
    let times = replied.get(message);
    if (times === undefined) {
      times = new Map(
        message.blocks.flatMap((block) =>
          block.type === "tool_call"
            ? [[block.blockId, block.startedAt ?? block.timestamp] as const]
            : [],
        ),
      );
      replied.set(message, times);
    }
    const at = times.get(blockId);
    if (at !== undefined) return at;
  }
  return null;
}

/** Which steps were sent after the reply that offered them: `1` or `0` each. */
function stepsTaken(
  messages: Messages,
  blockId: string,
  steps: readonly string[],
): string {
  const repliedAt = replyTime(messages, blockId);
  if (repliedAt === null) return "";
  const times = lastSent(messages);
  return steps
    .map((step) => ((times.get(step.trim()) ?? 0) > repliedAt ? "1" : "0"))
    .join("");
}

function Step({
  text,
  used,
  disabled,
  onSent,
}: {
  text: string;
  used: boolean;
  disabled: boolean;
  onSent: () => void;
}) {
  const { sendStep } = useTranscript();
  const colors = useCardColors();
  const control = useCardControl();
  const off = used || disabled;
  const copy = () => {
    void setStringAsync(text).then(
      () => haptic("success"),
      () => toast({ message: "Couldn’t copy.", tone: "error" }),
    );
  };
  return (
    <View ref={control} style={[styles.step, { backgroundColor: colors.fill }]}>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ disabled: off, selected: used }}
        accessibilityLabel={text}
        accessibilityHint={used ? "Already sent" : "Sends this as your message"}
        accessibilityActions={[{ name: "copy", label: "Copy" }]}
        onAccessibilityAction={copy}
        disabled={off}
        onPress={() => {
          if (sendStep(text)) {
            commit();
            onSent();
          } else refused();
        }}
        style={({ pressed }) => [
          styles.words,
          off && styles.off,
          pressed && styles.dim,
        ]}
      >
        <Symbol
          name={used ? "checkmark" : "arrow.turn.down.right"}
          size={14}
          color={used ? colors.muted : colors.link}
          weight="semibold"
        />
        <AppText kind="callout" style={styles.text}>
          {text}
        </AppText>
      </Pressable>
      <MenuButton
        items={[{ title: "Copy", symbol: "doc.on.doc", onPress: copy }]}
        style={styles.more}
      >
        <View
          accessibilityRole="button"
          accessibilityLabel="More"
          style={styles.moreFace}
        >
          <Symbol name="ellipsis" size={14} color={colors.muted} />
        </View>
      </MenuButton>
    </View>
  );
}

const styles = StyleSheet.create({
  steps: { gap: 6 },
  step: {
    flexDirection: "row",
    alignItems: "center",
    borderRadius: 18,
    borderCurve: "continuous",
  },
  words: {
    flex: 1,
    minHeight: 48,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingLeft: 14,
    paddingVertical: 12,
  },
  text: { flex: 1 },
  more: { alignSelf: "stretch" },
  moreFace: {
    width: 44,
    flex: 1,
    minHeight: 44,
    alignItems: "center",
    justifyContent: "center",
  },
  off: { opacity: 0.45 },
  dim: { opacity: 0.55 },
});
