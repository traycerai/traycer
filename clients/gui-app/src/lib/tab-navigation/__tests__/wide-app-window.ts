import { tabNavigationController } from "@/lib/tab-navigation";
import { setSystemTabModalApi } from "@/stores/tabs/system-tab-modal-bridge";
import type { SystemTabModalApi } from "@/stores/tabs/use-system-tab-modal";

const STUB_API: SystemTabModalApi = {
  active: null,
  openSettings: () => undefined,
  openHistory: () => undefined,
  close: () => undefined,
  setSection: () => undefined,
  promoteToTab: () => undefined,
  isOverlayActive: () => false,
};

/**
 * Publishes a modal API, as `SystemTabModalHost` does once the app is up
 * behind the readiness gate. Settings shows as the modal only while one is
 * published, so a case about the running app on a wide window needs it.
 */
export function publishModalApi(): void {
  setSystemTabModalApi(STUB_API);
}

export function clearModalApi(): void {
  setSystemTabModalApi(null);
}

/**
 * Stands the controller on an ordinary page, as a window with tabs is.
 * Without a location the controller reads the landing, which a Settings
 * intent replaces with a new draft instead of opening the modal over it.
 */
export function standControllerOnAPage(): void {
  tabNavigationController.setLocationReader(() => ({
    pathname: "/epics/epic-a/tab-a",
    state: { __TSR_key: "page-beneath", __TSR_index: 0 },
    search: undefined,
  }));
}
