import type { ConnectorBotKey } from "@traycer/protocol/environment/connector-bot-settings";
import type { ConnectorWebhook } from "@traycer/protocol/environment/connector-webhooks";
import { useLiveFlag } from "@/components/settings/environment/configuration-source";
import type {
  WebhookActions,
  WebhookOutcome,
  WebhookWrite,
} from "@/components/task-bots/bot-triggers/webhook/webhook-actions";
import {
  useWebhookPressStore,
  webhookRequestMark,
  type WebhookPressResult,
} from "@/components/task-bots/bot-triggers/webhook/webhook-press-store";
import {
  BotConnectorSettingsError,
  isBotConnectorNotFound,
  isBotConnectorOutage,
} from "@/hooks/bot-connectors/bot-connector-settings-read";
import {
  useBotWebhookWriteMutation,
  useRevealBotWebhookKey,
  type BotWebhookWrite,
} from "@/hooks/bot-connectors/use-bot-webhooks";
import { useWriteSlot } from "@/hooks/use-write-slot";

export function webhookOutcomeOf(
  error: unknown,
): Extract<WebhookOutcome, "offline" | "refused" | "changed"> {
  if (isBotConnectorOutage(error)) return "offline";
  return error instanceof BotConnectorSettingsError &&
    error.failure.kind === "stale"
    ? "changed"
    : "refused";
}

/**
 * What a person may do to one webhook, one write at a time. A row in Triggers
 * and a card in the chat each hold their own.
 */
export function useWebhookActions(
  bot: ConnectorBotKey,
  webhook: ConnectorWebhook,
  canEdit: boolean,
): WebhookActions {
  const { bindingId } = webhook;
  const slot = useWriteSlot<WebhookWrite>();
  const mayWrite = useLiveFlag(canEdit);
  const recordPress = useWebhookPressStore((state) => state.recordPress);
  const setToCopy = useWebhookPressStore((state) => state.setToCopy);
  const { mutateAsync } = useBotWebhookWriteMutation(bot);
  const reveal = useRevealBotWebhookKey(bot);

  const pressed = (result: WebhookPressResult, offline: boolean): void =>
    recordPress(bindingId, {
      result,
      offline,
      at: Date.now(),
      mark: webhookRequestMark(webhook),
    });
  const send = (
    kind: WebhookWrite,
    request: BotWebhookWrite,
  ): Promise<WebhookOutcome> => {
    if (!mayWrite()) return Promise.resolve("refused");
    return mutateAsync(request).then(
      () => "done",
      (error: unknown) =>
        // Someone else removed it first.
        kind === "remove" && isBotConnectorNotFound(error)
          ? "done"
          : webhookOutcomeOf(error),
    );
  };
  const write = (
    kind: WebhookWrite,
    request: BotWebhookWrite,
  ): Promise<WebhookOutcome> => {
    const release = slot.take(kind);
    if (release === null) return Promise.resolve("held");
    recordPress(bindingId, null);
    return send(kind, request).finally(release);
  };

  return {
    writing: slot.holder,
    revealKey: () => reveal(bindingId),
    copyFailed: (offline) => pressed("copy-failed", offline),
    setReceiving: (receiving) => {
      const { updatedAt } = webhook;
      void write(receiving ? "resume" : "pause", {
        op: "bindings.state",
        write: { ...bot, bindingId, paused: !receiving, updatedAt },
      }).then((outcome) => {
        if (outcome === "done" || outcome === "held") return;
        pressed(
          receiving ? "resume-failed" : "pause-failed",
          outcome === "offline",
        );
      });
    },
    test: () => {
      void write("test", { op: "webhooks.test", bindingId, bot }).then(
        (outcome) => {
          if (outcome === "held") return;
          pressed(
            outcome === "done" ? "test-arrived" : "test-failed",
            outcome === "offline",
          );
        },
      );
    },
    changeKey: async (change) => {
      const outcome = await write("key", {
        op: "webhooks.key.change",
        bindingId,
        write: { ...bot, ...change },
      });
      if (outcome === "done") {
        setToCopy(bindingId, NEW_PARTS[change.keyKind]);
      }
      return outcome;
    },
    replaceAddress: async () => {
      const outcome = await write("address", {
        op: "webhooks.address.replace",
        bindingId,
        bot,
      });
      if (outcome === "done") setToCopy(bindingId, ["address"]);
      return outcome;
    },
    remove: () => write("remove", { op: "webhooks.remove", bindingId, bot }),
    save: (from, to) =>
      write("save", {
        op: "webhooks.update",
        bindingId,
        write: { ...bot, ...to, from },
      }),
  };
}

/** What there is to copy after a change of key; no key makes a new address. */
const NEW_PARTS = { key: ["key"], tool: [], none: ["address"] } as const;
