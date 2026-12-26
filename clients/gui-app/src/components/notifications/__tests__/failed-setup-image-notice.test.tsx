import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { useRef, type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { hostRpcRegistry, type HostRpcRegistry } from "@traycer/protocol/host";
import type { GetChatTitleResponse } from "@traycer/protocol/host/epic/cloud-chat";
import { NotificationFocusBridge } from "@/components/layout/bridges/notification-focus-bridge";
import { NotificationsPopover } from "@/components/notifications/notifications-popover";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import { CHAT_GONE_WAIT_MS } from "@/lib/notifications/is-chat-gone";
import { buildNotificationActivationEnvelope } from "@/lib/notifications/notification-activation-envelope";
import { __resetTabNavigationControllerForTesting } from "@/lib/tab-navigation";
import {
  clearModalApi,
  publishModalApi,
  standControllerOnAPage,
} from "@/lib/tab-navigation/__tests__/wide-app-window";
import {
  setupImageFailedFeedRow,
  setupImageFailedRow,
} from "@/lib/notifications/__tests__/setup-notification-rows";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useCloudNotificationsStore } from "@/stores/notifications/cloud-notifications-store";
import { useNotificationEventsStore } from "@/stores/notifications/notification-events-store";
import { useNotificationOpeningStore } from "@/stores/notifications/notification-opening-store";
import { useSandboxesPageStore } from "@/stores/sandboxes/sandboxes-page-store";
import { useSettingsSectionStore } from "@/stores/tabs/settings-section-store";
import { activationPayloadFromPushData } from "../../../../../mobile/src/push-registration";
import { commentEntry, publishCloudRows } from "./collaboration-feed-fixture";

interface Navigation {
  readonly replace: boolean;
  readonly params: { readonly epicId: string } | undefined;
  readonly search:
    | {
        readonly focusArtifactId: string | undefined;
        readonly focusTileInstanceId: string | undefined;
      }
    | undefined;
}

const seams = vi.hoisted(() => ({
  navigate: vi.fn<(options: Navigation) => void>(),
  binding: null as { readonly hostClient: unknown } | null,
}));

