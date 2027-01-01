import type { CreditsVisit } from "@/hooks/sandboxes/use-payer-credits";
import type { AccountContext } from "@/stores/auth/account-context-store";
import {
  creditsDestination,
  useSettingsScopeStore,
} from "@/stores/settings/settings-scope-store";
import { getSystemTabModalApi } from "@/stores/tabs/system-tab-modal-bridge";

/**
 * Opens Settings ▸ Billing for `payer`, which the page then picks. `visit` is
 * the caller's own read of that account, or `null` for the page's own.
 */
export function openBillingPage(
  payer: AccountContext,
  visit: CreditsVisit | null,
): void {
  const api = getSystemTabModalApi();
  if (api === null) return;
  const credits = creditsDestination(payer, visit);
  if (api.isOverlayActive("settings")) {
    useSettingsScopeStore.setState({ credits });
    api.setSection("credits");
    return;
  }
  api.openSettings({
    section: "credits",
    resetToGeneral: false,
    tab: null,
    draft: null,
    hostId: null,
    credits,
    onRejected: () => {
      if (useSettingsScopeStore.getState().credits === credits)
        useSettingsScopeStore.setState({ credits: null });
    },
  });
}
