import { useRef, useState } from "react";
import { ChevronRight } from "lucide-react";
import type { ConnectorBotKey } from "@traycer/protocol/environment/connector-bot-settings";
import type { ConnectorWebhook } from "@traycer/protocol/environment/connector-webhooks";
import { TriggerServiceMark } from "@/components/task-bots/bot-triggers/trigger-service-mark";
import type { BotWebhooksForm } from "@/components/task-bots/bot-triggers/webhook/use-bot-webhooks-form";
import { webhookOutcomeOf } from "@/components/task-bots/bot-triggers/webhook/use-webhook-actions";
import {
  WebhookRecentRequests,
  type WebhookLanding,
} from "@/components/task-bots/bot-triggers/webhook/webhook-recent-requests";
import {
  WebhookRow,
  WebhookViewerRow,
  type WebhookReceiver,
} from "@/components/task-bots/bot-triggers/webhook/webhook-row";
import { useWebhookPressStore } from "@/components/task-bots/bot-triggers/webhook/webhook-press-store";
import { WebhookWords } from "@/components/task-bots/bot-triggers/webhook/webhook-status-line";
import { closeBotSettings } from "@/components/task-bots/bot-settings-dialog-store";
import { chatRow } from "@/components/task-bots/chat-rows";
import { openTaskChat } from "@/components/task-bots/task-panel/task-panel-open";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { ConfirmDestructiveDialog } from "@/components/ui/confirm-destructive-dialog";
import {
  useBotWebhookRequestsQuery,
  useSendBotWebhookRequestMutation,
  type AwaitedWebhookRequest,
} from "@/hooks/bot-connectors/use-bot-webhooks";
import { useHostDirectoryEntry } from "@/hooks/host/use-host-directory-entry";
import { computerNameFromLabel } from "@/lib/host/host-name";
import { useEpicStore } from "@/hooks/use-epic-store";
import { useChatTranscriptJumpStore } from "@/stores/chats/chat-transcript-jump-store";

/**
 * Closes the settings with `close`, once nothing unsaved is lost by it. The
 * question about a webhook's text gives the focus back to `opener`.
 */
export type LeaveSettings = (
  close: () => void,
  opener: HTMLElement | null,
) => void;

/** The bot's webhooks among its triggers. */
export function BotWebhooks(props: {
  readonly form: BotWebhooksForm;
  readonly onLeave: LeaveSettings;
}) {
  const { form } = props;
  const list = useRef<HTMLDivElement | null>(null);
  const host = useHostDirectoryEntry(form.hostId);
  const computer =
    host === null ? null : computerNameFromLabel(host.label, form.hostId);
  return (
    <div ref={list} className="flex min-w-0 flex-col gap-3 empty:hidden">
      {form.webhooks.map((webhook) => (
        <BotWebhook
          key={webhook.bindingId}
          webhook={webhook}
          computer={computer}
          form={form}
          onLeave={props.onLeave}
          focusList={() =>
            list.current?.closest<HTMLElement>('[role="tabpanel"]')?.focus()
          }
        />
      ))}
    </div>
  );
}

/**
 * The question before the settings, or a webhook's row, close over typed
 * text. It stays while the tab that text is on does not.
 */
export function WebhookDiscardQuestion(props: {
  readonly form: BotWebhooksForm;
}) {
  const { question } = props.form;
  return (
    <ConfirmDestructiveDialog
      open={question !== null}
      onOpenChange={(open) => {
        if (!open) question?.keep();
      }}
      returnFocusTo={question?.opener ?? null}
      title="Discard changes?"
      description={null}
      cascadeSummary={null}
      cancelLabel="Keep editing"
      actionLabel="Discard"
      isPending={false}
      blockedReason={null}
      onConfirm={() => question?.discard()}
    />
  );
}

function BotWebhook(props: {
  readonly webhook: ConnectorWebhook;
  readonly computer: string | null;
  readonly form: BotWebhooksForm;
  readonly onLeave: LeaveSettings;
  readonly focusList: () => void;
}) {
  const { onLeave, ...row } = props;
  const { form } = row;
  const receiver = useWebhookReceiver(
    form.bot,
    props.webhook.receiverChatId,
    onLeave,
  );
  return form.canEdit ? (
    <WebhookRow {...row} receiver={receiver} />
  ) : (
    <WebhookViewerRow
      webhook={props.webhook}
      receiver={receiver}
      computer={props.computer}
    />
  );
}

