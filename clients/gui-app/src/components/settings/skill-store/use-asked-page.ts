import { useEffect, useState } from "react";
import {
  acknowledgeSettingsOpenIntent,
  useSkillPageAsked,
  type SkillPageOpen,
} from "@/stores/tabs/settings-open-intent-store";

/**
 * An ask from the bell or a bot's settings that the Skills page showing
 * `environmentId` opens at a place in it: `onAsked` runs once for each such open, in the render that
 * brings it, so it wins over a reset to Skills made earlier in that render.
 *
 * Returns the latest open, or null before any. Keyed on its id, Activity
 * starts afresh on each press, also one made while it is already open: it
 * reads again from the opening period.
 */
export function useAskedPage(
  environmentId: string,
  onAsked: (asked: SkillPageOpen) => void,
): SkillPageOpen | null {
  const asked = useSkillPageAsked(environmentId);
  const [answered, setAnswered] = useState<SkillPageOpen | null>(null);
  if (asked !== null && asked.id !== answered?.id) {
    setAnswered(asked);
    onAsked(asked);
  }
  const askedId = asked?.id ?? null;
  useEffect(() => {
    if (askedId !== null) acknowledgeSettingsOpenIntent(askedId);
  }, [askedId]);
  return answered;
}
