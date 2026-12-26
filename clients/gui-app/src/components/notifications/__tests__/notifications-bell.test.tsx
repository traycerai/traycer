import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AUTHENTICATED_USER_FIXTURE_ID } from "@traycer-clients/shared/test-fixtures/authenticated-user";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import type { HostNotificationEntry } from "@traycer/protocol/host/notifications/contracts";
import { NotificationsBell } from "@/components/notifications/notifications-bell";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  dispatchAction,
  type KeybindingRouter,
} from "@/lib/keybindings/dispatch";
import { isMac } from "@/lib/keybindings/platform";
import { Analytics, AnalyticsEvent } from "@/lib/analytics";
import { StreamRuntimeContext } from "@/lib/host/stream-runtime-context";
import { NotificationFeedModeContext } from "@/lib/notifications/notification-feed-mode-context";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { useAuthStore } from "@/stores/auth/auth-store";
import { __resetAppLocalNotificationsStoreForTests } from "@/stores/notifications/app-local-notifications-store";
import {
  __resetHostNotificationsStoreForTests,
  useHostNotificationsStore,
} from "@/stores/notifications/host-notifications-store";
import { holdWaitingPrompts } from "@/stores/notifications/__tests__/waiting-prompts-fixture";
import { DEFAULT_NOTIFICATION_NOTIFY } from "@/lib/notifications/notification-notify";
import { useSettingsStore } from "@/stores/settings/settings-store";
import { useNotificationsPopoverStore } from "@/stores/notifications/notifications-popover-store";
import { useTitleBarDragStore } from "@/stores/layout/title-bar-drag-store";
import type { IStreamSession } from "@traycer-clients/shared/host-transport/i-stream-session";
import {
  type ParamsOf,
  type StreamMethodSupport,
  WsStreamClient,
} from "@traycer-clients/shared/host-transport/ws-stream-client";
import {
  hostStreamRpcRegistry,
  type HostStreamRpcRegistry,
} from "@traycer/protocol/host/registry";
import { NO_TRANSPORT_EVIDENCE } from "@traycer-clients/shared/host-selection/transport-evidence";
import { TEST_CLIENT_IDENTITY } from "@traycer-clients/shared/test-fixtures/client-identity";
import {
  resetSkillBell,
  seedSkillBell,
  signInAsSkillBellUser,
  SKILL_BELL_USER_ID,
} from "./skill-bell-fixtures";
import { disposeAllChatSessions } from "@/lib/registries/chat-session-registry";
import { permissionRequest } from "@/stores/chats/__tests__/request-test-support";
import {
  EPIC,
  holdSession,
  requestRow,
  seedRows,
} from "@/components/chat/__tests__/child-request-support";

const activeHostIdRef = vi.hoisted(() => ({
  value: null as string | null,
}));

const directoryRef = vi.hoisted(() => ({
  value: null as {
    findById: (hostId: string) => typeof mockLocalHostEntry | null;
  } | null,
}));

vi.mock("@/hooks/host/use-addressable-host-id", () => ({
  useAddressableHostId: () => activeHostIdRef.value,
}));

// The notification streams belong to the local computer. Drive their owner
// through the same fixture as the notification resolver.
vi.mock("@/hooks/notifications/use-notification-host", () => ({
  useNotificationResolveHostId: () => activeHostIdRef.value,
  useNotificationResolveHost: () => ({
    hostId: activeHostIdRef.value,
    client: null,
  }),
}));

vi.mock("@/hooks/host/use-host-directory-entry", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/hooks/host/use-host-directory-entry")
    >();
  return {
    ...actual,
    useHostDirectoryEntry: (hostId: string) => {
      if (hostId.length === 0 || directoryRef.value === null) return null;
      return directoryRef.value.findById(hostId);
    },
  };
});

function createTestQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });
}

/** Minimal stream client whose method-support map is fully test-controlled. */
class MockWsStreamClient extends WsStreamClient<HostStreamRpcRegistry> {
  methodSupportByName = new Map<string, StreamMethodSupport>();

  constructor() {
    super({
      clientIdentity: TEST_CLIENT_IDENTITY,
      registry: hostStreamRpcRegistry,
      // This endpoint resolves no host, so there is none to name.
      hostId: null,
      endpoint: () => null,
      bearer: () => null,
      userId: AUTHENTICATED_USER_FIXTURE_ID,
      auth: null,
      clock: null,
      hostCredentialMint: null,
      onHostCredentialState: null,
      evidence: NO_TRANSPORT_EVIDENCE,
      webSocketFactory: {
        create: () => {
          throw new Error("MockWsStreamClient should not open a websocket");
        },
      },
      dialTimeoutMs: 1_000,
      openAckTimeoutMs: 1_000,
      pingIntervalMs: 25_000,
      pongTimeoutMs: 50_000,
      initialBackoffMs: 10,
      maxBackoffMs: 1_000,
    });
  }

