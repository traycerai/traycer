import { Outlet, useRouterState } from "@tanstack/react-router";
import { useEffect, type ReactNode } from "react";
import { PHONE_WIDTH } from "@/__tests__/window-width";
import { TabNavigationRouteBridge } from "@/components/layout/bridges/tab-navigation-route-bridge";
import { SettingsPanelForSection } from "@/components/settings/settings-modal-content";
import type { SettingsSectionId } from "@/lib/settings-sections";
import { useSettingsVisit } from "@/stores/settings/settings-scope-store";
import { useSettingsSectionDeparture } from "@/stores/tabs/settings-open-intent-store";
import { useTabsStore } from "@/stores/tabs/store";
import { setSystemTabModalApi } from "@/stores/tabs/system-tab-modal-bridge";
import {
  useSystemModalPromotion,
  useSystemPageBecomesModal,
  useSystemTabModalController,
  type SystemTabModalApi,
} from "@/stores/tabs/use-system-tab-modal";

function SettingsBody(props: {
  readonly section: SettingsSectionId;
  readonly draws: ReadonlySet<SettingsSectionId>;
}): ReactNode {
  return props.draws.has(props.section) ? (
    <SettingsPanelForSection section={props.section} />
  ) : (
    <p>Another settings page</p>
  );
}

function ModalBody(props: {
  readonly section: SettingsSectionId | null;
  readonly draws: ReadonlySet<SettingsSectionId>;
}): ReactNode {
  useSettingsSectionDeparture(props.section);
  return (
    <div data-testid="settings-modal">
      <SettingsBody section={props.section ?? "general"} draws={props.draws} />
    </div>
  );
}

/** Settings as a page: the phone's, or the tab the modal was opened into. */
function SettingsPage(props: {
  readonly section: SettingsSectionId;
  readonly draws: ReadonlySet<SettingsSectionId>;
}): ReactNode {
  useSettingsSectionDeparture(props.section);
  return <SettingsBody section={props.section} draws={props.draws} />;
}

/** The app's Settings surfaces around the route, for the address in it. */
export function SettingsShell(props: {
  readonly draws: ReadonlySet<SettingsSectionId>;
  /** The sections drawn as a page, by pathname. */
  readonly pages: Readonly<Record<string, SettingsSectionId>>;
  readonly onModal: (
    modal: SystemTabModalApi,
    promote: ((onRejected: () => void) => void) | null,
  ) => void;
}): ReactNode {
  const { onModal } = props;
  useSystemPageBecomesModal();
  const modal = useSystemTabModalController();
  const promote = useSystemModalPromotion(modal.active);
  const heldAsTab = useTabsStore(
    (state) => state.systemTabs.settings?.openedAsTab === true,
  );
  const pathname = useRouterState({
    select: (state) => state.location.pathname,
  });
  let surface: "modal" | "tab" | "route" | null = null;
  if (modal.active?.kind === "settings") surface = "modal";
  else if (heldAsTab && pathname.startsWith("/settings/")) surface = "tab";
  else if (pathname.startsWith("/settings/")) surface = "route";
  useSettingsVisit(surface);
  useEffect(() => {
    onModal(modal, promote);
    setSystemTabModalApi(modal);
    return () => setSystemTabModalApi(null);
  }, [modal, promote, onModal]);
  const pageSection =
    window.innerWidth === PHONE_WIDTH || heldAsTab
      ? props.pages[pathname]
      : undefined;
  return (
    <>
      <TabNavigationRouteBridge />
      {modal.active?.kind === "settings" ? (
        <ModalBody section={modal.active.section} draws={props.draws} />
      ) : null}
      {pageSection === undefined ? null : (
        <SettingsPage section={pageSection} draws={props.draws} />
      )}
      <Outlet />
    </>
  );
}
