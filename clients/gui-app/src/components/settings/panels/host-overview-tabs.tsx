/**
 * Docs: see ../SETTINGS.md (Host ▸ Overview).
 * Update that file whenever this settings surface changes.
 */
import "@/components/settings/environment/host-overrides.css";
import { ArrowRight } from "lucide-react";
import { useState, type ReactNode } from "react";
import { useOneRowFit } from "@/components/settings/panels/use-provider-section-layout";
import {
  DEFAULT_HOST_OVERVIEW_TAB,
  HOST_OVERVIEW_TABS,
  HOST_OVERVIEW_TAB_GROUPS,
  hostOverviewTabFillsPane,
  isHostOverviewTab,
  type HostOverviewTab,
} from "@/components/settings/panels/host-overview.definitions";
import type {
  HostOverviewSelectTab,
  HostOverviewTabBadges,
  HostOverviewTabBodies,
} from "@/components/settings/panels/host-overview-tab-state";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useSettingsDensity } from "@/providers/settings-density-context";
import { cn } from "@/lib/utils";

/*
 * The components that draw the Overview's tabs. The tab state they are handed
 * - the selected tab and the hook that moves it - lives in
 * `host-overview-tab-state.ts`.
 */

/**
 * The tab bar and the tab bodies under the pinned host header.
 *
 * A null body omits the tab on both desktop and phone. Resolve the selection
 * here too, so a host change can never leave the page on a missing tab.
 *
 * A visited tab stays mounted while hidden so it keeps its local state.
 * Never before its first visit, so opening the page starts no read a tab the
 * reader never opens would make. Visited tabs live with this component, below
 * the per-host remount, so they reset when the page closes or the host
 * changes while the selected tab itself carries over.
 *
 * On desktop only the active body scrolls: the header and the bar are pinned,
 * and the body is as tall as its content up to the pane. A tab with its own
 * scrolling list (`hostOverviewTabFillsPane`) takes the whole pane instead.
 * The `md:` classes are that whole model; below `md` nothing here is a scroll container and the
 * page scrolls as one, header included.
 */
