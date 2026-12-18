/**
 * Docs: see ../SETTINGS.md (Host ▸ Overview).
 * Update that file whenever this settings surface changes.
 */
import { useState, type ReactNode } from "react";
import {
  DEFAULT_HOST_OVERVIEW_TAB,
  HOST_OVERVIEW_TABS,
  HOST_OVERVIEW_TAB_GROUPS,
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
 * A VISITED tab stays mounted, hidden while inactive - the Permissions Rules
 * tab's rule - so a half-typed retention limit survives a look at Updates.
 * Never before its first visit, so opening the page starts no read a tab the
 * reader never opens would make. Visited tabs live with this component, below
 * the per-host remount, so they reset when the page closes or the host
 * changes while the selected tab itself carries over.
 *
 * On desktop only the active body scrolls: the header and the bar are pinned,
 * and the body is as tall as its content up to the pane. The `md:` classes
 * are that whole model; below `md` nothing here is a scroll container and the
 * page scrolls as one, header included.
 */
export function HostOverviewTabs(props: {
  readonly tab: HostOverviewTab;
  readonly onSelectTab: HostOverviewSelectTab;
  readonly isMobile: boolean;
  readonly badges: HostOverviewTabBadges;
  readonly bodies: HostOverviewTabBodies;
}): ReactNode {
  const { isMobile } = props;
  const tabs = HOST_OVERVIEW_TABS.filter(
    (value) => props.bodies[value] !== null,
  );
  const tab = tabs.includes(props.tab) ? props.tab : DEFAULT_HOST_OVERVIEW_TAB;
  const [visited, setVisited] = useState<ReadonlySet<HostOverviewTab>>(
    () => new Set([tab]),
  );
  if (!visited.has(tab)) setVisited(new Set([...visited, tab]));

  // The phone has no triggers to label its panes, so each pane names itself
  // and drops the `aria-labelledby` Radix would point at a missing trigger.
  const contentLabel = (value: HostOverviewTab) =>
    isMobile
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
      className="gap-0 md:min-h-0"
    >
      <div className={cn("shrink-0 px-5", isMobile && "pb-3")}>
        {isMobile ? (
          <HostOverviewTabSelect
            tab={tab}
            onSelect={props.onSelectTab}
            badges={props.badges}
            tabs={tabs}
          />
        ) : (
          <TabsList variant="line" size="wrap" className="w-full shrink-0">
            {tabs.map((value) => {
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
          </TabsList>
        )}
      </div>
      <div
        className="md:min-h-0 md:overflow-y-auto"
        data-testid="host-overview-tab-body"
      >
        {tabs.map((value) => (
          <TabsContent
            key={value}
            value={value}
            // Radix leaves a force-mounted pane visible, hence the class.
            forceMount={visited.has(value) ? true : undefined}
            className="data-[state=inactive]:hidden"
            data-testid={`host-overview-tab-panel-${value}`}
            {...contentLabel(value)}
          >
            {props.bodies[value]}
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
  readonly children: ReactNode;
}): ReactNode {
  const compact = useSettingsDensity() === "compact";
  return (
    <div className={cn("flex flex-col", compact ? "gap-3.5 p-4" : "gap-5 p-5")}>
      {props.children}
    </div>
  );
}

/**
 * Semantic light+dark lavender count badge (`--primary` / `--primary-foreground`)
 * shown on `Providers` and `Variables & shell` tabs when overrides exist.
 */
export function HostOverrideCountBadge(props: {
  readonly count: number;
  readonly testId: string;
}): ReactNode {
  if (props.count <= 0) return null;
  return (
    <span
      data-testid={props.testId}
      data-count={props.count}
      className="inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-primary px-1.5 text-micro font-semibold leading-none text-primary-foreground tabular-nums"
    >
      <span aria-hidden>{props.count}</span>
      <span className="sr-only">{`, ${props.count} ${props.count === 1 ? "difference" : "differences"}`}</span>
    </span>
  );
}

/**
 * The phone presentation of the tab bar: one section dropdown naming the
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
