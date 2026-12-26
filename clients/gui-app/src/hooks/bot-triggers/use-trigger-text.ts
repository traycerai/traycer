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
} from "@/hooks/bot-triggers/trigger-form-services";
import {
  listedEntriesOf,
  listedFilterOf,
  storedIdsOf,
  triggerLines,
} from "@/hooks/bot-triggers/trigger-words";
import {
  useBotTriggerScopeOptions,
  useNextPages,
} from "@/hooks/bot-triggers/use-bot-connector-options";
import {
  choiceLabel,
  choicesAtPlace,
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
  /** Says that its filter names something the service no longer has. */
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

/** The words of a trigger with one place, and one filter of its service's. */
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
  // Every row reads the later pages for itself, so only one without a name does.
  useNextPages(
    places,
    listed === undefined && shownLabel(binding.scopeName ?? "", "") === "",
  );
  const filter = listedFilterOf(binding);
  const entries = listedEntriesOf(binding);
  const choices = useBotTriggerScopeOptions({
    ...source,
    scopeKind: filter?.scopeKind ?? "",
    enabled: read && filter !== null && entries.length > 0,
  });
  useNextPages(choices, true);
  const stored =
    filter === null
      ? []
      : choicesAtPlace({
          choices: filter,
          stored: entries,
          storedIds: binding.triggers.flatMap(({ parameters }) =>
            storedIdsOf(filter, parameters),
          ),
          whole: choices.whole,
          scopeKey,
        }).entries;
  return {
    lines: triggerLines({
      binding,
      descriptor,
      place: everywhere
        ? allPlacesLabel(descriptor)
        : shownLabel(
            listed?.label ?? binding.scopeName ?? "",
            `1 ${scopeLabels(placeKind(descriptor)).name.toLowerCase()}`,
          ),
      listedName: (entry) => {
        const choice = stored.find((item) => item.stored === entry);
        if (filter === null || choice === undefined) return null;
        const { label, option } = choice;
        return label ?? (option === null ? null : choiceLabel(filter, option));
      },
    }),
    gone: stored.some((choice) => choice.gone) ? (filter?.gone ?? null) : null,
  };
}
