import { useSettingsHostScopeStore } from "@/stores/settings/settings-host-scope-store";
import {
  navigationTarget,
  searchOnEmptyPage,
} from "@/lib/tab-navigation/__tests__/navigation-options";
import {
  clearModalApi,
  publishModalApi,
  standControllerOnAPage,
} from "@/lib/tab-navigation/__tests__/wide-app-window";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type Mock,
} from "vitest";
import { useSettingsSectionStore } from "@/stores/tabs/settings-section-store";
import {
  isNotificationPayloadRoutable,
  parseNotificationPayload,
  routeNotification,
  routeNotificationForHost,
} from "@/lib/notifications/payload";
import { __resetTabNavigationControllerForTesting } from "@/lib/tab-navigation";
import {
  __resetTabSyncCoordinatorForTesting,
  installTabSyncCoordinator,
} from "@/lib/tab-sync/tab-sync-coordinator";
import { useTabsStore } from "@/stores/tabs/store";
import {
  DEFAULT_WORKTREE_SORT_MODE,
  EMPTY_WORKTREE_TIER_FILTERS,
  useWorktreesSettingsViewStore,
} from "@/stores/settings/worktrees-settings-view-store";
import {
  chatTranscriptJumpKey,
  useChatTranscriptJumpStore,
} from "@/stores/chats/chat-transcript-jump-store";
import { useWorktreeCleanupViewStore } from "@/stores/settings/worktree-cleanup-view-store";
import {
  setSettingsHostSelection,
  settingsHostSelection,
} from "@/stores/settings/__tests__/settings-host-scope-test-support";
import {
  buildNotificationActivationEnvelope,
  parseNotificationActivationPayload,
} from "@/lib/notifications/notification-activation-envelope";
import {
  setupImageFailedRow,
  setupProposalSentRow,
} from "@/lib/notifications/__tests__/setup-notification-rows";
import { classifyNotificationLifecycle } from "@/lib/notifications/notification-lifecycle";
import { useConnectorsPageStore } from "@/stores/settings/connectors-page-store";
import { useSandboxesPageStore } from "@/stores/sandboxes/sandboxes-page-store";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";

/** A wide window opens the Settings modal on `section` over the current page. */
function expectSettingsModal(navigate: Mock, section: string): void {
  expect(navigate).toHaveBeenCalledTimes(1);
  const options: unknown = navigate.mock.calls[0]?.[0];
  expect(navigationTarget(options)).toBe(".");
  expect(searchOnEmptyPage(options)).toEqual({ settingsOverlay: true });
  expect(useSettingsSectionStore.getState().section).toBe(section);
}

/**
 * The `hostSurface` destination family: a notification about a host-managed
 * resource opens a host surface, not a document inside an epic.
 */
