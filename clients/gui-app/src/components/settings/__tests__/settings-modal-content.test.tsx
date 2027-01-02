import { useState, type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

// Every section mounts the pick's upkeep, which reads the window's host scope
// and the account's queries; it has its own cases (`local-move-page.test.tsx`)
// and this file holds the pick fixed.
vi.mock("@/components/settings/environment/environment-pick-upkeep", () => ({
  EnvironmentPickUpkeep: () => null,
}));

// A Local pick swaps a page's panel for the Move page; this suite holds the
// section the gate receives, which is what decides which page that is.
vi.mock("@/components/settings/environment/local-move-page", () => ({
  LocalMovePageOr: (props: {
    readonly section: string;
    readonly children: React.ReactNode;
  }) => (
    <div data-section={props.section} data-testid="local-move-gate-probe">
      {props.children}
    </div>
  ),
}));

vi.mock("@/components/settings/settings-sidebar", () => ({
  SettingsSidebar: (props: {
    readonly mode: { readonly activeSection: string };
  }) => (
    <div
      data-active-section={props.mode.activeSection}
      data-testid="settings-sidebar-probe"
    />
  ),
}));

vi.mock("@/components/settings/panels/general-settings-panel", () => ({
  GeneralSettingsPanel: () => <div data-testid="general-page-probe" />,
}));

vi.mock("@/components/settings/panels/worktrees-settings-panel", () => ({
  WorktreesSettingsPanel: () => <div data-testid="worktrees-page-probe" />,
}));

vi.mock("@/components/settings/hosts/hosts-page", async () => {
  const React = await import("react");
  const { SettingsRetiredHostTabContext } =
    await import("@/components/settings/panels/host-overview-tab-state");
  return {
    HostsPage: () => {
      const tab = React.useContext(SettingsRetiredHostTabContext);
      return (
        <div data-testid="hosts-page-probe" data-retired-host-tab={tab ?? ""} />
      );
    },
  };
});

// The modal's section setter drives the router, which this suite is not
// about; the panel is a probe so the only real thing mounted is the surface's
// own frame around it.
vi.mock("@/stores/tabs/use-system-tab-modal", () => ({
  useSystemTabModalActions: () => ({ setSection: () => undefined }),
}));

vi.mock("@/components/settings/panels/usage-settings-panel", () => ({
  UsageSettingsPanel: () => <div data-testid="settings-panel-probe" />,
}));

// The Personal pages' frame reads the host runtime and has its own suite.
vi.mock("@/components/settings/personal/personal-page-frame", () => ({
  PersonalPageFrame: (props: { readonly children: React.ReactNode }) =>
    props.children,
}));
vi.mock("@/components/settings/panels/agents-settings-panel", () => ({
  AgentsSettingsPanel: () => <div data-testid="agents-page-probe" />,
}));
vi.mock("@/components/settings/panels/permissions-settings-panel", () => ({
  PermissionsSettingsPanel: () => <div data-testid="permissions-page-probe" />,
}));
vi.mock("@/components/settings/environment/sandboxes-page-slot", () => ({
  SandboxesSettingsPanel: () => <div data-testid="sandboxes-page-probe" />,
}));

vi.mock("@/components/settings/panels/alerts-settings-panel", () => ({
  AlertsSettingsPanel: () => <div data-testid="alerts-page-probe" />,
}));
vi.mock(
  "@/components/settings/panels/app-notifications-settings-panel",
  () => ({
    AppNotificationsSettingsPanel: () => (
      <div data-testid="sounds-page-probe" />
    ),
  }),
);

const soundtrackOfferedMock = vi.hoisted(() => ({ value: false }));

vi.mock("@/lib/soundtrack/manifest", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/soundtrack/manifest")>()),
  soundtrackOffered: () => soundtrackOfferedMock.value,
}));

import {
  SettingsModalContent,
  SettingsPanelForSection,
} from "@/components/settings/settings-modal-content";
import { prepareSystemPageModal } from "@/lib/tab-navigation";
import { setMobileApp } from "@/lib/mobile-app";
import { useSettingsSectionStore } from "@/stores/tabs/settings-section-store";
import {
  resetSettingsOpenIntentForTests,
  useSettingsOpenIntentStore,
} from "@/stores/tabs/settings-open-intent-store";

// Usage and Sandboxes look up the account their address asked for.
function WithQueries(props: { readonly children: ReactNode }): ReactNode {
  const [client] = useState(() => new QueryClient());
  return (
    <QueryClientProvider client={client}>{props.children}</QueryClientProvider>
  );
}

