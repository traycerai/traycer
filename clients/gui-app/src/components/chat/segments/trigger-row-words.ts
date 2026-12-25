import type {
  ConnectorBindingSchema,
  ConnectorProviderId,
} from "@traycer/protocol/environment/connector-bindings";
import { connectorCatalogueProvider } from "@traycer/protocol/environment/connector-catalogue";
import type {
  DeferredTriggerProposalStamp,
  TriggerProposalStamp,
} from "@traycer/protocol/persistence/epic/connector-proposal";
import type { TriggerDraft } from "@/hooks/bot-triggers/bot-trigger-model";
import {
  triggerServiceForm,
  type TriggerChoice,
} from "@/hooks/bot-triggers/trigger-form-services";
import { sharedRowText } from "@/hooks/bot-triggers/trigger-row-text";
import type {
  BotTriggerScopeOption,
  BotTriggerScopeOptions,
} from "@/hooks/bot-triggers/use-bot-connector-options";

type PlaceNames = Pick<BotTriggerScopeOptions, "options" | "whole">;

/** What a trigger listens to, as its card in a bot's chat draws it. */
export interface TriggerRowWords {
  /** "All services · Incident triggered · High and low urgency" */
  readonly line: string;
  /** "Last 7 days: 31 incidents, 4 high"; `null` while that isn't known. */
  readonly week: string | null;
}

export interface TriggerRow {
  readonly scopeKey: string;
  readonly triggers: readonly TriggerDraft[];
}

/** What a place of such a trigger is called in its scope key. */
export const PLACE_KIND = "service";

/** A kind in plain words: "incident.triggered" is "Incident triggered". */
export function eventKindWords(kind: string): string {
  const words = kind.replace(/[._]/g, " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/**
 * The service of a proposal, or of a line about a trigger, whose triggers read
 * as one row in a chat too, not as an event with its filters, because every
 * event of such a trigger has the same ones. `null` for any other.
 */
export function rowProvider(catalogueId: string): ConnectorProviderId | null {
  const provider = connectorCatalogueProvider(catalogueId);
  return provider !== null && triggerServiceForm(provider).shared !== undefined
    ? provider
    : null;
}

/**
 * The words of a trigger's row on one line, `null` for a service that has no
 * such row. A place that `list` doesn't name is counted, never shown by id.
 */
export function triggerRowLine(
  provider: ConnectorProviderId,
  { scopeKey, triggers }: TriggerRow,
  known: {
    readonly descriptor: ConnectorBindingSchema | null;
    readonly list: PlaceNames;
    readonly priorities: readonly TriggerChoice[] | null;
  },
): string | null {
  const { shared } = triggerServiceForm(provider);
  if (shared === undefined) return null;
  const { places, lines } = sharedRowText({
    shared,
    descriptor: known.descriptor ?? describedByKind(triggers),
    scopeKey,
    triggers,
    list: known.list,
    named: known.priorities,
  });
  return [places, ...lines].join(" · ");
}

/** Stands in for a service's own words where no read may ask for them. */
function describedByKind(
  triggers: readonly TriggerDraft[],
): ConnectorBindingSchema {
  return {
    scopeKinds: [PLACE_KIND],
    triggers: triggers.map(({ kind }) => ({
      kind,
      label: eventKindWords(kind),
      sender: "system",
      requiresExistingConversation: false,
      addressesBot: false,
      parameters: [],
    })),
  };
}

export function proposedRow(
  proposal: TriggerProposalStamp | DeferredTriggerProposalStamp,
): TriggerRow {
  const { scopeKey, eventKind, filters } = proposal;
  return { scopeKey, triggers: [{ kind: eventKind, parameters: filters }] };
}

/** The place a proposal names, for a row that can't read any names. */
export function proposedPlaces(
  proposal: TriggerProposalStamp | DeferredTriggerProposalStamp,
): readonly BotTriggerScopeOption[] {
  return "state" in proposal
    ? []
    : [{ key: proposal.scopeKey, label: proposal.scopeLabel }];
}

/** {@link triggerRowLine} of a proposal, from nothing but what it holds. */
export function proposedRowLine(
  proposal: TriggerProposalStamp | DeferredTriggerProposalStamp,
): string | null {
  const provider = rowProvider(proposal.catalogueId);
  return provider === null
    ? null
    : triggerRowLine(provider, proposedRow(proposal), {
        descriptor: null,
        list: { options: proposedPlaces(proposal), whole: null },
        priorities: null,
      });
}
