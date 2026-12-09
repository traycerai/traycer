import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { poolEntry } from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import {
  createHostRpcTierPlan,
  NO_POOL_HOST_RPC_TIER_PLAN,
} from "@traycer-clients/shared/host-client/host-rpc-routing";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import {
  getNegotiatedHostMethods,
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { stageNotificationPartitionFloors } from "./notification-partition-floors";
import { hostRpcRegistry, type HostRpcRegistry } from "@traycer/protocol/host";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import type {
  HostNotificationsCloudFeedRow,
  HostNotificationsMarkReadRequest,
} from "@traycer/protocol/host/notifications/contracts";
import type { HostDirectoryService } from "@/lib/host/host-directory-service";
import type { ReactNode } from "react";

/**
 * Visit-to-clear in cloud mode.
 *
 * Real canvas store (the presence source), real merged actions (the real
 * fan-out and its convergence guard), real cloud store, and a real
 * `HostClient` over `MockHostMessenger` - so "how many mark-read requests did
 * this actually issue?" is counted at the transport, which is the only place
 * a storm would be visible.
 *
 * The relay stream is not opened: snapshots are handed to the store through
 * `applySnapshot`, the same entry point the stream's snapshot frame calls.
 * Frame plumbing is covered by `notifications-session-provider.test.tsx`.
 */

interface HostState {
  client: HostClient<HostRpcRegistry> | null;
  spine: HostClient<HostRpcRegistry> | null;
  messenger: MockHostMessenger<HostRpcRegistry> | null;
}

interface ServingState {
  cloudOnly: boolean;
  hostMarkReadFails: boolean;
}

const hostState = vi.hoisted<HostState>(() => ({
  client: null,
  spine: null,
  messenger: null,
}));
const servingState = vi.hoisted<ServingState>(() => ({
  cloudOnly: false,
  hostMarkReadFails: false,
}));
const feedSupport = vi.hoisted<{ value: "supported" | "unsupported" }>(() => ({
  value: "supported",
}));

const poolPlan = createHostRpcTierPlan(poolEntry);

vi.mock(
  "@traycer-clients/shared/host-client/host-rpc-routing",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@traycer-clients/shared/host-client/host-rpc-routing")
      >();
    return {
      ...actual,
      readProcessHostRpcTierPlan: () =>
        servingState.cloudOnly ? poolPlan : actual.NO_POOL_HOST_RPC_TIER_PLAN,
    };
  },
);

const mockAuth = {
  onChange: vi.fn((_handler: (status: string) => void) => ({
    dispose: vi.fn(),
  })),
  revalidateCurrentContext: vi.fn(() => Promise.resolve(null)),
};

// This fixture has no connected remote hosts. Keep the real directory query
// boundary mounted while notification consumption uses the local client below.
const directory: Pick<HostDirectoryService, "list" | "onChange"> = {
  list: () => Promise.resolve([]),
  onChange: () => ({ dispose: () => undefined }),
};

function requireHostClient(): HostClient<HostRpcRegistry> {
  if (hostState.client === null) throw new Error("host client not created");
  return hostState.client;
}

// The merged-notification actions this provider mounts address the LOCAL
// notification host. The real hook resolves that through `useHostClientFor`,
// which reaches the host runtime provider this suite does not mount - so it is
// stubbed to the same client the streams here are opened on.
vi.mock("@/hooks/notifications/use-notification-host", () => ({
  useNotificationResolveHostId: () =>
    servingState.cloudOnly ? null : mockLocalHostEntry.hostId,
  useNotificationResolveHost: () => ({
    hostId: servingState.cloudOnly ? null : mockLocalHostEntry.hostId,
    client: servingState.cloudOnly ? null : hostState.client,
  }),
}));

vi.mock("@/lib/host", () => ({
  useHostBinding: () => ({ hostClient: hostState.spine, directory }),
  useHostClient: () => requireHostClient(),
  // The SPINE, a separate export.
  useHostRuntimeClient: () => hostState.spine,
  useAuthService: () => mockAuth,
}));

vi.mock("@/hooks/bots/use-bot-list-changed-subscription", () => ({
  useBotListChangedSubscriptionForHost: () => undefined,
}));

// Feed-mode capability still reads the app-wide stream binding.
vi.mock("@/lib/host/stream-runtime-context", () => ({
  useStreamMethodSupport: () => feedSupport.value,
  useStreamMethodSchemaVersion: (method: string) =>
    method === "host.notifications.cloudFeed.subscribe"
      ? { major: 1, minor: 2 }
      : { major: 1, minor: 2 },
  // The provider negotiates the feed mode against the client it opened the
  // streams on, so it reads the `For` variants; the harness answers the same
  // way regardless of which client is passed.
  useStreamMethodSupportFor: () => feedSupport.value,
  useStreamMethodSchemaVersionFor: (_client: unknown, method: string) =>
    method === "host.notifications.cloudFeed.subscribe"
      ? { major: 1, minor: 2 }
      : { major: 1, minor: 2 },
}));

// Per G8 the provider binds to the LOCAL host, so these two hooks replace
// `useAddressableHostId` + `useWsStreamClient`. No stream client: in cloud
// mode the provider opens no local stream anyway, and the two consumption
// triggers are deliberately independent of the relay.
vi.mock("@/hooks/host/use-reactive-local-host-entry", () => ({
  useReactiveLocalHostEntry: () =>
    servingState.cloudOnly ? null : mockLocalHostEntry,
}));

vi.mock("@/lib/host/serving-decision", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/host/serving-decision")>();
  return {
    ...actual,
    useServingPeerHostId: () =>
      servingState.cloudOnly ? POOL_HOST_ID : mockLocalHostEntry.hostId,
  };
});

// The fixture used to say "which host" by binding one into the client's slot.
// P4.2 deleted the slot, so the app-wide host is the SELECTION layer's answer
// and a fixture that never seeds it resolves a requester addressing no host -
// which fails as a silent no-op (rows that never get marked read), not as a
// missing method.
vi.mock("@/hooks/host/use-effective-host-id", () => ({
  useEffectiveHostId: () =>
    servingState.cloudOnly ? null : mockLocalHostEntry.hostId,
  useDerivedEffectiveHostId: () =>
    servingState.cloudOnly ? null : mockLocalHostEntry.hostId,
}));

vi.mock("@/hooks/host/use-host-stream-client-for", () => ({
  useHostStreamClientBindingFor: () => null,
}));

