import { Settings } from "lucide-react";
import { SettingsModalContent } from "@/components/settings/settings-modal-content";
import { consumeSettingsEscape } from "@/components/settings/settings-escape-consumers";
import { isSettingsSearchActive } from "@/lib/settings-search/settings-search";
import { useSettingsSearchStore } from "@/stores/settings/settings-search-store";
import { isSettingsPath } from "@/stores/tabs/kinds/settings";
import type { SystemOverlayModule } from "@/stores/tabs/system-overlay-registry";

export const settingsOverlayModule: SystemOverlayModule<"settings"> = {
  kind: "settings",
  label: "Settings",
  Icon: Settings,
  renderBody: (active) => <SettingsModalContent section={active.section} />,
  isOverlayPath: (pathname) => isSettingsPath(pathname),
  // A body control that owns Escape while the keyboard is in it (Fallback's
  // Test a model panel) comes first: it is where the user is. Then a running
  // search, the innermost thing Escape can otherwise mean: the first press
  // clears it, and only the next one closes Settings.
  consumeEscape: () => {
    if (consumeSettingsEscape()) return true;
    const { query, setQuery } = useSettingsSearchStore.getState();
    if (!isSettingsSearchActive(query)) return false;
    setQuery("");
    return true;
  },
  // On a wide window Settings is only ever this modal: no "Open as tab".
  promotion: null,
};
