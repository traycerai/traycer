import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { useEffect, useRef, type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { toast } from "sonner";
import type { NotificationShowOutcome } from "@traycer-clients/shared/platform/runner-host";
import type { HostNotificationsCloudFeedRowV115 } from "@traycer/protocol/host/notifications/contracts";
import { NotificationFocusBridge } from "@/components/layout/bridges/notification-focus-bridge";
import { NotificationsPopover } from "@/components/notifications/notifications-popover";
import { Toaster } from "@/components/ui/sonner";
import { useNotificationActivation } from "@/hooks/notifications/use-notification-activation";
import { buildNotificationActivationEnvelope } from "@/lib/notifications/notification-activation-envelope";
import {
  displayCloudSnapshotArrivals,
  resetNotificationFeedDisplayReceiptsForTests,
  type NotificationDisplayTarget,
} from "@/lib/notifications/notification-display";
import { __resetTabNavigationControllerForTesting } from "@/lib/tab-navigation";
import {
  clearModalApi,
  publishModalApi,
  standControllerOnAPage,
} from "@/lib/tab-navigation/__tests__/wide-app-window";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useCloudNotificationsStore } from "@/stores/notifications/cloud-notifications-store";
import { rowFromCloudFeedRow } from "@/stores/notifications/merged-notifications";
import { useNotificationEventsStore } from "@/stores/notifications/notification-events-store";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import { useSettingsSectionStore } from "@/stores/tabs/settings-section-store";
import { activationPayloadFromPushData } from "../../../../../mobile/src/push-registration";
import { publishCloudRows } from "./collaboration-feed-fixture";

vi.mock("@tanstack/react-router", async (importActual) => ({
  ...(await importActual<typeof import("@tanstack/react-router")>()),
  useNavigate: () => () => undefined,
}));
vi.mock("@/lib/host", async (importActual) => ({
  ...(await importActual<typeof import("@/lib/host")>()),
  useHostBinding: () => null,
}));
vi.mock("@/hooks/notifications/use-notification-host", () => ({
  useNotificationResolveHostId: () => null,
  useNotificationResolveHost: () => ({ hostId: null, client: null }),
}));
vi.mock("@/hooks/host/use-host-directory-entry", async (importActual) => ({
  ...(await importActual<
    typeof import("@/hooks/host/use-host-directory-entry")
  >()),
  useHostDirectoryEntry: () => null,
}));
vi.mock("@/lib/notifications/notification-feed-mode", async (importActual) => ({
  ...(await importActual<
    typeof import("@/lib/notifications/notification-feed-mode")
  >()),
  useNotificationFeedMode: () => "cloud",
  useNotificationFeedModeSettling: () => false,
}));

const ENTRY_ID = "request-ended-1";
const NOTICE_ID = `cloud:${ENTRY_ID}`;
const TITLE = "globex is connected";

interface Configuration {
  readonly teamName: string | null;
  readonly place: string;
  readonly configurationId: string;
  readonly pick:
    | { readonly kind: "personal" }
    | { readonly kind: "team"; readonly environmentId: string };
}

const CONFIGURATIONS: readonly Configuration[] = [
  {
    teamName: null,
    place: "GitHub · Personal",
    configurationId: "personal",
    pick: { kind: "personal" },
  },
  {
    teamName: "Acme",
    place: "GitHub · Acme",
    configurationId: "env-1",
    pick: { kind: "team", environmentId: "env-1" },
  },
];

function endedRow(teamName: string | null): HostNotificationsCloudFeedRowV115 {
  return {
    entryId: ENTRY_ID,
    originHostId: "00000000-0000-0000-0000-000000000000",
    coalesceKey: `environment:${ENTRY_ID}`,
    entry: {
      id: ENTRY_ID,
      updatedAt: 1,
      readAt: null,
      kind: "connector.request.ended",
      sourceRef: null,
      severity: "done",
      outcome: "completed",
      epicId: null,
      chatId: null,
      payload: {
        kind: "connector_request_ended",
        environmentId: "env-1",
        teamName,
        service: "github",
        accountName: "globex",
        outcome: "connected",
      },
    },
    presentation: { epicTitle: null, chatTitle: null },
  };
}

function List(): ReactNode {
  const headingRef = useRef<HTMLHeadingElement>(null);
  const shellRef = useRef<HTMLDivElement>(null);
  return (
    <NotificationsPopover
      variant="center"
      onNavigate={() => undefined}
      headingRef={headingRef}
      shellRef={shellRef}
      shellStyle={{}}
      onFilterMenuOpenChange={() => undefined}
    />
  );
}

/** What a press on a toast does; set by {@link ToastPress} once mounted. */
let pressToast: NotificationDisplayTarget["onToastClick"] = () => undefined;

