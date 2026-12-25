import { BROWSER } from "@/components/settings/panels/browser-settings.definitions";
import {
  BROWSER_SEARCH_ENGINE_LABELS,
  isBrowserSearchEngine,
} from "@/lib/browser-view/browser-search";
import {
  useSettingsStore,
  type AgentTabSurfacing,
  type BrowserTilePlacement,
} from "@/stores/settings/settings-store";
import { rowOf } from "../../app/definition";
import { Choice, Group, Page } from "../../controls";
import { DevOrigins } from "./origins";

const rows = BROWSER.definitions;
const engines = Object.keys(BROWSER_SEARCH_ENGINE_LABELS).filter(
  isBrowserSearchEngine,
);
const places: readonly BrowserTilePlacement[] = ["tab", "split", "pip"];
const placeLabels: Readonly<Record<BrowserTilePlacement, string>> = {
  tab: "In this pane",
  split: "In a new split",
  pip: "Picture in picture",
};
const surfacings: readonly AgentTabSurfacing[] = ["surface", "off"];
const surfacingLabels: Readonly<Record<AgentTabSurfacing, string>> = {
  surface: "Like any browser tile",
  off: "Leave in the sidebar",
};

export function BrowserPanel() {
  const engine = useSettingsStore((state) => state.browserSearchEngine);
  const setEngine = useSettingsStore((state) => state.setBrowserSearchEngine);
  const placement = useSettingsStore((state) => state.tilePlacement);
  const setPlacement = useSettingsStore((state) => state.setTilePlacement);
  const surfacing = useSettingsStore((state) => state.agentTabSurfacing);
  const setSurfacing = useSettingsStore((state) => state.setAgentTabSurfacing);
  const { default: every } = placement;
  return (
    <Page>
      <Group title={rows.browsing.label} anchor={rows.browsing.anchor}>
        <Choice
          {...rowOf(rows.searchEngine)}
          options={engines}
          value={engine}
          display={(value) => BROWSER_SEARCH_ENGINE_LABELS[value]}
          onChange={setEngine}
        />
        <Choice
          {...rowOf(rows.tileBrowser)}
          detail="Narrow windows show one tile at a time, so everything opens in this pane."
          options={places}
          value={every === "per-category" ? placement.browser : every}
          display={(value) => placeLabels[value]}
          // The other kinds keep the place they open in now.
          onChange={(browser) =>
            setPlacement(
              every === "per-category"
                ? { browser }
                : {
                    default: "per-category",
                    browser,
                    content: every,
                    conversation: every,
                    sideChat: every,
                  },
            )
          }
        />
      </Group>
      <Group title={rows.agents.label} anchor={rows.agents.anchor}>
        <Choice
          {...rowOf(rows.agentOpenedTabs)}
          options={surfacings}
          value={surfacing}
          display={(value) => surfacingLabels[value]}
          onChange={setSurfacing}
        />
      </Group>
      <DevOrigins />
    </Page>
  );
}
