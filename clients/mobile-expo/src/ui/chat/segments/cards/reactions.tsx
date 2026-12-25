import { memo, type ReactNode } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import {
  type PersonReactionEmoji,
  personReactionContent,
} from "@traycer/protocol/host/courier/person-reaction";
import {
  courierSendKey,
  sendRecordIdOf,
  VIEWER_REACTION_KEY,
} from "@/components/courier/courier-reaction-pairing";
import {
  COURIER_REACTION_EMOJI,
  courierReactionName,
} from "@/components/courier/courier-reactions";
import { hostServesPersonReactions } from "@/components/courier/courier-reaction-gate";
import type { ChatMessage, MessageSegment } from "@/stores/composer/chat-store";
import { haptic, toast } from "../../../parts";
import { Surface } from "../../Chrome";
import {
  useTranscript,
  useTranscriptReactions,
  useTranscriptState,
} from "../context";
import { useCardColors } from "./kit";
import { useViewerId } from "./people";

/**
 * The reactions under a bubble: the bot's on the person's message, or
 * everyone's on one of the bot's replies, where a tap on your own takes it
 * back.
 */
export const ReactionMarks = memo(function ReactionMarks({
  message,
  segment,
}: {
  message: ChatMessage;
  segment: MessageSegment | null;
}) {
  return segment === null ? (
    <BotMark messageId={message.persistentMessageId ?? message.id} />
  ) : (
    <ReplyMarks
      recordId={sendRecordIdOf(
        message.persistentMessageId,
        message.sendRecordIds,
        segment.id,
      )}
      blockId={segment.id}
    />
  );
});

function BotMark({ messageId }: { messageId: string }) {
  const { chat } = useTranscript();
  const emoji = useTranscriptReactions().botReactionByMessageId.get(messageId);
  if (emoji === undefined) return null;
  return (
    <View style={styles.marks}>
      <Mark
        emoji={emoji}
        label={`${chat.title} reacted with ${courierReactionName(emoji)}`}
        own={false}
        pending={false}
        remove={null}
      />
    </View>
  );
}

function ReplyMarks({
  recordId,
  blockId,
}: {
  recordId: string | null;
  blockId: string;
}) {
  const { computer, thread } = useTranscript();
  const { canAct } = useTranscriptState();
  const viewerId = useViewerId();
  const { personReactionsBySend, pendingReactionsBySend, personNames } =
    useTranscriptReactions();
  if (recordId === null) return null;
  const key = courierSendKey(recordId, blockId);
  const people = personReactionsBySend.get(key);
  if (people === undefined || people.size === 0) return null;
  const isMine = (userId: string) =>
    userId === VIEWER_REACTION_KEY || userId === viewerId;
  const entries = [...people];
  const mine = entries.findLast(([userId]) => isMine(userId));
  const hostId = computer.remote?.hostId;
  const mayRemove =
    canAct && hostId !== undefined && hostServesPersonReactions(hostId);

  const remove = () => {
    const live = thread();
    if (live === null) return;
    haptic("tap");
    const failed = (reason: string) =>
      toast({ message: reason, tone: "error" });
    live
      .sendContent(
        personReactionContent({
          onMessageId: recordId,
          onBlockId: blockId,
          emoji: null,
        }),
      )
      .then(
        (refusal) => refusal !== null && failed(refusal.reason),
        () => failed("Couldn’t take that reaction back."),
      );
  };

  return (
    <View style={styles.marks}>
      {mine === undefined ? null : (
        <Mark
          emoji={mine[1]}
          label={`You reacted with ${courierReactionName(mine[1])}`}
          own
          pending={pendingReactionsBySend.get(key)?.has(mine[0]) === true}
          remove={mayRemove ? remove : null}
        />
      )}
      {entries
        .filter(([userId]) => !isMine(userId))
        .map(([userId, emoji]) => (
          <Mark
            key={userId}
            emoji={emoji}
            label={`${personNames.get(userId) ?? "Someone"} reacted with ${courierReactionName(emoji)}`}
            own={false}
            pending={false}
            remove={null}
          />
        ))}
    </View>
  );
}

function Mark({
  emoji,
  label,
  own,
  pending,
  remove,
}: {
  emoji: PersonReactionEmoji;
  label: string;
  own: boolean;
  pending: boolean;
  remove: (() => void) | null;
}): ReactNode {
  const colors = useCardColors();
  const fill = own ? (colors.dark ? "#0a84ff3d" : "#007aff24") : colors.fill;
  return (
    <Pressable
      accessible
      accessibilityRole={remove === null ? "image" : "button"}
      accessibilityLabel={pending ? `${label}, sending` : label}
      accessibilityHint={remove === null ? undefined : "Takes it back"}
      disabled={remove === null}
      hitSlop={{ top: 10, bottom: 10, left: 3, right: 3 }}
      onPress={remove ?? undefined}
      style={({ pressed }) => [
        styles.mark,
        { backgroundColor: fill },
        (pending || pressed) && styles.dim,
      ]}
    >
      <Text style={styles.emoji}>{emoji}</Text>
    </Pressable>
  );
}

/** The six reactions over a held reply. `own` is the one already given. */
export function ReactionPicker({
  own,
  onPick,
}: {
  own: string | null;
  onPick: (emoji: PersonReactionEmoji) => void;
}) {
  const colors = useCardColors();
  return (
    <Surface style={styles.picker}>
      {COURIER_REACTION_EMOJI.map((emoji) => {
        const chosen = emoji === own;
        const name = courierReactionName(emoji);
        return (
          <Pressable
            key={emoji}
            accessibilityRole="button"
            accessibilityState={{ selected: chosen }}
            accessibilityLabel={
              chosen
                ? `You reacted with ${name}. Remove`
                : name.charAt(0).toUpperCase() + name.slice(1)
            }
            onPress={() => {
              haptic("tap");
              onPick(emoji);
            }}
            style={({ pressed }) => [
              styles.choice,
              chosen && {
                backgroundColor: colors.dark ? "#ffffff29" : "#0000001a",
              },
              pressed && styles.dim,
            ]}
          >
            <Text style={styles.choiceEmoji}>{emoji}</Text>
          </Pressable>
        );
      })}
    </Surface>
  );
}

const styles = StyleSheet.create({
  marks: { flexDirection: "row", flexWrap: "wrap", gap: 5, marginTop: 4 },
  mark: {
    minWidth: 34,
    height: 26,
    borderRadius: 13,
    paddingHorizontal: 8,
    alignItems: "center",
    justifyContent: "center",
  },
  emoji: { fontSize: 14, lineHeight: 18 },
  dim: { opacity: 0.5 },
  picker: { flexDirection: "row", padding: 5, borderRadius: 27, gap: 2 },
  choice: {
    width: 44,
    height: 44,
    borderRadius: 22,
    alignItems: "center",
    justifyContent: "center",
  },
  choiceEmoji: { fontSize: 26, lineHeight: 32 },
});
