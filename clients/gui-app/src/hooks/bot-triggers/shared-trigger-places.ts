import type { ConnectorProviderId } from "@traycer/protocol/environment/connector-bindings";
import { connectorProviderLabel } from "@traycer/protocol/environment/connector-provider-labels";
import { ALL_SCOPE, shownLabel } from "@/hooks/bot-triggers/bot-trigger-model";
import {
  scopeLabels,
  type SharedFilterValues,
  type SharedTriggerFilters,
} from "@/hooks/bot-triggers/trigger-form-services";
import type { BotTriggerScopeOptions } from "@/hooks/bot-triggers/use-bot-connector-options";

/** The ID of the one place a scope key such as `service:P1` names. */
export function placeId(scopeKey: string | null): string | null {
  if (scopeKey === null || scopeKey === ALL_SCOPE) return null;
  return scopeKey.slice(scopeKey.indexOf(":") + 1);
}

/** The places in a list that can start with a row for all of them. */
export function placesIn(
  options: BotTriggerScopeOptions["options"],
): BotTriggerScopeOptions["options"] {
  return options.filter(({ key }) => placeId(key) !== null);
}

/** The IDs of the places a trigger listens to; null for all of them. */
export function chosenPlaces(
  shared: SharedTriggerFilters,
  scopeKey: string | null,
  values: SharedFilterValues,
): readonly string[] | null {
  const place = placeId(scopeKey);
  return place === null ? values[shared.places.parameter] : [place];
}

/** A legacy PagerDuty label can be the scope key itself. */
export function placeLabel(
  kind: string,
  id: string,
  label: string | undefined,
): string {
  const text = shownLabel(label ?? "", "");
  if (kind === "service" && (!text || text === id || text === `service:${id}`))
    return "1 service";
  return text || `${scopeLabels(kind).name} ${id}`;
}

export type NamedPlace = {
  readonly id: string;
  readonly label: string;
  /** The whole list was read without it. */
  readonly gone: boolean;
};

/**
 * The chosen places by name. Null while one of them isn't in the part of the
 * list that was read.
 */
export function namedPlaces(
  kind: string,
  places: readonly string[],
  { options, whole }: Pick<BotTriggerScopeOptions, "options" | "whole">,
): readonly NamedPlace[] | null {
  const listed = new Map(
    (whole ?? options).map(({ key, label }) => [key, label]),
  );
  const named = places.map((id): NamedPlace | null => {
    const label = listed.get(`${kind}:${id}`);
    if (label === undefined && whole === null) return null;
    return {
      id,
      label: placeLabel(kind, id, label),
      gone: label === undefined,
    };
  });
  return named.every((place) => place !== null) ? named : null;
}

/**
 * "checkout-api, payments", or how many while a name isn't known. Asks for a
 * pick once every place is unticked.
 */
export function placesText(
  kind: string,
  places: readonly string[] | null,
  named: readonly NamedPlace[] | null,
): string {
  const { name, plural } = scopeLabels(kind);
  if (places === null) return `All ${plural}`;
  if (places.length === 0) return `Choose ${plural}`;
  if (
    named !== null &&
    !(kind === "service" && named.some(({ label }) => label === "1 service"))
  )
    return named.map(({ label }) => label).join(", ");
  return places.length === 1
    ? `1 ${name.toLowerCase()}`
    : `${places.length} ${plural}`;
}

/** "64 services at most". */
export function mostText(kind: string, most: number): string {
  return `${most} ${scopeLabels(kind).plural} at most`;
}

/** "2 chosen services are no longer in PagerDuty"; null while none is known to be. */
export function goneText(
  kind: string,
  provider: ConnectorProviderId,
  named: readonly NamedPlace[] | null,
): string | null {
  const gone = (named ?? []).filter((place) => place.gone).length;
  if (gone === 0) return null;
  const { name, plural } = scopeLabels(kind);
  const which =
    gone === 1
      ? `A chosen ${name.toLowerCase()} is`
      : `${gone} chosen ${plural} are`;
  return `${which} no longer in ${connectorProviderLabel(provider)}`;
}
