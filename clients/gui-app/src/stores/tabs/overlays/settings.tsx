import { Settings } from "lucide-react";
import { DelayedRoutePendingScreen } from "@/components/loading/route-pending-screen";
import { consumeSettingsEscape } from "@/components/settings/settings-escape-consumers";
import { deferredComponent } from "@/lib/deferred-component";
import { isVisible } from "@/components/settings/use-settings-anchor-reveal";
import { isSettingsSearchActive } from "@/lib/settings-search/settings-search";
import { useAppearancePageStore } from "@/stores/settings/appearance-page-store";
import { useEnvironmentsPageStore } from "@/stores/settings/environments-page-store";
import { useSettingsScopeStore } from "@/stores/settings/settings-scope-store";
import { useSettingsSearchStore } from "@/stores/settings/settings-search-store";
import {
  beginRulesEditHandoff,
  cancelRulesEditHandoff,
} from "@/components/settings/panels/permissions/rules-edit-store";
import type { SystemOverlayModule } from "@/stores/tabs/system-overlay-registry";
import { useSettingsSectionStore } from "@/stores/tabs/settings-section-store";

const settingsModalContent = deferredComponent(
  () =>
    import("@/components/settings/settings-modal-content").then(
      (module) => module.SettingsModalContent,
    ),
  DelayedRoutePendingScreen,
);

export const preloadSettingsModalContent = settingsModalContent.preload;

export const settingsOverlayModule: SystemOverlayModule<"settings"> = {
  kind: "settings",
  label: "Settings",
  Icon: Settings,
  renderBody: (active) => (
    <settingsModalContent.Component section={active.section} />
  ),
  // A body control that owns Escape while the keyboard is in it (Fallback's
  // Test a model panel) comes first: it is where the user is. Then a running
  // search, the innermost thing Escape can otherwise mean: the first press
  // clears it, and only the next one closes Settings.
  consumeEscape: () => {
    if (consumeSettingsEscape()) return true;
    const { query, setQuery } = useSettingsSearchStore.getState();
    if (!isSettingsSearchActive(query)) return false;
    // Narrow panels keep the query for when the list returns. A hidden
    // search must not take the Escape meant to close Settings.
    const search = document.querySelector("[data-settings-search-box]");
    if (search !== null && !isVisible(search)) return false;
    setQuery("");
    return true;
  },
  promotion: {
    // A reveal armed in the modal has to land in the tab the modal becomes,
    // and so does an unsaved Rules edit, and a page's open section stays open:
    // the modal closing on the way is not a close.
    prepare: () => {
      useSettingsSearchStore.getState().beginRevealHandoff();
      beginRulesEditHandoff();
      useEnvironmentsPageStore.getState().beginHandoff();
      if (useSettingsSectionStore.getState().section === "appearance")
        useAppearancePageStore.getState().beginHandoff();
      useSettingsScopeStore.getState().beginHandoff();
    },
    // A refused promotion keeps the modal open, and no tab will take either
    // handoff: each ends here, so the modal's real close still resets.
    abandon: () => {
      useSettingsSearchStore.getState().endRevealHandoff();
      cancelRulesEditHandoff();
      useEnvironmentsPageStore.getState().endHandoff();
      useAppearancePageStore.getState().endHandoff();
      useSettingsScopeStore.getState().endHandoff();
    },
  },
};
