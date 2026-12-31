import { useEffect, useState } from "react";
import {
  acknowledgeSettingsOpenIntent,
  type SkillPageOpen,
} from "@/stores/tabs/settings-open-intent-store";

/**
 * Apply each request from the bell or a bot's settings once, in the render
 * that admits it, so it wins over an earlier reset to Skills in that render.
 *
 * Returns the latest open, or null before any. Keyed on its id, Activity
 * starts afresh on each press, also one made while it is already open: it
 * reads again from the opening period.
 */
export function useAskedPage(
  asked: SkillPageOpen | null,
  onAsked: (asked: SkillPageOpen) => void,
): SkillPageOpen | null {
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
