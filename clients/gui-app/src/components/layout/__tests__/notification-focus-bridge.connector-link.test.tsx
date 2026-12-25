/**
 * The dashboard's "Add to a bot" link as the shell delivers it, on the
 * notification-press channel, through the real bridge and the real activation
 * hook. Only the router is stood in.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ConnectorLink } from "@traycer-clients/shared/platform/connector-link";
import { NotificationFocusBridge } from "@/components/layout/bridges/notification-focus-bridge";
import { __resetTabNavigationControllerForTesting } from "@/lib/tab-navigation";
import {
  clearModalApi,
  publishModalApi,
  standControllerOnAPage,
} from "@/lib/tab-navigation/__tests__/wide-app-window";
import { WindowsBridgeContext } from "@/providers/windows-bridge-context";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useNotificationEventsStore } from "@/stores/notifications/notification-events-store";
import { useNotificationsPopoverStore } from "@/stores/notifications/notifications-popover-store";
import { useOnboardingStore } from "@/stores/onboarding/onboarding-store";
import {
  useConnectorsPageStore,
  type ConnectorsPageRequest,
} from "@/stores/settings/connectors-page-store";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import { useSettingsSectionStore } from "@/stores/tabs/settings-section-store";

vi.mock("@tanstack/react-router", async (importActual) => ({
  ...(await importActual<typeof import("@tanstack/react-router")>()),
  useNavigate: () => vi.fn(),
}));
vi.mock("@/lib/host", async (importActual) => ({
  ...(await importActual<typeof import("@/lib/host")>()),
  useHostBinding: () => null,
}));
vi.mock("@/hooks/notifications/use-notification-host", () => ({
  useNotificationResolveHostId: () => null,
  useNotificationResolveHost: () => ({ hostId: null, client: null }),
}));

const ENVIRONMENT_ID = "env_01M58F897MYSJ077J7VCBWSRW2";

function connectorLink(catalogueId: string): ConnectorLink {
  return {
    kind: "connectorLink",
    environmentId: ENVIRONMENT_ID,
    catalogueId,
  };
}

/** A press as the shell reports it; the payload crosses as plain data. */
function press(payload: unknown): void {
  act(() => {
    useNotificationEventsStore
      .getState()
      .recordClick(JSON.parse(JSON.stringify(payload)));
  });
}

function signIn(): void {
  act(() => {
    useAuthStore
      .getState()
      .setSignedIn(
        { userId: "viewer-1", userName: "Viewer", email: "v@example.com" },
        { userId: "viewer-1", username: "Viewer" },
        [],
      );
  });
}

describe("opening the connector of a link", () => {
  /** Every request the Connectors page was opened with. */
  let asked: ConnectorsPageRequest[];
  let unsubscribe: () => void;
  let queryClient: QueryClient;

  function app(tabsReady: boolean) {
    return (
      <QueryClientProvider client={queryClient}>
        <WindowsBridgeContext.Provider
          value={{ bridge: null, hasHydrated: tabsReady }}
        >
          <NotificationFocusBridge />
        </WindowsBridgeContext.Provider>
      </QueryClientProvider>
    );
  }

  function expectOpened(catalogueId: string): void {
    expect(asked).toEqual([
      expect.objectContaining({
        environmentId: ENVIRONMENT_ID,
        catalogueId,
        addToBot: true,
      }),
    ]);
    expect(useSettingsSectionStore.getState().section).toBe("mcp-servers");
    expect(useNotificationsPopoverStore.getState().open).toBe(false);
  }

  beforeEach(() => {
    __resetTabNavigationControllerForTesting();
    publishModalApi();
    standControllerOnAPage();
    signIn();
    useOnboardingStore.setState({ completedAt: 1 });
    useNotificationEventsStore.getState().clear();
    useNotificationsPopoverStore.getState().setOpen(false);
    useSettingsSectionStore.setState({ section: "general" });
    useConnectorsPageStore.setState({ requested: null, botChoice: null });
    useSettingsEnvironmentPickStore.setState({ pick: null, acts: 0 });
    queryClient = new QueryClient();
    asked = [];
    unsubscribe = useConnectorsPageStore.subscribe((state, previous) => {
      if (state.requested !== null && state.requested !== previous.requested)
        asked.push(state.requested);
    });
  });

  afterEach(() => {
    cleanup();
    unsubscribe();
    clearModalApi();
    useNotificationEventsStore.getState().clear();
    useAuthStore.getState().setSignedOut();
  });

  it("opens the service with the choice of a bot, once", () => {
    const view = render(app(true));

    press(connectorLink("sentry"));
    view.rerender(app(true));

    expectOpened("sentry");
  });

  it("waits for the sign-in", () => {
    act(() => {
      useAuthStore.getState().setSignedOut();
    });
    render(app(true));

    press(connectorLink("sentry"));
    expect(asked).toEqual([]);

    signIn();

    expectOpened("sentry");
  });

  it("waits for the first-run tour", () => {
    act(() => {
      useOnboardingStore.setState({ completedAt: null });
    });
    render(app(true));

    press(connectorLink("sentry"));
    expect(asked).toEqual([]);

    act(() => {
      useOnboardingStore.getState().complete();
    });

    expectOpened("sentry");
  });

  it("waits for the window's tabs", () => {
    const view = render(app(false));

    press(connectorLink("sentry"));
    expect(asked).toEqual([]);

    view.rerender(app(true));

    expectOpened("sentry");
  });

  it("opens only the link pressed last while it waits", () => {
    const view = render(app(false));

    press(connectorLink("sentry"));
    press(connectorLink("slack"));
    view.rerender(app(true));

    expectOpened("slack");
  });
});