export function HostOverviewTabs(props: {
  readonly tab: HostOverviewTab;
  readonly onSelectTab: HostOverviewSelectTab;
  readonly isMobile: boolean;
  readonly badges: HostOverviewTabBadges;
  readonly bodies: HostOverviewTabBodies;
}): ReactNode {
  // The list and sidebars can leave little space even on desktop: the tabs
  // become one menu whenever they do not fit on one row.
  const fit = useOneRowFit();
  const showSelect = props.isMobile || fit.overflow;
  const tabs = HOST_OVERVIEW_TABS.filter(
    (value) => props.bodies[value] !== null,
  );
  const tab = tabs.includes(props.tab) ? props.tab : DEFAULT_HOST_OVERVIEW_TAB;
  // Field links and filtered Save and next visits can still target a host
  // editor. Only machine tools belong in the navigation strip.
  const tools = tabs.filter(
    (value) => value !== "providers" && value !== "variables",
  );
  const editor = tab === "providers" || tab === "variables";
  const fillsPane = hostOverviewTabFillsPane(tab);
  const [visited, setVisited] = useState<ReadonlySet<HostOverviewTab>>(
    () => new Set([tab]),
  );
  if (!visited.has(tab)) setVisited(new Set([...visited, tab]));

  // The select has no tab triggers to label its panes, so each pane names itself
  // and drops the `aria-labelledby` Radix would point at a missing trigger.
  const contentLabel = (value: HostOverviewTab) =>
    showSelect || value === "providers" || value === "variables"
      ? {
          "aria-labelledby": undefined,
          "aria-label": HOST_OVERVIEW_TAB_GROUPS[value].label,
        }
      : {};

  return (
    <Tabs
      value={tab}
      onValueChange={(next) => {
        if (isHostOverviewTab(next)) props.onSelectTab(next);
      }}
      className={cn("gap-0 md:min-h-0", fillsPane && "md:flex-1")}
    >
      <div {...fit.pickerProps} className="shrink-0 px-5">
        {showSelect && editor ? (
          <button
            type="button"
            className="text-ui-sm font-medium"
            onClick={() => props.onSelectTab("overview")}
          >
            Back to overview
          </button>
        ) : null}
        {showSelect && !editor ? (
          <HostOverviewTabSelect
            tab={tab}
            onSelect={props.onSelectTab}
            badges={props.badges}
            tabs={tools}
          />
        ) : null}
        {props.isMobile ? null : (
          <div {...fit.slotProps}>
            <TabsList variant="line" size="wrap" className="w-full shrink-0">
              <div
                role="presentation"
                data-one-row=""
                className="flex min-w-max items-center gap-1"
              >
                {tools.map((value) => {
                  const label = HOST_OVERVIEW_TAB_GROUPS[value].label;
                  return (
                    <TabsTrigger
                      key={value}
                      value={value}
                      className="flex-none"
                      data-settings-anchor={
                        HOST_OVERVIEW_TAB_GROUPS[value].anchor ?? undefined
                      }
                      data-testid={`host-overview-tab-${value}`}
                    >
                      <span className="inline-flex flex-col items-center">
                        <span>{label}</span>
                        <span
                          aria-hidden
                          className="pointer-events-none invisible h-0 overflow-hidden font-semibold select-none"
                        >
                          {label}
                        </span>
                      </span>
                      {props.badges[value]}
                    </TabsTrigger>
                  );
                })}
              </div>
            </TabsList>
          </div>
        )}
      </div>
      <div
        className={cn(
          "md:min-h-0 md:overflow-y-auto",
          fillsPane && "md:flex md:flex-1 md:flex-col",
        )}
        data-testid="host-overview-tab-body"
      >
        {tabs.map((value) => (
          <TabsContent
            key={value}
            value={value}
            // Radix leaves a force-mounted pane visible, hence the class.
            forceMount={visited.has(value) ? true : undefined}
            className={cn(
              "data-[state=inactive]:hidden",
              hostOverviewTabFillsPane(value) &&
                "md:data-[state=active]:flex md:data-[state=active]:flex-col",
            )}
            data-testid={`host-overview-tab-panel-${value}`}
            {...contentLabel(value)}
          >
            {value === "providers" || value === "variables" ? (
              <HostOverviewTabSections>
                <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
                  <h3 className="text-ui-sm font-medium">
                    {HOST_OVERVIEW_TAB_GROUPS[value].label}
                  </h3>
                  <button
                    type="button"
                    className="inline-flex items-center gap-1 text-ui-xs text-muted-foreground hover:text-foreground"
                    onClick={() =>
                      props.onSelectTab(
                        value === "variables" ? "providers" : "variables",
                      )
                    }
                  >
                    {
                      HOST_OVERVIEW_TAB_GROUPS[
                        value === "variables" ? "providers" : "variables"
                      ].label
                    }{" "}
                    <ArrowRight className="size-3.5" aria-hidden />
                  </button>
                </div>
                {props.bodies[value]}
              </HostOverviewTabSections>
            ) : (
              props.bodies[value]
            )}
          </TabsContent>
        ))}
      </div>
    </Tabs>
  );
}

/**
 * The column most tab bodies share: their groups, stacked, inset from the
 * card's edges at the page's density.
 */
export function HostOverviewTabSections(props: {
  /**
   * Take the pane's full height on desktop. No `min-h-0`: in a short window
   * the column keeps its content's height and the tab body scrolls.
   */
  readonly fillsPane?: boolean;
  readonly children: ReactNode;
}): ReactNode {
  const compact = useSettingsDensity() === "compact";
  return (
    <div
      className={cn(
        "flex flex-col",
        compact ? "gap-3.5 px-5 py-4" : "gap-5 p-5",
        props.fillsPane === true && "md:flex-1",
      )}
    >
      {props.children}
    </div>
  );
}

/**
 * The narrow presentation of the tab bar: one section dropdown naming the
 * active tab, as Permissions and Providers do, because a wrapped line bar is
 * two ragged rows of chrome on a phone. Its trigger carries the ACTIVE tab's
 * search anchor - the tab triggers do not exist here, and a search landing
 * switches the tab before it looks for the anchor, so the one it asks for is
 * always the one this trigger carries.
 */
function HostOverviewTabSelect(props: {
  readonly tab: HostOverviewTab;
  readonly onSelect: HostOverviewSelectTab;
  readonly badges: HostOverviewTabBadges;
  readonly tabs: readonly HostOverviewTab[];
}): ReactNode {
  return (
    <Select
      value={props.tab}
      onValueChange={(value) => {
        if (isHostOverviewTab(value)) props.onSelect(value);
      }}
    >
      <SelectTrigger
        aria-label="Section"
        className="w-full shrink-0"
        data-settings-anchor={
          HOST_OVERVIEW_TAB_GROUPS[props.tab].anchor ?? undefined
        }
        data-testid="host-overview-tab-select"
      >
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {props.tabs.map((value) => (
          <SelectItem key={value} value={value}>
            {HOST_OVERVIEW_TAB_GROUPS[value].label}
            {props.badges[value]}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