describe("<SettingsModalContent />", () => {
  afterEach(() => {
    cleanup();
    soundtrackOfferedMock.value = false;
    setMobileApp(false);
    useSettingsSectionStore.setState({ section: null });
    resetSettingsOpenIntentForTests();
  });

  // A page result scrolls the pane the SURFACE owns, so every section has one
  // whatever its panel renders.
  it("wraps the panel in the pane a page result scrolls to the top", () => {
    render(<SettingsModalContent section="usage" />, { wrapper: WithQueries });

    expect(
      screen
        .getByTestId("settings-panel-probe")
        .closest("[data-settings-panel-pane]"),
    ).not.toBeNull();
  });

  it("opens the Agents page for a modal opened on the retired Agent definitions", () => {
    render(<SettingsModalContent section="agent-definitions" />);

    expect(screen.getByTestId("agents-page-probe")).toBeTruthy();
  });

  it("opens the Sandboxes page for a modal opened on the retired Machine setup", () => {
    render(<SettingsModalContent section="machine-setup" />, {
      wrapper: WithQueries,
    });

    expect(screen.getByTestId("sandboxes-page-probe")).toBeTruthy();
  });

  // A tab that remembers Machine setup is shown through `lastPath`, so the
  // route's redirect never runs and the panel itself must resolve it.
  it("hands the Local-move gate and the panel Sandboxes for a remembered retired Machine setup", () => {
    render(<SettingsPanelForSection section="machine-setup" />, {
      wrapper: WithQueries,
    });

    expect(screen.getByTestId("local-move-gate-probe").dataset.section).toBe(
      "sandboxes",
    );
    expect(screen.getByTestId("sandboxes-page-probe")).toBeTruthy();
  });

  it("opens the Permissions page for a modal opened on the retired Browser agent access", () => {
    render(<SettingsModalContent section="browser-agent-access" />);

    expect(screen.getByTestId("permissions-page-probe")).toBeTruthy();
  });

  it("opens Alerts for a remembered Sounds when the build has no soundtrack", () => {
    soundtrackOfferedMock.value = false;
    render(<SettingsModalContent section="app-notifications" />);

    expect(screen.getByTestId("alerts-page-probe")).toBeTruthy();
    expect(screen.queryByTestId("sounds-page-probe")).toBeNull();
  });

  it("opens Sounds for a remembered Sounds when the build has a soundtrack", () => {
    soundtrackOfferedMock.value = true;
    render(<SettingsModalContent section="app-notifications" />);

    expect(screen.getByTestId("sounds-page-probe")).toBeTruthy();
    expect(screen.queryByTestId("alerts-page-probe")).toBeNull();
  });

  it("opens Alerts for a remembered Notifications, the retired host page", () => {
    render(<SettingsModalContent section="notifications" />);

    expect(screen.getByTestId("alerts-page-probe")).toBeTruthy();
  });

  it.each([
    ["/settings/diagnostics", "diagnostics"],
    ["/settings/host", ""],
  ] as const)(
    "keeps Hosts selected and carries the tab hint from %s into the modal",
    (pathname, tab) => {
      prepareSystemPageModal({ pathname, search: undefined, state: null });

      expect(useSettingsOpenIntentStore.getState().intent).toBeNull();
      render(
        <SettingsModalContent
          section={useSettingsSectionStore.getState().section}
        />,
      );

      expect(
        screen.getByTestId("settings-sidebar-probe").dataset.activeSection,
      ).toBe("host");
      expect(
        screen.getByTestId("hosts-page-probe").dataset.retiredHostTab,
      ).toBe(tab);
    },
  );

  it("selects Worktrees, a page of its own, from /settings/worktrees", () => {
    prepareSystemPageModal({
      pathname: "/settings/worktrees",
      search: undefined,
      state: null,
    });
    render(
      <SettingsModalContent
        section={useSettingsSectionStore.getState().section}
      />,
    );

    expect(
      screen.getByTestId("settings-sidebar-probe").dataset.activeSection,
    ).toBe("worktrees");
    expect(screen.getByTestId("worktrees-page-probe")).toBeTruthy();
    expect(screen.queryByTestId("hosts-page-probe")).toBeNull();
  });

  it("keeps the general visibility fallback for a section unavailable in the installed mobile app", () => {
    setMobileApp(true);
    render(<SettingsModalContent section="app-diagnostics" />);

    expect(
      screen.getByTestId("settings-sidebar-probe").dataset.activeSection,
    ).toBe("general");
    expect(screen.getByTestId("general-page-probe")).toBeTruthy();
  });
});
