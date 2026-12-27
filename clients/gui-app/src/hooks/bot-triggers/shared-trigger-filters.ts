import type { ConnectorProviderId } from "@traycer/protocol/environment/connector-bindings";
import type { ConnectorBindingDetails } from "@traycer/protocol/environment/connector-bot-settings";
import {
  applyBindingTouch,
  type BindingTouch,
  type ExistingBindingDraft,
  type TriggerDraft,
} from "@/hooks/bot-triggers/bot-trigger-model";
import {
  knownChoice,
  placesEmptied,
  sharedParameters,
  storedList,
  triggerServiceForm,
  type SharedFilterValues,
  type SharedTriggerFilters,
} from "@/hooks/bot-triggers/trigger-form-services";

type Parameters = TriggerDraft["parameters"];

/**
 * What the shared filters leave in over all of `triggers`. Where the events
 * differ, whatever one of them lets through stays in.
 */
export function sharedValues(
  shared: SharedTriggerFilters,
  triggers: readonly TriggerDraft[],
): SharedFilterValues {
  return Object.fromEntries(
    sharedParameters(shared).map((key) => {
      const lists = triggers.map(({ parameters }) =>
        knownList(shared, key, storedList(parameters[key]) ?? []),
      );
      return [
        key,
        lists.includes(null)
          ? null
          : knownList(
              shared,
              key,
              lists.flatMap((list) => list ?? []),
            ),
      ];
    }),
  );
}

/**
 * {@link sharedValues} of a draft, where an empty list of places is one the
 * person emptied: it stays empty until they pick again.
 */
export function draftValues(
  shared: SharedTriggerFilters,
  triggers: readonly TriggerDraft[],
): SharedFilterValues {
  const values = sharedValues(shared, triggers);
  return placesEmptied(shared, triggers)
    ? { ...values, [shared.places.parameter]: [] }
    : values;
}

/** Each event once, all with the same shared filters. */
export function withSharedValues(
  triggers: readonly TriggerDraft[],
  values: SharedFilterValues,
): readonly TriggerDraft[] {
  const kinds = new Set<string>();
  return triggers.flatMap(({ kind, parameters: stored }) => {
    if (kinds.has(kind)) return [];
    kinds.add(kind);
    const parameters: Parameters = { ...stored };
    for (const [key, list] of Object.entries(values)) {
      if (list === null) delete parameters[key];
      else parameters[key] = [...list];
    }
    return [{ kind, parameters }];
  });
}

/**
 * The triggers as the service's form can show them and its server takes them.
 * The very same list where they are so already.
 */
export function withFiltersShared(
  provider: ConnectorProviderId,
  triggers: readonly TriggerDraft[],
): readonly TriggerDraft[] {
  const { shared } = triggerServiceForm(provider);
  if (shared === undefined || filtersAreShared(shared, triggers))
    return triggers;
  return withSharedValues(triggers, draftValues(shared, triggers));
}

export function filtersAreShared(
  shared: SharedTriggerFilters,
  triggers: readonly TriggerDraft[],
): boolean {
  const kinds = new Set(triggers.map(({ kind }) => kind));
  return (
    kinds.size === triggers.length &&
    !valuesDiffer(shared, triggers, sharedParameters(shared)) &&
    // "High" is not what the service calls it, and matches nothing there.
    triggers.every(({ parameters }) =>
      shared.groups.every(({ items, parameter }) =>
        (storedList(parameters[parameter]) ?? []).every(
          (value) => items === null || knownChoice({ items }, value) === value,
        ),
      ),
    )
  );
}

/** Says which filters the events of a stored trigger don't share yet. */
export function evenedText(
  shared: SharedTriggerFilters,
  triggers: readonly TriggerDraft[],
): string | null {
  const { places, groups, evened } = shared;
  const placesDiffer = valuesDiffer(shared, triggers, [places.parameter]);
  const groupsDiffer = valuesDiffer(
    shared,
    triggers,
    groups.map(({ parameter }) => parameter),
  );
  if (placesDiffer && groupsDiffer) return evened.both;
  if (placesDiffer) return evened.places;
  return groupsDiffer ? evened.groups : null;
}

/**
 * The row as shown: the read row, with the person's touches laid on it. An
 * edited one goes out as the service's form shows it.
 */
export function shownDraft(
  binding: ConnectorBindingDetails,
  touch: BindingTouch | null,
): ExistingBindingDraft {
  const draft = applyBindingTouch(binding, touch);
  return touch === null
    ? draft
    : {
        ...draft,
        triggers: withFiltersShared(binding.provider, draft.triggers),
      };
}

function valuesDiffer(
  shared: SharedTriggerFilters,
  triggers: readonly TriggerDraft[],
  keys: readonly string[],
): boolean {
  const values = sharedValues(shared, triggers);
  return triggers.some(({ parameters }) =>
    keys.some((key) => {
      const list = knownList(shared, key, storedList(parameters[key]) ?? []);
      return !sameChoices(list, values[key]);
    }),
  );
}

/** A filter in the values the form knows; null where it leaves nothing out. */
function knownList(
  { groups }: SharedTriggerFilters,
  key: string,
  stored: readonly string[],
): readonly string[] | null {
  const items = groups.find(({ parameter }) => parameter === key)?.items ?? [];
  const list = [
    ...new Set(stored.map((value) => knownChoice({ items }, value))),
  ];
  const complete =
    items.length > 0 && items.every(({ value }) => list.includes(value));
  return list.length === 0 || complete ? null : list;
}

export function sameChoices(
  left: readonly string[] | null,
  right: readonly string[] | null,
): boolean {
  if (left === null || right === null) return left === right;
  return (
    left.length === right.length && left.every((value) => right.includes(value))
  );
}