// Visit-to-clear still acknowledges local rows through the local host client.
// This fixture supplies that client directly rather than mounting the broader
// host runtime, which cloud-feed consumption does not otherwise exercise.
vi.mock("@/hooks/host/use-host-client-for", () => ({
  useHostClientFor: (target: HostDirectoryEntry | null) =>
    target === null ? null : requireHostClient(),
}));

vi.mock("@/hooks/host/use-host-directory-entry", () => ({
  useHostDirectoryEntry: () => mockLocalHostEntry,
}));

vi.mock("@/hooks/notifications/use-notifications", () => ({
  useNotificationShow: () => vi.fn(() => Promise.resolve()),
}));

vi.mock("@/hooks/notifications/use-notification-activation", () => ({
  useNotificationActivationWithNavigate: () => ({
    activate: vi.fn(),
    pendingFeedId: null,
  }),
}));

vi.mock("sonner", () => ({
  toast: { error: vi.fn(), success: vi.fn() },
}));

import { NotificationsSessionProvider } from "@/providers/notifications-session-provider";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  CLOUD_MUTATION_OVERLAY_TTL_MS,
  cloudNotificationFeedId,
  useCloudNotificationsStore,
} from "@/stores/notifications/cloud-notifications-store";
import {
  __resetAppLocalNotificationsStoreForTests,
  useAppLocalNotificationsStore,
} from "@/stores/notifications/app-local-notifications-store";
import { __resetHostNotificationsStoreForTests } from "@/stores/notifications/host-notifications-store";
import { __resetNotificationsStoreForTests } from "@/stores/notifications/notifications-store";
import {
  CLOUD_ENTITY_READ_RETRY_BASE_MS,
  resetCloudEntityReadDriver,
} from "@/lib/notifications/cloud-entity-read-driver";
import { PaneSurfaceActivityContext } from "@/components/epic-tabs/pane-visibility-context";
import {
  useClaimBotSurfaceFocus,
  usePublishPresentedBotConversation,
} from "@/hooks/notifications/use-publish-presented-bot-conversation";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { makeOpenableNodeRef } from "@/stores/epics/canvas/types";
import { toast } from "sonner";
import { notificationsMutationKeys } from "@/lib/query-keys";

const EPIC_ID = "epic-1";
const CHAT_ID = "chat-1";
const SIBLING_CHAT_ID = "chat-2";
const OTHER_HOST_ID = "host-b";

interface Calls {
  readonly cloudMarkRead: string[];
  readonly hostMarkRead: HostNotificationsMarkReadRequest[];
}

const calls: Calls = { cloudMarkRead: [], hostMarkRead: [] };
const cloudMarkReadMode: {
  value: "applied" | "never-settles" | "always-fails" | "fails-then-applies";
} = { value: "applied" };
/** Remaining rejections for `fails-then-applies`. */
const cloudMarkReadFailures = { remaining: 0 };
/** Live/peak concurrency observed inside the handler - a direct reading of
 * single-flight, not an inference from call ordering. */
const cloudMarkReadConcurrency = { live: 0, peak: 0 };
/** Manual gate: when armed, each request parks until the test releases it. */
const cloudMarkReadGate: { armed: boolean; waiting: Array<() => void> } = {
  armed: false,
  waiting: [],
};

function releaseOneGatedRequest(): void {
  const next = cloudMarkReadGate.waiting.shift();
  next?.();
}

async function cloudMarkReadHandler(): Promise<void> {
  if (cloudMarkReadMode.value === "never-settles") {
    await new Promise<never>(() => undefined);
  }
  if (cloudMarkReadGate.armed) {
    await new Promise<void>((resolve) => {
      cloudMarkReadGate.waiting.push(resolve);
    });
  }
  if (cloudMarkReadMode.value === "always-fails") {
    throw new Error("cloud mark-read failed");
  }
  if (
    cloudMarkReadMode.value === "fails-then-applies" &&
    cloudMarkReadFailures.remaining > 0
  ) {
    cloudMarkReadFailures.remaining -= 1;
    throw new Error("cloud mark-read failed");
  }
}

function installHostClient(): void {
  let requestId = 0;
  const messenger = new MockHostMessenger<HostRpcRegistry>({
    registry: hostRpcRegistry,
    requestId: () => {
      requestId += 1;
      return `request-${String(requestId)}`;
    },
    handlers: {
      "host.notifications.cloudFeed.markRead": async (params) => {
        calls.cloudMarkRead.push(params.entryId);
        cloudMarkReadConcurrency.live += 1;
        cloudMarkReadConcurrency.peak = Math.max(
          cloudMarkReadConcurrency.peak,
          cloudMarkReadConcurrency.live,
        );
        try {
          await cloudMarkReadHandler();
          return { status: "applied", version: 2 };
        } finally {
          cloudMarkReadConcurrency.live -= 1;
        }
      },
      "host.notifications.markRead": (params) => {
        calls.hostMarkRead.push(params);
        if (servingState.hostMarkReadFails) {
          throw new Error("host mark-read failed");
        }
        return {};
      },
      "host.notifications.indicatorState": () => ({
        epics: {},
        chats: {},
        complete: true,
        copyDelta: null,
      }),
    },
  });
  const plan = servingState.cloudOnly ? poolPlan : NO_POOL_HOST_RPC_TIER_PLAN;
  const servingPeer = plan.pool ?? mockLocalHostEntry;
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: createHostQueryInvalidator(new QueryClient()),
    findHostById: (hostId) => {
      if (hostId === plan.pool?.hostId) return plan.pool;
      if (hostId === mockLocalHostEntry.hostId) return mockLocalHostEntry;
      return null;
    },
    messenger,
    routing: {
      plan,
      selectedHostId: () =>
        plan.pool === null ? mockLocalHostEntry.hostId : null,
      serving: () => ({
        servingPeer,
        servingPeerMethods: getNegotiatedHostMethods(servingPeer.hostId),
        servingPeerEnvironmentId: null,
      }),
    },
  });
  spine.setRequestContext(
    createRequestContextFixture({ origin: "renderer", bearerToken: "token" }),
  );
  hostState.spine = spine;
  hostState.messenger = messenger;
  hostState.client = spine.createRequesterForHostId(
    servingState.cloudOnly ? null : mockLocalHostEntry.hostId,
  );
  if (plan.pool !== null) {
    recordNegotiatedHostManifest(plan.pool.hostId, {
      "host.notifications.cloudFeed.markRead": { major: 1, minor: 1 },
    });
  }
}

/** One visible cloud row. `severity` is what decides consumption; a
 * `needs_action` prompt must survive being looked at. */
