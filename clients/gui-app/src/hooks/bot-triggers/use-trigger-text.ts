import type { ConnectorBindingSchema } from "@traycer/protocol/environment/connector-bindings";
import type {
  ConnectorBindingDetails,
  ConnectorBotKey,
} from "@traycer/protocol/environment/connector-bot-settings";
import { ALL_SCOPE, shownLabel } from "@/hooks/bot-triggers/bot-trigger-model";
import {
  allPlacesLabel,
  placeKind,
  scopeLabels,
  triggerServiceForm,
} from "@/hooks/bot-triggers/trigger-form-services";
import { traycerPlace } from "@/hooks/bot-triggers/traycer-trigger-words";
import {
  listedFiltersOf,
  triggerLines,
  type ListedFilter,
} from "@/hooks/bot-triggers/trigger-words";
import {
  useBotTriggerScopeOptions,
  useNextPages,
  type BotTriggerScopeOptions,
} from "@/hooks/bot-triggers/use-bot-connector-options";
import type { TriggerCountSource } from "@/hooks/bot-triggers/use-trigger-counts";
import {
  choiceLabel,
  choicesAtPlace,
  useListedChoices,
  type StoredChoice,
} from "@/hooks/bot-triggers/use-listed-choices";
import { useSharedTriggerLines } from "@/hooks/bot-triggers/use-shared-trigger-lines";

interface TriggerTextInput {
  readonly bot: ConnectorBotKey;
  readonly binding: ConnectorBindingDetails;
  readonly descriptor: ConnectorBindingSchema;
  /** Whether to ask the service for its names. */
  readonly read: boolean;
}

interface TriggerText {
  readonly lines: readonly string[];
  /** Why it can't start the bot any more: it names something gone. */
  readonly gone: string | null;
}

/** What a trigger listens to, in words, with the names its service gives. */
export function useTriggerText(input: TriggerTextInput): TriggerText {
  const shared = useSharedTriggerLines(input);
  const own = usePlaceAndFilterText({
    ...input,
    read: input.read && shared === null,
  });
  return shared === null ? own : { ...own, lines: shared };
}

/** The words of a trigger with one place, and its service's filters. */
function usePlaceAndFilterText(input: TriggerTextInput): TriggerText {
  const { bot, binding, descriptor, read } = input;
  const { provider, installKey, scopeKey } = binding;
  const source = { bot, provider, installKey };
  const everywhere = scopeKey === ALL_SCOPE;
  const places = useBotTriggerScopeOptions({
    ...source,
    scopeKind: placeKind(descriptor),
    enabled: read && !everywhere,
  });
  const listed = places.options.find(({ key }) => key === scopeKey);
  useNextPages(places, listed === undefined && needsWholeList(binding));
  // A service lists the choices of two filters at most: Jira's people and
  // statuses.
  const filters = listedFiltersOf(binding);
  const first = useStoredChoices(source, filters.at(0), scopeKey, read);
  const second = useStoredChoices(source, filters.at(1), scopeKey, read);
  const stored = [...first.entries, ...second.entries];
  const place = everywhere
    ? everyPlace(binding, descriptor)
    : shownLabel(
        listed?.label ?? "",
        shownLabel(
          binding.scopeName ?? "",
          `1 ${scopeLabels(placeKind(descriptor)).name.toLowerCase()}`,
        ),
      );
  return {
    lines: triggerLines({
      binding,
      descriptor,
      place,
      listedName: (entry) =>
        stored.find((choice) => choice.stored === entry)?.label ?? null,
    }),
    gone:
      first.gone ?? second.gone ?? placeGoneLine(binding, places.whole, place),
  };
}

function everyPlace(
  { provider, scopeName, triggers }: ConnectorBindingDetails,
  descriptor: ConnectorBindingSchema,
): string {
  return provider === "traycer"
    ? traycerPlace(triggers.at(0)?.parameters ?? {}, scopeName)
    : allPlacesLabel(descriptor);
}

/** What a filter's stored entries stand for, read where it has any. */
function useStoredChoices(
  source: TriggerCountSource,
  filter: ListedFilter | undefined,
  scopeKey: string,
  read: boolean,
): {
  readonly entries: readonly StoredChoice[];
  /** Said where an entry is no longer listed. */
  readonly gone: string | null;
} {
  const list = useListedChoices(
    source,
    filter?.choices.scopeKind ?? "",
    read && filter !== undefined && filter.entries.length > 0,
    false,
  );
  if (filter === undefined) return { entries: [], gone: null };
  const { choices } = filter;
  const { entries } = choicesAtPlace({
    choices,
    stored: filter.entries,
    storedIds: filter.storedIds,
    whole: list.whole,
    scopeKey,
  });
  return {
    // After an event's name stands the service's name for a choice: what is
    // stored may be an account id, or a status typed in another case.
    // Elsewhere the stored name stands, and the service's where none is stored.
    entries: entries.map((entry) => {
      if (entry.option === null) return entry;
      if (choices.afterEvent === null && entry.label !== null) return entry;
      return { ...entry, label: choiceLabel(choices, entry.option) };
    }),
    gone: entries.some((entry) => entry.gone) ? filter.choices.gone : null,
  };
}

/**
 * Every row reads the later pages for itself, so only one that lacks its name
 * does, or one that says when its place is gone.
 */
function needsWholeList({
  provider,
  scopeName,
}: ConnectorBindingDetails): boolean {
  return (
    triggerServiceForm(provider).placeGone !== null ||
    shownLabel(scopeName ?? "", "") === ""
  );
}

/** Why a trigger's place no longer sends events, once the whole list lacks it. */
function placeGoneLine(
  { provider, scopeKey }: ConnectorBindingDetails,
  whole: BotTriggerScopeOptions["whole"],
  place: string,
): string | null {
  const { placeGone } = triggerServiceForm(provider);
  if (placeGone === null || whole === null || scopeKey === ALL_SCOPE)
    return null;
  return whole.some(({ key }) => key === scopeKey) ? null : placeGone(place);
}
