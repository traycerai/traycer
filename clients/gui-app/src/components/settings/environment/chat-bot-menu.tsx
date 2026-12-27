import type { ReactNode } from "react";
import { Trash2 } from "lucide-react";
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
}): ReactNode {
  const { bot, provider, pause, installKey } = props;
  const links = useUsageBotLinks();
  const name = connectorProviderLabel(provider);
  const busy = pause?.pending === true;
  const action = pause?.paused ? null : servicePauseAction(name, pause, busy);
  const actions: ServiceRowAction[] = action ? [action] : [];
  if (props.copy) actions.push(props.copy);
  if (bot.canEdit !== false)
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