function cloudRow(input: {
  readonly entryId: string;
  readonly originHostId: string;
  readonly severity: "done" | "failure";
  readonly chatId: string | null;
}): HostNotificationsCloudFeedRow {
  return {
    entryId: input.entryId,
    originHostId: input.originHostId,
    coalesceKey: `agent.stopped:${input.entryId}`,
    entry: {
      id: input.entryId,
      updatedAt: 1_000,
      readAt: null,
      kind: "agent.stopped",
      sourceRef: input.entryId,
      severity: input.severity,
      outcome: input.severity === "done" ? "completed" : "errored",
      epicId: EPIC_ID,
      chatId: input.chatId,
      payload: {
        kind: "chat",
        epicId: EPIC_ID,
        chatId: input.chatId ?? undefined,
        outcome: input.severity === "done" ? "completed" : "errored",
      },
    },
    presentation: { epicTitle: "Epic", chatTitle: "Chat" },
  };
}

function cloudPrompt(input: {
  readonly entryId: string;
  readonly kind: "approval.requested" | "interview.requested";
}): HostNotificationsCloudFeedRow {
  return {
    entryId: input.entryId,
    originHostId: OTHER_HOST_ID,
    coalesceKey: `${input.kind}:${CHAT_ID}`,
    entry: {
      id: input.entryId,
      updatedAt: 1_100,
      readAt: null,
      kind: input.kind,
      sourceRef: input.entryId,
      severity: "needs_action",
      outcome: null,
      resolvedAt: null,
      epicId: EPIC_ID,
      chatId: CHAT_ID,
      payload: {
        kind: "approval",
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        approvalId: input.entryId,
      },
    },
    presentation: { epicTitle: "Epic", chatTitle: "Chat" },
  };
}

function applyCloudSnapshot(
  rows: ReadonlyArray<HostNotificationsCloudFeedRow>,
  version: number,
): void {
  act(() => {
    // The session this snapshot belongs to was opened for the signed-in
    // account; a snapshot applied straight to the store stands in for the
    // stream frame, so it carries that owner the way an opened stream does.
    useCloudNotificationsStore.setState({ accountId: "user-a" });
    useCloudNotificationsStore.getState().applySnapshot({
      rows,
      version,
      summary: {
        totalCount: rows.length,
        unreadCount: rows.filter((row) => row.entry.readAt === null).length,
        attentionCount: 0,
      },
    });
  });
}

function focusChat(epicId: string, chatId: string, hostId: string): void {
  act(() => {
    const tabId = useEpicCanvasStore.getState().openEpicTab(epicId, "Epic");
    useEpicCanvasStore.getState().openTileInTab(
      tabId,
      makeOpenableNodeRef({
        id: chatId,
        instanceId: `${chatId}-instance`,
        type: "chat",
        name: "Chat",
        hostId,
      }),
    );
  });
}

/** An epic tab with no chat tile open - presence resolves to `{epicId}`. */
function focusEpic(epicId: string): void {
  act(() => {
    useEpicCanvasStore.getState().openEpicTab(epicId, "Epic");
  });
}

/**
 * jsdom reports `document.hasFocus()` as `false` for the whole run, so the
 * focus half of the presence signal can never be true on its own here - the
 * suite would pass for the wrong reason (nothing focused, nothing consumed).
 * Stub the browser boundary and drive it explicitly, which also makes the
 * blurred-window case assertable.
 */
function setWindowFocused(focused: boolean): void {
  vi.spyOn(document, "hasFocus").mockReturnValue(focused);
  act(() => {
    window.dispatchEvent(new Event(focused ? "focus" : "blur"));
  });
}

function readAtFor(entryId: string): number | null {
  // Production keys come from this helper (it percent-encodes the entry id);
  // rebuilding the prefix by hand would silently miss any id needing encoding.
  const row =
    useCloudNotificationsStore.getState().rows[
      cloudNotificationFeedId(entryId)
    ];
  if (row === undefined) throw new Error(`missing cloud row ${entryId}`);
  return row.entry.readAt;
}

function renderProvider(): QueryClient {
  installHostClient();
  const queryClient = new QueryClient();
  render(
    <QueryClientProvider client={queryClient}>
      <NotificationsSessionProvider navigate={() => Promise.resolve()}>
        <div />
      </NotificationsSessionProvider>
    </QueryClientProvider>,
  );
  act(() => {
    useAuthStore.setState({
      status: "signed-in",
      profile: {
        userId: "user-a",
        userName: "user-a",
        email: "a@example.com",
      },
      contextMetadata: { userId: "user-a", username: "user-a" },
      subscriptionStatus: "FREE",
    });
  });
  return queryClient;
}

beforeEach(() => {
  calls.cloudMarkRead.length = 0;
  calls.hostMarkRead.length = 0;
  cloudMarkReadMode.value = "applied";
  cloudMarkReadFailures.remaining = 0;
  cloudMarkReadConcurrency.live = 0;
  cloudMarkReadConcurrency.peak = 0;
  cloudMarkReadGate.armed = false;
  cloudMarkReadGate.waiting.length = 0;
  resetCloudEntityReadDriver();
  feedSupport.value = "supported";
  servingState.cloudOnly = false;
  servingState.hostMarkReadFails = false;
  // Mixed mode also requires `host.notifications.list@2.2`,
  // `host.notifications.markAllRead@1.1` and
  // `host.notifications.indicatorState@1.1` negotiated on the SERVING host
  // (always `mockLocalHostEntry` here, per `useReactiveLocalHostEntry`
  // above), read through the real negotiated-manifest registry rather than
  // the `stream-runtime-context` mock, which only stands in for the stream
  // minors. Staged at floor by default so every existing cloud-mode case
  // keeps working; the "local-mode view consumption" describe below adds a
  // case that deliberately withholds this.
  //
  // The WHOLE unary floor set, from the fixture the provider suite stages
  // too - `notification-partition-floors.ts` says why it is whole and shared.
  stageNotificationPartitionFloors([mockLocalHostEntry.hostId]);
  useCloudNotificationsStore.getState().reset();
  __resetHostNotificationsStoreForTests();
  __resetNotificationsStoreForTests();
  __resetAppLocalNotificationsStoreForTests();
  useAppLocalNotificationsStore.getState().activateIdentity("user-a");
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
  resetCloudEntityReadDriver();
  hostState.spine?.dispose();
  hostState.spine = null;
  hostState.client = null;
  hostState.messenger = null;
  useAuthStore.setState(useAuthStore.getInitialState(), true);
  // `negotiated-manifest-registry` is process-global state shared with every
  // other suite in this worker - clearing it here is what keeps the
  // `beforeEach` staging above from leaking into an unrelated test file.
  resetNegotiatedManifests();
});

