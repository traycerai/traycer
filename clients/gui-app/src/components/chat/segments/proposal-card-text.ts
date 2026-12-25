import {
  connectorCatalogueName,
  connectorCatalogueProvider,
} from "@traycer/protocol/environment/connector-catalogue";
import type {
  DeferredTriggerProposalStamp,
  TriggerProposalStamp,
} from "@traycer/protocol/persistence/epic/connector-proposal";
import { proposedFilterWords } from "@/hooks/bot-triggers/trigger-words";
import type { ReadWebhookCardWords } from "@/components/chat/segments/webhook/use-webhook-card-words";
import type { ToolSegment } from "@/stores/composer/chat-store";
import { proposedEventLabel, resumesTrigger } from "./trigger-proposal-policy";

/** Find's unit in the card of a connector or a trigger a bot proposed. */
export function proposalFindUnitId(blockId: string): string {
  return `proposal:${blockId}`;
}

/** What a service calls all its places. The server names them only "all". */
const EVERY_PLACE: ReadonlyMap<string, string> = new Map([
  ["atlassian", "All projects"],
  ["github", "All repositories"],
  ["gitlab", "All connected projects"],
  ["linear", "All teams"],
  ["pagerduty", "All services"],
  ["sentry", "All projects"],
]);

function placeText(
  proposal: TriggerProposalStamp | DeferredTriggerProposalStamp,
): string {
  const { catalogueId, scopeKey } = proposal;
  const every = scopeKey === "all" ? EVERY_PLACE.get(catalogueId) : undefined;
  if (every !== undefined) return every;
  return "state" in proposal ? scopeKey : proposal.scopeLabel;
}

/**
 * What a proposed trigger's card and its settled row name besides its event,
 * the filters as the bot's trigger list says them.
 */
export function triggerProposalText(
  proposal: TriggerProposalStamp | DeferredTriggerProposalStamp,
): {
  readonly name: string;
  readonly scope: string;
  readonly filters: ReadonlyArray<string>;
} {
  return {
    name: connectorCatalogueName(proposal.catalogueId) ?? proposal.catalogueId,
    scope: placeText(proposal),
    filters: proposedFilterWords(
      connectorCatalogueProvider(proposal.catalogueId),
      { kind: proposal.eventKind, parameters: proposal.filters },
    ),
  };
}

/**
 * Whether find reads the event on a trigger's card. A card the person can act
 * on shows it in the provider's words, which only a signed-in read gives.
 */
export function isEventFound(
  proposal: TriggerProposalStamp | DeferredTriggerProposalStamp,
): boolean {
  return "state" in proposal || proposal.dismissed;
}

/**
 * The words find counts in a proposal's card, `null` where the block has none.
 * Only a bot's conversation still draws a card the person dismissed.
 */
export function proposalFindText(
  segment: Pick<
    ToolSegment,
    | "connectorProposal"
    | "deferredTriggerProposal"
    | "triggerProposal"
    | "webhook"
  >,
  isBotConversation: boolean,
  webhookWords: ReadWebhookCardWords,
): string | null {
  const { connectorProposal, webhook } = segment;
  if (webhook !== undefined) {
    // The card names the webhook as the bot's list has it now, so a renamed
    // one is found by the name it is drawn with and not by the one it had.
    const words = webhookWords(webhook.bindingId) ?? webhook;
    return [words.name, words.instruction].join("\n");
  }
  if (connectorProposal !== undefined) {
    return connectorProposal.dismissed && !isBotConversation
      ? null
      : connectorCatalogueName(connectorProposal.catalogueId);
  }
  const trigger = segment.deferredTriggerProposal ?? segment.triggerProposal;
  if (trigger === undefined) return null;
  const dismissed =
    "state" in trigger ? trigger.state === "dismissed" : trigger.dismissed;
  if (dismissed && !isBotConversation) return null;
  const { filters, name, scope } = triggerProposalText(trigger);
  const place = isEventFound(trigger)
    ? [scope, proposedEventLabel(trigger, undefined)]
    : [scope];
  return [
    name,
    place.join(resumesTrigger(trigger) ? " · " : "\n"),
    ...filters,
  ].join("\n");
}
