import { memo, useMemo } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import { a2aSendDeliveryView } from "@/components/chat/segments/a2a-send-delivery";
import { a2aSendRefusalSentence } from "@/components/chat/segments/a2a-send-refusal";
import { summarizeTraycerNotice } from "@/lib/chat/traycer-notice-text";
import { formatMessageTime } from "@/lib/relative-time";
import { collapseToSingleLine } from "@/lib/text/format-single-line";
import type {
  ChatMessage,
  ToolSegment,
  TraycerNotice,
} from "@/stores/composer/chat-store";
import { peerSenderTitle } from "@traycer/protocol/agent/agent-sender-reservation";
import { isSendToPerson } from "@traycer/protocol/persistence/chat-transcript/person-message";
import type { AgentMessageSend } from "@traycer/protocol/persistence/epic/content-blocks";
import { useAppearance } from "../../../appearance";
import { AppText, Symbol } from "../../../parts";
import { plainText } from "../../parse-markdown";
import { CopyButton, Line, More, Note, Output, Prose, Rail } from "./parts";
import { usePeer } from "./peer";
import { endedState, toolState } from "./state";
import { useOpen } from "./store";

function shortId(id: string): string {
  return `${id.slice(0, 8)}…`;
}

function Time({ at }: { at: number }) {
  return (
    <AppText kind="footnote" tone="muted">
      {formatMessageTime(at, Date.now())}
    </AppText>
  );
}

/** On a closed row the words would take the room of the name. */
function ReplyExpected() {
  const { colors } = useAppearance();
  return (
    <View accessibilityLabel="Reply expected">
      <Symbol name="arrowshape.turn.up.left" size={12} color={colors.muted} />
    </View>
  );
}

/** Two lines of a message under its closed row. */
function Peek({ text, onPress }: { text: string; onPress: () => void }) {
  const opening = useMemo(
    () => collapseToSingleLine(plainText(text.slice(0, 600))),
    [text],
  );
  return (
    <Pressable
      accessible={false}
      onPress={onPress}
      style={({ pressed }) => [styles.peek, pressed && styles.pressed]}
    >
      <AppText kind="subhead" tone="muted" numberOfLines={2}>
        {opening}
      </AppText>
    </Pressable>
  );
}

function MessageText({
  title,
  text,
  replyExpected,
  onOpen,
}: {
  title: string;
  text: string;
  replyExpected: boolean;
  onOpen: (() => void) | null;
}) {
  return (
    <View style={styles.message}>
      {replyExpected ? <Note>Reply expected</Note> : null}
      <Prose title={title} text={text} />
      <View style={styles.doors}>
        {onOpen === null ? (
          <View />
        ) : (
          <More label="Open agent" onPress={onOpen} />
        )}
        <CopyButton label="Copy message" text={text} />
      </View>
    </View>
  );
}

/** A message this agent sent to another agent. */
export const SentMessage = memo(function SentMessage({
  segment,
  send,
}: {
  segment: ToolSegment;
  send: AgentMessageSend;
}) {
  const [open, toggle] = useOpen(segment.id);
  const receipt = segment.agentMessageReceipt;
  const {
    found,
    mark,
    name,
    open: go,
  } = usePeer(
    receipt?.receiverAgentId ?? send.receiverAgentId,
    receipt === null
      ? null
      : { direction: "sent", messageId: receipt.messageId },
  );
  const toPerson = isSendToPerson(send);
  const refusal = a2aSendRefusalSentence(segment.error);
  const failed = toolState(segment) === "failed" && refusal === null;
  const delivery =
    segment.agentMessageDelivery === null || failed
      ? null
      : a2aSendDeliveryView(segment.agentMessageDelivery, null);
  const title = toPerson
    ? "Message to you"
    : `To ${name ?? shortId(send.receiverAgentId)}`;
  // Only a chat has a transcript that holds the message it was given.
  const there =
    receipt !== null &&
    found?.surface === "gui" &&
    found.agentId === receipt.receiverAgentId
      ? ({ kind: "message", messageId: receipt.messageId } as const)
      : null;
  return (
    <View>
      <Line
        symbol="arrow.up.right"
        mark={failed ? undefined : mark}
        title={title}
        state={
          failed
            ? "failed"
            : segment.isStreaming
              ? "running"
              : endedState(segment.endState, false)
        }
        figures={
          delivery?.tone === "undelivered" ? (
            <AppText kind="footnote" tone="error">
              Not delivered
            </AppText>
          ) : (
            <>
              {send.expectReply && !open ? <ReplyExpected /> : null}
              <Time at={segment.startedAt} />
            </>
          )
        }
        open={open}
        onPress={toggle}
      >
        <MessageText
          title={title}
          text={send.message}
          replyExpected={send.expectReply}
          onOpen={go === null ? null : () => go(there)}
        />
        {failed && segment.error !== null ? (
          <Output label="Error" text={segment.error} failed truncated={false} />
        ) : null}
      </Line>
      {open ? null : <Peek text={send.message} onPress={toggle} />}
      {refusal === null && delivery === null ? null : (
        <View style={styles.peek}>
          <Note>{refusal ?? delivery?.note ?? ""}</Note>
        </View>
      )}
    </View>
  );
});

