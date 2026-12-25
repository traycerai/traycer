import type { ConnectorProviderId } from "@traycer/protocol/environment/connector-bindings";
import { readSentryRule } from "@traycer/protocol/environment/connector-bot-settings";
import {
  connectorCatalogueName,
  connectorCatalogueProvider,
} from "@traycer/protocol/environment/connector-catalogue";
import type {
  DeferredTriggerProposalStamp,
  TriggerProposalStamp,
} from "@traycer/protocol/persistence/epic/connector-proposal";
import {
  ALL_SCOPE,
  triggerParameterLabel,
  unnamedPlace,
} from "@/hooks/bot-triggers/bot-trigger-model";
import type { ReadWebhookCardWords } from "@/components/chat/segments/webhook/use-webhook-card-words";
import type { ToolSegment } from "@/stores/composer/chat-store";
import { proposedEventLabel, resumesTrigger } from "./trigger-proposal-policy";

/** Find's unit in the card of a connector or a trigger a bot proposed. */
export function proposalFindUnitId(blockId: string): string {
  return `proposal:${blockId}`;
}

/** A machine id: digits or capitals with a digit, a UUID, or a Teams thread. */
const MACHINE_ID =
  /^[A-Z0-9]*[0-9][A-Z0-9]*$|^[0-9a-f]{8}-[0-9a-f]{4}-|@thread/u;

/**
 * A waiting card has only the scope key. A name the bot wrote, as in
 * `project:checkout-web`, is read; an id, as in `repo:123`, is not.
 */
function deferredScope(proposal: DeferredTriggerProposalStamp): string {
  const { catalogueId, scopeKey } = proposal;
  const name = scopeKey.slice(scopeKey.indexOf(":") + 1);
  return MACHINE_ID.test(name)
    ? unnamedPlace(connectorCatalogueProvider(catalogueId) ?? "", scopeKey)
    : name;
}

/** What a Sentry trigger with no filter listens to, as its row says it. */
const UNFILTERED: ReadonlyMap<string, string> = new Map([
  ["issue.created", "All levels"],
  ["issue.regressed", "All levels"],
  ["alert.triggered", "Any rule"],
]);

/** A filter as a chip, or in the words the trigger's row has for it. */
function filterText(
  key: string,
  values: ReadonlyArray<string>,
  inRow: boolean,
): string {
  if (inRow && key === "levels") {
    return values
      .map((level) => level.charAt(0).toUpperCase() + level.slice(1))
      .join(", ");
  }
  const label = triggerParameterLabel(key);
  if (key !== "rules") return `${label} · ${values.join(", ")}`;
  const rules = values.map((value) => {
    const { id, name } = readSentryRule(value);
    return name ?? (inRow ? `${label} ${id}` : id);
  });
  return inRow ? rules.join(", ") : `${label} · ${rules.join(", ")}`;
}

function filterTexts(
  proposal: TriggerProposalStamp | DeferredTriggerProposalStamp,
): ReadonlyArray<string> {
  const inRow = resumesTrigger(proposal);
  const texts = Object.entries(proposal.filters).flatMap(([key, value]) => {
    const values = Array.isArray(value) ? value : [String(value)];
    // An empty list filters nothing out.
    return values.length === 0 ? [] : [filterText(key, values, inRow)];
  });
  if (!inRow || texts.length > 0 || proposal.catalogueId !== "sentry") {
    return texts;
  }
  const all = UNFILTERED.get(proposal.eventKind);
  return all === undefined ? [] : [all];
}

/**
 * What each service calls all its places, which the server names only "all". A
 * webhook has none, and a card of its own.
 */
const EVERY_PLACE: Readonly<
  Record<Exclude<ConnectorProviderId, "webhook">, string>
> = {
  slack: "All channels",
  github: "All repositories",
  linear: "All teams",
  sentry: "All projects",
  pagerduty: "All services",
  discord: "All channels",
  telegram: "All chats",
  teams: "All channels",
  gitlab: "All connected projects",
  jira: "All projects",
};

function placeText(
  proposal: TriggerProposalStamp | DeferredTriggerProposalStamp,
): string {
  if (proposal.scopeKey === ALL_SCOPE) {
    const provider = connectorCatalogueProvider(proposal.catalogueId);
    return provider === null || provider === "webhook"
      ? unnamedPlace("", ALL_SCOPE)
      : EVERY_PLACE[provider];
  }
  return "state" in proposal ? deferredScope(proposal) : proposal.scopeLabel;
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
    scope: placeText(proposal),
    filters: filterTexts(proposal),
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
