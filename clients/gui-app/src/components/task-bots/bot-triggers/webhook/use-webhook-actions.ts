import { useEffect, useRef, useState } from "react";
import type { ConnectorBotKey } from "@traycer/protocol/environment/connector-bot-settings";
import type { ConnectorWebhook } from "@traycer/protocol/environment/connector-webhooks";
import { useLiveFlag } from "@/components/settings/environment/configuration-source";
import {
  wasMade,
  type LostReplacement,
} from "@/components/task-bots/bot-triggers/webhook/use-lost-replacement";
import type {
  WebhookActions,
  WebhookOutcome,
  WebhookWrite,
} from "@/components/task-bots/bot-triggers/webhook/webhook-actions";
import {
  useWebhookPressStore,
  webhookRequestMark,
  type WebhookPressResult,
  type WebhookReplaced,
} from "@/components/task-bots/bot-triggers/webhook/webhook-press-store";
import {
  BotConnectorSettingsError,
  botConnectorRefusal,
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

/** What a write replaces, or null for one that makes no new key or address. */
function replacedBy(request: BotWebhookWrite): WebhookReplaced | null {
  if (request.op === "webhooks.address.replace") return "address";
  return request.op === "webhooks.key.change" ? request.write.keyKind : null;
}

/**
 * What a person may do to one webhook, one write at a time, and a Test beside
 * them. A row in Triggers and a card in the chat each hold their own.
 */
export function useWebhookActions(
  bot: ConnectorBotKey,
  webhook: ConnectorWebhook,
  canEdit: boolean,
): WebhookActions {
  const { bindingId } = webhook;
  const slot = useWriteSlot<WebhookWrite>();
  const testSlot = useWriteSlot<"test">();
  // The last press the status line tells about.
  const lastPress = useRef<symbol | null>(null);
  const mayWrite = useLiveFlag(canEdit);
  const recordPress = useWebhookPressStore((state) => state.recordPress);
  const offerReplaced = useWebhookPressStore((state) => state.offerReplaced);
  const { mutateAsync } = useBotWebhookWriteMutation(bot);
  const { mutateAsync: sendTest } = useBotWebhookWriteMutation(bot);
  const reveal = useRevealBotWebhookKey(bot);
  // Kept here rather than in the window that asked, which may close first.
  const [lost, setLost] = useState<ReadonlyArray<LostReplacement>>([]);
  const offered = useRef(new Set<LostReplacement>());
  useEffect(() => {
    for (const replacement of lost) {
      if (offered.current.has(replacement)) continue;
      if (!wasMade(replacement, webhook)) continue;
      offered.current.add(replacement);
      offerReplaced(replacement.what, webhook);
    }
  }, [lost, webhook, offerReplaced]);

  const pressed = (result: WebhookPressResult, offline: boolean): void =>
    recordPress(bindingId, {
      result,
      offline,
      at: Date.now(),
      mark: webhookRequestMark(webhook),
    });
  const send = (
    by: typeof mutateAsync,
    request: BotWebhookWrite,
  ): Promise<WebhookOutcome> => {
    if (!mayWrite()) return Promise.resolve("refused");
    const what = replacedBy(request);
    return by(request).then(
      (after) => {
        if (what !== null && after !== null) offerReplaced(what, after);
        return "done";
      },
      (error: unknown) => {
        // Someone else removed it first.
        if (
          request.op === "webhooks.remove" &&
          botConnectorRefusal(error) === "not_found"
        ) {
          return "done";
        }
        const outcome = webhookOutcomeOf(error);
        if (what !== null && outcome === "offline") {
          setLost((earlier) => [...earlier, { what, before: webhook }]);
        }
        return outcome;
      },
    );
  };
  const write = (
    kind: WebhookWrite,
    request: BotWebhookWrite,
  ): Promise<WebhookOutcome> => {
    const release = slot.take(kind);
    if (release === null) return Promise.resolve("held");
    recordPress(bindingId, null);
    // A Save says nothing in the line, so a Test under way still may.
    if (kind !== "save") lastPress.current = null;
    return send(mutateAsync, request).finally(release);
  };

  return {
    writing: slot.holder,
    testing: testSlot.holder !== null,
    revealKey: () => reveal(bindingId),
    copyFailed: (offline) => {
      lastPress.current = null;
      pressed("copy-failed", offline);
    },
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
      const release = slot.isHeld() ? null : testSlot.take("test");
      if (release === null) return;
      const press = Symbol("test");
      lastPress.current = press;
      recordPress(bindingId, null);
      void send(sendTest, { op: "webhooks.test", bindingId, bot })
        .finally(release)
        .then((outcome) => {
          if (lastPress.current !== press) return;
          pressed(
            outcome === "done" ? "test-arrived" : "test-failed",
            outcome === "offline",
          );
        });
    },
    changeKey: (change) =>
      write("key", {
        op: "webhooks.key.change",
        bindingId,
        write: { ...bot, ...change },
      }),
    replaceAddress: () =>
      write("address", { op: "webhooks.address.replace", bindingId, bot }),
    remove: () => write("remove", { op: "webhooks.remove", bindingId, bot }),
    save: (from, to) =>
      write("save", {
        op: "webhooks.update",
        bindingId,
        write: { ...bot, ...to, from },
      }),
  };
}
