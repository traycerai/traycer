import { useState } from "react";
import type { ConnectorBotKey } from "@traycer/protocol/environment/connector-bot-settings";
import {
  secondWebhookBindingId,
  type ConnectorWebhook,
  type WebhookStamp,
} from "@traycer/protocol/environment/connector-webhooks";
import type { ChatTriggerProposalRequest } from "@traycer/protocol/host/chat/trigger-proposal";
import { webhookOutcomeOf } from "@/components/task-bots/bot-triggers/webhook/use-webhook-actions";
import { webhookFailure } from "@/components/task-bots/bot-triggers/webhook/webhook-status";
import {
  botConnectorRefusal,
  useBotConnectorViewer,
} from "@/hooks/bot-connectors/bot-connector-settings-read";
import { useBotWebhookWriteMutation } from "@/hooks/bot-connectors/use-bot-webhooks";
import { useHostClientForHostId } from "@/hooks/host/use-host-client-for-host-id";
import { useHostMutation } from "@/hooks/host/use-host-query";
import {
  useHostMethodSchemaVersion,
  useHostSupportsMethod,
} from "@/hooks/host/use-host-supports-method";
import { useWriteSlot } from "@/hooks/use-write-slot";
import { botConnectorMutationKeys } from "@/lib/query-keys";

type Answer = "allow" | "resume" | "dismiss" | "reopen";

/** What an answer made of the card, until the computer has written it down. */
interface Given {
  readonly stamp: WebhookStamp | null;
  readonly failure: string | null;
}

export interface WebhookCardAnswer {
  /** The card with the answer given here, ahead of the computer's copy. */
  readonly stamp: WebhookStamp;
  /** The answer on its way, from its press to what came of it. */
  readonly sending: Answer | null;
  /** Why the last answer changed nothing, on a card that still asks. */
  readonly failure: string | null;
  /**
   * Whether this card's computer takes an answer at all: an older one has no
   * way to be told, and one behind a published copy can't be reached, so
   * nothing is offered that only it could write down.
   */
  readonly settles: boolean;
  /** Whether an answer given here is with the computer or on its way to it. */
  readonly settling: boolean;
  /** Tells the computer the webhook is there, for a card it still asks for. */
  readonly tellSettled: () => Promise<void>;
  /** Whether the answer given here asked for the bot's next webhooks too. */
  readonly askedAlways: boolean;
  /** Adds the webhook, and with `always` the bot's next ones by themselves. */
  readonly allow: (always: boolean) => void;
  readonly resume: (webhook: ConnectorWebhook) => void;
  readonly dismiss: () => void;
  readonly reopen: (() => void) | null;
}

