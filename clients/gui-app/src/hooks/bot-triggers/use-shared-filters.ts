import { useState } from "react";
import {
  draftValues,
  withSharedValues,
} from "@/hooks/bot-triggers/shared-trigger-filters";
import { chosenPlaces } from "@/hooks/bot-triggers/shared-trigger-places";
import type {
  SharedFilterValues,
  SharedTriggerFilters,
} from "@/hooks/bot-triggers/trigger-form-services";
import type { TriggerDraft } from "@/hooks/bot-triggers/bot-trigger-model";

export type SharedFiltersForm = {
  readonly values: SharedFilterValues;
  /** The IDs of the chosen places, none once all are unticked; null for all. */
  readonly places: readonly string[] | null;
  /** The ticked events, which take the filters as they are. */
  readonly setEvents: (triggers: readonly TriggerDraft[]) => void;
  readonly setGroup: (key: string, kept: readonly string[] | null) => void;
  readonly setPlaces: (places: readonly string[] | null) => void;
};

/**
 * The filters a form shows once for all of a trigger's events. They are
 * stored on the events, so the form keeps them itself while none is ticked.
 */
export function useSharedFilters(
  shared: SharedTriggerFilters,
  input: {
    readonly scopeKey: string | null;
    readonly triggers: readonly TriggerDraft[];
    readonly onTriggers: (triggers: readonly TriggerDraft[]) => void;
    /** The same, and moves the trigger to all places. */
    readonly onEverywhere: (triggers: readonly TriggerDraft[]) => void;
  },
): SharedFiltersForm {
  const { scopeKey, triggers, onTriggers, onEverywhere } = input;
  const [kept, setKept] = useState<SharedFilterValues | null>(null);
  const values =
    triggers.length === 0 && kept !== null
      ? kept
      : draftValues(shared, triggers);
  return {
    values,
    places: chosenPlaces(shared, scopeKey, values),
    setEvents: (next) => {
      setKept(values);
      onTriggers(withSharedValues(next, values));
    },
    setGroup: (key, list) => {
      const next = { ...values, [key]: list };
      setKept(next);
      onTriggers(withSharedValues(triggers, next));
    },
    setPlaces: (list) => {
      const next = { ...values, [shared.places.parameter]: list };
      setKept(next);
      onEverywhere(withSharedValues(triggers, next));
    },
  };
}