function ToastPress(): null {
  const { activate } = useNotificationActivation();
  useEffect(() => {
    pressToast = (row) => {
      if (row.payload === null) return;
      activate({
        payload: row.payload,
        receivedAt: row.createdAt,
        feedId: row.feedId,
        originHostId: row.originHostId,
        onResult: null,
      });
    };
  }, [activate]);
  return null;
}

function listRow(): HTMLElement {
  const row = screen
    .getAllByTestId("notification-entry")
    .find((entry) => entry.dataset.notificationId === NOTICE_ID);
  if (row === undefined) throw new Error("expected the request's row");
  return row;
}

async function showToast(teamName: string | null): Promise<Element> {
  await act(() =>
    displayCloudSnapshotArrivals([endedRow(teamName)], {
      showNotification: () =>
        Promise.resolve<NotificationShowOutcome>("presented"),
      playChime: () => undefined,
      onToastClick: (row) => pressToast(row),
      notifies: () => true,
    }),
  );
  await act(() => vi.advanceTimersByTimeAsync(0));
  const surface = document.querySelector("[data-sonner-toast]");
  if (surface === null) throw new Error("expected a toast");
  return surface;
}

function markSources(element: Element): readonly string[] {
  return [...element.querySelectorAll("img")].map(
    (image) => image.getAttribute("src") ?? "",
  );
}

const PRESSES: ReadonlyArray<
  readonly [string, (configuration: Configuration) => void | Promise<void>]
> = [
  [
    "the list",
    () => {
      fireEvent.click(within(listRow()).getAllByRole("button")[0]);
    },
  ],
  [
    "a toast",
    async ({ teamName }) => {
      fireEvent.click(await showToast(teamName));
    },
  ],
  [
    "a desktop system alert",
    ({ teamName }) => {
      const route = rowFromCloudFeedRow(endedRow(teamName)).payload;
      if (route === null) throw new Error("expected a routable payload");
      const envelope = buildNotificationActivationEnvelope({
        route,
        feed: { source: "cloud", id: ENTRY_ID },
        chimeEventType: "done",
        originHostId: null,
        sender: null,
      });
      act(() => {
        useNotificationEventsStore
          .getState()
          .recordClick(JSON.parse(JSON.stringify(envelope)));
      });
    },
  ],
  [
    "a phone alert",
    ({ configurationId }) => {
      act(() => {
        useNotificationEventsStore.getState().recordClick(
          activationPayloadFromPushData({
            entryId: ENTRY_ID,
            connectorsConfigurationId: configurationId,
            connectorService: "github",
          }),
        );
      });
    },
  ],
];

describe("the notice that a connector request ended", () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    resetNotificationFeedDisplayReceiptsForTests();
    __resetTabNavigationControllerForTesting();
    publishModalApi();
    standControllerOnAPage();
    useAuthStore
      .getState()
      .setSignedIn(
        { userId: "viewer-1", userName: "Viewer", email: "viewer@example.com" },
        { userId: "viewer-1", username: "Viewer" },
        [],
      );
    useCloudNotificationsStore.getState().reset();
    useSettingsEnvironmentPickStore
      .getState()
      .setPick({ kind: "team", environmentId: "env-other" });
    render(
      <QueryClientProvider client={new QueryClient()}>
        <NotificationFocusBridge />
        <ToastPress />
        <Toaster />
        <List />
      </QueryClientProvider>,
    );
  });

  afterEach(() => {
    toast.dismiss();
    cleanup();
    clearModalApi();
    useAuthStore.getState().setSignedOut();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it.each(CONFIGURATIONS)(
    "shows GitHub's mark and both lines for $place, in the list and as a toast",
    async ({ teamName, place }) => {
      act(() => publishCloudRows([endedRow(teamName)]));
      const row = listRow();
      expect(within(row).getByText(TITLE)).toBeDefined();
      expect(within(row).getByText(place)).toBeDefined();
      expect(markSources(row)).toContainEqual(expect.stringMatching(/github/i));

      const surface = await showToast(teamName);
      expect(surface.textContent).toContain(`${TITLE}${place}`);
      expect(markSources(surface)).toContainEqual(
        expect.stringMatching(/github/i),
      );
    },
  );

  describe.each(PRESSES)("pressed in %s", (_label, press) => {
    it.each(CONFIGURATIONS)(
      "opens Connectors in the configuration of $place",
      async (configuration) => {
        act(() => publishCloudRows([endedRow(configuration.teamName)]));

        await press(configuration);
        await act(() => vi.advanceTimersByTimeAsync(0));

        expect(useSettingsSectionStore.getState().section).toBe("mcp-servers");
        expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(
          configuration.pick,
        );
      },
    );
  });
});
