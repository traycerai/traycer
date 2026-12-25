import type { ReactNode } from "react";
import type { ConnectorBotKey } from "@traycer/protocol/environment/connector-bot-settings";
import { useBotTelegram } from "@/hooks/bot-connectors/use-bot-telegram";
import { useTelegramCodePress } from "@/hooks/bot-connectors/use-telegram-code-press";
import { TelegramSetup } from "./telegram-setup";

/** A bot's Telegram row, for a request in its chat to be added there. */
export interface TelegramProposalRow {
  /** The row has no answer: it is being read, or could not be. */
  readonly unread: boolean;
  /** Whether this person may add the bot, as far as is known yet. */
  readonly canEdit: boolean;
  /** A Telegram write is in flight, such as cancelling a setup. */
  readonly busy: boolean;
  /** Its name there, "@acme_bot", once it is connected. */
  readonly name: string | null;
  /** Null when no setup is under way. */
  readonly setup: ReactNode;
  readonly add: () => void;
}

export function useTelegramProposal(args: {
  readonly bot: ConnectorBotKey;
  readonly canEdit: boolean;
  readonly dismissRequest: () => void;
}): TelegramProposalRow {
  const { dismissRequest } = args;
  const telegram = useBotTelegram({
    bot: args.bot,
    offered: true,
    canEdit: args.canEdit,
    listedLook: undefined,
  });
  const press = useTelegramCodePress(telegram);
  const { standing } = telegram;
  const row = {
    unread: standing === null,
    canEdit: standing === null ? args.canEdit : telegram.canEdit,
    busy: telegram.busy,
    add: () => press.press(false),
  };
  if (standing === null || standing.kind === "none")
    return { ...row, name: null, setup: null };
  if (standing.kind === "connected")
    return { ...row, name: `@${standing.username}`, setup: null };
  // Dismissing a setup ends its request with it. A phone without Telegram
  // offers Cancel in that place, which leaves the request open.
  const dismiss = (): void => {
    if (standing.kind === "no_app") telegram.dismiss();
    else telegram.dismissWith(dismissRequest);
  };
  return {
    ...row,
    name: null,
    setup: (
      <TelegramSetup
        standing={standing}
        telegram={{ ...telegram, dismiss }}
        press={press}
      />
    ),
  };
}