/** Who gets a webhook's requests, where that is a worker or a thread the person has. */
function useWebhookReceiver(
  bot: ConnectorBotKey,
  chatId: string | null,
  onLeave: LeaveSettings,
): WebhookReceiver | null {
  const name = useEpicStore((state) =>
    chatId === null || chatId === bot.botChatId
      ? null
      : (chatRow(state.chats.byId, chatId)?.title ?? null),
  );
  if (chatId === null || name === null) return null;
  return {
    name,
    onOpen: (opener) =>
      onLeave(() => {
        if (openTaskChat(bot.taskId, chatId, null)) closeBotSettings();
      }, opener),
  };
}

/** One webhook's recent requests, in the place of the list of triggers. */
export function BotWebhookRequests(props: {
  readonly form: BotWebhooksForm;
  readonly webhook: ConnectorWebhook;
  readonly onLeave: LeaveSettings;
}) {
  const { form, webhook } = props;
  const { bot } = form;
  const { bindingId } = webhook;
  const [sent, setSent] = useState<AwaitedWebhookRequest | null>(null);
  const press = useWebhookPressStore((state) => state.presses[bindingId]);
  const tested =
    press?.result === "test-arrived" ? { id: null, since: press.at } : null;
  const requests = useBotWebhookRequestsQuery(bot, bindingId, sent ?? tested);
  const { mutateAsync: send } = useSendBotWebhookRequestMutation(
    bot,
    bindingId,
  );
  const requestJump = useChatTranscriptJumpStore((state) => state.requestJump);
  const chats = useEpicStore((state) => state.chats.byId);
  const openLanding = ({ chatId, messageId }: WebhookLanding): void =>
    props.onLeave(() => {
      const hostId = chatRow(chats, chatId)?.hostId ?? form.hostId;
      if (!openTaskChat(bot.taskId, chatId, null)) return;
      if (messageId !== null) {
        requestJump(hostId, chatId, { kind: "message", messageId });
      }
      closeBotSettings();
    }, null);
  return (
    <WebhookRecentRequests
      name={webhook.name}
      requests={requests}
      onBack={form.hideRequests}
      onOpenLanding={openLanding}
      send={(requestId) =>
        send(requestId)
          .then(() => "done" as const, webhookOutcomeOf)
          .finally(() => setSent({ id: requestId, since: Date.now() }))
      }
    />
  );
}

/** "Webhook" in the list "Add by hand" opens; pressing it adds one at once. */
export function WebhookServiceRow(props: {
  readonly form: BotWebhooksForm | null;
  readonly disabled: boolean;
  readonly onAdded: () => void;
}) {
  const { form } = props;
  if (form === null || !form.offered) return null;
  return (
    <li>
      <button
        type="button"
        className="flex w-full min-w-0 items-center gap-3 rounded-lg p-3 text-left hover:bg-foreground/5 focus-visible:ring-2 focus-visible:ring-ring"
        disabled={props.disabled}
        aria-disabled={form.adding ? true : undefined}
        onClick={() => form.add(props.onAdded)}
      >
        <TriggerServiceMark provider="webhook" />
        <span className="min-w-0 truncate text-ui-sm font-medium">Webhook</span>
        <span className="ml-auto flex shrink-0 text-muted-foreground">
          {form.adding ? (
            <AgentSpinningDots
              className={undefined}
              testId="webhook-adding"
              variant={undefined}
              tone="muted"
            />
          ) : (
            <ChevronRight aria-hidden className="size-4" />
          )}
        </span>
      </button>
    </li>
  );
}

export function WebhookAddFailure(props: { readonly form: BotWebhooksForm }) {
  const { addFailure } = props.form;
  if (addFailure === null) return null;
  return (
    <div role="alert">
      <WebhookWords tone="bad">{addFailure}</WebhookWords>
    </div>
  );
}