describe("host surface notification routing", () => {
  beforeEach(async () => {
    __resetTabNavigationControllerForTesting();
    __resetTabSyncCoordinatorForTesting();
    installTabSyncCoordinator({ readyPromise: Promise.resolve() });
    await Promise.resolve();
    await Promise.resolve();
    useTabsStore.getState().closeSystemTab("settings");
    useWorktreesSettingsViewStore.setState({
      searchText: "",
      sortMode: DEFAULT_WORKTREE_SORT_MODE,
      tierFilters: EMPTY_WORKTREE_TIER_FILTERS,
    });
    useChatTranscriptJumpStore.setState({ requestsByChatId: {} });
    useWorktreeCleanupViewStore.setState({
      view: "settings",
      focusedRunId: null,
    });
    useSettingsHostScopeStore.getState().reset();
    useSandboxesPageStore.setState({ requestedConfiguration: null });
    useConnectorsPageStore.setState({ requested: null });
    useSettingsEnvironmentPickStore.setState({ pick: null, acts: 0 });
    standControllerOnAPage();
    publishModalApi();
  });

  afterEach(() => {
    clearModalApi();
  });

  it("opens Settings → Sandboxes on the environment of a failed setup image with no chat", () => {
    const row = setupImageFailedRow(null, null);
    expect(row).toMatchObject({
      title: "Sandbox setup",
      body: "Setup v4 is saved, but its image did not build. Nothing has changed on any sandbox.",
    });
    if (row.payload === null) throw new Error("expected a routable payload");
    const navigate = vi.fn();

    const routed = routeNotificationForHost(navigate, row.payload, 1_000, {
      originHostId: row.originHostId,
      effectiveHostId: "host-this-window",
    });

    expect(routed).toBe(true);
    expectSettingsModal(navigate, "sandboxes");
    expect(useSandboxesPageStore.getState().requestedConfiguration).toEqual({
      kind: "setup",
      environmentId: "env-1",
      anchor: "sandbox-setup-build-windows",
    });
  });

  it("opens Settings → Sandboxes on the review of a setup sent to be saved", () => {
    const row = setupProposalSentRow(null);
    expect(row).toMatchObject({
      title: "Ada sent you a setup to save",
      body: "For web",
      category: "collaboration",
    });
    expect(classifyNotificationLifecycle(row)).toEqual({
      section: "attention",
      tier: "invitation",
    });
    expect(classifyNotificationLifecycle(setupProposalSentRow(2))).toEqual({
      section: "recent",
    });
    if (row.payload === null) throw new Error("expected a routable payload");
    const navigate = vi.fn();

    const routed = routeNotificationForHost(navigate, row.payload, 1_000, {
      originHostId: row.originHostId,
      effectiveHostId: "host-this-window",
    });

    expect(routed).toBe(true);
    expectSettingsModal(navigate, "sandboxes");
    expect(useSandboxesPageStore.getState().requestedConfiguration).toEqual({
      kind: "setup",
      environmentId: "env-1",
      anchor: "sandbox-setup-review-version-1",
    });
  });

  it.each([
    ["without a chat", null],
    [
      "with a chat",
      {
        epicId: "epic-1",
        chatId: "chat-1",
        hostId: "host-B",
        surface: "chat" as const,
      },
    ],
  ])(
    "keeps the route of a setup notice %s through a desktop notification click",
    (_label, origin) => {
      const route = setupImageFailedRow(origin, null).payload;
      if (route === null) throw new Error("expected a routable payload");
      const envelope = buildNotificationActivationEnvelope({
        route,
        feed: { source: "cloud", id: "setup-failed-1" },
        chimeEventType: "failure",
        originHostId: null,
        sender: null,
      });

      expect(
        parseNotificationActivationPayload(
          JSON.parse(JSON.stringify(envelope)),
        ),
      ).toMatchObject({ kind: "v1", envelope: { route } });
    },
  );

  it("opens Settings → Worktrees and remembers the section on the tab", () => {
    const navigate = vi.fn();
    routeNotification(
      navigate,
      { kind: "hostSurface", surface: "worktreeSettings", focus: undefined },
      1_000,
    );

    expectSettingsModal(navigate, "worktrees");
    expect(useTabsStore.getState().systemTabs.settings).toBeNull();
  });

  it("opens Settings → Alerts for a hooks-removed notice, and does not scope Settings to the computer it names", () => {
    // Notification hooks are gone from the app, so the host page that listed
    // them is too. The notice still names its computer on the wire, but Alerts
    // is not a host's page, so nothing is carried into the Settings scope.
    const navigate = vi.fn();
    routeNotificationForHost(
      navigate,
      {
        kind: "hostSurface",
        surface: "notificationSettings",
        hostId: "host-work-laptop",
        focus: undefined,
      },
      1_000,
      { originHostId: "host-work-laptop", effectiveHostId: "host-this-window" },
    );

    expectSettingsModal(navigate, "alerts");
    expect(useSettingsHostScopeStore.getState().pendingHostId).toBeNull();
    expect(useTabsStore.getState().systemTabs.settings).toBeNull();
  });

  it.each([
    ["no host", { kind: "hostSurface", surface: "notificationSettings" }],
    [
      "an empty host",
      { kind: "hostSurface", surface: "notificationSettings", hostId: "" },
    ],
    [
      "a non-string host",
      { kind: "hostSurface", surface: "notificationSettings", hostId: 7 },
    ],
  ])(
    "degrades a native hooks-removed envelope with %s instead of routing it",
    (_label, envelope) => {
      expect(parseNotificationPayload(envelope)).toBeNull();
    },
  );

  it("leaves the worktree cleanup view alone when it opens Alerts for a hooks-removed notice", () => {
    useWorktreeCleanupViewStore.setState({
      view: "cleanupHistory",
      focusedRunId: "run-1",
    });

    routeNotification(
      vi.fn(),
      {
        kind: "hostSurface",
        surface: "notificationSettings",
        hostId: "host-work-laptop",
        focus: undefined,
      },
      1_000,
    );

    expect(useWorktreeCleanupViewStore.getState()).toMatchObject({
      view: "cleanupHistory",
      focusedRunId: "run-1",
    });
  });

  it("round-trips the hooks-removed notice through a native activation envelope", () => {
    expect(
      parseNotificationPayload({
        kind: "hostSurface",
        surface: "notificationSettings",
        hostId: "host-work-laptop",
      }),
    ).toEqual({
      kind: "hostSurface",
      surface: "notificationSettings",
      view: undefined,
      hostId: "host-work-laptop",
      focus: undefined,
    });
  });

  it("leaves the panel's saved search, sort, and tier filters untouched", () => {
    const view = useWorktreesSettingsViewStore.getState();
    view.setSearchText("acme/api");
    view.toggleTierFilter("merged");
    const before = useWorktreesSettingsViewStore.getState();

    routeNotification(
      vi.fn(),
      { kind: "hostSurface", surface: "worktreeSettings", focus: undefined },
      1_000,
    );

    // Filters live in a panel-scoped store rather than the route, so
    // activation returns the user to the list they had set up - the row must
    // not smuggle a view reset in through navigation.
    const after = useWorktreesSettingsViewStore.getState();
    expect(after.searchText).toBe("acme/api");
    expect(after.sortMode).toBe(before.sortMode);
    expect([...after.tierFilters]).toEqual([...before.tierFilters]);
  });

  // Forward-compatibility placeholder, NOT coverage of focus-resolution
  // logic: `focus` is parsed and typed but no surface consumes it yet, and no
  // producer emits one. The router dispatches on `surface` alone, so a hint it
  // cannot use is structurally incapable of blocking navigation. This pins
  // that property so the first surface to actually READ a hint has to keep
  // the parent-surface fallback rather than inherit a dead-end activation.
  it("ignores a focus hint it cannot use and still opens the parent surface", () => {
    const navigate = vi.fn();
    routeNotification(
      navigate,
      {
        kind: "hostSurface",
        surface: "worktreeSettings",
        focus: { resourceId: "worktree-deleted-an-hour-ago" },
      },
      1_000,
    );

    expectSettingsModal(navigate, "worktrees");
  });

  it("is routable with or without a focus hint", () => {
    expect(
      isNotificationPayloadRoutable({
        kind: "hostSurface",
        surface: "worktreeSettings",
        focus: undefined,
      }),
    ).toBe(true);
    expect(
      isNotificationPayloadRoutable({
        kind: "hostSurface",
        surface: "worktreeSettings",
        focus: { resourceId: "gone" },
      }),
    ).toBe(true);
  });

  it("parses a native activation envelope's host-surface route, and degrades on an unknown surface", () => {
    expect(
      parseNotificationPayload({
        kind: "hostSurface",
        surface: "worktreeSettings",
      }),
    ).toEqual({
      kind: "hostSurface",
      surface: "worktreeSettings",
      focus: undefined,
    });
    // A surface only a NEWER build knows must open the notification centre
    // rather than resolve to a guessed route.
    expect(
      parseNotificationPayload({ kind: "hostSurface", surface: "testBoxes" }),
    ).toBeNull();
  });

  // `view` narrows a destination that already works without it, so both
  // directions of the version skew have to stay non-fatal: a newer producer's
  // view must survive the parse, and a view this build does not know must
  // degrade to the surface's default rather than reject the whole route.
  it("parses a known host-surface view and degrades on an unknown one", () => {
    expect(
      parseNotificationPayload({
        kind: "hostSurface",
        surface: "worktreeSettings",
        view: "cleanupHistory",
        focus: { resourceId: "run-42" },
      }),
    ).toEqual({
      kind: "hostSurface",
      surface: "worktreeSettings",
      view: "cleanupHistory",
      focus: { resourceId: "run-42" },
    });
    expect(
      parseNotificationPayload({
        kind: "hostSurface",
        surface: "worktreeSettings",
        view: "someFutureView",
      }),
    ).toEqual({
      kind: "hostSurface",
      surface: "worktreeSettings",
      view: undefined,
      focus: undefined,
    });
  });

  it("opens the cleanup-history sub-view focused on the run, on that run's host", () => {
    const navigate = vi.fn();
    routeNotification(
      navigate,
      {
        kind: "hostSurface",
        surface: "worktreeSettings",
        view: "cleanupHistory",
        hostId: "host-b",
        focus: { resourceId: "run-42" },
      },
      1_000,
    );

    expectSettingsModal(navigate, "worktrees");
    expect(useWorktreeCleanupViewStore.getState()).toMatchObject({
      view: "cleanupHistory",
      focusedRunId: "run-42",
    });
    // History is host-local, so the destination is only well defined once
    // Settings is administering the host the run happened on.
    expect(useSettingsHostScopeStore.getState().pendingHostId).toBe("host-b");
  });

  it("still opens history when the run id cannot be resolved", () => {
    routeNotification(
      vi.fn(),
      {
        kind: "hostSurface",
        surface: "worktreeSettings",
        view: "cleanupHistory",
        hostId: "host-b",
        focus: undefined,
      },
      1_000,
    );

    // A focus hint is allowed to miss; the view it names is not a dead end.
    expect(useWorktreeCleanupViewStore.getState()).toMatchObject({
      view: "cleanupHistory",
      focusedRunId: null,
    });
  });

  /**
   * The manual worktree-deletion row is UNCHANGED by the cleanup work: same
   * payload shape, same destination, no host retarget, and the inventory - not
   * the new sub-view - is what it lands on even when history is what the panel
   * happened to be showing.
   */
  it("leaves a manual worktree-deletion row's behavior exactly as it was", () => {
    useWorktreeCleanupViewStore.getState().openHistory("run-42");
    setSettingsHostSelection("host-a");
    const navigate = vi.fn();

    const payload = parseNotificationPayload({
      kind: "hostSurface",
      surface: "worktreeSettings",
    });
    expect(payload).toEqual({
      kind: "hostSurface",
      surface: "worktreeSettings",
      focus: undefined,
    });
    if (payload === null) throw new Error("expected a host-surface payload");
    routeNotification(navigate, payload, 1_000);

    expectSettingsModal(navigate, "worktrees");
    expect(useTabsStore.getState().systemTabs.settings).toBeNull();
    // No `hostId` on the row means no retarget: the user keeps administering
    // whichever host they were already on.
    expect(settingsHostSelection()?.hostId ?? null).toBe("host-a");
    expect(useWorktreeCleanupViewStore.getState()).toMatchObject({
      view: "settings",
      focusedRunId: null,
    });
  });

  it("does not park an unscoped transcript jump on the hostless fallback", () => {
    const navigate = vi.fn();

    routeNotification(
      navigate,
      {
        kind: "chat",
        epicId: "epic-1",
        chatId: "chat-1",
        messageId: "message-with-provider-error",
      },
      1_000,
    );

    expect(useChatTranscriptJumpStore.getState().requestsByChatId).toEqual({});
    expect(navigate).toHaveBeenCalled();
  });

  it("parses a chat failure's durable event anchor", () => {
    expect(
      parseNotificationPayload({
        kind: "chat",
        epicId: "epic-1",
        chatId: "chat-1",
        eventId: "queued-preparation-failure",
      }),
    ).toEqual({
      kind: "chat",
      epicId: "epic-1",
      chatId: "chat-1",
      messageId: undefined,
      eventId: "queued-preparation-failure",
    });
  });

  it("keeps the first unread reply block even after the turn has completed", () => {
    const payload = parseNotificationPayload({
      kind: "chat",
      epicId: "epic-1",
      chatId: "chat-1",
      hostId: "host-a",
      outcome: "completed",
      messageId: "turn",
      personReply: { blockId: "first" },
    });
    if (payload === null) throw new Error("missing chat route");
    routeNotification(vi.fn(), payload, 1000);
    expect(
      useChatTranscriptJumpStore.getState().requestsByChatId[
        chatTranscriptJumpKey("host-a", "chat-1")
      ],
    ).toMatchObject({
      target: { kind: "block", blockId: "first" },
    });
  });

  it("opens a reply without a transcript anchor at the end", () => {
    const payload = parseNotificationPayload({
      kind: "chat",
      epicId: "epic-1",
      chatId: "chat-1",
      hostId: "host-a",
      outcome: "completed",
      personReply: {},
    });
    if (payload === null) throw new Error("missing chat route");
    routeNotification(vi.fn(), payload, 1000);
    expect(
      useChatTranscriptJumpStore.getState().requestsByChatId[
        chatTranscriptJumpKey("host-a", "chat-1")
      ],
    ).toMatchObject({ target: { kind: "end" } });
  });

  it("turns only an unqualified completed chat payload into an end jump", () => {
    expect(
      parseNotificationPayload({
        kind: "chat",
        epicId: "epic-1",
        chatId: "chat-1",
        outcome: "completed",
        backgroundWorkRunning: false,
        messageId: "qualified-done-anchor",
      }),
    ).toEqual({
      kind: "chat",
      epicId: "epic-1",
      chatId: "chat-1",
      messageId: undefined,
      eventId: undefined,
      scrollToEnd: true,
    });
    expect(
      parseNotificationPayload({
        kind: "chat",
        epicId: "epic-1",
        chatId: "chat-1",
        outcome: "completed",
        backgroundWorkRunning: true,
        messageId: "qualified-done-anchor",
      }),
    ).toEqual({
      kind: "chat",
      epicId: "epic-1",
      chatId: "chat-1",
      messageId: "qualified-done-anchor",
      eventId: undefined,
    });
  });

  it("isolates same-id transcript jumps by origin host", () => {
    const store = useChatTranscriptJumpStore.getState();
    store.requestJump("host-a", "chat-1", {
      kind: "message",
      messageId: "message-a",
    });
    store.requestJump("host-b", "chat-1", {
      kind: "message",
      messageId: "message-b",
    });

    const state = useChatTranscriptJumpStore.getState();
    const hostAKey = chatTranscriptJumpKey("host-a", "chat-1");
    const hostBKey = chatTranscriptJumpKey("host-b", "chat-1");
    expect(state.requestsByChatId[hostAKey]?.target).toEqual({
      kind: "message",
      messageId: "message-a",
    });
    expect(state.requestsByChatId[hostBKey]?.target).toEqual({
      kind: "message",
      messageId: "message-b",
    });

    const hostARequestId = state.requestsByChatId[hostAKey]?.requestId;
    expect(hostARequestId).toBeDefined();
    if (hostARequestId === undefined) return;
    state.consumeJump("host-a", "chat-1", hostARequestId);
    expect(
      useChatTranscriptJumpStore.getState().requestsByChatId[hostBKey],
    ).toBeDefined();
  });

  it("opens Settings → Connectors and requests that service in its environment", () => {
    const route = {
      kind: "connectors" as const,
      environmentId: "env-1",
      catalogueId: "sentry",
    };
    expect(isNotificationPayloadRoutable(route)).toBe(true);
    const navigate = vi.fn();

    const routed = routeNotificationForHost(navigate, route, 1_000, {
      originHostId: null,
      effectiveHostId: "host-this-window",
    });

    expect(routed).toBe(true);
    expectSettingsModal(navigate, "mcp-servers");
    expect(useConnectorsPageStore.getState().requested).toEqual({
      environmentId: "env-1",
      catalogueId: "sentry",
      act: 1,
    });
  });

  it("hands a link's ask for a bot on to the Connectors page", () => {
    const navigate = vi.fn();

    routeNotificationForHost(
      navigate,
      {
        kind: "connectors",
        environmentId: "env-1",
        catalogueId: "sentry",
        addToBot: true,
      },
      1_000,
      { originHostId: null, effectiveHostId: "host-this-window" },
    );

    expect(useConnectorsPageStore.getState().requested).toMatchObject({
      catalogueId: "sentry",
      addToBot: true,
    });
  });

  it("leaves an ask for a bot out of a connectors notice", () => {
    expect(
      parseNotificationPayload({
        kind: "connectors",
        environmentId: "env-1",
        catalogueId: "sentry",
        addToBot: true,
      }),
    ).toStrictEqual({
      kind: "connectors",
      environmentId: "env-1",
      catalogueId: "sentry",
    });
  });

  it.each([
    ["missing", { kind: "connectors", environmentId: "env-1" }],
    ["empty", { kind: "connectors", environmentId: "env-1", catalogueId: "" }],
    [
      "non-string",
      { kind: "connectors", environmentId: "env-1", catalogueId: 9 },
    ],
  ])("rejects a connectors payload whose catalogueId is %s", (_label, raw) => {
    expect(parseNotificationPayload(raw)).toBeNull();
  });

  it.each([
    {
      label: "an approved connector",
      route: {
        kind: "connectors" as const,
        environmentId: "env-1",
        catalogueId: "sentry",
      },
    },
    {
      label: "a told answer with a block",
      route: {
        kind: "chat" as const,
        epicId: "epic-1",
        chatId: "bot-1",
        hostId: "host-a",
        messageId: "answer-1",
        told: { blockId: "block-7" },
      },
    },
    {
      label: "a told answer without a block",
      route: {
        kind: "chat" as const,
        epicId: "epic-1",
        chatId: "bot-1",
        hostId: "host-a",
        messageId: "answer-1",
        told: {},
      },
    },
  ])("round-trips $label through an activation envelope", ({ route }) => {
    const envelope = buildNotificationActivationEnvelope({
      route,
      feed: { source: "cloud", id: "notice-1" },
      chimeEventType: "done",
      originHostId: null,
      sender: null,
    });

    expect(
      parseNotificationActivationPayload(JSON.parse(JSON.stringify(envelope))),
    ).toEqual({ kind: "v1", envelope });
  });

  it.each([
    {
      label: "its block when it names one",
      told: { blockId: "block-7" },
      target: { kind: "block", blockId: "block-7" },
    },
    {
      label: "its message otherwise",
      told: {},
      target: { kind: "message", messageId: "answer-1" },
    },
  ])("routes a told answer to $label", ({ told, target }) => {
    const payload = parseNotificationPayload({
      kind: "chat",
      epicId: "epic-1",
      chatId: "bot-1",
      hostId: "host-a",
      messageId: "answer-1",
      told,
    });
    if (payload === null) throw new Error("missing told route");

    routeNotification(vi.fn(), payload, 1_000);

    expect(
      useChatTranscriptJumpStore.getState().requestsByChatId[
        chatTranscriptJumpKey("host-a", "bot-1")
      ]?.target,
    ).toEqual(target);
  });
});
