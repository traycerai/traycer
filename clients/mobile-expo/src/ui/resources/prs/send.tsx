import { appendQuoteToDraft } from "@/components/chat/quote/append-quote-to-draft";
import {
  botBehindChat,
  preferredRecipient,
  recipientsInBotOrder,
  taskRecipients,
  type Recipient,
} from "@/components/task-bots/recipients";
import {
  usePrDetailTargetId,
  usePrDetailViewStore,
} from "@/stores/epics/pr-detail-view-store";
import { keepHeldValues } from "@/stores/epics/open-epic/runtime/keep-held-values";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { PrOwnerRef } from "@traycer/protocol/host/pr-schemas";
import { useEffect, useMemo, useRef, useState } from "react";
import { StyleSheet, View } from "react-native";
import type { TaskLive } from "../../../live/directory/task";
import { CreateRefused } from "../../create/creation";
import {
  Chip,
  haptic,
  IconButton,
  MenuButton,
  Symbol,
  toast,
} from "../../parts";
import { useAppearance } from "../../appearance";
import { useNavigator, useStage, type TaskRef } from "../../shell/navigator";
import { createBot } from "../../task/create";
import { failureText } from "../../task/writes";
import { censusOf, useTaskLive } from "./owners";

export interface SendTo {
  readonly recipients: readonly Recipient[];
  /** Whom a tap sends to. Null when the task has nobody to send to. */
  readonly target: Recipient | null;
  /** Leaves the words in the target's draft and stays here. */
  readonly quote: (quote: JsonContent) => void;
  /** Leaves the words in a chat's draft and opens it. Nothing is sent. */
  readonly send: (quote: JsonContent, chatId: string) => void;
  readonly sendToNewBot: (quote: JsonContent) => void;
  readonly creating: boolean;
}

/** Gives an equal list back as the same object, so rows drawn from it stay. */
function steadyRecipients() {
  let held: readonly Recipient[] = [];
  return (next: readonly Recipient[]) => {
    held = keepHeldValues(held, next);
    return held;
  };
}

const sessionHostOf = (live: TaskLive) => live.sessionHostId;
const botOrderOf = (live: TaskLive) => live.botOrder;

/**
 * The person's pick for this pull request comes first, then the chat that made
 * the branch, then the bot behind that chat, then the chat used last.
 */
export function useSendTo(
  task: TaskRef,
  viewKey: string,
  owners: readonly PrOwnerRef[],
): SendTo {
  const navigator = useNavigator();
  const { computer, task: open, recent } = useStage();
  const census = useTaskLive(task, censusOf);
  const sessionHostId = useTaskLive(task, sessionHostOf);
  const botOrder = useTaskLive(task, botOrderOf);
  const chosen = usePrDetailTargetId(viewKey);
  const choose = usePrDetailViewStore((state) => state.setTargetId);
  const [creating, setCreating] = useState(false);
  const [steady] = useState(steadyRecipients);
  const recipients = useMemo(
    () =>
      steady(
        census === null
          ? []
          : recipientsInBotOrder(
              taskRecipients(
                { epicId: task.id, ...census },
                sessionHostId,
                null,
              ),
              botOrder,
            ),
      ),
    [steady, census, sessionHostId, botOrder, task.id],
  );
  const target = preferredRecipient(recipients, [
    chosen,
    ...owners.map((owner) => owner.ownerId),
    ...(census === null
      ? []
      : owners.map((owner) => botBehindChat(census, owner.ownerId))),
    open?.id === task.id ? (recent.at(0)?.id ?? null) : null,
  ]);
  function append(quote: JsonContent, chatId: string) {
    appendQuoteToDraft({ epicId: task.id, chatId }, quote);
  }
  const now: Pick<SendTo, "quote" | "send" | "sendToNewBot"> = {
    quote(quote) {
      if (target === null) return;
      append(quote, target.chatId);
      haptic("selection");
      toast({
        message: `Quoted to ${target.title}`,
        symbol: "text.quote",
        action: {
          label: "Open",
          onPress: () => navigator.openChatId(task, target.chatId, null),
        },
      });
    },
    send(quote, chatId) {
      choose(viewKey, chatId);
      append(quote, chatId);
      haptic("selection");
      navigator.openChatId(task, chatId, null);
    },
    sendToNewBot(quote) {
      if (creating) return;
      setCreating(true);
      createBot(computer, task, null).then(
        (chat) => {
          setCreating(false);
          append(quote, chat.id);
          navigator.openChat(task, chat, null);
        },
        (error: unknown) => {
          setCreating(false);
          toast({
            tone: "error",
            message:
              error instanceof CreateRefused
                ? error.message
                : failureText(error, "Couldn’t create the bot. Try again."),
          });
        },
      );
    },
  };
  const latest = useRef(now);
  useEffect(() => {
    latest.current = now;
  });
  return useMemo(
    () => ({
      recipients,
      target,
      creating,
      quote: (quote) => latest.current.quote(quote),
      send: (quote, chatId) => latest.current.send(quote, chatId),
      sendToNewBot: (quote) => latest.current.sendToNewBot(quote),
    }),
    [recipients, target, creating],
  );
}

export function QuoteButton({
  what,
  to,
  build,
}: {
  /** What is quoted, as in "the description". */
  what: string;
  to: SendTo;
  build: () => JsonContent;
}) {
  return (
    <IconButton
      symbol="text.quote"
      size={15}
      tone="muted"
      disabled={to.target === null}
      label={
        to.target === null
          ? `Quote ${what}`
          : `Quote ${what} to ${to.target.title}`
      }
      onPress={() => to.quote(build())}
    />
  );
}

/** A tap sends to the likely chat. The arrow beside it offers the others. */
export function SendButton({
  to,
  build,
}: {
  to: SendTo;
  build: () => JsonContent;
}) {
  const { colors } = useAppearance();
  const { target } = to;
  return (
    <View style={styles.send}>
      <Chip
        label={
          target !== null
            ? `Send to ${target.title}`
            : to.creating
              ? "Creating…"
              : "Send to New Bot"
        }
        symbol="paperplane"
        onPress={() => {
          if (target === null) to.sendToNewBot(build());
          else to.send(build(), target.chatId);
        }}
      />
      {target !== null && (
        <MenuButton
          title="Send to"
          items={[
            ...to.recipients.map((recipient) => ({
              title: recipient.title,
              symbol:
                recipient.kind === "bot"
                  ? ("face.smiling" as const)
                  : ("arrow.turn.down.right" as const),
              selected: recipient.chatId === target.chatId,
              disabled: !recipient.canReceive,
              onPress: () => to.send(build(), recipient.chatId),
            })),
            {
              title: "New bot",
              symbol: "plus" as const,
              disabled: to.creating,
              onPress: () => to.sendToNewBot(build()),
            },
          ]}
        >
          <View
            accessible
            accessibilityRole="button"
            accessibilityLabel="Send to someone else"
            style={[styles.more, { backgroundColor: colors.fill }]}
          >
            <Symbol
              name="chevron.down"
              size={11}
              weight="semibold"
              color={colors.muted}
            />
          </View>
        </MenuButton>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  send: { flexDirection: "row", alignItems: "center", gap: 6 },
  more: {
    width: 34,
    height: 28,
    borderRadius: 14,
    alignItems: "center",
    justifyContent: "center",
  },
});