describe("cloud-mode view consumption", () => {
  it("marks cloud and app-local rows on initial focus and refocus without a bound computer", async () => {
    servingState.cloudOnly = true;
    const queryClient = renderProvider();
    const messenger = hostState.messenger;
    if (messenger === null) throw new Error("host messenger not created");
    const cloudMarkReadDestinations = () =>
      messenger.calls
        .filter(
          ({ method }) => method === "host.notifications.cloudFeed.markRead",
        )
        .map(({ authority, params }) => ({
          hostId: authority.endpoint.hostId,
          params,
        }));
    const initialMarkRead = {
      hostId: poolEntry.hostId,
      params: { entryId: "entry-initial" },
    };
    applyCloudSnapshot(
      [
        cloudRow({
          entryId: "entry-initial",
          originHostId: OTHER_HOST_ID,
          severity: "done",
          chatId: null,
        }),
      ],
      1,
    );
    act(() => {
      useAppLocalNotificationsStore.getState().upsert({
        id: "local-initial",
        originHostId: OTHER_HOST_ID,
        updatedAt: 1,
        readAt: null,
        kind: "terminal.closed",
        sourceRef: "local-initial",
        payload: { kind: "chat", epicId: EPIC_ID, chatId: undefined },
        message: "Terminal closed",
        detail: null,
      });
    });

    focusEpic(EPIC_ID);

    await waitFor(() => {
      expect(cloudMarkReadDestinations()).toEqual([initialMarkRead]);
      expect(
        useAppLocalNotificationsStore.getState().byId["local-initial"]?.readAt,
      ).toEqual(expect.any(Number));
    });
    expect(calls.hostMarkRead).toEqual([]);
    expect(
      queryClient.getMutationCache().findAll({
        mutationKey: notificationsMutationKeys.markEntityRead(),
        exact: true,
      }),
    ).toHaveLength(0);
    expect(toast.error).not.toHaveBeenCalled();
    expect(readAtFor("entry-initial")).not.toBeNull();

    setWindowFocused(false);
    applyCloudSnapshot(
      [
        cloudRow({
          entryId: "entry-refocus",
          originHostId: OTHER_HOST_ID,
          severity: "failure",
          chatId: null,
        }),
      ],
      2,
    );
    act(() => {
      useAppLocalNotificationsStore.getState().upsert({
        id: "local-refocus",
        originHostId: OTHER_HOST_ID,
        updatedAt: 2,
        readAt: null,
        kind: "terminal.closed",
        sourceRef: "local-refocus",
        payload: { kind: "chat", epicId: EPIC_ID, chatId: undefined },
        message: "Terminal closed",
        detail: null,
      });
    });
    setWindowFocused(true);

    await waitFor(() => {
      expect(cloudMarkReadDestinations()).toEqual([
        initialMarkRead,
        { hostId: poolEntry.hostId, params: { entryId: "entry-refocus" } },
      ]);
      expect(
        useAppLocalNotificationsStore.getState().byId["local-refocus"]?.readAt,
      ).toEqual(expect.any(Number));
    });
    expect(calls.hostMarkRead).toEqual([]);
    expect(
      queryClient.getMutationCache().findAll({
        mutationKey: notificationsMutationKeys.markEntityRead(),
        exact: true,
      }),
    ).toHaveLength(0);
    expect(toast.error).not.toHaveBeenCalled();
    expect(readAtFor("entry-refocus")).not.toBeNull();
  });

  it("keeps the host failure toast when a bound computer rejects the read", async () => {
    servingState.hostMarkReadFails = true;
    renderProvider();
    applyCloudSnapshot(
      [
        cloudRow({
          entryId: "entry-host-failure",
          originHostId: mockLocalHostEntry.hostId,
          severity: "done",
          chatId: CHAT_ID,
        }),
      ],
      1,
    );

    focusChat(EPIC_ID, CHAT_ID, mockLocalHostEntry.hostId);

    await waitFor(() => {
      expect(calls.hostMarkRead).toContainEqual({
        kind: "entity",
        entity: { epicId: EPIC_ID, chatId: CHAT_ID },
      });
      expect(toast.error).toHaveBeenCalledWith(
        "Couldn't mark viewed notifications as read.",
      );
    });
    expect(calls.cloudMarkRead).toEqual(["entry-host-failure"]);
  });

  it("marks only the focused host's terminal rows read", async () => {
    renderProvider();
    applyCloudSnapshot(
      [
        cloudRow({
          entryId: "entry-local",
          originHostId: mockLocalHostEntry.hostId,
          severity: "done",
          chatId: CHAT_ID,
        }),
        cloudRow({
          entryId: "entry-foreign",
          originHostId: OTHER_HOST_ID,
          severity: "failure",
          chatId: CHAT_ID,
        }),
      ],
      1,
    );

    focusChat(EPIC_ID, CHAT_ID, mockLocalHostEntry.hostId);

    await waitFor(() => {
      expect(calls.cloudMarkRead).toEqual(["entry-local"]);
    });
    expect(readAtFor("entry-local")).not.toBeNull();
    expect(readAtFor("entry-foreign")).toBeNull();
    // The host call now fires too, and that is the merged behaviour rather
    // than a leak. Mixed mode serves TWO partitions: the cloud rows above and
    // the host's own local durable-home rows, which only this RPC can mark
    // read. It cannot reach a cloud row - the assertions above are what prove
    // the foreign one stayed unread - so issuing it costs nothing when the
    // focused entity has no local-partition rows, while skipping it left every
    // local-homed row permanently unread.
    //
    // The origin guard is what still matters here, and it holds: the focused
    // scope names this host.
    expect(calls.hostMarkRead).toEqual([
      { kind: "entity", entity: { epicId: EPIC_ID } },
      { kind: "entity", entity: { epicId: EPIC_ID, chatId: CHAT_ID } },
    ]);
  });

  it("marks a pending approval or interview read when the chat is visited", async () => {
    renderProvider();
    applyCloudSnapshot(
      [
        cloudRow({
          entryId: "entry-done",
          originHostId: OTHER_HOST_ID,
          severity: "done",
          chatId: CHAT_ID,
        }),
        cloudPrompt({ entryId: "entry-approval", kind: "approval.requested" }),
        cloudPrompt({
          entryId: "entry-interview",
          kind: "interview.requested",
        }),
      ],
      1,
    );

    focusChat(EPIC_ID, CHAT_ID, OTHER_HOST_ID);

    await waitFor(() => {
      expect(calls.cloudMarkRead).toEqual([
        "entry-done",
        "entry-approval",
        "entry-interview",
      ]);
    });
    // Reading the prompt never resolves the underlying workflow.
    expect(readAtFor("entry-approval")).not.toBeNull();
    expect(readAtFor("entry-interview")).not.toBeNull();
  });

  it("marks only epic-level rows when an epic is visited, never its chats'", async () => {
    renderProvider();
    applyCloudSnapshot(
      [
        cloudRow({
          entryId: "entry-epic",
          originHostId: OTHER_HOST_ID,
          severity: "done",
          chatId: null,
        }),
        cloudRow({
          entryId: "entry-chat",
          originHostId: OTHER_HOST_ID,
          severity: "done",
          chatId: SIBLING_CHAT_ID,
        }),
      ],
      1,
    );

    focusEpic(EPIC_ID);

    await waitFor(() => {
      expect(calls.cloudMarkRead).toEqual(["entry-epic"]);
    });
    expect(readAtFor("entry-chat")).toBeNull();
  });

  it("marks a Task-level row read when a child chat is visited, without reading a sibling chat", async () => {
    // Model activation of an existing Task tab whose selected tile is already
    // a child chat. There is no intermediate Task-only presence in that path.
    focusChat(EPIC_ID, CHAT_ID, OTHER_HOST_ID);
    renderProvider();
    applyCloudSnapshot(
      [
        cloudRow({
          entryId: "entry-task",
          originHostId: OTHER_HOST_ID,
          severity: "failure",
          chatId: null,
        }),
        cloudRow({
          entryId: "entry-sibling",
          originHostId: OTHER_HOST_ID,
          severity: "done",
          chatId: SIBLING_CHAT_ID,
        }),
      ],
      1,
    );

    await waitFor(() => {
      expect(calls.cloudMarkRead).toEqual(["entry-task"]);
    });
    expect(readAtFor("entry-task")).not.toBeNull();
    expect(readAtFor("entry-sibling")).toBeNull();
  });

  it("consumes a row that arrives while the chat is already in view", async () => {
    applyCloudSnapshot([], 1);
    renderProvider();
    focusChat(EPIC_ID, CHAT_ID, OTHER_HOST_ID);
    await waitFor(() => {
      expect(useEpicCanvasStore.getState().activeTabId).not.toBeNull();
    });
    expect(calls.cloudMarkRead).toEqual([]);

    // No second visit - the snapshot alone must consume it.
    applyCloudSnapshot(
      [
        cloudRow({
          entryId: "entry-late",
          originHostId: OTHER_HOST_ID,
          severity: "done",
          chatId: CHAT_ID,
        }),
      ],
      2,
    );

    await waitFor(() => {
      expect(calls.cloudMarkRead).toEqual(["entry-late"]);
    });
  });

  it("issues no further requests as snapshots keep re-landing the same rows", async () => {
    renderProvider();
    applyCloudSnapshot(
      [
        cloudRow({
          entryId: "entry-done",
          originHostId: OTHER_HOST_ID,
          severity: "done",
          chatId: CHAT_ID,
        }),
      ],
      1,
    );
    focusChat(EPIC_ID, CHAT_ID, OTHER_HOST_ID);
    await waitFor(() => {
      expect(calls.cloudMarkRead).toHaveLength(1);
    });

    for (let version = 2; version <= 6; version += 1) {
      applyCloudSnapshot(
        [
          cloudRow({
            entryId: "entry-done",
            originHostId: OTHER_HOST_ID,
            severity: "done",
            chatId: CHAT_ID,
          }),
        ],
        version,
      );
    }

    await waitFor(() => {
      expect(useCloudNotificationsStore.getState().version).toBe(6);
    });
    expect(calls.cloudMarkRead).toHaveLength(1);
  });

  it("does not storm when the mutation never settles and the server keeps replaying unread rows", async () => {
    cloudMarkReadMode.value = "never-settles";
    renderProvider();
    applyCloudSnapshot(
      [
        cloudRow({
          entryId: "entry-done",
          originHostId: OTHER_HOST_ID,
          severity: "done",
          chatId: CHAT_ID,
        }),
      ],
      1,
    );
    focusChat(EPIC_ID, CHAT_ID, OTHER_HOST_ID);
    await waitFor(() => {
      expect(calls.cloudMarkRead).toHaveLength(1);
    });

    // The realistic degraded shape: the marker never lands, so every
    // authoritative snapshot re-lands the row as unread. Without an
    // attempt-scoped guard this is one request per snapshot, forever.
    for (let version = 2; version <= 8; version += 1) {
      applyCloudSnapshot(
        [
          cloudRow({
            entryId: "entry-done",
            originHostId: OTHER_HOST_ID,
            severity: "done",
            chatId: CHAT_ID,
          }),
        ],
        version,
      );
    }

    await waitFor(() => {
      expect(useCloudNotificationsStore.getState().version).toBe(8);
    });
    expect(calls.cloudMarkRead).toHaveLength(1);
    // While the in-flight overlay is within its TTL, pre-write snapshots hold
    // the row read without flicker.
    expect(readAtFor("entry-done")).not.toBeNull();

    // Once the overlay TTL elapses and the server still replays the row unread,
    // the row reconciles to unread and the in-flight retry guard still prevents
    // re-dispatching.
    const expiredNow = Date.now() + CLOUD_MUTATION_OVERLAY_TTL_MS + 1;
    const nowSpy = vi.spyOn(Date, "now").mockReturnValue(expiredNow);
    try {
      applyCloudSnapshot(
        [
          cloudRow({
            entryId: "entry-done",
            originHostId: OTHER_HOST_ID,
            severity: "done",
            chatId: CHAT_ID,
          }),
        ],
        9,
      );
      await waitFor(() => {
        expect(useCloudNotificationsStore.getState().version).toBe(9);
      });
    } finally {
      nowSpy.mockRestore();
    }
    expect(calls.cloudMarkRead).toHaveLength(1);
    expect(readAtFor("entry-done")).toBeNull();
  });

  it("waits for the window to regain focus before consuming", async () => {
    renderProvider();
    setWindowFocused(false);
    applyCloudSnapshot(
      [
        cloudRow({
          entryId: "entry-done",
          originHostId: OTHER_HOST_ID,
          severity: "done",
          chatId: CHAT_ID,
        }),
      ],
      1,
    );

    focusChat(EPIC_ID, CHAT_ID, OTHER_HOST_ID);
    await waitFor(() => {
      expect(useEpicCanvasStore.getState().activeTabId).not.toBeNull();
    });
    // A chat open in a background window has not been looked at.
    expect(calls.cloudMarkRead).toEqual([]);

    setWindowFocused(true);

    await waitFor(() => {
      expect(calls.cloudMarkRead).toEqual(["entry-done"]);
    });
  });

  it("still marks app-local rows read on a visit", async () => {
    applyCloudSnapshot([], 1);
    renderProvider();
    act(() => {
      useAppLocalNotificationsStore.getState().upsert({
        id: "terminal-1",
        originHostId: OTHER_HOST_ID,
        updatedAt: 1,
        readAt: null,
        kind: "terminal.closed",
        sourceRef: "terminal-1",
        payload: { kind: "chat", epicId: EPIC_ID, chatId: CHAT_ID },
        message: "Terminal closed",
        detail: null,
      });
    });

    focusChat(EPIC_ID, CHAT_ID, OTHER_HOST_ID);

    await waitFor(() => {
      expect(
        useAppLocalNotificationsStore.getState().byId["terminal-1"].readAt,
      ).not.toBeNull();
    });
  });
});

