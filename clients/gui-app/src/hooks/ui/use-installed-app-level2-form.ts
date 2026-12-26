import { useMobileLayoutFormWhen } from "@/hooks/ui/use-mobile-layout-form";
import type {
  MobileLevel2Form,
  MobileTileCount,
} from "@/lib/layout/mobile-layout-form";
import { isPhoneLayoutOnly } from "@/lib/mobile-app";

/** What level 2 draws and how many tiles show. */
export interface InstalledAppTileForm {
  readonly level2: MobileLevel2Form;
  readonly tiles: MobileTileCount;
}

/**
 * The form the installed app's content draws in; `null` everywhere else, where a
 * surface keeps the layout it has always had. A narrow desktop window reaches
 * the same phone components, but the width rule describes the installed app's
 * shell, which that window does not have.
 */
export function useInstalledAppTileForm(
  openTiles: MobileTileCount,
): InstalledAppTileForm | null {
  return useInstalledAppTileFormWhen(openTiles, true);
}

export function useInstalledAppTileFormWhen(
  openTiles: MobileTileCount,
  enabled: boolean,
): InstalledAppTileForm | null {
  const installed = isPhoneLayoutOnly();
  // Measuring the shell makes the browser lay the page out on the spot.
  const { level2, tiles } = useMobileLayoutFormWhen(
    openTiles,
    enabled && installed,
  );
  return installed ? { level2, tiles } : null;
}
