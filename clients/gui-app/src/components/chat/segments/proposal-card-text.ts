import { connectorCatalogueName } from "@traycer/protocol/environment/connector-catalogue";
import type {
  DeferredTriggerProposalStamp,
  TriggerProposalStamp,
} from "@traycer/protocol/persistence/epic/connector-proposal";
import { triggerParameterLabel } from "@/hooks/bot-triggers/bot-trigger-model";
import type { ToolSegment } from "@/stores/composer/chat-store";
import { proposedEventLabel, resumesTrigger } from "./trigger-proposal-policy";

/** Find's unit in the card of a connector or a trigger a bot proposed. */
export function proposalFindUnitId(blockId: string): string {
  return `proposal:${blockId}`;
}

/** What a proposed trigger's card names besides its event. */
export function triggerProposalText(
  proposal: TriggerProposalStamp | DeferredTriggerProposalStamp,
): {
  readonly name: string;
  readonly scope: string;
  readonly filters: ReadonlyArray<string>;
} {
  const resumes = resumesTrigger(proposal);
  return {
    name: connectorCatalogueName(proposal.catalogueId) ?? proposal.catalogueId,
    scope: "state" in proposal ? proposal.scopeKey : proposal.scopeLabel,
    filters: Object.entries(proposal.filters).map(([key, value]) => {
      const values = Array.isArray(value) ? value.join(", ") : String(value);
      return resumes && key === "levels"
        ? values.charAt(0).toUpperCase() + values.slice(1)
        : `${triggerParameterLabel(key)} · ${values}`;
    }),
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
    "connectorProposal" | "deferredTriggerProposal" | "triggerProposal"
  >,
  isBotConversation: boolean,
): string | null {
  const { connectorProposal } = segment;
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
