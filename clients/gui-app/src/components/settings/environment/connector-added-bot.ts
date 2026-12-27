import { useState } from "react";
import {
  usageBotKey,
  type ConnectorUsageBot,
} from "@traycer/protocol/environment/connector-usage";
import { listedBots, type ConnectorBots } from "./connector-list-model";

/** The trigger a pick of a bot made, until the person moves on from it. */
export interface AddedTrigger {
  /** The bot, as {@link usageBotKey} has it. */
  readonly botKey: string;
  readonly bindingId: string;
  readonly serviceId: string | null;
}

export interface AddingBots {
  readonly added: AddedTrigger | null;
  readonly setAdded: (added: AddedTrigger | null) => void;
}

/**
 * The bot a person just gave a connector to. Its row's list opens by itself
 * as soon as the bot is in it.
 */
export function useAddedBot(
  usedBy: ConnectorBots,
  openList: () => void,
): AddingBots {
  const [added, setAdded] = useState<AddedTrigger | null>(null);
  const [opened, setOpened] = useState<AddedTrigger | null>(null);
  if (added !== null && added !== opened && lists(usedBy, added)) {
    setOpened(added);
    openList();
  }
  return { added, setAdded };
}

function lists(usedBy: ConnectorBots, { botKey }: AddedTrigger): boolean {
  return (
    listedBots(usedBy)?.bots.some((bot) => usageBotKey(bot) === botKey) ?? false
  );
}

/** Whether a row stands for what was just added to it. */
export function isAddedTo(
  bot: ConnectorUsageBot,
  added: AddedTrigger | null,
): added is AddedTrigger {
  return added !== null && added.botKey === usageBotKey(bot);
}