/** A message from a worker, a bot or a thread, or notices from Traycer. */
export const AgentMessage = memo(function AgentMessage({
  message,
}: {
  message: ChatMessage;
}) {
  if (message.traycerNotices !== undefined)
    return <Notices id={message.id} notices={message.traycerNotices} />;
  return <ReceivedMessage message={message} />;
});

function ReceivedMessage({ message }: { message: ChatMessage }) {
  const [open, toggle] = useOpen(message.id);
  const { agentMessage, agentSenderInfo, content } = message;
  const senderId = agentSenderInfo?.agentId ?? "";
  const {
    found,
    mark,
    name: known,
    open: go,
  } = usePeer(senderId, {
    direction: "received",
    messageId: message.id,
  });
  const name =
    known ??
    peerSenderTitle(agentMessage?.senderTitle ?? null) ??
    peerSenderTitle(agentSenderInfo?.senderTitle ?? null) ??
    shortId(senderId);
  const replyExpected =
    agentMessage?.reply.expectsReply ?? agentSenderInfo?.expectReply ?? false;
  return (
    <View>
      <Line
        symbol="arrow.down.left"
        mark={mark}
        title={`From ${name}`}
        figures={
          message.statusLabel === null ? (
            <>
              {replyExpected && !open ? <ReplyExpected /> : null}
              <Time at={message.sentAt ?? message.createdAt} />
            </>
          ) : (
            <AppText kind="footnote" tone="muted">
              {message.statusLabel}
            </AppText>
          )
        }
        open={open}
        onPress={toggle}
      >
        <MessageText
          title={`From ${name}`}
          text={content}
          replyExpected={replyExpected}
          onOpen={
            go === null
              ? null
              : () =>
                  go(
                    found?.surface === "gui"
                      ? { kind: "receipt", messageId: message.id }
                      : null,
                  )
          }
        />
      </Line>
      {open ? null : <Peek text={content} onPress={toggle} />}
    </View>
  );
}

function Notices({
  id,
  notices,
}: {
  id: string;
  notices: readonly TraycerNotice[];
}) {
  const [open, toggle] = useOpen(id);
  if (notices.length === 1) return <NoticeLine notice={notices[0]} />;
  const agents = notices.map(({ text }) => summarizeTraycerNotice(text).agent);
  return (
    <Line
      symbol="info.circle"
      title={
        agents.includes(null)
          ? `${notices.length} notices from Traycer`
          : `${notices.length} agent updates`
      }
      figures={<Time at={notices[notices.length - 1].sentAt} />}
      open={open}
      onPress={toggle}
    >
      <Rail>
        {notices.map((notice) => (
          <NoticeLine key={notice.id} notice={notice} />
        ))}
      </Rail>
    </Line>
  );
}

function NoticeLine({ notice }: { notice: TraycerNotice }) {
  const [open, toggle] = useOpen(notice.id);
  const { agent, what } = summarizeTraycerNotice(notice.text);
  const { mark, name: known } = usePeer(agent?.id ?? null, null);
  const name =
    agent === null
      ? "From Traycer"
      : (known ?? peerSenderTitle(agent.title) ?? shortId(agent.id));
  return (
    <Line
      symbol="info.circle"
      mark={mark}
      title={name}
      detail={what}
      figures={<Time at={notice.sentAt} />}
      open={open}
      onPress={toggle}
    >
      <Prose title={name} text={notice.text} />
    </Line>
  );
}

const styles = StyleSheet.create({
  peek: { paddingLeft: 25, paddingBottom: 8 },
  pressed: { opacity: 0.5 },
  message: { gap: 4 },
  doors: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
});
