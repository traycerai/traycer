import { useRef, useState } from "react";
import type { ChatAppearance } from "@traycer/protocol/host/epic/chat-appearance";
import type { UseQueryResult } from "@tanstack/react-query";
import type { ConnectorBotKey } from "@traycer/protocol/environment/connector-bot-settings";
import type { TelegramBotsResponse } from "@traycer/protocol/environment/connector-telegram";
import { botConnectorRefusal } from "@/hooks/bot-connectors/bot-connector-settings-read";
import { useTelegramBotsQuery } from "@/hooks/bot-connectors/use-telegram-bots-query";
import type { PickableBot } from "./add-to-bot-picker";

/** The bot picked in this list, whose setup takes the row over. */
export interface TelegramSetupBot {
  readonly bot: ConnectorBotKey;
  readonly botName: string;
  readonly listedLook: ChatAppearance | null;
}

export interface TelegramListing {
  /** False on a server that has no Telegram for bots yet. */
  readonly offered: boolean;
  /** How many of the environment's bots are in Telegram, as far as is known. */
  readonly connected: number;
  /** The first count has answered or failed. */
  readonly settled: boolean;
  readonly setup: TelegramSetupBot | null;
  readonly read: UseQueryResult<TelegramBotsResponse>;
  readonly pick: (bot: PickableBot) => void;
  /**
   * True the first time for the setup in the row, which asks for its code by
   * itself just once, however often a search takes the row away.
   */
  readonly begin: () => boolean;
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
  const [picked, setPicked] = useState<
    (TelegramSetupBot & { readonly environmentId: string }) | null
  >(null);
  const setup =
    picked !== null && picked.environmentId === environmentId ? picked : null;
  const begun = useRef<TelegramSetupBot | null>(null);
  const clearSetup = (): void =>
    setPicked((now) => (now === setup ? null : now));
  return {
    offered: !(read.isError && botConnectorRefusal(read.error) === "not_found"),
    connected: read.data?.connected ?? 0,
    settled: environmentId === null || !read.isPending,
    setup,
    read,
    pick: ({ taskId, botOwnerKey, botChatId, title, appearance }) => {
      if (environmentId === null) return;
      setPicked({
        environmentId,
        bot: { taskId, botOwnerKey, botChatId },
        botName: title,
        listedLook: appearance ?? null,
      });
    },
    begin: () => {
      if (begun.current === setup) return false;
      begun.current = setup;
      return true;
    },
    // The row stays until the list counts the bot, or it would be a tile for
    // the moment between.
    onConnected: () => void read.refetch().finally(clearSetup),
    onOver: clearSetup,
  };
}
