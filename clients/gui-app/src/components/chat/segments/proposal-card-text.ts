import { connectorCatalogueName } from "@traycer/protocol/environment/connector-catalogue";
import { GITHUB_ACCOUNT_COPY } from "@traycer/protocol/environment/connector-installs";
import type {
  ConnectorProposalStamp,
  DeferredTriggerProposalStamp,
  TriggerProposalStamp,
} from "@traycer/protocol/persistence/epic/connector-proposal";
import { triggerParameterLabel } from "@/hooks/bot-triggers/bot-trigger-model";
import type { ReadWebhookCardWords } from "@/components/chat/segments/webhook/use-webhook-card-words";
import type { ToolSegment } from "@/stores/composer/chat-store";
import { proposedEventLabel } from "./trigger-proposal-policy";

/** Find's unit in the card of a connector or a trigger a bot proposed. */
export function proposalFindUnitId(blockId: string): string {
  return `proposal:${blockId}`;
}

/** The title of the card for a repository the bot can't reach. */
export function proposedRepositoryTitle(
  repository: NonNullable<ConnectorProposalStamp["repository"]>,
): string {
  return GITHUB_ACCOUNT_COPY.cardTitle(repository.name, repository.owner);
}

/** What a proposed trigger's card names besides its event. */
export function triggerProposalText(
  proposal: TriggerProposalStamp | DeferredTriggerProposalStamp,
): {
  readonly name: string;
  readonly scope: string;
  readonly filters: ReadonlyArray<string>;
} {
  return {
    name: connectorCatalogueName(proposal.catalogueId) ?? proposal.catalogueId,
    scope: "state" in proposal ? proposal.scopeKey : proposal.scopeLabel,
    filters: Object.entries(proposal.filters).map(
      ([key, value]) =>
        `${triggerParameterLabel(key)} · ${
          Array.isArray(value) ? value.join(", ") : String(value)
        }`,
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
    const { catalogueId, dismissed, repository } = connectorProposal;
    if (dismissed && !isBotConversation) return null;
    return repository === undefined
      ? connectorCatalogueName(catalogueId)
      : proposedRepositoryTitle(repository);
  }
  const trigger = segment.deferredTriggerProposal ?? segment.triggerProposal;
  if (trigger === undefined) return null;
  const dismissed =
    "state" in trigger ? trigger.state === "dismissed" : trigger.dismissed;
  if (dismissed && !isBotConversation) return null;
  const { filters, name, scope } = triggerProposalText(trigger);
  const event = isEventFound(trigger)
    ? [proposedEventLabel(trigger, undefined)]
    : [];
  return [name, scope, ...event, ...filters].join("\n");
}
