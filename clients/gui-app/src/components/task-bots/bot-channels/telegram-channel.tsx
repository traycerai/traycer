import type { ReactNode } from "react";
import type { ConnectorBotKey } from "@traycer/protocol/environment/connector-bot-settings";
import { useBotTelegram } from "@/hooks/bot-connectors/use-bot-telegram";
import { useTelegramCodePress } from "@/hooks/bot-connectors/use-telegram-code-press";
import { ServiceRow } from "./service-row";
import { TelegramConnectedRow } from "./telegram-connected-row";
import { TelegramSetupActions } from "./telegram-setup-actions";
import { telegramSetupStatus } from "./telegram-setup-status";

/** Telegram in a bot's Channels: its row, or the press that adds it. */
export interface TelegramChannel {
  /** Null while the bot has nothing in Telegram. */
  readonly row: ReactNode;
  /** Null once it has, and for someone who can't add it. */
  readonly add: (() => void) | null;
}

export function useTelegramChannel(args: {
  readonly bot: ConnectorBotKey;
  readonly botName: string;
  readonly offered: boolean;
  readonly canEdit: boolean;
  /** Something else about the bot is being saved. */
  readonly locked: boolean;
  /** Its computer is gone: what is connected can still be stopped. */
  readonly removalsOnly: boolean;
  /** Runs `then` once the panel that is open lets go. */
  readonly leave: (then: () => void) => void;
}): TelegramChannel {
  const { leave, removalsOnly } = args;
  const telegram = useBotTelegram(args);
  const press = useTelegramCodePress(telegram);
  const { standing } = telegram;
  if (standing === null) return { row: null, add: null };
  if (standing.kind === "connected")
    return {
      row: (
        <TelegramConnectedRow
          bot={args.bot}
          botName={args.botName}
          telegram={telegram}
          connected={standing}
          locked={args.locked}
          removalsOnly={removalsOnly}
          leave={leave}
        />
      ),
      add: null,
    };
  if (removalsOnly) return { row: null, add: null };
  if (standing.kind === "none")
    return {
      row: null,
      add: telegram.canEdit ? () => leave(() => press.press(false)) : null,
    };
  return {
    row: (
      <ServiceRow
        provider="telegram"
        status={telegramSetupStatus(standing)}
        menu={null}
      >
        <TelegramSetupActions telegram={telegram} press={press} />
      </ServiceRow>
    ),
    add: null,
  };
}
