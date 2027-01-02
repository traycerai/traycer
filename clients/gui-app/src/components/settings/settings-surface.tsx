import { NamedSettingsProvider } from "./environments/named-settings-provider";
import {
  SettingsDefaultHost,
  useOpenSettingsHost,
} from "@/components/settings/settings-default-host";
import { useEffect, useRef } from "react";
import { ChevronLeft } from "lucide-react";
import { useMobileHeaderActive } from "@/components/layout/header/use-mobile-header-active";
import { Link, useRouterState } from "@tanstack/react-router";
import { SettingsPaneContext } from "@/components/settings/settings-pane-context";
import { useAdoptRetiredLayout } from "@/components/settings/appearance/use-adopt-retired-layout";
import { SettingsSidebar } from "@/components/settings/settings-sidebar";
import { SettingsPanelForSection } from "@/components/settings/settings-modal-content";
import {
  SETTINGS_SECTIONS,
  shownSettingsSection,
  type SettingsSectionId,
} from "@/lib/settings-sections";
import { rememberSettingsTabSection } from "@/lib/settings-navigation";
import { systemTabHeldAsTab } from "@/lib/tab-navigation";
import { endRetiredLayoutVisit } from "@/stores/settings/appearance-page-store";
import { settingsOwnsPath } from "@/stores/tabs/kinds/settings";
import { useSettingsSectionDeparture } from "@/stores/tabs/settings-open-intent-store";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import { cn } from "@/lib/utils";
import "./settings-touch-targets.css";

export function SettingsSurface(props: { readonly lastPath: string | null }) {
  const routePath = useRouterState({
    select: (state) =>
      settingsOwnsPath(state.location.pathname)
        ? state.location.pathname
        : null,
  });
  // `null` at `/settings` itself - the index, which is depth 0 of the phone
  // drill-down and NOT a section.
  const section = settingsSectionFromPath(routePath ?? props.lastPath);
  // Only for the path it remembers: `/settings/layout` in the route redirects.
  useAdoptRetiredLayout(
    routePath === null ? section : null,
    rememberSettingsTabSection,
  );
  const left = routePath === null;
  useEffect(() => {
    // The phone's page only: a tab the person opened is not left when another
    // tab is in front of it.
    if (left && !systemTabHeldAsTab("settings")) endRetiredLayoutVisit();
  }, [left]);
  // Here and not on the panel: the phone's list of sections unmounts the
  // panel, so only the surface sees Skills left for it.
  useSettingsSectionDeparture(section);
  // Render the mobile section list here because the Settings tab owns the
  // surface and the route outlet may never mount. The phone header or back link
  // returns to the list. Use that layout below 768px or at any width in
  // the phone-only app. Wider desktop windows keep the rail and default
  // to General.
  const isMobile = useIsMobileViewport();
  const mobileHeader = useMobileHeaderActive();

  const held = useOpenSettingsHost();
  const paneRef = useRef<HTMLDivElement | null>(null);
  const content = (
    <div
      data-settings-touch-scope
      className={cn(
        "relative flex min-h-0 min-w-0 flex-1 bg-background text-foreground",
        isMobile && "flex-col",
      )}
    >
      {isMobile ? null : (
        <SettingsSidebar
          // What this surface draws, which is not the route's section while a
          // task beside it owns the route.
          mode={{
            kind: "route",
            activeSection: shownSettingsSection(section ?? "general"),
          }}
          variant="rail"
        />
      )}
      {/* With a native desktop menu the phone header's Settings link is absent. */}
      {isMobile && !mobileHeader && section !== null ? (
        <Link
          to="/settings"
          className="flex min-h-11 shrink-0 items-center gap-1 self-start px-4 text-ui-sm font-medium text-muted-foreground hover:text-foreground"
        >
          <ChevronLeft aria-hidden className="size-4" />
          Settings
        </Link>
      ) : null}
      {/* Mark the pane once so search can scroll any panel to the top. */}
      <div
        ref={paneRef}
        data-settings-panel-pane
        className="relative min-h-0 min-w-0 flex-1 overflow-y-auto"
      >
        {isMobile && section === null ? (
          <SettingsSidebar
            mode={{ kind: "route", activeSection: null }}
            variant="mobile-list"
          />
        ) : (
          <SettingsPaneContext value={paneRef}>
            <SettingsPanelForSection section={section ?? "general"} />
          </SettingsPaneContext>
        )}
      </div>
    </div>
  );
  return (
    <SettingsDefaultHost value={held}>
      <NamedSettingsProvider>{content}</NamedSettingsProvider>
    </SettingsDefaultHost>
  );
}

function settingsSectionFromPath(
  pathname: string | null,
): SettingsSectionId | null {
  if (pathname === "/settings/service") return "host";
  return (
    SETTINGS_SECTIONS.find(
      (candidate) => `/settings/${candidate.id}` === pathname,
    )?.id ?? null
  );
}
