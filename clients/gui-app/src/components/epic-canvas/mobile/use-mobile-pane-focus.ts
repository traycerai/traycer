import { createContext, use, useCallback } from "react";
import type { MobileTileReading } from "./use-mobile-tile-level2-form";
import type { MobileTileSlot } from "@/lib/canvas/tile-open/intent";
export interface SecondaryPreference {
  readonly primary: string;
  readonly secondary: string;
}

export const MobilePanePreference = createContext<{
  readonly preferred: SecondaryPreference | null;
  readonly select: (value: SecondaryPreference | null) => void;
} | null>(null);

export function useMobilePaneFocus(reading: MobileTileReading) {
  const preference = use(MobilePanePreference);
  const primary = reading.primary?.ref.instanceId;
  const secondary = reading.secondary?.ref.instanceId;
  const engage = useCallback(
    (slot: MobileTileSlot) => {
      if (
        slot === "secondary" &&
        secondary !== undefined &&
        preference?.preferred?.secondary === secondary &&
        preference.preferred.primary === primary
      )
        return;
      preference?.select(
        slot === "secondary" && primary !== undefined && secondary !== undefined
          ? { primary, secondary }
          : null,
      );
    },
    [preference, primary, secondary],
  );
  const engagedSlot: MobileTileSlot =
    reading.tiles === 2 &&
    secondary !== undefined &&
    preference?.preferred?.secondary === secondary &&
    preference.preferred.primary === primary
      ? "secondary"
      : "primary";
  return { engagedSlot, engage };
}
