import {
  SettingsDefaultHost,
  useOpenSettingsHost,
} from "@/components/settings/settings-default-host";
import { use, useLayoutEffect, useRef, type ReactNode } from "react";
import { SettingsDensityContext } from "@/providers/settings-density-context";
import { SettingsPaneContext } from "@/components/settings/settings-pane-context";
import { SettingsSidebar } from "@/components/settings/settings-sidebar";
import {
  isSettingsSectionVisible,
  RETIRED_SECTION_HOST_TABS,
  shownSettingsSection,
  type SettingsSectionId,
} from "@/lib/settings-sections";
import {
  preloadSettingsPage,
  SETTINGS_PAGES,
} from "@/components/settings/settings-lazy";
import { EnvironmentPickUpkeep } from "@/components/settings/environment/environment-pick-upkeep";
import { LocalMovePageOr } from "@/components/settings/environment/local-move-page";
import { useSandboxesPageStore } from "@/stores/sandboxes/sandboxes-page-store";
import { useSystemTabModalActions } from "@/stores/tabs/use-system-tab-modal";
import { useApplyRequestedSandboxesConfiguration } from "@/hooks/sandboxes/use-apply-requested-sandboxes-configuration";
import { useAdoptRetiredLayout } from "@/components/settings/appearance/use-adopt-retired-layout";
import { useSettingsAnchorReveal } from "@/components/settings/use-settings-anchor-reveal";
import { revealSandboxesSetup } from "@/lib/settings-search/reveal-sandboxes-setup";
import { SettingsSectionContext } from "@/components/settings/settings-section-context";
import { SettingsRetiredHostTabContext } from "@/components/settings/panels/host-overview-tab-state";
import { PersonalPageFrame } from "@/components/settings/personal/personal-page-frame";
import { useSkillReviewEndsWithSkills } from "@/stores/tabs/settings-open-intent-store";
import "./settings-search.css";

export interface SettingsModalContentProps {
  readonly section: SettingsSectionId | null;
}

/**
 * Renders the settings UI inside the modal: sidebar (modal mode) +
 * the panel for the active section. Falls back to the General panel
 * when `section` is null (e.g., on the very first open).
 *
 * The section is REMEMBERED across launches, so it can also name a section
 * this build does not offer - and the rail beside it would then have no row
 * for the panel on screen. That falls back to General too, keyed off the
 * offered list rather than off the reason a section is missing from it.
 */
export function SettingsModalContent(
  props: SettingsModalContentProps,
): ReactNode {
  const { setSection } = useSystemTabModalActions();
  const requested = props.section ?? "general";
  const shown = shownSettingsSection(requested);
  const section: SettingsSectionId = isSettingsSectionVisible(shown)
    ? shown
    : "general";
  useSkillReviewEndsWithSkills(section);
  useAdoptRetiredLayout(props.section, setSection);
  const held = useOpenSettingsHost();
  const paneRef = useRef<HTMLDivElement | null>(null);
  const content = (
    <SettingsDensityContext.Provider value="compact">
      <div className="flex min-h-0 min-w-0 flex-1">
        <SettingsSidebar
          mode={{
            kind: "modal",
            activeSection: section,
            onSelect: setSection,
          }}
          variant="rail"
        />
        {/* The pane a page result scrolls to the top: see
              `useSettingsAnchorReveal`. Marked here, by the surface, rather
              than by each panel, so a bespoke panel cannot opt out of it. */}
        <div
          ref={paneRef}
          data-settings-panel-pane
          className="relative min-h-0 min-w-0 flex-1 overflow-x-hidden overflow-y-auto"
        >
          <SettingsPaneContext value={paneRef}>
            {/* The id asked for, not the page it resolves to: a retired one
                also names the tab to open there. */}
            <SettingsPanelForSection
              section={section === shown ? requested : section}
            />
          </SettingsPaneContext>
        </div>
      </div>
    </SettingsDensityContext.Provider>
  );
  return <SettingsDefaultHost value={held}>{content}</SettingsDefaultHost>;
}

export function SettingsPanelForSection(props: {
  readonly section: SettingsSectionId;
}): ReactNode {
  const retiredHostTab = RETIRED_SECTION_HOST_TABS[props.section] ?? null;
  // Resolved before anything reads it: a tab can remember a retired section's
  // path without its route's redirect ever running.
  const section = shownSettingsSection(props.section);
  // The one mount point for the settings-search reveal watcher, and the reason
  // it sits here rather than in either surface: both the modal and the routed
  // tab render their panel THROUGH this function, so one watcher covers both
  // and there is no arrangement of surfaces that gets two of them.
  const page = SETTINGS_PAGES[section];
  // A page that failed together with the frame loads again when the frame
  // that was asked for again arrives: one press, not two.
  useLayoutEffect(() => preloadSettingsPage(section), [section]);
  useSettingsAnchorReveal(section, use(SettingsPaneContext), page.isLoaded);
  const retiredSetup = props.section === "machine-setup";
  // Before paint, so the page never shows its list first.
  useLayoutEffect(() => {
    if (retiredSetup) revealSandboxesSetup();
  }, [retiredSetup]);
  const pendingSandboxRequest = useSandboxesPageStore(
    (state) => section === "sandboxes" && state.requestedConfiguration !== null,
  );
  return (
    <SettingsSectionContext value={section}>
      <SettingsRetiredHostTabContext value={retiredHostTab}>
        <EnvironmentPickUpkeep />
        {pendingSandboxRequest ? <ApplySandboxesPageRequest /> : null}
        {/* Outside the frame: a Local pick's offer page reads no configuration. */}
        <LocalMovePageOr section={section}>
          <PersonalPageFrame section={section}>
            <page.Component />
          </PersonalPageFrame>
        </LocalMovePageOr>
      </SettingsRetiredHostTabContext>
    </SettingsSectionContext>
  );
}

// Resolve the destination even when the current Local pick has no Sandboxes page.
function ApplySandboxesPageRequest(): null {
  useApplyRequestedSandboxesConfiguration();
  return null;
}
