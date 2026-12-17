import { useEffect, useState } from "react";
import {
  acknowledgeSettingsOpenIntent,
  useSkillActivityAsked,
} from "@/stores/tabs/settings-open-intent-store";

/**
 * The bell's line asking the Skills page showing `environmentId` to open on
 * Activity: `onAsked` runs once for each such open, in the render that brings
 * it, so it wins over a reset to Skills made earlier in that render.
 *
 * Returns the id of the latest open, or null before any. Keyed on it, the tab
 * starts afresh on each press, also one made while it is already open, so it
 * reads again from the opening period.
 */
export function useAskedActivity(
  environmentId: string,
  onAsked: () => void,
): number | null {
  const asked = useSkillActivityAsked(environmentId);
  const [answered, setAnswered] = useState<number | null>(null);
  if (asked !== null && asked !== answered) {
    setAnswered(asked);
    onAsked();
  }
  useEffect(() => {
    if (asked !== null) acknowledgeSettingsOpenIntent(asked);
  }, [asked]);
  return answered;
}
