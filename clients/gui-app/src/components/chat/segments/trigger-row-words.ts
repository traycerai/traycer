import type {
  ConnectorBindingSchema,
  ConnectorProviderId,
} from "@traycer/protocol/environment/connector-bindings";
import { connectorCatalogueProvider } from "@traycer/protocol/environment/connector-catalogue";
import { eventsAfterReplacing } from "@traycer/protocol/environment/connector-trigger-replacement";
import type {
  DeferredTriggerProposalStamp,
  TriggerProposalStamp,
} from "@traycer/protocol/persistence/epic/connector-proposal";
import {
  shownLabel,
  type TriggerDraft,
} from "@/hooks/bot-triggers/bot-trigger-model";
import { placeId } from "@/hooks/bot-triggers/shared-trigger-places";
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

/** What a trigger will listen to, as the card that proposes it draws it. */
export interface ProposedRowWords extends TriggerRowWords {
  /** The words of the trigger whose place it takes, `null` where there is none. */
  readonly replaces: string | null;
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

/** The same beside what it happened to: "incident.triggered" is "Triggered". */
export function eventKindWord(kind: string): string {
  return eventKindWords(kind.slice(kind.indexOf(".") + 1));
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

/**
 * The whole trigger there will be once the proposal is allowed. `replaced` is
 * the one whose place it takes, whose other events it keeps.
 */
export function proposedRow(
  proposal: TriggerProposalStamp | DeferredTriggerProposalStamp,
  replaced: TriggerRow | null,
): TriggerRow {
  const { catalogueId, scopeKey, eventKind, filters } = proposal;
  const triggers = [{ kind: eventKind, parameters: filters }];
  const provider = connectorCatalogueProvider(catalogueId);
  if (provider === null || replaced === null) return { scopeKey, triggers };
  return {
    scopeKey,
    triggers: eventsAfterReplacing(
      { provider, triggers: [...replaced.triggers] },
      { provider, triggers },
    ),
  };
}

/** The trigger a proposal takes the place of, as it was when the bot asked. */
export function replacedWhenAsked(
  proposal: TriggerProposalStamp | DeferredTriggerProposalStamp,
): TriggerRow | null {
  return "state" in proposal ? null : (proposal.replaced ?? null);
}

/** Older proposals can carry the service key or its bare id as the label. */
export function hasServiceName({ key, label }: BotTriggerScopeOption): boolean {
  const name = shownLabel(label, "");
  const id = placeId(key);
  return name !== "" && name !== key && name !== id && name !== `Service ${id}`;
}

/** The place a proposal names, for a row that can't read any names. */
export function proposedPlaces(
  proposal: TriggerProposalStamp | DeferredTriggerProposalStamp,
): readonly BotTriggerScopeOption[] {
  if ("state" in proposal) return [];
  const place = { key: proposal.scopeKey, label: proposal.scopeLabel };
  return proposal.catalogueId === "pagerduty" && !hasServiceName(place)
    ? []
    : [place];
}

/** The words of a proposal's row, from nothing but what it holds. */
export function proposedRowWords(
  proposal: TriggerProposalStamp | DeferredTriggerProposalStamp,
): ProposedRowWords | null {
  const provider = rowProvider(proposal.catalogueId);
  if (provider === null) return null;
  const replaced = replacedWhenAsked(proposal);
  const lineOf = (row: TriggerRow) =>
    triggerRowLine(provider, row, {
      descriptor: null,
      list: { options: proposedPlaces(proposal), whole: null },
      priorities: null,
    });
  const line = lineOf(proposedRow(proposal, replaced));
  return line === null
    ? null
    : {
        line,
        week: null,
        replaces: replaced === null ? null : lineOf(replaced),
      };
}
