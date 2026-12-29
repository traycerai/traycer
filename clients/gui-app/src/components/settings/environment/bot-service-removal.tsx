import { useEffect, useState, type ReactNode } from "react";
import type { ConnectorBotKey } from "@traycer/protocol/environment/connector-bot-settings";
import type { ConnectorUsageBot } from "@traycer/protocol/environment/connector-usage";
import type { ConnectorWebhook } from "@traycer/protocol/environment/connector-webhooks";
import { useWebhookActions } from "@/components/task-bots/bot-triggers/webhook/use-webhook-actions";
import { WebhookRemoveQuestion } from "@/components/task-bots/bot-triggers/webhook/webhook-dialogs";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useUsageBotLinks } from "./use-usage-bot-links";
import { useBotWebhooksQuery } from "@/hooks/bot-connectors/use-bot-webhooks";

/** Both services belong to a bot. There is no team install to disconnect. */
export function BotServiceRemoval(props: {
  readonly bot: ConnectorUsageBot;
  readonly service: "telegram" | "webhook";
}): ReactNode {
  const { taskId, botOwnerKey, botChatId } = props.bot;
  const bot = { taskId, botOwnerKey, botChatId };
  if (props.bot.canEdit === false) return null;
  return props.service === "telegram" ? (
    <RemoveTelegram bot={props.bot} />
  ) : (
    <RemoveWebhook bot={bot} owner={props.bot} />
  );
}

function RemoveTelegram({
  bot,
}: {
  readonly bot: ConnectorUsageBot;
}): ReactNode {
  const links = useUsageBotLinks();
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      className="max-sm:h-auto max-sm:min-h-7 max-sm:max-w-full max-sm:whitespace-normal"
      disabled={links.editing}
      onClick={(event) =>
        links.removeFrom(
          bot,
          { provider: "telegram", installKey: null },
          event.currentTarget,
        )
      }
    >
      Remove from Telegram
    </Button>
  );
}

function editableWebhooks(webhooks: readonly ConnectorWebhook[] | undefined) {
  return webhooks?.filter((webhook) => webhook.address !== null) ?? [];
}

/** A bot may have several webhooks. Ask about just the one pressed. */
function RemoveWebhook({
  bot,
  owner,
}: {
  readonly bot: ConnectorBotKey;
  readonly owner: ConnectorUsageBot;
}): ReactNode {
  const { edit } = useUsageBotLinks();
  const [opener, setOpener] = useState<HTMLButtonElement | null>(null);
  const [open, setOpen] = useState(false);
  const [chosen, setChosen] = useState<ConnectorWebhook | null>(null);
  const read = useBotWebhooksQuery(bot, open || chosen !== null);
  const editable = editableWebhooks(read.data);
  // A name alone cannot identify the right webhook in either the menu or
  // the confirmation. Triggers shows the instructions for each binding.
  const ambiguous =
    new Set(editable.map(({ name }) => name.trim().toLowerCase())).size !==
    editable.length;
  const current = ambiguous
    ? undefined
    : editable.find((webhook) => webhook.bindingId === chosen?.bindingId);
  const redirect = ambiguous && (open || chosen !== null);
  const menuOpen = open && !redirect;
  useEffect(() => {
    if (!redirect) return;
    // Let the menu release focus before the editor takes it.
    const frame = requestAnimationFrame(() => {
      edit(owner, "triggers", opener, null);
      setOpen(false);
      setChosen(null);
    });
    return () => cancelAnimationFrame(frame);
  }, [redirect, edit, owner, opener]);
  if (!redirect && chosen !== null && current === undefined) setChosen(null);
  return (
    <>
      <DropdownMenu open={menuOpen} onOpenChange={setOpen}>
        <DropdownMenuTrigger asChild>
          <Button
            ref={setOpener}
            type="button"
            variant="outline"
            size="sm"
            className="max-sm:h-auto max-sm:min-h-7 max-sm:max-w-full max-sm:whitespace-normal"
          >
            Remove webhook
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="end"
          onCloseAutoFocus={(event) => {
            if (chosen !== null || ambiguous) event.preventDefault();
          }}
        >
          {read.isPending ? (
            <DropdownMenuItem disabled>
              <MutedAgentSpinner />
            </DropdownMenuItem>
          ) : null}
          {read.isError ? (
            <DropdownMenuItem onSelect={() => void read.refetch()}>
              Couldn’t load webhooks. Try again
            </DropdownMenuItem>
          ) : null}
          {read.isSuccess && editable.length === 0 ? (
            <DropdownMenuItem disabled>
              No webhooks you can remove
            </DropdownMenuItem>
          ) : null}
          {ambiguous
            ? null
            : editable.map((webhook) => (
                <DropdownMenuItem
                  key={webhook.bindingId}
                  onSelect={() => setChosen(webhook)}
                >
                  {webhook.name}
                </DropdownMenuItem>
              ))}
        </DropdownMenuContent>
      </DropdownMenu>
      {current === undefined ? null : (
        <RemoveChosenWebhook
          bot={bot}
          webhook={current}
          opener={opener}
          close={() => setChosen(null)}
        />
      )}
    </>
  );
}

function RemoveChosenWebhook(props: {
  readonly bot: ConnectorBotKey;
  readonly webhook: ConnectorWebhook;
  readonly opener: HTMLElement | null;
  readonly close: () => void;
}): ReactNode {
  const actions = useWebhookActions(props.bot, props.webhook, true);
  return (
    <WebhookRemoveQuestion
      webhook={props.webhook}
      open
      actions={actions}
      opener={props.opener}
      onCancel={props.close}
      onDone={props.close}
      onCloseAutoFocus={undefined}
    />
  );
}
