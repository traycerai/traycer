import { githubNameOnly } from "@traycer/protocol/environment/connector-github-usage";
import type { ReactNode } from "react";
import { Trash2, Pencil, MessageSquare, SquareCheck } from "lucide-react";
import type { ConnectorUsageBot } from "@traycer/protocol/environment/connector-usage";
import { connectorProviderLabel } from "@traycer/protocol/environment/connector-provider-labels";
import type { ChannelService } from "@/components/task-bots/bot-channels/channel-row";
import { servicePauseAction } from "@/components/task-bots/bot-channels/service-pause-action";
import {
  ServiceRowActions,
  type ServiceRowAction,
} from "@/components/task-bots/bot-channels/service-row";
import type { ServicePause } from "@/hooks/bot-connectors/use-bot-places";
import { useUsageBotLinks } from "./use-usage-bot-links";

/** Channels owns all checks, confirmations and writes for removing a bot. */
export function ChatBotMenu(props: {
  readonly bot: ConnectorUsageBot;
  readonly provider: ChannelService;
  readonly installKey: string | null;
  readonly pause: ServicePause | null;
  readonly copy?: ServiceRowAction;
  readonly handle?: string;
  readonly rowActions?: { readonly select: (() => void) | null };
}): ReactNode {
  const { bot, provider, pause, installKey } = props;
  const links = useUsageBotLinks();
  const name = connectorProviderLabel(provider);
  const busy = pause?.pending === true;
  const actions: ServiceRowAction[] = [];
  if (props.rowActions) {
    const select = props.rowActions.select;
    actions.push(
      {
        icon: MessageSquare,
        label: "Open chat",
        external: false,
        destructive: false,
        disabled: false,
        onSelect: () => links.openChat(bot.taskId, bot.botChatId),
      },
      {
        icon: Pencil,
        label: "Edit",
        external: false,
        destructive: false,
        disabled: links.editing,
        onSelect: (opener) => links.edit(bot, "channels", opener, null),
      },
    );
    if (select)
      actions.push({
        icon: SquareCheck,
        label: "Select",
        external: false,
        destructive: false,
        disabled: busy,
        onSelect: select,
      });
  }
  const action =
    pause?.paused && !props.rowActions
      ? null
      : servicePauseAction(name, pause, busy);
  if (action)
    actions.push(
      props.rowActions
        ? {
            ...action,
            label: pause?.paused ? "Resume" : "Pause",
            onSelect: (opener) => {
              action.onSelect(opener);
              if (opener?.getAttribute("aria-haspopup") === "dialog")
                restoreSheetFocus(opener);
            },
          }
        : action,
    );
  if (props.copy) actions.push(props.copy);
  if (removable(bot, provider))
    actions.push({
      icon: Trash2,
      label: `Remove from ${name}`,
      external: false,
      destructive: true,
      disabled: busy || links.editing,
      onSelect: (opener) =>
        links.removeFrom(bot, { provider, installKey }, opener),
    });
  if (!actions.length) return null;
  return (
    <ServiceRowActions
      provider={provider}
      handle={props.handle ?? bot.title}
      botTitle={bot.title}
      actions={actions}
      setButton={undefined}
    />
  );
}

function removable(bot: ConnectorUsageBot, provider: ChannelService) {
  return (
    bot.canEdit !== false && !(provider === "github" && githubNameOnly(bot))
  );
}

// Closing the sheet can leave focus on the enclosing Settings dialog.
function restoreSheetFocus(opener: HTMLElement) {
  const dialog = opener.closest('[role="dialog"]');
  requestAnimationFrame(() => {
    if (
      document.activeElement === dialog ||
      document.activeElement === document.body
    )
      opener.focus({ preventScroll: true });
  });
}
