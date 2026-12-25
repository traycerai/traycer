import { useState } from "react";
import type { ConnectorBotKey } from "@traycer/protocol/environment/connector-bot-settings";
import type {
  ConnectorWebhook,
  WebhookStamp,
} from "@traycer/protocol/environment/connector-webhooks";
import type { ChatTriggerProposalRequest } from "@traycer/protocol/host/chat/trigger-proposal";
import { useLiveFlag } from "@/components/settings/environment/configuration-source";
import { webhookOutcomeOf } from "@/components/task-bots/bot-triggers/webhook/use-webhook-actions";
import { webhookFailure } from "@/components/task-bots/bot-triggers/webhook/webhook-status";
import { useBotConnectorViewer } from "@/hooks/bot-connectors/bot-connector-settings-read";
import { useBotWebhookWriteMutation } from "@/hooks/bot-connectors/use-bot-webhooks";
import { useHostClientForHostId } from "@/hooks/host/use-host-client-for-host-id";
import { useHostMutation } from "@/hooks/host/use-host-query";
import { useWriteSlot } from "@/hooks/use-write-slot";
import { botConnectorMutationKeys } from "@/lib/query-keys";

type Answer = "allow" | "resume" | "dismiss";

/** What an answer made of the card, until the computer has written it down. */
interface Given {
  /** The card as it was answered; the computer's next word replaces this. */
  readonly over: string;
  readonly stamp: WebhookStamp;
  readonly failure: string | null;
}

export interface WebhookCardAnswer {
  /** The card with the answer given here, ahead of the computer's copy. */
  readonly stamp: WebhookStamp;
  /** The answer on its way, from its press to what came of it. */
  readonly sending: Answer | null;
  /** Why the last answer changed nothing, on a card that still asks. */
  readonly failure: string | null;
  /** Adds the webhook, and with `always` the bot's next ones by themselves. */
  readonly allow: (always: boolean) => void;
  readonly resume: (webhook: ConnectorWebhook) => void;
  readonly dismiss: () => void;
}

/** A person's answer to a webhook's card, one at a time. */
export function useWebhookCardAnswer(input: {
  readonly bot: ConnectorBotKey;
  readonly hostId: string;
  readonly blockId: string;
  readonly stamp: WebhookStamp;
  readonly canEdit: boolean;
}): WebhookCardAnswer {
  const { bot, blockId, stamp } = input;
  const { bindingId } = stamp;
  const viewer = useBotConnectorViewer();
  const slot = useWriteSlot<Answer>();
  const mayWrite = useLiveFlag(input.canEdit);
  const [given, setGiven] = useState<Given | null>(null);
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
      chatId: bot.botChatId,
      blockId,
      action,
    });

  const over = `${stamp.kind} ${stamp.state}`;
  const press = (
    kind: Answer,
    send: () => Promise<WebhookStamp>,
    failed: (error: unknown) => Omit<Given, "over">,
  ): void => {
    if (!mayWrite()) return;
    const release = slot.take(kind);
    if (release === null) return;
    void send()
      .then((next) => ({ stamp: next, failure: null }), failed)
      .then((next) => {
        setGiven({ over, ...next });
        release();
      });
  };
  // The webhook is as the person asked whether or not the computer takes this:
  // an older one refuses it.
  const settled = (): WebhookStamp => {
    void tell("allowed").catch(() => undefined);
    return {
      ...stamp,
      kind: stamp.kind === "ask" ? "added" : stamp.kind,
      state: "done",
      reason: null,
    };
  };

  const current = given?.over === over ? given : null;
  const drawn = current?.stamp ?? stamp;
  return {
    stamp:
      slot.holder === "allow"
        ? { ...drawn, state: "adding", reason: null }
        : drawn,
    sending: slot.holder,
    failure: slot.holder === null ? (current?.failure ?? null) : null,
    allow: (always) =>
      press(
        "allow",
        async () => {
          const { name, instruction } = stamp;
          const added = { ...bot, bindingId, name, instruction };
          await write.mutateAsync({
            op: "webhooks.create",
            write:
              stamp.kind === "no-key"
                ? { ...added, keyKind: "none" }
                : { ...added, keyKind: "key", ...(always ? { always } : {}) },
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
      ),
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
    dismiss: () =>
      press(
        "dismiss",
        async () => {
          const answer = await tell("dismiss");
          if (answer.kind !== "webhook") throw new Error("Not dismissed");
          return answer.webhook;
        },
        () => ({ stamp, failure: "Couldn’t dismiss" }),
      ),
  };
}

function isOutage(error: unknown): boolean {
  return webhookOutcomeOf(error) === "offline";
}
