import type { ConnectorBindingSchema } from "@traycer/protocol/environment/connector-bindings";
import {
  shownLabel,
  type TriggerDraft,
} from "@/hooks/bot-triggers/bot-trigger-model";
import {
  filtersAreShared,
  sharedValues,
} from "@/hooks/bot-triggers/shared-trigger-filters";
import {
  chosenPlaces,
  namedPlaces,
  placesText,
} from "@/hooks/bot-triggers/shared-trigger-places";
import {
  placeKind,
  type SharedTriggerFilters,
  type TriggerChoice,
} from "@/hooks/bot-triggers/trigger-form-services";
import type { BotTriggerScopeOptions } from "@/hooks/bot-triggers/use-bot-connector-options";

/** What a trigger's row says of a service whose events share their filters. */
export type SharedRowText = {
  readonly places: string;
  readonly lines: readonly string[];
};

interface SharedRow {
  readonly shared: SharedTriggerFilters;
  readonly descriptor: ConnectorBindingSchema;
  readonly scopeKey: string;
  readonly triggers: readonly TriggerDraft[];
  readonly list: Pick<BotTriggerScopeOptions, "options" | "whole">;
  /** The choices only the service can name; null while they aren't known. */
  readonly named: readonly TriggerChoice[] | null;
}

/** The IDs in a trigger that only its service can name. */
export function idsToName(
  shared: SharedTriggerFilters | undefined,
  { scopeKey, triggers }: Pick<SharedRow, "scopeKey" | "triggers">,
): {
  readonly places: readonly string[];
  readonly priorities: readonly string[];
} {
  if (shared === undefined) return { places: [], priorities: [] };
  // Each event for itself: one stored without a filter doesn't hide the others'.
  const stored = triggers.map((trigger) => sharedValues(shared, [trigger]));
  const once = (ids: readonly string[]) => [...new Set(ids)];
  return {
    places: once(
      stored.flatMap((values) => chosenPlaces(shared, scopeKey, values) ?? []),
    ),
    priorities: once(stored.flatMap(({ priorityIds }) => priorityIds ?? [])),
  };
}

/** {@link sharedRowText} as a list draws it: where, and to which events, first. */
export function sharedRowLines(input: SharedRow): readonly string[] {
  const { places, lines } = sharedRowText(input);
  if (!filtersAreShared(input.shared, input.triggers))
    return [places, ...lines];
  const [events, ...filters] = lines;
  return [`${places} · ${events}`, ...filters];
}

/**
 * One line of events and one of filters. Events that were stored with filters
 * of their own each say theirs.
 */
export function sharedRowText(input: SharedRow): SharedRowText {
  const { shared, descriptor, scopeKey, triggers, list, named } = input;
  const kind = placeKind(descriptor);
  const placesOf = (some: readonly TriggerDraft[]): string => {
    const ids = chosenPlaces(shared, scopeKey, sharedValues(shared, some));
    return placesText(
      kind,
      ids,
      ids === null ? null : namedPlaces(kind, ids, list),
    );
  };
  const eventOf = (trigger: TriggerDraft): string =>
    shownLabel(
      descriptor.triggers.find((def) => def.kind === trigger.kind)?.label ?? "",
      trigger.kind,
    );
  const places = placesOf(triggers);
  if (filtersAreShared(shared, triggers))
    return {
      places,
      lines: [
        triggers.map(eventOf).join(", "),
        shared.summary(sharedValues(shared, triggers), named),
      ],
    };
  const samePlaces = triggers.every(
    (trigger) => placesOf([trigger]) === places,
  );
  return {
    places,
    lines: triggers.map((trigger) => {
      const filters = shared.summary(sharedValues(shared, [trigger]), named);
      return `${eventOf(trigger)}: ${samePlaces ? "" : `${placesOf([trigger])} · `}${filters}`;
    }),
  };
}
