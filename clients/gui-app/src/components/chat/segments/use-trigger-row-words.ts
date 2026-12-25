import type { ConnectorProviderId } from "@traycer/protocol/environment/connector-bindings";
import type { ConnectorBotKey } from "@traycer/protocol/environment/connector-bot-settings";
import { useBotTriggerDescriptorsQuery } from "@/hooks/bot-connectors/use-bot-trigger-descriptors-query";
import { sharedValues } from "@/hooks/bot-triggers/shared-trigger-filters";
import {
  chosenPlaces,
  namedPlaces,
} from "@/hooks/bot-triggers/shared-trigger-places";
import { triggerServiceForm } from "@/hooks/bot-triggers/trigger-form-services";
import {
  useBotTriggerScopeOptions,
  useNextPages,
  type BotTriggerScopeOption,
} from "@/hooks/bot-triggers/use-bot-connector-options";
import { usePagerDutyPriorities } from "@/hooks/bot-triggers/use-pagerduty-priorities";
import { useSharedWeekText } from "@/hooks/bot-triggers/use-shared-week-text";
import {
  PLACE_KIND,
  triggerRowLine,
  type TriggerRow,
  type TriggerRowWords,
} from "./trigger-row-words";

/** The ids that only the service can name: places, and priorities. */
function unnamedIds(
  provider: ConnectorProviderId,
  { scopeKey, triggers }: TriggerRow,
) {
  const { shared } = triggerServiceForm(provider);
  if (shared === undefined) return { places: [], priorities: [] };
  const values = sharedValues(shared, triggers);
  return {
    places: chosenPlaces(shared, scopeKey, values) ?? [],
    priorities: values.priorityIds ?? [],
  };
}

/**
 * The words of a trigger that reads as one row, with the names and
 * the number the service has for it. Where they can't be read, places are
 * counted and the number is left out.
 */
export function useTriggerRowWords(input: {
  readonly bot: ConnectorBotKey;
  readonly provider: ConnectorProviderId;
  /** The connection to ask, `null` while it isn't chosen. */
  readonly installKey: string | null;
  readonly row: TriggerRow;
  /** Names known without asking. */
  readonly named: readonly BotTriggerScopeOption[];
  /** Whether to ask how much came in last week. */
  readonly counted: boolean;
}): TriggerRowWords | null {
  const { bot, provider, installKey, row, named, counted } = input;
  const descriptors = useBotTriggerDescriptorsQuery(bot, true);
  const { places: ids, priorities: priorityIds } = unnamedIds(provider, row);
  const source = { bot, provider, installKey: installKey ?? "" };
  const services = useBotTriggerScopeOptions({
    ...source,
    scopeKind: PLACE_KIND,
    enabled: installKey !== null && ids.length > 0,
  });
  const list = {
    options: [...named, ...services.options],
    whole: services.whole,
  };
  useNextPages(
    services,
    ids.length > 0 && namedPlaces(PLACE_KIND, ids, list) === null,
  );
  const priorities = usePagerDutyPriorities(
    source,
    installKey !== null && priorityIds.length > 0,
  );
  const week = useSharedWeekText({
    source,
    // Without a place nothing is asked.
    scopeKey: installKey === null || !counted ? null : row.scopeKey,
    triggers: row.triggers,
  });
  const line = triggerRowLine(provider, row, {
    descriptor:
      descriptors.data?.providers.find((entry) => entry.provider === provider)
        ?.bindingSchema ?? null,
    list,
    priorities: priorities.items,
  });
  return line === null ? null : { line, week };
}
