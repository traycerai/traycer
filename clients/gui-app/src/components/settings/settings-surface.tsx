import {
  SettingsDefaultHost,
  useOpenSettingsHost,
} from "@/components/settings/settings-default-host";
import { useRef } from "react";
import { useRouterState } from "@tanstack/react-router";
import { SettingsPaneContext } from "@/components/settings/settings-pane-context";
import { SettingsSidebar } from "@/components/settings/settings-sidebar";
import { SettingsPanelForSection } from "@/components/settings/settings-modal-content";
import {
  SETTINGS_SECTIONS,
  type SettingsSectionId,
} from "@/lib/settings-sections";
import { settingsOwnsPath } from "@/stores/tabs/kinds/settings";
import { useSkillReviewEndsWithSkills } from "@/stores/tabs/settings-open-intent-store";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import { cn } from "@/lib/utils";
import "./settings-touch-targets.css";

/** Route-independent Settings body. The current route selects its section. */
export function SettingsSurface(props: { readonly lastPath: string | null }) {
  const sectionPath = useRouterState({
    select: (state) =>
      settingsOwnsPath(state.location.pathname)
        ? state.location.pathname
        : props.lastPath,
  });
  // `null` at `/settings` itself - the index, which is depth 0 of the phone
  // drill-down and NOT a section.
  const section = settingsSectionFromPath(sectionPath);
  // Here and not on the panel: the phone's list of sections unmounts the
  // panel, so only the surface sees Skills left for it.
  useSkillReviewEndsWithSkills(section);
  // Phone rules, unchanged in intent from when they lived on the route shell:
  // the rail is a pointer-width affordance, so below md the surface stacks and
  // drills down instead - the index lists the sections, a section shows its
  // panel alone, and the header's "Settings > <section>" crumb walks back up
  // (`mobile-app-header.tsx`) - all under the coarse-pointer hit-area scope.
  //
  // The index list has to be rendered HERE. It used to arrive through the
  // route outlet (`settings-index-route-components.tsx`), but the surface is
  // mounted by the settings TAB now and `SettingsLayout` renders nothing while
  // signed in, so nothing on that route ever mounts. Without this branch the
  // phone lands on General with no way to reach any other section.
  //
  // Desktop (>=768px) is unaffected: the rail already lists every section, and
  // the index falls through to General exactly as its `<Navigate>` did.
  const isMobile = useIsMobileViewport();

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
        <SettingsSidebar mode={{ kind: "route" }} variant="rail" />
      )}
      {/* The pane a page result scrolls to the top: see
          `useSettingsAnchorReveal`. Marked here, by the surface, rather than
          by each panel, so a bespoke panel cannot opt out of it. */}
      <div
        ref={paneRef}
        data-settings-panel-pane
        className="relative min-h-0 min-w-0 flex-1 overflow-y-auto"
      >
        {isMobile && section === null ? (
          <SettingsSidebar mode={{ kind: "route" }} variant="mobile-list" />
        ) : (
          <SettingsPaneContext value={paneRef}>
            <SettingsPanelForSection section={section ?? "general"} />
          </SettingsPaneContext>
        )}
      </div>
    </div>
  );
  return <SettingsDefaultHost value={held}>{content}</SettingsDefaultHost>;
}

/** The section this path selects, or `null` at the `/settings` index. */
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