  override subscribe<Method extends keyof HostStreamRpcRegistry & string>(
    _method: Method,
    _params: ParamsOf<HostStreamRpcRegistry, Method>,
  ): IStreamSession {
    throw new Error("MockWsStreamClient.subscribe is not used in these tests");
  }

  override getMethodSupport<
    Method extends keyof HostStreamRpcRegistry & string,
  >(method: Method): StreamMethodSupport {
    return this.methodSupportByName.get(method) ?? "unknown";
  }
}

function mountBell(
  runnerHost: MockRunnerHost,
  options:
    | {
        readonly wsStreamClient: WsStreamClient<HostStreamRpcRegistry>;
        readonly feedMode: "local" | "cloud";
      }
    | undefined,
): void {
  const bell = (
    <QueryClientProvider client={createTestQueryClient()}>
      <RunnerHostProvider runnerHost={runnerHost}>
        <TooltipProvider>
          <NotificationsBell />
        </TooltipProvider>
      </RunnerHostProvider>
    </QueryClientProvider>
  );

  if (options === undefined) {
    render(bell);
    return;
  }

  // The feed mode is negotiated once by `NotificationsSessionProvider`, against
  // the client it opened the streams on, and published as context. These cases
  // are about what the BELL renders in cloud mode, not about the negotiation
  // (which `notification-feed-mode.test.tsx` owns), so the mode is supplied
  // directly alongside the stream runtime the rest of the tree still reads.
  render(
    <StreamRuntimeContext.Provider
      value={{
        wsStreamClient: options.wsStreamClient,
        hostId: null,
        retain: null,
      }}
    >
      <NotificationFeedModeContext.Provider value={options.feedMode}>
        {bell}
      </NotificationFeedModeContext.Provider>
    </StreamRuntimeContext.Provider>,
  );
}

function createRunnerHost(): MockRunnerHost {
  return new MockRunnerHost({
    signInUrl: "https://example.com",
    authnBaseUrl: "https://auth.example.com",
    localHost: null,
    hosts: [],
    workspaceFolderPickerPaths: undefined,
    hasLocalHost: undefined,
    traycerCli: undefined,
  });
}

const DYNAMIC_ACTION_ROUTER: KeybindingRouter = {
  getPathname: () => "/",
  navigateHome: () => undefined,
  navigateSettings: () => undefined,
  navigateToEpic: () => undefined,
  navigateToEpicTab: () => undefined,
  navigateToEpicList: () => undefined,
  navigateSettingsSection: () => undefined,
  navigateToTabIntent: () => undefined,
  goBack: () => undefined,
  goForward: () => undefined,
  isHistoryNavAvailable: () => false,
  canGoBack: () => false,
  canGoForward: () => false,
};

/** The default `app.notifications.open` chord as a keyboard event, pressed the
 * way a user on THIS platform presses it. `hasPlatformModKey` accepts
 * `metaKey || ctrlKey` off macOS, so a Command press would match there too -
 * and would leave the Ctrl half, the one every Windows/Linux user actually
 * hits, untested. */
function pressNotificationsChord(): void {
  fireEvent.keyDown(window, {
    key: "B",
    code: "KeyB",
    ...(isMac() ? { metaKey: true } : { ctrlKey: true }),
    shiftKey: true,
  });
}

function expectNoBellIndicators(): void {
  expect(screen.queryByTestId("notifications-needs-you-badge")).toBeNull();
  expect(screen.queryByTestId("notifications-attention-badge")).toBeNull();
  expect(screen.queryByTestId("notifications-quiet-dot")).toBeNull();
  expect(screen.queryByTestId("notifications-unknown-indicator")).toBeNull();
}

