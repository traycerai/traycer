import type { ConnectorBindingSchema } from "@traycer/protocol/environment/connector-bindings";
import type {
  ConnectorBindingDetails,
  ConnectorBotKey,
} from "@traycer/protocol/environment/connector-bot-settings";
import { namedPlaces } from "@/hooks/bot-triggers/shared-trigger-places";
import {
  placeKind,
  triggerServiceForm,
} from "@/hooks/bot-triggers/trigger-form-services";
import {
  idsToName,
  sharedRowLines,
} from "@/hooks/bot-triggers/trigger-row-text";
import {
  useBotTriggerScopeOptions,
  useNextPages,
} from "@/hooks/bot-triggers/use-bot-connector-options";
import { usePagerDutyPriorities } from "@/hooks/bot-triggers/use-pagerduty-priorities";

/**
 * What a trigger listens to where its events have their filters in common,
 * line by line. Null for a trigger of any other service.
 */
export function useSharedTriggerLines(input: {
  readonly bot: ConnectorBotKey;
  readonly binding: ConnectorBindingDetails;
  readonly descriptor: ConnectorBindingSchema;
  /** Whether to ask the service for its names. */
  readonly read: boolean;
}): readonly string[] | null {
  const { bot, binding, descriptor, read } = input;
  const { provider, installKey, scopeKey, triggers } = binding;
  const { shared } = triggerServiceForm(provider);
  const source = { bot, provider, installKey };
  const kind = placeKind(descriptor);
  const { places, priorities } = idsToName(shared, { scopeKey, triggers });
  const list = useBotTriggerScopeOptions({
    ...source,
    scopeKind: kind,
    enabled: read && places.length > 0,
  });
  useNextPages(
    list,
    places.length > 0 && namedPlaces(kind, places, list) === null,
  );
  const named = usePagerDutyPriorities(source, read && priorities.length > 0);
  return shared === undefined
    ? null
    : sharedRowLines({
        shared,
        descriptor,
        scopeKey,
        triggers,
        list,
        named: named.items,
      });
}
