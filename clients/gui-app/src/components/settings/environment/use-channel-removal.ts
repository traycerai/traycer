import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import type { ConnectorBotKey } from "@traycer/protocol/environment/connector-bot-settings";
import type { ChannelService } from "@/components/task-bots/bot-channels/channel-row";
import { useChannelEditRight } from "@/components/task-bots/bot-channels/use-bot-channels-form";
import {
  botMentionsQueryOptions,
  currentMentionRows,
  removeMentionService,
} from "@/components/task-bots/bot-channels/use-bot-mentions";
import { useBotConnectorViewer } from "@/hooks/bot-connectors/bot-connector-settings-read";
import { serviceUnread } from "@/hooks/bot-connectors/service-unread";
import {
  botChannelsQueryOptions,
  type BotChannelsRead,
} from "@/hooks/bot-connectors/use-bot-channels-query";
import { useBotTriggerDescriptorsQuery } from "@/hooks/bot-connectors/use-bot-trigger-descriptors-query";
import { useWriteSlot } from "@/hooks/use-write-slot";
import { useLiveFlag } from "./configuration-source";

export interface RemovalAccess {
  readonly onOpen: () => void;
  readonly reading: boolean;
  readonly allowed: boolean;
  readonly channels: BotChannelsRead | undefined;
  readonly shared: (() => Promise<void>) | null;
  readonly busy: boolean;
}

/** A places read permits Pause only. Read Channels' rights on opening ⋯. */
export function useChannelRemoval(
  bot: ConnectorBotKey,
  provider: ChannelService,
  installKey: string | null,
): RemovalAccess {
  const [opened, setOpened] = useState(false);
  const viewer = useBotConnectorViewer();
  const client = useQueryClient();
  const channels = useQuery({
    ...botChannelsQueryOptions(viewer, bot),
    enabled: viewer.ready && opened,
  });
  const usesMentions =
    provider === "jira" || provider === "linear" || provider === "teams";
  const descriptors = useBotTriggerDescriptorsQuery(
    bot,
    opened && usesMentions,
  );
  const mentions = useQuery(botMentionsQueryOptions(viewer, bot, opened));
  const writable = useChannelEditRight(bot, viewer.ready, channels.error);
  const reads = usesMentions
    ? [channels, descriptors, mentions]
    : [channels, mentions];
  const reading = !opened || reads.some((read) => read.isPending);
  const allowed =
    opened &&
    writable &&
    mentions.data?.canEdit === true &&
    reads.every(
      (read) => read.isSuccess && !serviceUnread(read.data, provider),
    );
  const ready = useLiveFlag(allowed);
  const slot = useWriteSlot<"remove">();
  const shared =
    allowed && usesMentions
      ? currentMentionRows(client, viewer, bot).find(
          (row) =>
            row.provider === provider &&
            row.answers &&
            row.installs.some(
              (install) =>
                installKey === null || install.installKey === installKey,
            ),
        )
      : undefined;
  const remove = async () => {
    if (!shared || !ready()) return;
    const release = slot.take("remove");
    if (!release) return;
    const saved = await removeMentionService(
      { client, viewer, bot, ready },
      shared,
    ).finally(release);
    if (!saved) toast.error("Couldn't remove it. Try again.");
  };
  return {
    onOpen: () => setOpened(true),
    reading,
    allowed,
    channels: channels.data,
    shared: shared ? remove : null,
    busy: slot.holder !== null,
  };
}
