import type { ReactNode } from "react";
import type { ConnectorBotKey } from "@traycer/protocol/environment/connector-bot-settings";
import {
  useBotTelegram,
  type BotTelegram,
} from "@/hooks/bot-connectors/use-bot-telegram";
import { useTelegramCodePress } from "@/hooks/bot-connectors/use-telegram-code-press";
import type { AddableService } from "./add-services";
import { TelegramRow } from "./telegram-row";

/** Telegram in a bot's Channels: its row, or the tile that adds it. */
export interface TelegramChannel {
  readonly removalRead: BotTelegram["removalRead"];
  /** Null while the bot has nothing in Telegram. */
  readonly row: ReactNode;
  /** Null once it has, and for someone who can't add it. */
  readonly tile: AddableService | null;
  /** The bot is there, also while it is switched off. */
  readonly connected: boolean;
  readonly unread: BotTelegram["unread"];
}

export function useTelegramChannel(args: {
  readonly bot: ConnectorBotKey;
  readonly botName: string;
  readonly canEdit: boolean;
  /** Something else about the bot is being saved. */
  readonly locked: boolean;
  /** Its computer is gone: what is connected can still be stopped. */
  readonly removalsOnly: boolean;
  /** Whether its computer is known to take one. */
  readonly takesConnectors: boolean;
  /** Runs `then` once the panel that is open lets go. */
  readonly leave: (then: () => void) => void;
}): TelegramChannel {
  const { leave, locked, removalsOnly, takesConnectors } = args;
  // Its own read says whether the server offers it: the channels list has no
  // answer for a teammate who can't edit the bot.
  const telegram = useBotTelegram({
    bot: args.bot,
    offered: true,
    canEdit: args.canEdit,
    listedLook: undefined,
  });
  const press = useTelegramCodePress(telegram);
  const { standing, unread, removalRead } = telegram;
  const connected = standing?.kind === "connected";
  if (standing === null)
    return { row: null, tile: null, connected, unread, removalRead };
  if (standing.kind === "none") {
    const adds = telegram.canEdit && !removalsOnly && takesConnectors;
    return {
      row: null,
      tile: adds
        ? {
            provider: "telegram",
            disabled: locked || telegram.busy,
            onPress: () => leave(() => press.press(false)),
          }
        : null,
      connected,
      unread,
      removalRead,
    };
  }
  if (removalsOnly && !connected)
    return { row: null, tile: null, connected, unread, removalRead };
  return {
    row: (
      <TelegramRow
        bot={args.bot}
        botName={args.botName}
        telegram={telegram}
        standing={standing}
        press={press}
        locked={locked}
        removalsOnly={removalsOnly}
        leave={leave}
      />
    ),
    tile: null,
    connected,
    unread,
    removalRead,
  };
}