describe("cloud-mode consumption of a presented bot conversation", () => {
  const BOT_ID = EPIC_ID;
  const CHANNEL_ID = CHAT_ID;
  const OTHER_CHANNEL_ID = SIBLING_CHAT_ID;
  const BEHIND_EPIC_ID = "epic-behind";
  const BEHIND_CHAT_ID = "chat-behind";

  function PresentedConversation(props: {
    readonly conversationId: string | null;
  }): null {
    usePublishPresentedBotConversation(BOT_ID, null, props.conversationId);
    return null;
  }

  /** The Tracy surface over a retained task chat: the surface stays, its views change. */
  function TracySurface(props: {
    readonly conversationId: string | null;
  }): ReactNode {
    useClaimBotSurfaceFocus();
    return <PresentedConversation conversationId={props.conversationId} />;
  }

  async function visitTaskChatBehindTracy(): Promise<void> {
    focusChat(BEHIND_EPIC_ID, BEHIND_CHAT_ID, mockLocalHostEntry.hostId);
    await waitFor(() => {
      expect(calls.hostMarkRead.length).toBeGreaterThan(0);
    });
  }

  function taskChatRow(entryId: string) {
    const row = cloudRow({
      entryId,
      originHostId: mockLocalHostEntry.hostId,
      severity: "done",
      chatId: BEHIND_CHAT_ID,
    });
    return { ...row, entry: { ...row.entry, epicId: BEHIND_EPIC_ID } };
  }

  /** A bot post: a cloud row from the bot's bound host, not the serving one. */
  function botPost(entryId: string, chatId: string) {
    return cloudRow({
      entryId,
      originHostId: OTHER_HOST_ID,
      severity: "done",
      chatId,
    });
  }

  it("consumes a post for the presented channel, marks the host entity once, and leaves another channel's post unread", async () => {
    renderProvider();
    applyCloudSnapshot([], 1);
    render(<PresentedConversation conversationId={CHANNEL_ID} />);
    await waitFor(() => {
      expect(calls.hostMarkRead).toEqual([
        { kind: "entity", entity: { epicId: BOT_ID, chatId: CHANNEL_ID } },
      ]);
    });

    const posts = [
      botPost("entry-channel", CHANNEL_ID),
      botPost("entry-other", OTHER_CHANNEL_ID),
    ];
    applyCloudSnapshot(posts, 2);
    await waitFor(() => {
      expect(calls.cloudMarkRead).toEqual(["entry-channel"]);
    });
    expect(readAtFor("entry-channel")).not.toBeNull();
    expect(readAtFor("entry-other")).toBeNull();

    applyCloudSnapshot(posts, 3);
    expect(calls.cloudMarkRead).toEqual(["entry-channel"]);
    expect(calls.hostMarkRead).toHaveLength(1);
  });

  it("leaves a post unread once the channel is withdrawn, and consumes it when the person comes back", async () => {
    renderProvider();
    const { rerender } = render(
      <PresentedConversation conversationId={null} />,
    );
    applyCloudSnapshot([botPost("entry-channel", CHANNEL_ID)], 1);
    expect(calls.cloudMarkRead).toEqual([]);
    expect(calls.hostMarkRead).toEqual([]);

    rerender(<PresentedConversation conversationId={CHANNEL_ID} />);

    await waitFor(() => {
      expect(calls.cloudMarkRead).toEqual(["entry-channel"]);
    });
  });

  it("consumes nothing of the task chat behind Tracy when the channel withdraws while Tracy stays focused", async () => {
    renderProvider();
    await visitTaskChatBehindTracy();
    const { rerender } = render(<TracySurface conversationId={CHANNEL_ID} />);
    await waitFor(() => {
      expect(calls.hostMarkRead.at(-1)).toEqual({
        kind: "entity",
        entity: { epicId: BOT_ID, chatId: CHANNEL_ID },
      });
    });
    calls.hostMarkRead.length = 0;

    // Choosing Tracy's Activity unmounts the channel view; the surface stays.
    rerender(<TracySurface conversationId={null} />);
    applyCloudSnapshot(
      [taskChatRow("entry-behind"), botPost("entry-channel", CHANNEL_ID)],
      1,
    );

    // Coming back drains the marks in order, so anything the withdrawal
    // consumed would be here ahead of the channel's.
    rerender(<TracySurface conversationId={CHANNEL_ID} />);
    await waitFor(() => {
      expect(calls.cloudMarkRead).toEqual(["entry-channel"]);
    });
    expect(calls.hostMarkRead).toEqual([
      { kind: "entity", entity: { epicId: BOT_ID, chatId: CHANNEL_ID } },
    ]);
    expect(readAtFor("entry-behind")).toBeNull();
  });

  it("consumes nothing of the task chat behind Tracy while Tracy has no conversation, across a window refocus", async () => {
    renderProvider();
    await visitTaskChatBehindTracy();
    const { rerender } = render(<TracySurface conversationId={null} />);
    calls.hostMarkRead.length = 0;

    applyCloudSnapshot(
      [taskChatRow("entry-behind"), botPost("entry-channel", CHANNEL_ID)],
      1,
    );
    setWindowFocused(false);
    setWindowFocused(true);

    rerender(<TracySurface conversationId={CHANNEL_ID} />);
    await waitFor(() => {
      expect(calls.cloudMarkRead).toEqual(["entry-channel"]);
    });
    expect(calls.hostMarkRead).toEqual([
      { kind: "entity", entity: { epicId: BOT_ID, chatId: CHANNEL_ID } },
    ]);
    expect(readAtFor("entry-behind")).toBeNull();
  });

  it("hands focus back to the task chat when Tracy's pane loses it", async () => {
    renderProvider();
    await visitTaskChatBehindTracy();
    const tracy = (focused: boolean): ReactNode => (
      <PaneSurfaceActivityContext.Provider value={{ visible: true, focused }}>
        <TracySurface conversationId={null} />
      </PaneSurfaceActivityContext.Provider>
    );
    const { rerender } = render(tracy(true));
    applyCloudSnapshot([taskChatRow("entry-behind")], 1);
    expect(calls.cloudMarkRead).toEqual([]);

    rerender(tracy(false));

    await waitFor(() => {
      expect(calls.cloudMarkRead).toEqual(["entry-behind"]);
    });
  });

  it("does not pass through the canvas's chat when the channel switches", async () => {
    renderProvider();
    focusChat("epic-behind", "chat-behind", mockLocalHostEntry.hostId);
    await waitFor(() => {
      expect(calls.hostMarkRead.length).toBeGreaterThan(0);
    });
    const { rerender } = render(
      <PresentedConversation conversationId={CHANNEL_ID} />,
    );
    await waitFor(() => {
      expect(calls.hostMarkRead.at(-1)).toEqual({
        kind: "entity",
        entity: { epicId: BOT_ID, chatId: CHANNEL_ID },
      });
    });
    calls.hostMarkRead.length = 0;

    rerender(<PresentedConversation conversationId={OTHER_CHANNEL_ID} />);

    await waitFor(() => {
      expect(calls.hostMarkRead).toEqual([
        {
          kind: "entity",
          entity: { epicId: BOT_ID, chatId: OTHER_CHANNEL_ID },
        },
      ]);
    });
  });
});

