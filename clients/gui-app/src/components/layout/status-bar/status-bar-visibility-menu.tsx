import { Fragment, type MouseEvent, type ReactNode } from "react";
import {
  ContextMenu,
  ContextMenuCheckboxItem,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import { CustomizeLayoutMenuItem } from "@/components/layout-editor/customize-layout-menu-item";
import { setRegionShown } from "@/components/layout-editor/layout-gestures";
import { regionFacts } from "@/components/layout-editor/regions/region-facts";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import { useArrangementValue, useRegionShown } from "@/lib/layout-overrides";
import {
  BAR_REGION_IDS,
  barPlacement,
  withBarHost,
  type BarRegionId,
} from "@/lib/layout/layout-arrangement";
import type { RateLimitProviderId } from "@/lib/rate-limit-providers";
import { useLayoutStore } from "@/stores/layout/layout-store";

/**
 * Exempt controls with their own menus or pointer handling so the strip's
 * context menu cannot swallow those interactions.
 */
export const STATUS_BAR_MENU_EXEMPT_ATTRIBUTE = "data-status-bar-menu-exempt";

export interface StatusBarMenuProvider {
  readonly providerId: RateLimitProviderId;
  readonly label: string;
}

interface StatusBarVisibilityMenuProps {
  /**
   * Reuse the watched host's resolved providers in display order so the menu
   * matches the strip.
   */
  readonly providers: ReadonlyArray<StatusBarMenuProvider>;
  /**
   * Only offer switches for this bar's readings in display order. Each region
   * can move independently to the header, which has its own menu.
   */
  readonly regions: ReadonlyArray<BarRegionId>;
  readonly children: ReactNode;
}

/**
 * Write visibility changes to the same layout store as the editor so both
 * surfaces agree.
 */
export function StatusBarVisibilityMenu(
  props: StatusBarVisibilityMenuProps,
): ReactNode {
  const hiddenProviders = useArrangementValue("hiddenProviders");
  const shown: Readonly<Record<BarRegionId, boolean>> = {
    usageLimits: useRegionShown("usageLimits"),
    resourceMonitor: useRegionShown("resourceMonitor"),
  };
  const regions = props.regions;
  // The door names ONE region, and it is the first the bar draws: the editor
  // opens on it, and every other reading here is one click away in the index.
  // A bar drawing nothing opens the index instead of asserting a region.
  const doorTarget: BarRegionId | null = regions.length > 0 ? regions[0] : null;
  const setArrangement = useLayoutStore((state) => state.setArrangement);
  // Below `md` the footer takes both regions regardless of desktop placement.
  // The mobile header hides its copies while the footer is visible, so a
  // move would only affect a later desktop view.
  const narrowViewport = useIsMobileViewport();
  const anyAbove =
    regions.length > 0 || props.providers.length > 0 || !narrowViewport;
  const providerItems = props.providers.map((provider) => (
    <ContextMenuCheckboxItem
      key={provider.providerId}
      checked={!hiddenProviders.includes(provider.providerId)}
      onCheckedChange={() => {
        // The whole arrangement is read at write time rather than
        // subscribed: this menu needs it only to spread it.
        setArrangement({
          ...useLayoutStore.getState().arrangement,
          hiddenProviders: hiddenProviders.includes(provider.providerId)
            ? hiddenProviders.filter((id) => id !== provider.providerId)
            : [...hiddenProviders, provider.providerId],
        });
      }}
    >
      {provider.label}
    </ContextMenuCheckboxItem>
  ));

  return (
    <ContextMenu>
      <ContextMenuTrigger
        asChild
        onContextMenu={(event: MouseEvent<HTMLElement>) => {
          // Radix composes this ahead of its own opener and skips that opener
          // once the event is defaulted-prevented, so an exempt subtree keeps
          // whatever menu (or none) it owns.
          if (
            event.target instanceof Element &&
            event.target.closest(`[${STATUS_BAR_MENU_EXEMPT_ATTRIBUTE}]`) !==
              null
          ) {
            event.preventDefault();
          }
        }}
      >
        {props.children}
      </ContextMenuTrigger>
      <ContextMenuContent>
        {/* One Show switch per reading the bar is drawing, the same for
            both (the section header's switch in the form): the registry
            gives these regions no quick verbs, so this is their one way to
            hide from here. Only a reading in THIS bar: a switch here over one
            drawn in the top bar would make something disappear up there
            because of a right-click down here (L-159). */}
        {regions.map((regionId) => (
          <Fragment key={regionId}>
            <ContextMenuCheckboxItem
              checked={shown[regionId]}
              onCheckedChange={(checked) => {
                setRegionShown(regionId, checked);
              }}
            >
              {regionFacts(regionId).name}
            </ContextMenuCheckboxItem>
            {regionId === "usageLimits" ? providerItems : null}
          </Fragment>
        ))}
        {regions.includes("usageLimits") ? null : providerItems}
        {narrowViewport ? null : (
          <ContextMenuItem
            onSelect={() => {
              // Keep each reading's side and leave header readings alone.
              const arrangement = useLayoutStore.getState().arrangement;
              setArrangement(
                BAR_REGION_IDS.reduce(
                  (current, region) =>
                    barPlacement(current, region).host === "status-bar"
                      ? withBarHost(current, region, "header")
                      : current,
                  arrangement,
                ),
              );
            }}
          >
            Move to tab strip
          </ContextMenuItem>
        )}
        {anyAbove ? <ContextMenuSeparator /> : null}
        {/*
          Customize opens Layout settings when the window is too narrow for the
          editor.
        */}
        <CustomizeLayoutMenuItem target={doorTarget} />
      </ContextMenuContent>
    </ContextMenu>
  );
}