describe("NotificationsBell", () => {
  beforeEach(() => {
    __resetHostNotificationsStoreForTests();
    __resetAppLocalNotificationsStoreForTests();
    window.localStorage.clear();
    useNotificationsPopoverStore.getState().setOpen(false);
    useTitleBarDragStore.setState({ suppressors: new Set() });
    useSettingsStore.setState({
      notificationNotify: DEFAULT_NOTIFICATION_NOTIFY,
    });
    activeHostIdRef.value = mockLocalHostEntry.hostId;
    directoryRef.value = {
      findById: (hostId) =>
        hostId === mockLocalHostEntry.hostId ? mockLocalHostEntry : null,
    };
  });

  afterEach(() => {
    cleanup();
    disposeAllChatSessions();
    useNotificationsPopoverStore.getState().setOpen(false);
    useTitleBarDragStore.setState({ suppressors: new Set() });
    useSettingsStore.setState({
      notificationNotify: DEFAULT_NOTIFICATION_NOTIFY,
    });
  });

  it("keeps bell click open and close behavior unchanged", async () => {
    const runnerHost = createRunnerHost();
    mountBell(runnerHost, undefined);

    expect(screen.queryByTestId("notifications-popover")).toBeNull();
    expect(useNotificationsPopoverStore.getState().open).toBe(false);

    fireEvent.click(screen.getByTestId("notifications-bell"));

    expect(await screen.findByTestId("notifications-popover")).not.toBeNull();
    expect(useNotificationsPopoverStore.getState().open).toBe(true);

    fireEvent.click(screen.getByTestId("notifications-bell"));

    await act(async () => {
      await Promise.resolve();
    });

    expect(screen.queryByTestId("notifications-popover")).toBeNull();
    expect(useNotificationsPopoverStore.getState().open).toBe(false);
  });

  it("opens through the notifications keybinding action and focuses the heading", async () => {
    const runnerHost = createRunnerHost();
    mountBell(runnerHost, undefined);

    expect(screen.queryByTestId("notifications-popover")).toBeNull();
    act(() => {
      expect(
        dispatchAction("app.notifications.open", DYNAMIC_ACTION_ROUTER),
      ).toBe(true);
    });

    expect(await screen.findByTestId("notifications-popover")).not.toBeNull();
    expect(useNotificationsPopoverStore.getState().open).toBe(true);
    expect(document.activeElement).toBe(
      screen.getByRole("heading", { name: "Notifications" }),
    );
  });

  it("toggles the open center closed on a second chord press and returns focus to the bell", async () => {
    const runnerHost = createRunnerHost();
    mountBell(runnerHost, undefined);

    act(() => {
      dispatchAction("app.notifications.open", DYNAMIC_ACTION_ROUTER);
    });
    expect(await screen.findByTestId("notifications-popover")).not.toBeNull();
    expect(document.activeElement).toBe(
      screen.getByRole("heading", { name: "Notifications" }),
    );

    // Dispatch can't deliver the second press: an open Radix popover is a
    // `role="dialog"`, which the keybinding provider treats as a chord
    // barrier. The bell's own window listener is what closes it.
    act(() => {
      pressNotificationsChord();
    });

    await waitFor(() => {
      expect(screen.queryByTestId("notifications-popover")).toBeNull();
    });
    expect(useNotificationsPopoverStore.getState().open).toBe(false);
    // Identity by testid, not ref: the tooltip may remount the trigger node.
    await waitFor(() => {
      expect(document.activeElement?.getAttribute("data-testid")).toBe(
        "notifications-bell",
      );
    });
  });

  it("does not steal focus when the chord closes a center the pointer opened", async () => {
    const runnerHost = createRunnerHost();
    mountBell(runnerHost, undefined);

    const bell = screen.getByTestId("notifications-bell");
    fireEvent.pointerDown(bell);
    fireEvent.click(bell);
    expect(await screen.findByTestId("notifications-popover")).not.toBeNull();

    const outside = document.createElement("input");
    document.body.appendChild(outside);
    outside.focus();

    act(() => {
      pressNotificationsChord();
    });

    await waitFor(() => {
      expect(screen.queryByTestId("notifications-popover")).toBeNull();
    });
    expect(document.activeElement).toBe(outside);
    outside.remove();
  });

  it("does not focus the first header action on pointer open", async () => {
    const runnerHost = createRunnerHost();
    mountBell(runnerHost, undefined);

    act(() => {
      useHostNotificationsStore.getState().applySnapshot({
        attention: { entries: [], nextCursor: null },
        recent: { entries: [], nextCursor: null },
        summary: { unreadCount: 1, attentionCount: 0 },
      });
    });

    const bell = screen.getByTestId("notifications-bell");
    bell.focus();
    fireEvent.pointerDown(bell);
    fireEvent.click(bell);

    expect(await screen.findByTestId("notifications-popover")).not.toBeNull();
    const markAll = screen.getByTestId("notifications-mark-all-read");
    expect(document.activeElement).not.toBe(markAll);
    const heading = screen.getByRole("heading", { name: "Notifications" });
    expect(document.activeElement).not.toBe(heading);
  });

  it("draws the Needs you count in amber, and with nothing waiting the failures' red count", () => {
    const runnerHost = createRunnerHost();
    mountBell(runnerHost, undefined);

    act(() => {
      useHostNotificationsStore.getState().applySnapshot({
        attention: { entries: [], nextCursor: null },
        recent: { entries: [], nextCursor: null },
        summary: { unreadCount: 0, attentionCount: 150 },
      });
    });

    // 150 to attend to and nobody waiting on the person: the failures keep
    // their red count, capped at 99+ like every badge; amber would claim
    // someone is waiting.
    const failures = screen.getByTestId("notifications-attention-badge");
    expect(failures.textContent).toBe("99+");
    expect(failures.classList.contains("bg-destructive")).toBe(true);
    expect(screen.queryByTestId("notifications-needs-you-badge")).toBeNull();
    expect(screen.queryByTestId("notifications-quiet-dot")).toBeNull();
    expect(
      screen.getByRole("button", {
        name: "Notifications, 150 notifications need attention",
      }),
    ).toBeTruthy();

    act(() => {
      holdWaitingPrompts(2, { unreadCount: 0, attentionCount: 150 });
    });

    const badge = screen.getByTestId("notifications-needs-you-badge");
    expect(badge.textContent).toBe("2");
    expect(badge.classList.contains("bg-warning")).toBe(true);
    expect(screen.queryByTestId("notifications-attention-badge")).toBeNull();
    expect(screen.queryByTestId("notifications-quiet-dot")).toBeNull();
    expect(screen.queryByTestId("notifications-unknown-indicator")).toBeNull();
    // The 150 failures stay out, as they do from the amber mark.
    expect(
      screen.getByRole("button", { name: "Notifications, 2 need you" }),
    ).toBeTruthy();
  });

  it("says how many need you in the tooltip while the mark is amber, else Notifications", async () => {
    mountBell(createRunnerHost(), undefined);
    act(() => {
      holdWaitingPrompts(2, { unreadCount: 0, attentionCount: 0 });
    });

    fireEvent.focus(screen.getByTestId("notifications-bell"));
    expect((await screen.findByRole("tooltip")).textContent).toBe("2 need you");

    act(() => {
      holdWaitingPrompts(0, { unreadCount: 0, attentionCount: 0 });
    });

    // The chord follows the name, spelled for the platform.
    expect(screen.getByRole("tooltip").textContent).toMatch(
      /^Notifications( \(.+\))?$/,
    );
  });

  it("counts in amber the rows of the center's Needs you group, one per waiting chat", async () => {
    const prompt = (
      id: string,
      chatId: string,
      updatedAt: number,
    ): HostNotificationEntry => ({
      id,
      updatedAt,
      readAt: null,
      kind: "approval.requested",
      sourceRef: id,
      severity: "needs_action",
      outcome: null,
      resolvedAt: null,
      epicId: "epic-1",
      chatId,
      payload: {
        kind: "approval",
        epicId: "epic-1",
        chatId,
        chatTitle: "Deploy checkout fix",
        taskTitle: "Checkout notifications",
        approvalId: id,
      },
    });
    const entries = [
      prompt("first-chat-newer", "chat-1", 300),
      prompt("first-chat-older", "chat-1", 200),
      prompt("second-chat", "chat-2", 100),
    ];
    useHostNotificationsStore.getState().applySnapshot({
      attention: { entries, nextCursor: null },
      recent: { entries, nextCursor: null },
      summary: { unreadCount: 3, attentionCount: 3 },
    });
    mountBell(createRunnerHost(), undefined);

    fireEvent.click(screen.getByTestId("notifications-bell"));

    const rows = await screen.findAllByTestId("needs-you-item");
    expect(rows.map((row) => row.dataset.notificationId)).toEqual([
      "host:first-chat-newer",
      "host:second-chat",
    ]);
    expect(
      screen.getByTestId("notifications-needs-you-count").textContent,
    ).toBe(String(rows.length));
  });

  it("counts two workers of one bot in an unopened task once, in one row named for the bot", async () => {
    const workerAsk = (
      id: string,
      chatId: string,
      updatedAt: number,
    ): HostNotificationEntry => ({
      id,
      updatedAt,
      readAt: null,
      kind: "approval.requested",
      sourceRef: id,
      severity: "needs_action",
      outcome: null,
      resolvedAt: null,
      epicId: "epic-1",
      chatId,
      payload: {
        kind: "approval",
        epicId: "epic-1",
        chatId,
        chatTitle: "Link checker",
        taskTitle: "Checkout notifications",
        approvalId: id,
        sender: {
          chatKind: "agent",
          bot: { chatId: "docs-bot", title: "Docs bot", appearance: null },
        },
      },
    });
    const entries = [
      workerAsk("first-worker", "worker-1", 200),
      workerAsk("second-worker", "worker-2", 100),
    ];
    useHostNotificationsStore.getState().applySnapshot({
      attention: { entries, nextCursor: null },
      recent: { entries, nextCursor: null },
      summary: { unreadCount: 2, attentionCount: 2 },
    });
    mountBell(createRunnerHost(), undefined);

    fireEvent.click(screen.getByTestId("notifications-bell"));

    const rows = await screen.findAllByTestId("needs-you-item");
    expect(rows).toHaveLength(1);
    expect(rows[0].textContent).toContain("2 requests waiting");
    expect(rows[0].textContent).toContain("Docs bot");
    expect(
      screen.getByTestId("notifications-needs-you-count").textContent,
    ).toBe("1");
  });

  it.each([
    {
      session: "still holds a prompt",
      requests: [permissionRequest("req-1", {})],
      shown: ["host:row-chat-1-permission-epic-kids", "host:other"],
    },
    {
      session: "says nothing waits",
      requests: [],
      shown: ["host:other"],
    },
  ])(
    "counts and draws a filed request by what its chat's live session says: $session",
    async ({ requests, shown }) => {
      holdSession("chat-1", "host-a", requests);
      // `other` has no session here: it waits whatever `chat-1`'s says.
      seedRows([
        {
          ...requestRow({
            chatId: "chat-1",
            requestKind: "permission",
            epicId: EPIC,
            resolvedAt: null,
          }),
          updatedAt: 20,
        },
        {
          ...requestRow({
            chatId: "chat-2",
            requestKind: "permission",
            epicId: EPIC,
            resolvedAt: null,
          }),
          id: "other",
        },
      ]);
      mountBell(createRunnerHost(), undefined);

      fireEvent.click(screen.getByTestId("notifications-bell"));

      const rows = await screen.findAllByTestId("needs-you-item");
      expect(rows.map((row) => row.dataset.notificationId)).toEqual(shown);
      expect(
        screen.getByTestId("notifications-needs-you-count").textContent,
      ).toBe(String(shown.length));
    },
  );

  it("hides the amber Needs you mark when Needs action is switched off", () => {
    useSettingsStore.setState({
      notificationNotify: {
        ...DEFAULT_NOTIFICATION_NOTIFY,
        needs_action: false,
      },
    });
    holdWaitingPrompts(4, { unreadCount: 0, attentionCount: 0 });
    mountBell(createRunnerHost(), undefined);
    expect(screen.queryByTestId("notifications-needs-you-badge")).toBeNull();
    expect(screen.queryByTestId("notifications-attention-badge")).toBeNull();
  });

  it("prints the number up to 99 and 99+ above it, on the Needs you badge", () => {
    mountBell(createRunnerHost(), undefined);
    expect(screen.queryByTestId("notifications-needs-you-badge")).toBeNull();

    for (const [count, text] of [
      [99, "99"],
      [100, "99+"],
      [1000, "99+"],
    ] as const) {
      act(() => {
        holdWaitingPrompts(count, { unreadCount: 0, attentionCount: 0 });
      });
      const badge = screen.getByTestId("notifications-needs-you-badge");
      expect({
        count,
        count_text: screen.getByTestId("notifications-needs-you-count")
          .textContent,
        badge: badge.textContent,
      }).toEqual({ count, count_text: text, badge: text });
      // The count sits inside an already-hidden badge; the button's own
      // sentence is the whole accessible story, and a second one would
      // double it.
      expect(badge.getAttribute("aria-hidden")).toBe("true");
    }
    expect(
      screen.getByTestId("notifications-bell").getAttribute("aria-label"),
    ).toMatch(/^Notifications, 1000 need you/);

    act(() => {
      holdWaitingPrompts(0, { unreadCount: 0, attentionCount: 0 });
    });

    // `AnimatePresence` holds an exiting child until its exit resolves. This
    // asserts the hold always ends, so a state change can never strand a
    // stale count on the bell.
    expect(screen.queryByTestId("notifications-needs-you-badge")).toBeNull();
  });

  describe("over waiting skill rows and changed-without-approval lines", () => {
    beforeEach(() => {
      useSettingsStore.setState({
        notificationNotify: { ...DEFAULT_NOTIFICATION_NOTIFY, info: true },
      });
      signInAsSkillBellUser();
    });

    afterEach(() => {
      resetSkillBell();
      useAuthStore.getState().setSignedOut();
    });

    it.each([
      {
        mix: "waiting rows only",
        decisions: 1,
        notices: 0,
        failures: 0,
        label: "Notifications, unread activity",
        red: null,
        quietDot: true,
      },
      {
        mix: "waiting rows and failures",
        decisions: 1,
        notices: 0,
        failures: 2,
        label: "Notifications, 2 notifications need attention",
        red: "2",
        quietDot: false,
      },
      {
        mix: "lines only",
        decisions: 0,
        notices: 2,
        failures: 0,
        label: "Notifications, unread activity",
        red: null,
        quietDot: true,
      },
      {
        mix: "waiting rows, lines and a failure",
        decisions: 1,
        notices: 2,
        failures: 1,
        label: "Notifications, 1 notification needs attention",
        red: "1",
        quietDot: false,
      },
      {
        mix: "none",
        decisions: 0,
        notices: 0,
        failures: 0,
        label: "Notifications",
        red: null,
        quietDot: false,
      },
    ])(
      "$mix: says $label, no amber, red $red and a quiet dot $quietDot",
      ({ decisions, notices, failures, label, red, quietDot }) => {
        seedSkillBell(SKILL_BELL_USER_ID, { decisions, notices });
        // A known summary: an unknown one adds "status unavailable" to the label.
        useHostNotificationsStore.getState().applySnapshot({
          attention: { entries: [], nextCursor: null },
          recent: { entries: [], nextCursor: null },
          summary: { unreadCount: 0, attentionCount: failures },
        });
        mountBell(createRunnerHost(), undefined);

        const bell = screen.getByRole("button", { name: label });
        // Nothing waits on the person, so no line makes an amber number.
        expect(
          within(bell).queryByTestId("notifications-needs-you-badge"),
        ).toBeNull();
        const redBadge = within(bell).queryByTestId(
          "notifications-attention-badge",
        );
        expect(redBadge?.textContent ?? null).toBe(red);
        expect(
          within(bell).queryByTestId("notifications-quiet-dot") !== null,
        ).toBe(quietDot);
      },
    );

    it("gives waiting rows no quiet dot while Needs action is switched off, and lines still give it while Info is on", () => {
      useSettingsStore.setState({
        notificationNotify: {
          ...DEFAULT_NOTIFICATION_NOTIFY,
          needs_action: false,
          info: true,
        },
      });
      useHostNotificationsStore.getState().applySnapshot({
        attention: { entries: [], nextCursor: null },
        recent: { entries: [], nextCursor: null },
        summary: { unreadCount: 0, attentionCount: 0 },
      });
      seedSkillBell(SKILL_BELL_USER_ID, { decisions: 1, notices: 0 });
      mountBell(createRunnerHost(), undefined);

      expect(
        screen.getByRole("button", { name: "Notifications" }),
      ).toBeTruthy();
      expect(screen.queryByTestId("notifications-quiet-dot")).toBeNull();

      act(() => {
        seedSkillBell(SKILL_BELL_USER_ID, { decisions: 1, notices: 1 });
      });

      expect(
        screen.getByRole("button", { name: "Notifications, unread activity" }),
      ).toBeTruthy();
      expect(screen.getByTestId("notifications-quiet-dot")).toBeTruthy();
    });

    it("counts only the waiting prompts in amber when lines wait beside them", () => {
      seedSkillBell(SKILL_BELL_USER_ID, { decisions: 0, notices: 2 });
      holdWaitingPrompts(3, { unreadCount: 0, attentionCount: 0 });
      mountBell(createRunnerHost(), undefined);

      const bell = screen.getByRole("button", {
        name: "Notifications, 3 need you",
      });
      expect(
        within(bell).getByTestId("notifications-needs-you-badge").textContent,
      ).toBe("3");
    });
  });

  it("prints the number up to 99 and 99+ above it, on the failures' badge", () => {
    mountBell(createRunnerHost(), undefined);
    for (const [attentionCount, text] of [
      [99, "99"],
      [100, "99+"],
    ] as const) {
      act(() => {
        useHostNotificationsStore.getState().applySnapshot({
          attention: { entries: [], nextCursor: null },
          recent: { entries: [], nextCursor: null },
          summary: { unreadCount: 0, attentionCount },
        });
      });
      expect(
        screen.getByTestId("notifications-attention-count").textContent,
      ).toBe(text);
    }
  });

  it("renders unknown DISTINGUISHABLY from clear, and the quiet-dot for quietDot", () => {
    const runnerHost = createRunnerHost();
    mountBell(runnerHost, undefined);

    // `s5-parity-gaps` gap 3. This block used to assert the OPPOSITE - the
    // comment read "unknown kind, but renders like clear (no dot)" and the
    // assertion was `expectNoBellIndicators()`. That encoded a false "nothing
    // waiting" as the expected behaviour, so the suite being green was not
    // evidence about this surface at all. Flipping it is part of the fix.

    expect(
      screen.getByTestId("notifications-unknown-indicator"),
    ).not.toBeNull();
    // And it is not wearing either of the two states that DO make a claim.
    expect(screen.queryByTestId("notifications-needs-you-badge")).toBeNull();
    expect(screen.queryByTestId("notifications-quiet-dot")).toBeNull();
    expect(
      screen.getByRole("button", { name: "Notifications, status unavailable" }),
    ).not.toBeNull();

    act(() => {
      useHostNotificationsStore.getState().applySnapshot({
        attention: { entries: [], nextCursor: null },
        recent: { entries: [], nextCursor: null },
        summary: { unreadCount: 1, attentionCount: 0 },
      });
    });

    expect(screen.getByTestId("notifications-quiet-dot")).not.toBeNull();
    expect(screen.queryByTestId("notifications-needs-you-badge")).toBeNull();
    expect(screen.queryByTestId("notifications-unknown-indicator")).toBeNull();
    expect(
      screen.getByTestId("notifications-bell").getAttribute("aria-label"),
    ).toBe("Notifications, unread activity");

    act(() => {
      useHostNotificationsStore.getState().applySnapshot({
        attention: { entries: [], nextCursor: null },
        recent: { entries: [], nextCursor: null },
        summary: { unreadCount: 0, attentionCount: 0 },
      });
    });

    expectNoBellIndicators();
    expect(
      screen.getByRole("button", { name: "Notifications" }),
    ).not.toBeNull();
  });

  it("shows the partial host subtitle when the host summary has not landed", async () => {
    // No StreamRuntimeContext → useStreamMethodSupport is null (still connecting).
    activeHostIdRef.value = null;
    directoryRef.value = { findById: () => null };
    const runnerHost = createRunnerHost();
    mountBell(runnerHost, undefined);

    fireEvent.click(screen.getByTestId("notifications-bell"));
    expect(
      (await screen.findByTestId("notifications-subtitle")).textContent,
    ).toBe("Task activity is unavailable right now");
  });

  it("shows the old-host subtitle when notifications feed support is unsupported", async () => {
    // Partial host summary + confirmed mirror-compat failure for the feed RPC.
    activeHostIdRef.value = mockLocalHostEntry.hostId;
    const streamClient = new MockWsStreamClient();
    streamClient.methodSupportByName.set(
      "host.notifications.feed.subscribe",
      "unsupported",
    );
    const runnerHost = createRunnerHost();
    mountBell(runnerHost, { wsStreamClient: streamClient, feedMode: "local" });

    // By testid, not by accessible name: these three cases are about the
    // SUBTITLE, and their fixtures leave the host summary absent - which is
    // now an `unknown` bell whose label says so. Selecting on a label that
    // encodes bell state would couple them to a state they do not assert.
    fireEvent.click(screen.getByTestId("notifications-bell"));
    expect(
      (await screen.findByTestId("notifications-subtitle")).textContent,
    ).toBe("Task activity isn't available on this host version");
  });

  it("keeps the transient partial subtitle when stream support is still unknown", async () => {
    activeHostIdRef.value = mockLocalHostEntry.hostId;
    const streamClient = new MockWsStreamClient();
    streamClient.methodSupportByName.set(
      "host.notifications.feed.subscribe",
      "unknown",
    );
    const runnerHost = createRunnerHost();
    mountBell(runnerHost, { wsStreamClient: streamClient, feedMode: "local" });

    // By testid, not by accessible name: these three cases are about the
    // SUBTITLE, and their fixtures leave the host summary absent - which is
    // now an `unknown` bell whose label says so. Selecting on a label that
    // encodes bell state would couple them to a state they do not assert.
    fireEvent.click(screen.getByTestId("notifications-bell"));
    expect(
      (await screen.findByTestId("notifications-subtitle")).textContent,
    ).toBe("Task activity is unavailable right now");
  });

  it("shows the local computer's label when the notification summary is available", async () => {
    useHostNotificationsStore.getState().applySnapshot({
      attention: { entries: [], nextCursor: null },
      recent: { entries: [], nextCursor: null },
      summary: { unreadCount: 0, attentionCount: 0 },
    });
    const runnerHost = createRunnerHost();
    mountBell(runnerHost, undefined);

    fireEvent.click(screen.getByTestId("notifications-bell"));
    expect(
      (await screen.findByTestId("notifications-subtitle")).textContent,
    ).toBe(`Task activity from ${mockLocalHostEntry.label}`);
  });

  it("omits the subtitle row in cloud mode", async () => {
    const streamClient = new MockWsStreamClient();
    streamClient.methodSupportByName.set(
      "host.notifications.cloudFeed.subscribe",
      "supported",
    );
    const runnerHost = createRunnerHost();
    mountBell(runnerHost, { wsStreamClient: streamClient, feedMode: "cloud" });

    // By testid, not by accessible name: these three cases are about the
    // SUBTITLE, and their fixtures leave the host summary absent - which is
    // now an `unknown` bell whose label says so. Selecting on a label that
    // encodes bell state would couple them to a state they do not assert.
    fireEvent.click(screen.getByTestId("notifications-bell"));
    expect(await screen.findByTestId("notifications-popover")).not.toBeNull();
    expect(screen.queryByTestId("notifications-subtitle")).toBeNull();
  });

  describe("notification center opened analytics", () => {
    it("fires once per open cycle with direct_ui entry and exact host buckets", async () => {
      const trackSpy = vi.spyOn(Analytics.getInstance(), "track");
      useHostNotificationsStore.getState().applySnapshot({
        attention: { entries: [], nextCursor: null },
        recent: { entries: [], nextCursor: null },
        summary: { unreadCount: 7, attentionCount: 3 },
      });
      const runnerHost = createRunnerHost();
      const { rerender } = render(
        <QueryClientProvider client={createTestQueryClient()}>
          <RunnerHostProvider runnerHost={runnerHost}>
            <TooltipProvider>
              <NotificationsBell />
            </TooltipProvider>
          </RunnerHostProvider>
        </QueryClientProvider>,
      );

      const bell = screen.getByTestId("notifications-bell");
      fireEvent.pointerDown(bell);
      fireEvent.click(bell);
      expect(await screen.findByTestId("notifications-popover")).not.toBeNull();

      const openCalls = trackSpy.mock.calls.filter(
        (call) => call[0] === AnalyticsEvent.NotificationCenterOpened,
      );
      expect(openCalls).toHaveLength(1);
      expect(openCalls[0]?.[1]).toEqual({
        entry_point: "direct_ui",
        host_state: "exact",
        attention_bucket: "2-5",
        unread_bucket: "6-20",
      });

      // Rerender / unrelated store update while open must not re-fire.
      act(() => {
        useHostNotificationsStore.getState().applySnapshot({
          attention: { entries: [], nextCursor: null },
          recent: { entries: [], nextCursor: null },
          summary: { unreadCount: 8, attentionCount: 4 },
        });
      });
      rerender(
        <QueryClientProvider client={createTestQueryClient()}>
          <RunnerHostProvider runnerHost={runnerHost}>
            <TooltipProvider>
              <NotificationsBell />
            </TooltipProvider>
          </RunnerHostProvider>
        </QueryClientProvider>,
      );
      expect(
        trackSpy.mock.calls.filter(
          (call) => call[0] === AnalyticsEvent.NotificationCenterOpened,
        ),
      ).toHaveLength(1);

      fireEvent.click(screen.getByTestId("notifications-bell"));
      await act(async () => {
        await Promise.resolve();
      });
      expect(useNotificationsPopoverStore.getState().open).toBe(false);

      fireEvent.pointerDown(screen.getByTestId("notifications-bell"));
      fireEvent.click(screen.getByTestId("notifications-bell"));
      await screen.findByTestId("notifications-popover");
      expect(
        trackSpy.mock.calls.filter(
          (call) => call[0] === AnalyticsEvent.NotificationCenterOpened,
        ),
      ).toHaveLength(2);

      trackSpy.mockRestore();
    });

    it("uses notification entry_point for store-driven opens and unknown buckets when host summary is missing", async () => {
      const trackSpy = vi.spyOn(Analytics.getInstance(), "track");
      const runnerHost = createRunnerHost();
      // No host summary applied → isPartial / unknown bell state.
      // A SIBLING of the same shape as the flipped assertion above: it too
      // asserted that an unknown bell renders no indicator. The analytics
      // bucketing this test is actually about is unchanged.
      activeHostIdRef.value = mockLocalHostEntry.hostId;
      mountBell(runnerHost, undefined);

      expect(
        screen.getByTestId("notifications-unknown-indicator"),
      ).not.toBeNull();
      expect(
        screen.getByRole("button", {
          name: "Notifications, status unavailable",
        }),
      ).not.toBeNull();

      act(() => {
        useNotificationsPopoverStore.getState().setOpen(true);
      });
      expect(await screen.findByTestId("notifications-popover")).not.toBeNull();

      const openCalls = trackSpy.mock.calls.filter(
        (call) => call[0] === AnalyticsEvent.NotificationCenterOpened,
      );
      expect(openCalls).toHaveLength(1);
      expect(openCalls[0]?.[1]).toEqual({
        entry_point: "notification",
        host_state: "unknown",
        attention_bucket: "unknown",
        unread_bucket: "unknown",
      });

      trackSpy.mockRestore();
    });
  });
});