/**
 * Retrying is safe by construction (set-once, min-merged markers), so these
 * pin the PACING rather than any suppression: one request in flight, growing
 * gaps between failures, and a clean stop once the server accepts.
 *
 * `Math.random` is stubbed so the jitter window is deterministic; the clock is
 * faked so a five-minute cap does not mean a five-minute test.
 */
describe("cloud-mode view-consumption teardown", () => {
  /**
   * The retry timer re-arms on every failure, so a persistently failing server
   * keeps a chain of timers alive. Unmount reaches none of the relay-session
   * reset sites, so the driver has to be stopped there explicitly - otherwise
   * these timers fire host RPCs through a torn-down mutation client.
   */
  it("issues no further requests after the provider unmounts", async () => {
    vi.useFakeTimers();
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    vi.spyOn(Math, "random").mockReturnValue(1);
    cloudMarkReadMode.value = "always-fails";

    renderProvider();
    applyCloudSnapshot(
      [
        cloudRow({
          entryId: "entry-done",
          originHostId: OTHER_HOST_ID,
          severity: "done",
          chatId: CHAT_ID,
        }),
      ],
      1,
    );
    focusChat(EPIC_ID, CHAT_ID, OTHER_HOST_ID);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(calls.cloudMarkRead).toHaveLength(1);

    cleanup();

    // Well past every backoff the chain could have reached.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(600_000);
    });
    expect(calls.cloudMarkRead).toHaveLength(1);
  });

  it("does not let a pass that was in flight at teardown re-arm the chain", async () => {
    vi.useFakeTimers();
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    vi.spyOn(Math, "random").mockReturnValue(1);
    cloudMarkReadMode.value = "always-fails";
    cloudMarkReadGate.armed = true;

    renderProvider();
    applyCloudSnapshot(
      [
        cloudRow({
          entryId: "entry-done",
          originHostId: OTHER_HOST_ID,
          severity: "done",
          chatId: CHAT_ID,
        }),
      ],
      1,
    );
    focusChat(EPIC_ID, CHAT_ID, OTHER_HOST_ID);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(calls.cloudMarkRead).toHaveLength(1);
    expect(cloudMarkReadGate.waiting).toHaveLength(1);

    // Unmount while the request is parked, THEN let it settle: the pass's own
    // completion path is the second way a dead generation can re-arm.
    cleanup();
    releaseOneGatedRequest();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(600_000);
    });
    expect(calls.cloudMarkRead).toHaveLength(1);
  });
});

