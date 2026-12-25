import { useState } from "react";
import type { UseQueryResult } from "@tanstack/react-query";
import type { ConnectorBotKey } from "@traycer/protocol/environment/connector-bot-settings";
import type { TelegramBotsResponse } from "@traycer/protocol/environment/connector-telegram";
import { isBotConnectorNotFound } from "@/hooks/bot-connectors/bot-connector-settings-read";
import { useTelegramBotsQuery } from "@/hooks/bot-connectors/use-telegram-bots-query";
import type { PickableBot } from "./add-to-bot-picker";

/** The bot whose way into Telegram the row shows. */
export interface TelegramSetupBot {
  readonly bot: ConnectorBotKey;
  readonly botName: string;
  /** Picked in this list, so its code opens by itself. */
  readonly picked: boolean;
}

export interface TelegramListing {
  /** False on a server that has no Telegram for bots yet. */
  readonly offered: boolean;
  /** How many of the environment's bots are in Telegram, as far as is known. */
  readonly connected: number;
  readonly setup: TelegramSetupBot | null;
  readonly read: UseQueryResult<TelegramBotsResponse>;
  readonly pick: (bot: PickableBot) => void;
  /** The setup in the row brought its bot into Telegram. */
  readonly onConnected: () => void;
  /** Nothing is left to do for the setup in the row. */
  readonly onOver: () => void;
}

export function telegramBotKey(bot: ConnectorBotKey): string {
  return JSON.stringify([bot.taskId, bot.botOwnerKey, bot.botChatId]);
}

/** Telegram in the list of connectors. */
export function useTelegramListing(
  environmentId: string | null,
): TelegramListing {
  const read = useTelegramBotsQuery(environmentId);
  const [picked, setPicked] = useState<TelegramSetupBot | null>(null);
  /** Setups that ended here, or that this person may not see. */
  const [over, setOver] = useState<readonly string[]>([]);
  const waiting =
    read.data?.waiting.filter(({ setupId }) => !over.includes(setupId)) ?? [];
  const next = waiting.at(0);
  const setup =
    picked ??
    (next === undefined
      ? null
      : { bot: next.bot, botName: next.botName, picked: false });
  return {
    offered: !(read.isError && isBotConnectorNotFound(read.error)),
    connected: read.data?.connected ?? 0,
    setup,
    read,
    pick: ({ taskId, botOwnerKey, botChatId, title }) =>
      setPicked({
        bot: { taskId, botOwnerKey, botChatId },
        botName: title,
        picked: true,
      }),
    // The row stays until the list counts the bot, or it would be a tile for
    // the moment between.
    onConnected: () => void read.refetch().finally(() => setPicked(null)),
    onOver: () => {
      if (setup === null) return;
      const ended = telegramBotKey(setup.bot);
      setPicked(null);
      setOver((before) => [
        ...before,
        ...waiting.flatMap(({ bot, setupId }) =>
          telegramBotKey(bot) === ended ? [setupId] : [],
        ),
      ]);
    },
  };
}
