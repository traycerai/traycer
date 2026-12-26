import { useEffect, useEffectEvent, useState } from "react";
import { notifyManager, useQueryClient } from "@tanstack/react-query";
import type { ConnectorBotKey } from "@traycer/protocol/environment/connector-bot-settings";
import type { ConnectorTriggerDescriptors } from "@traycer/protocol/environment/connector-trigger-descriptors";
import {
  mentionListing,
  mentionServices,
  type MentionListing,
} from "@/components/task-bots/bot-channels/mention-model";
import {
  refreshBotConnectorReads,
  sendBotConnectorRead,
  type BotConnectorViewer,
} from "@/hooks/bot-connectors/bot-connector-settings-read";
import { useAppReturn } from "@/hooks/use-app-return";
import { botConnectorQueryKeys } from "@/lib/query-keys";
import { hashAppQueryKey } from "@/lib/query/query-key-hash";

/**
 * Reads a bot's services again when the person comes back to the app, since a
 * service can be connected or taken away elsewhere. While `held`, the read
 * waits, and an answer still on its way is dropped and asked for again after.
 *
 * It goes past the queries, whose fetching locks the window's controls, and
 * both answers land together: the rows are drawn from the two. Two that don't
 * fit, since a service was connected between them, are asked for once more. A
 * failed read leaves the rows as they are.
 */
export function useBotServiceRereads(
  viewer: BotConnectorViewer,
  bot: ConnectorBotKey,
  held: boolean,
): void {
  const client = useQueryClient();
  const [returns, setReturns] = useState(0);
  const [answered, setAnswered] = useState(0);
  useAppReturn(true, () => setReturns((count) => count + 1));
  const waiting = !held && returns !== answered;
  const mentionsKey = botConnectorQueryKeys.mentions(viewer, bot);
  const place = hashAppQueryKey(mentionsKey);
  const read = useEffectEvent(async () => {
    const [{ descriptors }, answer] = await Promise.all([
      sendBotConnectorRead(viewer, { op: "descriptors.list", bot }),
      sendBotConnectorRead(viewer, { op: "mentions.list", bot }),
    ]);
    if (descriptors.failed?.length || answer.failed?.length) return false;
    const mentions = mentionListing(answer);
    const fits = mentionServices(descriptors, mentions) !== null;
    return fits ? { descriptors, mentions } : null;
  });
  const land = useEffectEvent(
    (descriptors: ConnectorTriggerDescriptors, mentions: MentionListing) => {
      const before = client.getQueryData(mentionsKey);
      notifyManager.batch(() => {
        client.setQueryData(
          botConnectorQueryKeys.descriptors(viewer, bot),
          descriptors,
        );
        client.setQueryData(mentionsKey, mentions);
      });
      if (client.getQueryData(mentionsKey) !== before)
        void refreshBotConnectorReads(client, {
          queryKey: botConnectorQueryKeys.chatServices(viewer, bot),
        });
    },
  );
  useEffect(() => {
    if (!waiting) return;
    let current = true;
    const settle = (): void => {
      if (current) setAnswered(returns);
    };
    void read()
      .then((answers) => answers ?? (current ? read() : null))
      .then((answers) => {
        if (current && answers) land(answers.descriptors, answers.mentions);
        settle();
      }, settle);
    return () => {
      current = false;
    };
  }, [waiting, returns, place]);
}