describe("cloud-mode view-consumption retries", () => {
  function useDeterministicBackoff(fraction: number): void {
    vi.useFakeTimers();
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    vi.spyOn(Math, "random").mockReturnValue(fraction);
  }

  /** Jitter is over [50%, 100%] of the exponential, so a stubbed `random`
   * of `f` yields exactly this. */
  function expectedBackoffMs(attempts: number, fraction: number): number {
    return Math.round(
      CLOUD_ENTITY_READ_RETRY_BASE_MS *
        2 ** (attempts - 1) *
        (0.5 + fraction * 0.5),
    );
  }

  async function settle(ms: number): Promise<void> {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ms);
    });
  }

  async function visitWithOneUnreadRow(): Promise<void> {
    renderProvider();
    applyCloudSnapshot(
      [
        cloudRow({
          entryId: "entry-done",
          originHostId: OTHER_HOST_ID,
          severity: "done",
          chatId: CHAT_ID,
        }),
      ],
      1,
    );
    focusChat(EPIC_ID, CHAT_ID, OTHER_HOST_ID);
    await settle(0);
  }

  it("retries a failed mark-read once its backoff elapses", async () => {
    useDeterministicBackoff(1);
    cloudMarkReadMode.value = "always-fails";
    await visitWithOneUnreadRow();
    expect(calls.cloudMarkRead).toHaveLength(1);

    // One tick short of the first backoff: still parked.
    await settle(expectedBackoffMs(1, 1) - 1);
    expect(calls.cloudMarkRead).toHaveLength(1);

    await settle(1);
    expect(calls.cloudMarkRead).toHaveLength(2);
  });

  it("grows the interval between successive failures", async () => {
    useDeterministicBackoff(1);
    cloudMarkReadMode.value = "always-fails";
    await visitWithOneUnreadRow();

    // Each attempt must wait strictly longer than the previous one: advancing
    // by only the PREVIOUS interval is not enough to trigger the next attempt.
    for (const attempt of [1, 2, 3]) {
      const before = calls.cloudMarkRead.length;
      await settle(expectedBackoffMs(attempt, 1));
      expect(calls.cloudMarkRead).toHaveLength(before + 1);
      await settle(expectedBackoffMs(attempt, 1));
      expect(calls.cloudMarkRead).toHaveLength(before + 1);
    }
  });

  it("stops retrying once the server accepts, and stays stopped", async () => {
    useDeterministicBackoff(1);
    cloudMarkReadMode.value = "fails-then-applies";
    cloudMarkReadFailures.remaining = 1;
    await visitWithOneUnreadRow();
    expect(calls.cloudMarkRead).toHaveLength(1);
    expect(
      useCloudNotificationsStore.getState().entityReadRetries["entry-done"],
    ).not.toBeUndefined();

    await settle(expectedBackoffMs(1, 1));
    expect(calls.cloudMarkRead).toHaveLength(2);

    // Accepted: retry state cleared, entry recorded as done.
    expect(
      useCloudNotificationsStore.getState().entityReadRetries["entry-done"],
    ).toBeUndefined();
    expect(
      useCloudNotificationsStore
        .getState()
        .entityReadSucceeded.has("entry-done"),
    ).toBe(true);

    // Well past the cap, and with the feed still replaying the row unread.
    applyCloudSnapshot(
      [
        cloudRow({
          entryId: "entry-done",
          originHostId: OTHER_HOST_ID,
          severity: "done",
          chatId: CHAT_ID,
        }),
      ],
      2,
    );
    await settle(600_000);
    expect(calls.cloudMarkRead).toHaveLength(2);
  });

  it("decays rather than storms while the server keeps refusing", async () => {
    useDeterministicBackoff(1);
    cloudMarkReadMode.value = "always-fails";
    await visitWithOneUnreadRow();

    // Ten minutes of a broken server, with a snapshot replaying the unread row
    // every second. Unpaced this is ~600 requests; paced it is the handful the
    // doubling allows before the five-minute cap.
    for (let tick = 0; tick < 600; tick += 1) {
      applyCloudSnapshot(
        [
          cloudRow({
            entryId: "entry-done",
            originHostId: OTHER_HOST_ID,
            severity: "done",
            chatId: CHAT_ID,
          }),
        ],
        2 + tick,
      );
      await settle(1_000);
    }
    expect(calls.cloudMarkRead.length).toBeLessThanOrEqual(12);
    expect(calls.cloudMarkRead.length).toBeGreaterThan(1);
  });

  it("never runs two mark-reads at once", async () => {
    useDeterministicBackoff(1);
    cloudMarkReadGate.armed = true;
    renderProvider();
    applyCloudSnapshot(
      [
        cloudRow({
          entryId: "entry-a",
          originHostId: OTHER_HOST_ID,
          severity: "done",
          chatId: CHAT_ID,
        }),
        cloudRow({
          entryId: "entry-b",
          originHostId: OTHER_HOST_ID,
          severity: "failure",
          chatId: CHAT_ID,
        }),
        cloudRow({
          entryId: "entry-c",
          originHostId: OTHER_HOST_ID,
          severity: "done",
          chatId: CHAT_ID,
        }),
      ],
      1,
    );
    focusChat(EPIC_ID, CHAT_ID, OTHER_HOST_ID);
    await settle(0);

    // Three rows to consume, but only one request may be parked at the gate.
    expect(calls.cloudMarkRead).toHaveLength(1);
    expect(cloudMarkReadGate.waiting).toHaveLength(1);

    for (let released = 0; released < 3; released += 1) {
      releaseOneGatedRequest();
      await settle(0);
      expect(cloudMarkReadGate.waiting.length).toBeLessThanOrEqual(1);
    }

    expect(calls.cloudMarkRead).toHaveLength(3);
    expect(cloudMarkReadConcurrency.peak).toBe(1);
  });
});

