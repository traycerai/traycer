import {
  BROWSER_SEARCH_ENGINE_LABELS,
  isBrowserSearchEngine,
} from "@/lib/browser-view/browser-search";
import type { ReactNode } from "react";
import { BROWSER } from "@/components/settings/panels/browser-settings.definitions";
import { SettingsGroup } from "@/components/settings/settings-group";
import { SettingsPanelShell } from "@/components/settings/settings-panel-shell";
import { SettingsRow } from "@/components/settings/settings-row";
import { BrowserTilePlacementSelect } from "@/components/settings/controls/browser-tile-placement-select";
import { SINGLE_TILE_VIEWPORT_NOTE } from "@/lib/settings/browser-tile-placement";
import { useSettingsDensity } from "@/providers/settings-density-context";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import { cn } from "@/lib/utils";
import { trackSettingChanged, type AnalyticsSetting } from "@/lib/analytics";
import {
  isAgentTabSurfacing,
  useSettingsStore,
  type AgentTabSurfacing,
} from "@/stores/settings/settings-store";

import { BrowserSettingsSection } from "@/components/settings/browser-settings-section";
import { EnumSelect } from "@/components/settings/settings-enum-select";

const AGENT_TAB_SURFACING_LABELS: Record<AgentTabSurfacing, string> = {
  surface: "Open as a tile",
  off: "Leave in the sidebar",
};

function trackBrowserSetting(setting: AnalyticsSetting): void {
  trackSettingChanged("browser", setting);
}

export function BrowserSettingsPanel(): ReactNode {
  const searchEngine = useSettingsStore((s) => s.browserSearchEngine);
  const setSearchEngine = useSettingsStore((s) => s.setBrowserSearchEngine);
  const agentTabSurfacing = useSettingsStore((s) => s.agentTabSurfacing);
  const setAgentTabSurfacing = useSettingsStore((s) => s.setAgentTabSurfacing);
  const compact = useSettingsDensity() === "compact";
  const singleTileViewport = useIsMobileViewport();

  return (
    <SettingsPanelShell
      title={BROWSER.page.label}
      description={BROWSER.page.description}
      bodyClassName="overflow-visible rounded-none border-none bg-transparent"
    >
      <div className={cn("flex flex-col", compact ? "gap-3.5" : "gap-5")}>
        <SettingsGroup
          group={BROWSER.definitions.browsing}
          showTitle
          tone="default"
          dataTestId="settings-browser-browsing"
          fill={false}
        >
          <SettingsRow
            row={BROWSER.definitions.searchEngine}
            control={
              <EnumSelect
                labels={BROWSER_SEARCH_ENGINE_LABELS}
                isValue={isBrowserSearchEngine}
                value={searchEngine}
                onValueChange={(value) => {
                  trackBrowserSetting("browserSearchEngine");
                  setSearchEngine(value);
                }}
                ariaLabel="Default search engine"
              />
            }
          />
          <SettingsRow
            row={BROWSER.definitions.tileBrowser}
            status={singleTileViewport ? SINGLE_TILE_VIEWPORT_NOTE : undefined}
            control={
              <BrowserTilePlacementSelect
                page="browser"
                ariaLabel="Open browser tabs"
              />
            }
          />
        </SettingsGroup>

        <BrowserSettingsSection
          agentOpenedTabsRow={
            <SettingsRow
              row={BROWSER.definitions.agentOpenedTabs}
              control={
                <EnumSelect
                  labels={AGENT_TAB_SURFACING_LABELS}
                  isValue={isAgentTabSurfacing}
                  value={agentTabSurfacing}
                  onValueChange={(value) => {
                    trackBrowserSetting("agentTabSurfacing");
                    setAgentTabSurfacing(value);
                  }}
                  ariaLabel="Agent-opened tabs"
                />
              }
            />
          }
        />
      </div>
    </SettingsPanelShell>
  );
}
