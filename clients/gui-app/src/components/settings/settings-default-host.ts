import { createContext, useContext, useLayoutEffect, useState } from "react";
import type { SelectionChange } from "@traycer-clients/shared/host-selection/selection-authority-contract";

export const SettingsDefaultHost = createContext<string | null>(null);
const pages = new Set<(change: SelectionChange) => void>();

export function settingsSelectionMoved(change: SelectionChange): void {
  for (const page of pages) page(change);
}

/** A page already showing a fallback keeps resolving its default against it. */
export function useOpenSettingsHost(): string | null {
  const [held, setHeld] = useState<string | null>(null);
  useLayoutEffect(() => {
    const moved = (change: SelectionChange): void => {
      setHeld((prior) =>
        change.returnedToDepartedHost
          ? (prior ?? change.previousEffectiveHostId)
          : prior,
      );
    };
    pages.add(moved);
    return () => {
      pages.delete(moved);
    };
  }, []);
  return held;
}

export function useSettingsDefaultHostId(
  effectiveHostId: string | null,
): string | null {
  return useContext(SettingsDefaultHost) ?? effectiveHostId;
}
