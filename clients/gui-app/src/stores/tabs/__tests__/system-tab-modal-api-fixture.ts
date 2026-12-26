import type { SystemTabModalApi } from "@/stores/tabs/use-system-tab-modal";

/**
 * A published Settings API that does nothing but record what it is asked to
 * open, for a surface that offers a way into Settings only while one is
 * published.
 */
export function systemTabModalApiFixture(
  openSettings: SystemTabModalApi["openSettings"],
): SystemTabModalApi {
  return {
    openSettings,
    openHistory: () => undefined,
    close: () => undefined,
    setSection: () => undefined,
    active: null,
    isOverlayActive: () => false,
  };
}
