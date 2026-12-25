import { memo } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import { QuotedHeader, ReactionMarks, ReplyNextSteps } from "../cards";
import { useLiveTranscript, useTranscript } from "../context";
import type { ProseItem, ReplyItem } from "../items";
import { messageNow, segmentReader } from "../live";
import { Bubble } from "./Bubble";
import { ReadingChip } from "./ReadingChip";
import { ReplyDelivery } from "./ReplyDelivery";
import { ReplyText } from "./ReplyText";
import { ThreadChips } from "./ThreadChips";

/** What the agent said to the person, as a bubble on the left. */
export const ReplyRow = memo(function ReplyRow({ item }: { item: ReplyItem }) {
  const { chat, hold } = useTranscript();
  const live = useLiveTranscript();
  const { segment, recordId, text, streaming, turn } = item;
  const onHold = (pageY: number) =>
    hold({
      message: messageNow(live, item.message),
      segment,
      author: chat.title,
      text,
      at: item.at,
      reactTo:
        recordId === null ? null : { messageId: recordId, blockId: segment.id },
      pageY,
    });
  return (
    <Bubble
      id={item.key}
      side="received"
      at={item.at}
      joinTop={item.joinTop}
      joinBottom={item.joinBottom}
      faded={false}
      label={null}
      onHold={onHold}
      above={null}
      bare={false}
      under={
        <>
          {item.externalReply !== null && (
            <ReplyDelivery stamp={item.externalReply} />
          )}
          <ReactionMarks message={item.message} segment={segment} />
          {item.nextSteps.length > 0 && (
            <View style={styles.steps}>
              <ReplyNextSteps
                blockId={segment.id}
                steps={item.nextSteps}
                streaming={streaming || turn.running}
              />
            </View>
          )}
          <ReadingChip blockId={segment.id} />
          <ThreadChips anchorId={segment.id} side="received" />
        </>
      }
    >
      <QuotedHeader segment={segment} />
      <ReplyText
        segment={segment}
        text={text}
        streaming={streaming}
        tone="received"
      />
    </Bubble>
  );
});

/** One block of the agent's own prose, across the full width. */
export const ProseRow = memo(function ProseRow({ item }: { item: ProseItem }) {
  const { chat, hold } = useTranscript();
  const live = useLiveTranscript();
  const { segment } = item;
  return (
    <Pressable
      accessible={false}
      delayLongPress={280}
      onLongPress={({ nativeEvent }) => {
        const whole = segmentReader(live, segment.id)() ?? segment;
        hold({
          message: messageNow(live, item.message),
          segment: whole,
          author: chat.title,
          text: whole.kind === "text" ? whole.markdown : item.text,
          at: null,
          reactTo: null,
          pageY: nativeEvent.pageY,
        });
      }}
      style={styles.prose}
    >
      <ReplyText
        segment={segment}
        text={item.text}
        streaming={item.streaming}
        tone="plain"
      />
      {item.externalReply !== null && (
        <ReplyDelivery stamp={item.externalReply} />
      )}
      <ReadingChip blockId={segment.id} />
    </Pressable>
  );
});

const styles = StyleSheet.create({
  steps: { alignSelf: "stretch", marginTop: 4 },
  prose: { paddingTop: 12 },
});
