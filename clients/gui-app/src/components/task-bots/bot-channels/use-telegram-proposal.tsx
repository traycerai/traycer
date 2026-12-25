import type { ReactNode } from "react";
import type { ConnectorBotKey } from "@traycer/protocol/environment/connector-bot-settings";
import { useBotTelegram } from "@/hooks/bot-connectors/use-bot-telegram";
import { useTelegramCodePress } from "@/hooks/bot-connectors/use-telegram-code-press";
import { TelegramSetup } from "./telegram-setup";

/** A bot's Telegram row, for a request in its chat to be added there. */
export interface TelegramProposalRow {
  readonly loading: boolean;
  /** Whether this person may add the bot, as far as is known yet. */
  readonly canEdit: boolean;
  /** Its name there, "@acme_bot", once it is connected. */
  readonly name: string | null;
  /** Null when no setup is under way. */
  readonly setup: ReactNode;
  readonly add: () => void;
}

export function useTelegramProposal(
  bot: ConnectorBotKey,
  mayEdit: boolean,
): TelegramProposalRow {
  const telegram = useBotTelegram({ bot, offered: true, canEdit: mayEdit });
  const press = useTelegramCodePress(telegram);
  const { standing } = telegram;
  const row = {
    loading: standing === null,
    canEdit: standing === null ? mayEdit : telegram.canEdit,
    add: () => press.press(false),
  };
  if (standing === null || standing.kind === "none")
    return { ...row, name: null, setup: null };
  if (standing.kind === "connected")
    return { ...row, name: `@${standing.username}`, setup: null };
  return {
    ...row,
    name: null,
    setup: (
      <TelegramSetup standing={standing} telegram={telegram} press={press} />
    ),
  };
}