vi.mock("@tanstack/react-router", async (importActual) => ({
  ...(await importActual<typeof import("@tanstack/react-router")>()),
  useNavigate: () => seams.navigate,
}));
vi.mock("@/lib/host", async (importActual) => ({
  ...(await importActual<typeof import("@/lib/host")>()),
  useHostBinding: () => seams.binding,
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

const ORIGIN = {
  epicId: "epic-1",
  chatId: "chat-1",
  hostId: "host-B",
  surface: "chat",
} as const;
const NOTICE_ID = "cloud:setup-failed-1";
const FOUND: GetChatTitleResponse = { chat: { title: "Fix the build" } };
const GONE: GetChatTitleResponse = { chat: null };

const askTitle =
  vi.fn<() => GetChatTitleResponse | Promise<GetChatTitleResponse>>();
const onListClose = vi.fn();
let messenger: MockHostMessenger<HostRpcRegistry>;

function List(): ReactNode {
  const headingRef = useRef<HTMLHeadingElement>(null);
  const shellRef = useRef<HTMLDivElement>(null);
  return (
    <NotificationsPopover
      variant="center"
      onNavigate={onListClose}
      headingRef={headingRef}
      shellRef={shellRef}
      shellStyle={{}}
      onFilterMenuOpenChange={() => undefined}
    />
  );
}

function listRow(feedId: string): HTMLElement {
  const row = screen
    .getAllByTestId("notification-entry")
    .find((entry) => entry.dataset.notificationId === feedId);
  if (row === undefined) throw new Error(`expected a row for ${feedId}`);
  return row;
}

function pressInList(feedId: string): void {
  fireEvent.click(within(listRow(feedId)).getAllByRole("button")[0]);
}

/** A press on the desktop's own alert, whose payload crosses to the shell and back. */
function pressDesktopAlert(): void {
  const route = setupImageFailedRow(ORIGIN, null).payload;
  if (route === null) throw new Error("expected a routable payload");
  const envelope = buildNotificationActivationEnvelope({
    route,
    feed: { source: "cloud", id: "setup-failed-1" },
    chimeEventType: "failure",
    originHostId: null,
    sender: null,
  });
  act(() => {
    useNotificationEventsStore
      .getState()
      .recordClick(JSON.parse(JSON.stringify(envelope)));
  });
}

/** A tap on the phone's alert, from the data the alert service sent with it. */
function tapPhoneAlert(alert: {
  readonly epicId: string | null;
  readonly chatId: string | null;
  readonly setupOs: string;
}): void {
  act(() => {
    useNotificationEventsStore.getState().recordClick(
      activationPayloadFromPushData({
        entryId: "setup-failed-1",
        epicId: alert.epicId,
        chatId: alert.chatId,
        setupEnvironmentId: "env-1",
        setupOs: alert.setupOs,
      }),
    );
  });
}

/**
 * Where to press, and what a found chat opens as. A phone alert names no
 * computer, so its task opens and is asked to show the chat.
 */
const PRESSES = [
  ["the list", () => pressInList(NOTICE_ID), "chat-1 on host-B"],
  ["a desktop system alert", pressDesktopAlert, "chat-1 on host-B"],
  [
    "a phone alert",
    () => tapPhoneAlert({ ...ORIGIN, setupOs: "windows" }),
    "chat-1 in its task",
  ],
] as const;

async function elapse(ms: number): Promise<void> {
  await act(() => vi.advanceTimersByTimeAsync(ms));
}

/** Everything the presses so far opened, in order. */
function opened(): readonly string[] {
  const chats = Object.values(useEpicCanvasStore.getState().canvasByTabId)
    .flatMap((canvas) => Object.values(canvas?.tilesByInstanceId ?? {}))
    .flatMap((tile) =>
      tile?.type === "chat" ? [`${tile.id} on ${tile.hostId}`] : [],
    );
  const asked = seams.navigate.mock.calls.flatMap(([{ replace, search }]) =>
    !replace &&
    search?.focusArtifactId !== undefined &&
    search.focusTileInstanceId === undefined
      ? [`${search.focusArtifactId} in its task`]
      : [],
  );
  const setup = useSandboxesPageStore.getState().requestedConfiguration;
  return [
    ...chats,
    ...asked,
    ...(setup === null
      ? []
      : [`${useSettingsSectionStore.getState().section} settings`]),
  ];
}

/** The tasks navigated to, leaving out the replaces that tidy the address after. */
function tasksOpened(): readonly (string | undefined)[] {
  return seams.navigate.mock.calls
    .filter(([options]) => !options.replace)
    .map(([options]) => options.params?.epicId);
}

function titleRequests(): readonly unknown[] {
  return messenger.calls
    .filter((call) => call.method === "epic.getChatTitle")
    .map((call) => call.params);
}

describe("opening the notice of a setup image that did not build", () => {
  beforeEach(() => {
    vi.useFakeTimers();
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
    useEpicCanvasStore.setState({
      tabsById: {},
      openTabOrder: [],
      activeTabId: null,
      mostRecentTabIdByEpicId: {},
      canvasByTabId: {},
    });
    useSandboxesPageStore.setState({ requestedConfiguration: null });
    useNotificationOpeningStore.setState({ feedId: null });
    useCloudNotificationsStore.getState().reset();
    seams.navigate.mockReset();
    onListClose.mockReset();
    askTitle.mockReset();
    const queryClient = new QueryClient();
    let requestSeq = 0;
    messenger = new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => `notice-${++requestSeq}`,
      handlers: { "epic.getChatTitle": () => askTitle() },
    });
    const client = new HostClient<HostRpcRegistry>({
      registry: hostRpcRegistry,
      invalidator: createHostQueryInvalidator(queryClient),
      messenger,
      findHostById: () => mockLocalHostEntry,
    });
    client.setRequestContext(
      createRequestContextFixture({ origin: "renderer", bearerToken: "token" }),
    );
    seams.binding = { hostClient: client };
    const { hostId } = mockLocalHostEntry;
    mountTestSelectionAuthority({
      hosts: [{ hostId, kind: "local", teamOwned: false, route: "direct" }],
      localHostId: hostId,
      readyComputers: [hostId],
    });
    render(
      <QueryClientProvider client={queryClient}>
        <NotificationFocusBridge />
        <List />
      </QueryClientProvider>,
    );
    act(() =>
      publishCloudRows([
        setupImageFailedFeedRow(ORIGIN, null),
        commentEntry({
          id: "comment-1",
          updatedAt: 2,
          epicId: "epic-2",
          artifactId: "artifact-1",
          threadId: "thread-1",
        }),
      ]),
    );
  });

  afterEach(() => {
    cleanup();
    clearModalApi();
    useAuthStore.getState().setSignedOut();
    vi.useRealTimers();
  });

  describe.each(PRESSES)("from %s", (_label, press, chat) => {
    it("opens the chat when it is still there", async () => {
      askTitle.mockReturnValue(FOUND);
      press();
      await elapse(CHAT_GONE_WAIT_MS - 1);

      expect(titleRequests()).toEqual([{ taskId: "epic-1", chatId: "chat-1" }]);
      expect(opened()).toEqual([chat]);
    });

    it("opens the setup at that build when the chat is gone", async () => {
      askTitle.mockReturnValue(GONE);
      press();
      await elapse(CHAT_GONE_WAIT_MS - 1);

      expect(opened()).toEqual(["sandboxes settings"]);
      expect(useSandboxesPageStore.getState().requestedConfiguration).toEqual({
        kind: "setup",
        environmentId: "env-1",
        anchor: "sandbox-setup-build-windows",
      });
    });

    it("opens the chat once two seconds pass with no answer", async () => {
      askTitle.mockReturnValue(new Promise(() => undefined));
      press();
      await elapse(CHAT_GONE_WAIT_MS - 1);
      expect(opened()).toEqual([]);

      await elapse(1);
      expect(opened()).toEqual([chat]);
    });

    it("opens the chat at once on a computer that cannot say", async () => {
      askTitle.mockImplementation(() => {
        throw new HostRpcError({
          code: "E_HOST_UNSUPPORTED",
          message: "Unknown method",
          requestId: "notice",
          method: "epic.getChatTitle",
          fatalDetails: null,
        });
      });
      press();
      await elapse(CHAT_GONE_WAIT_MS - 1);

      expect(titleRequests()).toHaveLength(1);
      expect(opened()).toEqual([chat]);
    });
  });

  it("opens the setup at once from a phone alert that names no chat", () => {
    tapPhoneAlert({ epicId: null, chatId: null, setupOs: "windows" });

    expect(opened()).toEqual(["sandboxes settings"]);
    expect(titleRequests()).toEqual([]);
  });

  it("opens the chat at once from a phone alert naming a system it does not know", () => {
    tapPhoneAlert({ ...ORIGIN, setupOs: "plan9" });

    expect(opened()).toEqual(["chat-1 in its task"]);
    expect(titleRequests()).toEqual([]);
  });

  it("shows dots on the row and keeps the list open until the answer", async () => {
    const answer = Promise.withResolvers<GetChatTitleResponse>();
    askTitle.mockReturnValue(answer.promise);
    pressInList(NOTICE_ID);

    const waiting = within(listRow(NOTICE_ID));
    expect(waiting.getByTestId("notification-opening")).toBeDefined();
    expect(onListClose).not.toHaveBeenCalled();

    answer.resolve(GONE);
    await elapse(CHAT_GONE_WAIT_MS - 1);
    expect(waiting.queryByTestId("notification-opening")).toBeNull();
    expect(onListClose).toHaveBeenCalledTimes(1);
  });

  it("asks once and opens once when it is pressed again during the wait", async () => {
    const answer = Promise.withResolvers<GetChatTitleResponse>();
    askTitle.mockReturnValue(answer.promise);
    pressInList(NOTICE_ID);
    pressInList(NOTICE_ID);
    pressDesktopAlert();
    await elapse(1);
    answer.resolve(FOUND);
    await elapse(CHAT_GONE_WAIT_MS);

    expect(titleRequests()).toHaveLength(1);
    expect(tasksOpened()).toEqual(["epic-1"]);
  });

  it("opens another notice at once, in place of one still waiting", async () => {
    askTitle.mockReturnValue(new Promise(() => undefined));
    pressInList(NOTICE_ID);
    pressInList("cloud:comment-1");

    expect(tasksOpened()).toEqual(["epic-2"]);
    expect(onListClose).toHaveBeenCalledTimes(1);

    await elapse(CHAT_GONE_WAIT_MS);
    expect(titleRequests()).toHaveLength(1);
    expect(tasksOpened()).toEqual(["epic-2"]);
  });

  it("opens nothing for an account that signed in during the wait", async () => {
    const answer = Promise.withResolvers<GetChatTitleResponse>();
    askTitle.mockReturnValue(answer.promise);
    pressInList(NOTICE_ID);
    act(() =>
      useAuthStore
        .getState()
        .setSignedIn(
          { userId: "viewer-2", userName: "Other", email: "o@example.com" },
          { userId: "viewer-2", username: "Other" },
          [],
        ),
    );
    answer.resolve(GONE);
    await elapse(CHAT_GONE_WAIT_MS);

    expect(seams.navigate).not.toHaveBeenCalled();
    expect(opened()).toEqual([]);
  });
});
