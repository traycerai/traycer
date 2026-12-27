import { servicePauseAction } from "@/components/task-bots/bot-channels/service-pause-action";
import { useQueryClient } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import { Trash2 } from "lucide-react";
import { toast } from "sonner";
import type { ConnectorBotKey } from "@traycer/protocol/environment/connector-bot-settings";
import type { ConnectorUsageBot } from "@traycer/protocol/environment/connector-usage";
import { connectorProviderLabel } from "@traycer/protocol/environment/connector-provider-labels";
import type { ChannelService } from "@/components/task-bots/bot-channels/channel-row";
import {
  ServiceRowActions,
  type ServiceRowAction,
} from "@/components/task-bots/bot-channels/service-row";
import {
  botConnectorReadsOf,
  refreshBotConnectorReads,
  sendBotConnectorRead,
  useBotConnectorViewer,
} from "@/hooks/bot-connectors/bot-connector-settings-read";
import type { ServicePause } from "@/hooks/bot-connectors/use-bot-places";
import { useWriteSlot } from "@/hooks/use-write-slot";
import { GitlabUsingBotMenu } from "./gitlab-using-bot";
import type { ConnectorUse } from "./connector-list-model";
import { ChatRemoval } from "./chat-removal";

interface Props {
  readonly bot: ConnectorUsageBot;
  readonly provider: ChannelService;
  readonly usedBy: ConnectorUse;
  readonly pause: ServicePause;
}

/** Linear's Channels switch removes the mention scope without a question. */
function useRemoveLinear(bot: ConnectorBotKey, installKey: string | null) {
  const viewer = useBotConnectorViewer();
  const client = useQueryClient();
  const slot = useWriteSlot<"remove">();
  const remove = async () => {
    if (!installKey) return;
    const release = slot.take("remove");
    if (!release) return;
    await sendBotConnectorRead(viewer, {
      op: "mentions.update",
      write: { ...bot, provider: "linear", installKey, scopeKeys: [] },
    })
      .catch(() => toast.error("Couldn't remove it. Try again."))
      .finally(() => {
        release();
        void refreshBotConnectorReads(client, botConnectorReadsOf(viewer, bot));
      });
  };
  return { remove, busy: slot.holder !== null };
}

export function ChatBotMenu(props: Props): ReactNode {
  const { bot, provider, usedBy, pause } = props;
  const { taskId, botOwnerKey, botChatId } = bot;
  const key = { taskId, botOwnerKey, botChatId };
  const [asked, setAsked] = useState<{ opener: HTMLElement | null } | null>(
    null,
  );
  const linear = useRemoveLinear(key, usedBy.installKey);
  const name = connectorProviderLabel(provider);
  const action = pause.paused
    ? null
    : servicePauseAction(
        name,
        pause,
        pause.pending || linear.busy || asked !== null,
      );
  if (provider === "gitlab")
    return <GitlabUsingBotMenu bot={bot} pause={pause} action={action} />;
  const remove: ServiceRowAction = {
    icon: Trash2,
    label: provider === "telegram" ? "Remove" : `Remove from ${name}`,
    external: false,
    destructive: true,
    disabled: pause.pending || linear.busy || asked !== null,
    onSelect: (opener) => {
      if (provider === "linear") void linear.remove();
      else setAsked({ opener });
    },
  };
  const actions = action ? [action] : [];
  if (provider !== "linear" || usedBy.installKey !== null) actions.push(remove);
  return (
    <>
      {actions.length > 0 ? (
        <ServiceRowActions
          provider={provider}
          handle={bot.title}
          botTitle={bot.title}
          actions={actions}
          setButton={undefined}
        />
      ) : null}
      {asked !== null && provider !== "linear" ? (
        <ChatRemoval
          bot={key}
          entry={bot}
          provider={provider}
          usedBy={usedBy}
          opener={asked.opener}
          close={() => setAsked(null)}
        />
      ) : null}
    </>
  );
}
