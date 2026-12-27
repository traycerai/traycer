import type { ConnectorTriggerDescriptors } from "@traycer/protocol/environment/connector-trigger-descriptors";
import type { ConnectorProviderId } from "@traycer/protocol/environment/connector-bindings";
import {
  connectorCatalogueName,
  connectorCatalogueProvider,
} from "@traycer/protocol/environment/connector-catalogue";
import { GITHUB_ACCOUNT_COPY } from "@traycer/protocol/environment/connector-installs";
import type {
  ConnectorProposalStamp,
  DeferredTriggerProposalStamp,
  TriggerProposalStamp,
} from "@traycer/protocol/persistence/epic/connector-proposal";
import {
  ALL_SCOPE,
  shownLabel,
  unnamedPlace,
  type TriggerDraft,
} from "@/hooks/bot-triggers/bot-trigger-model";
import {
  placeId,
  placeLabel,
} from "@/hooks/bot-triggers/shared-trigger-places";
import { traycerPlace } from "@/hooks/bot-triggers/traycer-trigger-words";
import { proposedFilterWords } from "@/hooks/bot-triggers/trigger-words";
import type { ToolSegment } from "@/stores/composer/chat-store";
import {
  proposedEventLabel,
  resumesTrigger,
  type ProposalView,
} from "./trigger-proposal-policy";
import { eventKindWords, rowProvider } from "./trigger-row-words";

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

/**
 * What each service calls all its places, which the server names only "all". A
 * webhook has none, and a card of its own. A Traycer trigger's are its tasks.
 */
const EVERY_PLACE: Readonly<
  Record<Exclude<ConnectorProviderId, "webhook" | "traycer">, string>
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

function everyPlace(
  provider: ConnectorProviderId | null,
  trigger: TriggerDraft | undefined,
  names: string | null | undefined,
): string {
  if (provider === "traycer") return traycerPlace(trigger, names);
  return provider === null || provider === "webhook"
    ? unnamedPlace("", ALL_SCOPE)
    : EVERY_PLACE[provider];
}

function proposedTrigger({
  eventKind,
  filters,
}: TriggerProposalStamp | DeferredTriggerProposalStamp): TriggerDraft {
  return { kind: eventKind, parameters: filters };
}

function placeText(
  proposal: TriggerProposalStamp | DeferredTriggerProposalStamp,
  provider: ConnectorProviderId | null,
): string {
  const label = "state" in proposal ? undefined : proposal.scopeLabel;
  if (proposal.scopeKey === ALL_SCOPE)
    return everyPlace(provider, proposedTrigger(proposal), label);
  const id = placeId(proposal.scopeKey);
  if (provider === "pagerduty" && id !== null)
    return placeLabel("service", id, label);
  return "state" in proposal ? deferredScope(proposal) : proposal.scopeLabel;
}

export interface TriggerCardText {
  readonly name: string;
  readonly scope: string;
  /** Each event is followed by its own filters. */
  readonly chips: readonly string[];
  /** What the bot does with each event, `null` where the trigger doesn't say. */
  readonly instruction: string | null;
  /** Live event labels are searchable when Find can read the same saved rule. */
  readonly findEvent: boolean;
}

export function editedTriggerText(
  proposal: TriggerProposalStamp,
  view: ProposalView,
  descriptors: ConnectorTriggerDescriptors | undefined,
): TriggerCardText | null {
  if (view.action !== "manage" || !view.edited) return null;
  const { provider, scopeKey, scopeName, triggers, instruction } = view.binding;
  const definitions = descriptors?.providers.find(
    (service) => service.provider === provider,
  )?.bindingSchema.triggers;
  const known = scopeKey === proposal.scopeKey ? proposal.scopeLabel : "";
  const label = shownLabel(scopeName ?? "", shownLabel(known, ""));
  const id = scopeKey.slice(scopeKey.indexOf(":") + 1);
  const unnamed =
    label === "" || label === scopeKey || (label === id && MACHINE_ID.test(id));
  const place = unnamed ? unnamedPlace("", scopeKey) : label;
  return {
    name: connectorCatalogueName(proposal.catalogueId) ?? proposal.catalogueId,
    scope:
      scopeKey === ALL_SCOPE
        ? everyPlace(provider, triggers.at(0), scopeName)
        : place,
    findEvent: true,
    instruction: instruction ?? null,
    chips: triggers.flatMap((trigger) => {
      const event = definitions?.find(({ kind }) => kind === trigger.kind);
      // Linear saves ids and types alongside the chosen names. A card
      // can receive the binding before the service describes those fields.
      const { kind, parameters } = trigger;
      const filters =
        provider === "linear" && Object.hasOwn(parameters, "statusNames")
          ? Object.fromEntries(
              Object.entries(parameters).filter(
                ([key]) => key !== "stateIds" && key !== "stateTypes",
              ),
            )
          : parameters;
      return [
        shownLabel(event?.label ?? "", eventKindWords(kind)),
        ...proposedFilterWords(provider, { kind, parameters: filters }),
      ];
    }),
  };
}

export function triggerProposalText(
  proposal: TriggerProposalStamp | DeferredTriggerProposalStamp,
  eventLabel: string,
  edited: TriggerCardText | null | undefined,
): TriggerCardText {
  if (edited) return edited;
  const provider = connectorCatalogueProvider(proposal.catalogueId);
  return {
    name: connectorCatalogueName(proposal.catalogueId) ?? proposal.catalogueId,
    scope: placeText(proposal, provider),
    findEvent: "state" in proposal || proposal.dismissed,
    instruction: "state" in proposal ? null : (proposal.instruction ?? null),
    chips: [
      eventLabel,
      ...proposedFilterWords(provider, proposedTrigger(proposal)),
    ],
  };
}

export function triggerFindText(
  trigger: TriggerProposalStamp | DeferredTriggerProposalStamp,
  edited: TriggerCardText | null,
): string {
  const { chips, name, scope, findEvent, instruction } = triggerProposalText(
    trigger,
    proposedEventLabel(trigger, undefined),
    edited,
  );
  // The row's own lines are live, so its card marks only its heading.
  if (rowProvider(trigger.catalogueId) !== null)
    return resumesTrigger(trigger) ? `Resume ${name}` : name;
  const [event, ...rest] = chips;
  const place = findEvent ? [scope, event] : [scope];
  return [
    name,
    place.join(resumesTrigger(trigger) ? " · " : "\n"),
    ...rest,
    ...(instruction === null ? [] : [instruction]),
  ].join("\n");
}

/**
 * The words find counts in a proposal's card, `null` where the block has none.
 */
export function proposalFindText(
  segment: Pick<
    ToolSegment,
    | "connectorProposal"
    | "deferredTriggerProposal"
    | "triggerProposal"
    | "webhook"
  >,
  webhookWords: (
    bindingId: string,
  ) => { readonly name: string; readonly instruction: string } | null,
): string | null {
  const { connectorProposal, webhook } = segment;
  if (webhook !== undefined) {
    // The card names the webhook as the bot's list has it now, so a renamed
    // one is found by the name it is drawn with and not by the one it had.
    const words = webhookWords(webhook.bindingId) ?? webhook;
    return [words.name, words.instruction].join("\n");
  }
  if (connectorProposal !== undefined) {
    const { catalogueId, place, repository } = connectorProposal;
    return repository === undefined
      ? (place?.name ?? connectorCatalogueName(catalogueId))
      : proposedRepositoryTitle(repository);
  }
  const trigger = segment.deferredTriggerProposal ?? segment.triggerProposal;
  if (trigger === undefined) return null;
  return triggerFindText(trigger, null);
}
