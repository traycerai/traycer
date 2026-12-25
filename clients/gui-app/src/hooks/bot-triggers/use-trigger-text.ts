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
import {
  listedEntriesOf,
  listedFilterOf,
  triggerLines,
} from "@/hooks/bot-triggers/trigger-words";
import {
  useBotTriggerScopeOptions,
  useNextPages,
  type BotTriggerScopeOptions,
} from "@/hooks/bot-triggers/use-bot-connector-options";
import {
  choiceLabel,
  choicesAtPlace,
} from "@/hooks/bot-triggers/use-listed-choices";

/** What a trigger listens to, in words, with the names its service gives. */
export function useTriggerText(input: {
  readonly bot: ConnectorBotKey;
  readonly binding: ConnectorBindingDetails;
  readonly descriptor: ConnectorBindingSchema;
  /** Whether to ask the service for its names. */
  readonly read: boolean;
}): {
  readonly lines: readonly string[];
  /** Why it can't start the bot any more: it names something gone. */
  readonly gone: string | null;
} {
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
      : choicesAtPlace(filter, entries, choices.whole, scopeKey).entries;
  const place = everywhere
    ? allPlacesLabel(descriptor)
    : shownLabel(
        listed?.label ?? binding.scopeName ?? "",
        `1 ${scopeLabels(placeKind(descriptor)).name.toLowerCase()}`,
      );
  return {
    lines: triggerLines({
      binding,
      descriptor,
      place,
      listedName: (entry) => {
        const choice = stored.find((item) => item.stored === entry);
        if (filter === null || choice === undefined) return null;
        const { label, option } = choice;
        return label ?? (option === null ? null : choiceLabel(filter, option));
      },
    }),
    gone: stored.some((choice) => choice.gone)
      ? (filter?.gone ?? null)
      : placeGoneLine(binding, places.whole, place),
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
