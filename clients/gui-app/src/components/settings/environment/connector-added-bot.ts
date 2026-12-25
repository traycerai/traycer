import { useState } from "react";
import type { ConnectorProviderId } from "@traycer/protocol/environment/connector-bindings";
import {
  usageBotKey,
  type ConnectorUsageBot,
} from "@traycer/protocol/environment/connector-usage";
import type { TriggerDraft } from "@/hooks/bot-triggers/bot-trigger-model";
import { listedBots, type ConnectorBots } from "./connector-list-model";

/** The trigger a pick of a bot made, until the person moves on from it. */
export interface AddedTrigger {
  /** The bot, as {@link usageBotKey} has it. */
  readonly botKey: string;
  readonly bindingId: string;
}

export interface AddingBots {
  readonly added: AddedTrigger | null;
  readonly setAdded: (added: AddedTrigger | null) => void;
}

/** What a pick adds with no form, for a service that has one obvious trigger. */
const AT_ONCE: ReadonlyMap<ConnectorProviderId, readonly TriggerDraft[]> =
  new Map([["pagerduty", [{ kind: "incident.triggered", parameters: {} }]]]);

export function triggersAtOnce(
  provider: ConnectorProviderId,
): readonly TriggerDraft[] | null {
  return AT_ONCE.get(provider) ?? null;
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