/** A person's answer to a webhook's card, one at a time. */
export function useWebhookCardAnswer(input: {
  readonly bot: ConnectorBotKey;
  /** The chat the card is in: the bot's own, or a thread of it. */
  readonly chatId: string;
  readonly hostId: string;
  readonly publishedCopy: boolean;
  readonly blockId: string;
  readonly stamp: WebhookStamp;
}): WebhookCardAnswer {
  const { bot, blockId, stamp } = input;
  const { bindingId } = stamp;
  const viewer = useBotConnectorViewer();
  // Only a computer that has the call can write a card's answer down.
  const settles =
    useHostSupportsMethod(input.hostId, "chat.triggerProposal") &&
    !input.publishedCopy;
  const version = useHostMethodSchemaVersion(
    input.hostId,
    "chat.triggerProposal",
  );
  const canReopen = settles && version?.major === 1 && version.minor >= 2;
  const slot = useWriteSlot<Answer>();
  // Each observed transition starts a new lifetime, even when another
  // window has brought the same card back to its earlier state.
  const key = JSON.stringify([
    input.hostId,
    blockId,
    bindingId,
    stamp.kind,
    stamp.state,
  ]);
  const [snapshot, setSnapshot] = useState<{
    readonly key: string;
    readonly given: Given | null;
  }>({ key, given: null });
  if (snapshot.key !== key) setSnapshot({ key, given: null });
  const [telling, setTelling] = useState(false);
  // Try again asks for what the answer asked for: an Always allow that could
  // not be written down is still the answer the person gave.
  const [askedAlways, setAskedAlways] = useState(false);
  const write = useBotWebhookWriteMutation(bot);
  const settle = useHostMutation({
    client: useHostClientForHostId(input.hostId),
    method: "chat.triggerProposal",
    mapVariables: (request: ChatTriggerProposalRequest) => request,
    options: {
      mutationKey: botConnectorMutationKeys.proposal(viewer, bot, blockId),
    },
  });
  const tell = (action: ChatTriggerProposalRequest["action"]) =>
    settle.mutateAsync({
      epicId: bot.taskId,
      chatId: input.chatId,
      blockId,
      action,
    });

  const press = (
    kind: Answer,
    send: () => Promise<WebhookStamp | null>,
    failed: (error: unknown) => Given,
  ): void => {
    const release = slot.take(kind);
    if (release === null) return;
    void send()
      .then((next) => ({ stamp: next, failure: null }), failed)
      .then((next) => {
        setSnapshot((latest) =>
          latest === snapshot ? { key, given: next } : latest,
        );
        release();
      });
  };
  // Another window can undo this press before the transcript draws it.
  // Let the transcript alone decide whether an unanswered card is open.
  const changeVerdict = (action: "dismiss" | "reopen"): void =>
    press(
      action,
      async () => {
        const answer = await tell(action);
        const expected = action === "dismiss" ? "dismissed" : "waiting";
        if (answer.kind !== "webhook" || answer.webhook.state !== expected)
          throw new Error("Webhook card did not change");
        return null;
      },
      () => ({
        stamp: null,
        failure:
          action === "dismiss"
            ? "Couldn’t dismiss"
            : "Couldn’t reopen this request",
      }),
    );
  // A refusal gives the word back: the card says it again when it is drawn.
  const tellSettled = (): Promise<void> => {
    setTelling(true);
    return tell("allowed").then(
      () => undefined,
      () => setTelling(false),
    );
  };
  // The webhook is as the person asked whether or not the computer takes this:
  // an older one lacks the call.
  const settled = (): WebhookStamp => {
    if (settles) void tellSettled();
    return {
      ...stamp,
      kind: stamp.kind === "ask" ? "added" : stamp.kind,
      state: "done",
      reason: null,
    };
  };

  const current = snapshot.key === key ? snapshot.given : null;
  const drawn = current?.stamp ?? stamp;
  return {
    stamp:
      slot.holder === "allow"
        ? { ...drawn, state: "adding", reason: null }
        : drawn,
    sending: slot.holder,
    failure: slot.holder === null ? (current?.failure ?? null) : null,
    settles,
    settling: telling,
    tellSettled,
    askedAlways,
    allow: (always) => {
      press(
        "allow",
        async () => {
          setAskedAlways(always);
          const { name, instruction, receiverChatId } = stamp;
          const add = (id: string) => {
            const added = {
              ...bot,
              bindingId: id,
              name,
              instruction,
              receiverChatId,
            };
            return write.mutateAsync({
              op: "webhooks.create",
              write:
                stamp.kind === "no-key"
                  ? { ...added, keyKind: "none" }
                  : { ...added, keyKind: "key", ...(always ? { always } : {}) },
            });
          };
          await add(bindingId).catch((error: unknown) => {
            // Only a refused id is replaced: an add whose answer was lost may
            // have landed, and the same id then gives the same webhook.
            if (botConnectorRefusal(error) !== "not_found") throw error;
            return add(secondWebhookBindingId(bindingId));
          });
          return settled();
        },
        (error) => ({
          stamp: {
            ...stamp,
            state: "failed",
            reason: isOutage(error) ? "no connection" : null,
          },
          failure: null,
        }),
      );
    },
    resume: ({ updatedAt }) =>
      press(
        "resume",
        async () => {
          await write.mutateAsync({
            op: "bindings.state",
            write: { ...bot, bindingId, paused: false, updatedAt },
          });
          return settled();
        },
        (error) => ({
          stamp,
          failure: webhookFailure("Couldn’t resume", isOutage(error)),
        }),
      ),
    reopen: canReopen ? () => changeVerdict("reopen") : null,
    dismiss: () => changeVerdict("dismiss"),
  };
}

function isOutage(error: unknown): boolean {
  return webhookOutcomeOf(error) === "offline";
}