describe("local-mode view consumption", () => {
  /**
   * Local mode still consumes through host presence frames and the v1 entity
   * RPC - covered end to end (stream frames included) in
   * `notifications-session-provider.test.tsx`. What matters here is the
   * regression this change could introduce: the locally-read focus signal is
   * cloud-only, and must not start a second consumption path in local mode.
   */
  it("never fans out cloud mark-reads, however the focus moves", async () => {
    feedSupport.value = "unsupported";
    renderProvider();
    applyCloudSnapshot(
      [
        cloudRow({
          entryId: "entry-done",
          originHostId: OTHER_HOST_ID,
          severity: "done",
          chatId: CHAT_ID,
        }),
      ],
      1,
    );

    focusChat(EPIC_ID, CHAT_ID, OTHER_HOST_ID);
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    focusEpic(EPIC_ID);
    applyCloudSnapshot(
      [
        cloudRow({
          entryId: "entry-done",
          originHostId: OTHER_HOST_ID,
          severity: "done",
          chatId: CHAT_ID,
        }),
      ],
      2,
    );

    await waitFor(() => {
      expect(useCloudNotificationsStore.getState().version).toBe(2);
    });
    expect(calls.cloudMarkRead).toEqual([]);
    expect(readAtFor("entry-done")).toBeNull();
  });

  /**
   * The other half, at the integration layer this file owns: the stream
   * axis above (`feedSupport.value = "unsupported"`) is not the only way
   * local mode is reached. Per-floor and wrong-major arithmetic on
   * `useNotificationFeedModeFor` itself is already covered directly in
   * `notification-feed-mode.test.tsx`; this pins that a host whose stream is
   * fully negotiated but whose UNARY partition methods
   * (`host.notifications.list@2.2` / `host.notifications.markAllRead@1.1`)
   * are still below floor never fans a mark-read out to the cloud RPC this
   * file's own host client would otherwise record.
   */
  it("never fans out cloud mark-reads when the unary partition methods are below floor, even with a fully negotiated stream", async () => {
    recordNegotiatedHostManifest(mockLocalHostEntry.hostId, {
      "host.notifications.list": { major: 2, minor: 1 },
      "host.notifications.markAllRead": { major: 1, minor: 0 },
    });
    renderProvider();
    applyCloudSnapshot(
      [
        cloudRow({
          entryId: "entry-done",
          originHostId: OTHER_HOST_ID,
          severity: "done",
          chatId: CHAT_ID,
        }),
      ],
      1,
    );

    focusChat(EPIC_ID, CHAT_ID, OTHER_HOST_ID);

    await waitFor(() => {
      expect(useEpicCanvasStore.getState().activeTabId).not.toBeNull();
    });
    expect(calls.cloudMarkRead).toEqual([]);
    expect(readAtFor("entry-done")).toBeNull();
  });
});
