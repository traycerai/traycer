import { SANDBOXES } from "@/components/settings/environment/sandboxes-page.definitions";
import { useSettingsSearchStore } from "@/stores/settings/settings-search-store";

/** Opens the Setup tab, which holds what the retired Machine setup page did. */
export function revealSandboxesSetup(): void {
  useSettingsSearchStore
    .getState()
    .requestReveal("sandboxes", SANDBOXES.definitions.setupTab.anchor);
}
