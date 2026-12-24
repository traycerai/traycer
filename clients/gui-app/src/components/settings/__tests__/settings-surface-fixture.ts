import type { SettingsSectionId } from "@/lib/settings-sections";
import { setSystemTabModalApi } from "@/stores/tabs/system-tab-modal-bridge";

/**
 * The Settings modal already up, as its host publishes it: moving to a section
 * calls `setSection`. Taken down with `setSystemTabModalApi(null)`.
 */
export function publishSettingsSurface(
  setSection: (section: SettingsSectionId) => void,
): void {
  setSystemTabModalApi({
    active: null,
    openSettings: () => undefined,
    openHistory: () => undefined,
    close: () => undefined,
    setSection,
    isOverlayActive: () => true,
  });
}
