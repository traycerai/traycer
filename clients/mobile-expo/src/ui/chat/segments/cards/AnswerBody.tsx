import { memo, type ReactNode } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import { outcomeLook } from "@/components/chat/segments/request-look";
import { settledAnswerLines } from "@/components/chat/segments/request-question-values";
import type { ChatMessage } from "@/stores/composer/chat-store";
import { useCourierGroupChat } from "@/stores/courier/courier-group-chat-store";
import { AppText, Symbol } from "../../../parts";
import { useTranscript } from "../context";
import { requestIdOfAnswerMessage } from "../request-answer-id";
import type { Side } from "../rows/Bubble";
import { type Ink, useInk } from "../rows/ink";
import { dayWord } from "./placements";
import { type RecordedRequest, useRecordedRequest } from "./recorded";

const kinds = {
  question: "Question",
  permission: "Permission",
  secret: "Secret",
} as const;

/**
 * Someone's answer to a request, in a bubble of their own: a link up to what
 * was asked, then their words, never the words written for the agent.
 */
export const RequestAnswerBody = memo(function RequestAnswerBody({
  message,
  side,
}: {
  message: ChatMessage;
  /** Where its bubble stands. The reader's own answer is `"sent"`. */
  side: Side;
}) {
  const { chat, goTo } = useTranscript();
  // Until the request is loaded, an answer in a shared chat may be anyone's.
  const shared = useCourierGroupChat(chat.id);
  const ink = useInk(side);
  const recorded = useRecordedRequest(
    requestIdOfAnswerMessage(message.id) ?? "",
  );
  if (recorded === null)
    return (
      <Quiet ink={ink}>
        {side === "sent" && !shared
          ? "Your answer to an earlier request"
          : "An answer to an earlier request"}
      </Quiet>
    );
  const { blockId, kind, askedAt } = recorded;
  return (
    <View style={styles.body}>
      <Pressable
        accessibilityRole="link"
        hitSlop={8}
        onPress={() => goTo({ kind: "block", blockId })}
        style={({ pressed }) => [
          styles.link,
          { borderColor: ink.line },
          pressed && styles.dim,
        ]}
      >
        <Symbol name="arrow.up" size={11} color={ink.quiet} />
        <Quiet
          ink={ink}
        >{`${kinds[kind]} from ${dayWord(askedAt, Date.now())}`}</Quiet>
      </Pressable>
      <Words recorded={recorded} ink={ink} />
    </View>
  );
});

function Words({
  recorded,
  ink,
}: {
  recorded: RecordedRequest;
  ink: Ink;
}): ReactNode {
  const { settlement } = recorded;
  const { verdict } = outcomeLook(settlement.outcome);
  switch (recorded.kind) {
    case "question": {
      const lines = settledAnswerLines(recorded.input, settlement);
      if (settlement.outcome === "answered")
        return lines.map((line) => (
          <View key={line.key}>
            <Quiet ink={ink}>{line.asked}</Quiet>
            <Said ink={ink}>{line.answer}</Said>
          </View>
        ));
      return (
        <View>
          {lines.map((line) => (
            <Quiet key={line.key} ink={ink}>
              {line.asked}
            </Quiet>
          ))}
          <Said ink={ink}>{verdict}</Said>
        </View>
      );
    }
    case "permission":
      return (
        <View style={styles.lines}>
          <Said ink={ink}>{verdict}</Said>
          <Name ink={ink} text={recorded.subject} />
          {settlement.note === null || settlement.note === "" ? null : (
            <Said ink={ink}>{settlement.note}</Said>
          )}
        </View>
      );
    case "secret":
      return (
        <View style={styles.lines}>
          <Said ink={ink}>
            {settlement.outcome === "provided" ? "Saved" : verdict}
          </Said>
          <Name ink={ink} text={recorded.name} />
        </View>
      );
  }
}

function Said({ ink, children }: { ink: Ink; children: string }) {
  return (
    <AppText kind="body" selectable style={{ color: ink.text }}>
      {children}
    </AppText>
  );
}

function Quiet({ ink, children }: { ink: Ink; children: string }) {
  return (
    <AppText kind="footnote" style={{ color: ink.quiet }}>
      {children}
    </AppText>
  );
}

function Name({ ink, text }: { ink: Ink; text: string }) {
  return (
    <AppText
      kind="footnote"
      numberOfLines={3}
      style={[styles.mono, { color: ink.quiet }]}
    >
      {text}
    </AppText>
  );
}

const styles = StyleSheet.create({
  body: { gap: 8 },
  link: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingBottom: 6,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  lines: { gap: 3 },
  mono: { fontFamily: "Menlo" },
  dim: { opacity: 0.55 },
});
