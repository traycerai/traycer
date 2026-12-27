import {
  Profiler,
  StrictMode,
  createElement,
  useContext,
  useEffect,
  type ReactNode,
} from "react";
import { flushSync } from "react-dom";
import {
  QueryClientProvider,
  replaceEqualDeep,
  type QueryClient,
} from "@tanstack/react-query";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { resetNegotiatedManifests } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { FakeStreamClient } from "@traycer-clients/shared/host-transport/__testing__/fake-stream-client";
import type { SchemaVersion } from "@traycer/protocol/framework/versioned-stream-rpc";
import type {
  HostNotificationsCloudFeedRow,
  HostNotificationsIndicatorState,
  HostNotificationsIndicatorStateResponse,
  HostNotificationsCopyDeltaFrameV19,
} from "@traycer/protocol/host/notifications/contracts";
import { HOST_NOTIFICATIONS_INDICATOR_BATCH_CAP } from "@traycer/protocol/host/notifications/contracts";
import { ChatIndicatorHostScopes } from "@/components/notifications/chat-indicator-host-scopes";
import { SurfacePresentationBoundary } from "@/components/layout/surface-presentation-boundary";
import { chatIndicatorHostScopes } from "@/lib/notifications/chat-indicator-scopes";
import {
  useNotificationIndicatorsSnapshot,
  useSurfaceNotificationIndicatorState,
} from "@/components/notifications/notification-indicator-context";
import { ChatIndicatorAttestedContext } from "@/components/notifications/chat-indicator-fresh-hosts-context";
import { NotificationIndicatorsProvider } from "@/components/notifications/notification-indicators-provider";
import {
  NotificationIndicatorAccumulator,
  type SurfaceNotificationIndicators,
} from "@/stores/notifications/notification-indicator-state";
import * as hostQueries from "@/hooks/host/use-host-queries";
import * as indicatorQueryUtils from "@/hooks/notifications/indicator-query-utils";
import * as fleetIndicators from "@/hooks/notifications/use-fleet-notification-indicators";
import { useCloudNotificationsStore } from "@/stores/notifications/cloud-notifications-store";
import { clearNotificationIndicatorCaches } from "@/lib/notifications/notification-indicator-cache";
import { queryKeys, notificationsQueryKeys } from "@/lib/query-keys";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import { createHostReconnectEngine } from "@traycer-clients/shared/host-client/host-connection-reconnect-engine";
import {
  __resetHostNotificationsStoreForTests,
  openHostNotificationsStream,
  useHostNotificationsStore,
  type HostNotificationsCloudLane,
} from "@/stores/notifications/host-notifications-store";
import { useNotificationIndicatorsWithFreshness } from "@/hooks/notifications/use-notification-indicators-query";
import { useHostNotificationIndicators } from "@/hooks/notifications/use-host-notification-indicators-query";
import { indicatorRequests } from "@/hooks/notifications/use-host-notification-indicators-query";
import {
  clientsByHostId,
  feedMode,
  heldIndicatorRead,
  HOST_A,
  HOST_B,
  indicatorReadBehavior,
  observedDirectories,
  servingHost,
} from "./chat-indicator-host-scopes-state";
import {
  createHarness,
  createHarnessForHosts,
  fetchesSettled,
  lit,
  primeChatQueries,
  type Harness,
} from "./chat-indicator-host-scopes-fixture";
import { Probe } from "./chat-indicator-host-scopes-probe";

/**
 * The multi-host indicator fan-out, driven through real `HostClient`s over
 * `MockHostMessenger` so "which host was asked about which chat" is OBSERVED on
 * the wire rather than asserted against a spy's shape.
 *
 * Only the client resolver is stubbed - `useHostClientForHostId` reaches the
 * live host runtime binding, which no provider publishes in jsdom.
 */

type CopyDeltaRow = HostNotificationsCopyDeltaFrameV19["rows"][number];

vi.mock("@/lib/host", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/host")>();
  const state = await import("./chat-indicator-host-scopes-state");
  return { ...actual, useHostBinding: state.fixtureHostBinding };
});
vi.mock("@/hooks/host/use-host-directory-reading", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/hooks/host/use-host-directory-reading")
    >();
  const state = await import("./chat-indicator-host-scopes-state");
  return { ...actual, useHostDirectoryReading: state.fixtureDirectoryReading };
});
vi.mock("@/hooks/host/use-host-client-for-host-id", async () => {
  const state = await import("./chat-indicator-host-scopes-state");
  return { useHostClientForHostId: state.fixtureClientForHostId };
});

vi.mock("@/hooks/host/use-notifications-serving-host-entry", async () => {
  const state = await import("./chat-indicator-host-scopes-state");
  return {
    useNotificationsServingHostId: () => state.servingHost.value,
    useNotificationsServingHost: () => {
      const hostId = state.servingHost.value;
      const entry = hostId === null ? null : state.entryForHostId(hostId);
      return {
        computer: entry,
        entry,
        cloudOnly: false,
        local: hostId === state.HOST_A,
      };
    },
  };
});

vi.mock("@/lib/notifications/notification-feed-mode", async (importActual) => {
  // Spread the real module: production reads the PARTITIONED_* floor constants
  // from here, and a factory that returns only the two hooks makes every one of
  // them a missing export - which surfaces as a failed RPC, not as a mock error.
  const actual =
    await importActual<
      typeof import("@/lib/notifications/notification-feed-mode")
    >();
  const state = await import("./chat-indicator-host-scopes-state");
  return {
    ...actual,
    useNotificationFeedMode: () => state.feedMode.value,
    useNotificationFeedModeSettling: () => false,
  };
});

vi.mock("sonner", () => ({
  toast: { error: vi.fn(), success: vi.fn() },
}));

vi.mock("@tanstack/react-query", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@tanstack/react-query")>();
  return {
    ...actual,
    replaceEqualDeep: vi.fn(actual.replaceEqualDeep),
  };
});

/** Walks plain objects and arrays only; class instances own their own graph. */
function reachesAny(root: unknown, targets: ReadonlySet<unknown>): boolean {
  const seen = new Set<unknown>();
  const pending: unknown[] = [root];
  while (pending.length > 0) {
    const value = pending.pop();
    if (typeof value !== "object" || value === null) continue;
    if (targets.has(value)) return true;
    if (seen.has(value)) continue;
    seen.add(value);
    if (Array.isArray(value)) {
      const items: readonly unknown[] = value;
      pending.push(...items);
      continue;
    }
    const prototype: unknown = Object.getPrototypeOf(value);
    if (prototype === Object.prototype || prototype === null) {
      const fields: readonly unknown[] = Object.values(value);
      pending.push(...fields);
    }
  }
  return false;
}

function FoldRenderProbe(props: {
  readonly hostId: string;
  readonly chatId: string;
  readonly renders: number[];
}): ReactNode {
  props.renders.push(1);
  const state = useSurfaceNotificationIndicatorState(
    { epicId: "epic-1", chatId: props.chatId },
    props.hostId,
  );
  return (
    <span data-testid={`fold-${props.hostId}-${props.chatId}`}>
      {state.unreadFailure ? "failure" : "none"}
    </span>
  );
}

function FoldReferenceProbe(props: {
  readonly reads: Array<{
    readonly displayed: SurfaceNotificationIndicators;
    readonly attested: SurfaceNotificationIndicators;
  }>;
}): ReactNode {
  const displayed = useNotificationIndicatorsSnapshot();
  const attested = useContext(ChatIndicatorAttestedContext);
  useEffect(() => {
    props.reads.push({ displayed, attested });
  }, [props.reads, displayed, attested]);
  return null;
}

function HostScopeSurface(props: {
  readonly client: QueryClient;
  readonly visible: boolean;
  readonly freshnessMode: "base" | "activity";
  readonly tabs: ReadonlyArray<{
    readonly hostId: string;
    readonly chatId: string;
  }>;
  readonly children: ReactNode;
}): ReactNode {
  const scopes = chatIndicatorHostScopes(props.tabs);
  return (
    <QueryClientProvider client={props.client}>
      <SurfacePresentationBoundary
        visible={props.visible}
        focused={props.visible}
      >
        <div hidden={!props.visible}>
          <ChatIndicatorHostScopes
            freshnessMode={props.freshnessMode}
            scopes={scopes}
          >
            {props.children}
          </ChatIndicatorHostScopes>
        </div>
      </SurfacePresentationBoundary>
    </QueryClientProvider>
  );
}

function StrictActivitySurface(props: {
  readonly client: QueryClient;
  readonly lifecycle: string[];
  readonly tabs: ReadonlyArray<{
    readonly hostId: string;
    readonly chatId: string;
  }>;
}): ReactNode {
  return (
    <QueryClientProvider client={props.client}>
      <StrictActivityLifecycle events={props.lifecycle} />
      <ChatIndicatorHostScopes
        freshnessMode="activity"
        scopes={chatIndicatorHostScopes(props.tabs)}
      >
        {props.tabs.map((tab) => (
          <Probe
            key={`${tab.hostId}:${tab.chatId}`}
            hostId={tab.hostId}
            chatId={tab.chatId}
          />
        ))}
      </ChatIndicatorHostScopes>
    </QueryClientProvider>
  );
}

function StrictActivityLifecycle(props: { readonly events: string[] }): null {
  useEffect(() => {
    props.events.push("setup");
    return () => {
      props.events.push("cleanup");
    };
  }, [props.events]);
  return null;
}

function PersistentChild(props: { readonly mounts: number[] }): ReactNode {
  useEffect(() => {
    props.mounts.push(1);
    return () => {
      props.mounts.push(-1);
    };
  }, [props.mounts]);
  return <span data-testid="persistent-child">mounted</span>;
}

function AttestedProbe(props: {
  readonly testId: string;
  readonly hostId: string;
  readonly chatId: string;
}): ReactNode {
  const attested = useContext(ChatIndicatorAttestedContext);
  const state = attested.byOriginHostId?.[props.hostId]?.chats[props.chatId];
  return (
    <span data-testid={props.testId}>
      {state?.unreadFailure ? "failure" : "none"}
    </span>
  );
}

function HostPositiveProbe(props: {
  readonly testId: string;
  readonly hostId: string;
  readonly chatId: string;
}): ReactNode {
  const indicators = useNotificationIndicatorsWithFreshness({
    hostId: props.hostId,
    epicIds: [],
    chatIds: [props.chatId],
    enabled: true,
  });
  const state =
    indicators.hostPositiveIndicators.byOriginHostId?.[props.hostId]?.chats[
      props.chatId
    ];
  return (
    <span data-testid={props.testId}>
      {state?.unreadFailure ? "failure" : "none"}
    </span>
  );
}

function SingleHostQueryProbe(props: {
  readonly hostId: string;
  readonly chatId: string;
}): ReactNode {
  const result = useHostNotificationIndicators({
    hostId: props.hostId,
    epicIds: [],
    chatIds: [props.chatId],
    enabled: true,
    freshnessMode: "base",
  });
  const displayed = result.data;
  return (
    <span data-testid="single-query">
      {displayed.chats[props.chatId]?.pendingApproval ? "approval" : "none"}
    </span>
  );
}

class NegotiatedCopyDeltaClient extends FakeStreamClient {
  override getMethodSchemaVersion(): SchemaVersion {
    return { major: 1, minor: 9 };
  }
}

function openCopyDeltaStream(
  kind: "notificationHost" | "otherOrigin",
  hostId: string,
  rows: ReadonlyArray<CopyDeltaRow>,
): () => void {
  const client = new NegotiatedCopyDeltaClient(true);
  const lane: HostNotificationsCloudLane = {
    serving: () => false,
    copyVersion: () => 7,
    subscribe: () => () => undefined,
  };
  const close = openHostNotificationsStream(
    createHostReconnectEngine(),
    client,
    null,
    {
      windowId: `indicator-delta-${hostId}`,
      now: () => 123,
      displayChannelEmission: () => undefined,
      onFeedFrame: () => undefined,
      onPresenceChanged: () => undefined,
      onStreamOpened: () => undefined,
      cloudLane: lane,
      role:
        kind === "otherOrigin"
          ? { kind, hostId, onNotServed: () => undefined }
          : { kind, hostId },
    },
  );
  client.sessions[0].emit(
    {
      kind: "copyDelta",
      hasBinaryPayload: false,
      rows: [...rows],
      patches: [],
      hiddenIds: [],
      copyVersion: 7,
    },
    null,
  );
  return close;
}

function deltaFailure(id: string, chatId: string): CopyDeltaRow {
  return {
    id,
    updatedAt: 20,
    readAt: null,
    kind: "agent.stopped",
    sourceRef: id,
    severity: "failure",
    outcome: "errored",
    epicId: "epic-1",
    chatId,
    payload: { kind: "chat", epicId: "epic-1", chatId, outcome: "errored" },
  };
}

function resolvedApprovalRow(input: {
  readonly entryId: string;
  readonly originHostId: string;
  readonly chatId: string;
}): HostNotificationsCloudFeedRow {
  return {
    entryId: input.entryId,
    originHostId: input.originHostId,
    coalesceKey: `approval.requested:${input.chatId}`,
    entry: {
      id: input.entryId,
      updatedAt: 1_100,
      readAt: null,
      kind: "approval.requested",
      sourceRef: input.entryId,
      severity: "needs_action",
      outcome: null,
      resolvedAt: 1_200,
      epicId: "epic-1",
      chatId: input.chatId,
      payload: {
        kind: "approval",
        epicId: "epic-1",
        chatId: input.chatId,
        approvalId: input.entryId,
      },
    },
    presentation: { epicTitle: "Epic", chatTitle: "Chat" },
  };
}

function EpicProbe(): ReactNode {
  const state = useSurfaceNotificationIndicatorState(
    { epicId: "epic-1" },
    null,
  );
  return (
    <span data-testid="probe-epic-1">{state.unreadDone ? "done" : ""}</span>
  );
}

/** The inherited epic's unread count as the aggregate holds it. */
function EpicCountProbe(): ReactNode {
  const indicators = useNotificationIndicatorsSnapshot();
  return (
    <span data-testid="probe-epic-1-count">
      {String(indicators.epics["epic-1"].unreadCount)}
    </span>
  );
}

function renderStrip(
  harness: Harness,
  tabs: ReadonlyArray<{ readonly hostId: string; readonly chatId: string }>,
  onCommit: (() => void) | undefined,
): void {
  render(
    createElement(
      QueryClientProvider,
      { client: harness.queryClient },
      <Profiler id="chat-indicators" onRender={() => onCommit?.()}>
        <ChatIndicatorHostScopes
          freshnessMode="base"
          scopes={chatIndicatorHostScopes(tabs)}
        >
          {tabs.map((tab) => (
            <Probe
              key={`${tab.hostId}:${tab.chatId}`}
              hostId={tab.hostId}
              chatId={tab.chatId}
            />
          ))}
        </ChatIndicatorHostScopes>
      </Profiler>,
    ),
  );
}

function renderDefaultStrip(
  harness: Harness,
  tabs: ReadonlyArray<{ readonly hostId: string; readonly chatId: string }>,
): void {
  renderStrip(harness, tabs, undefined);
}

function renderSparseStrip(
  harness: Harness,
  allTabs: ReadonlyArray<{ readonly hostId: string; readonly chatId: string }>,
  visibleTabs: ReadonlyArray<{
    readonly hostId: string;
    readonly chatId: string;
  }>,
  onCommit: () => void,
): void {
  render(
    createElement(
      QueryClientProvider,
      { client: harness.queryClient },
      <Profiler id="chat-indicators-large" onRender={() => onCommit()}>
        <ChatIndicatorHostScopes
          freshnessMode="base"
          scopes={chatIndicatorHostScopes(allTabs)}
        >
          {visibleTabs.map((tab) => (
            <Probe
              key={`${tab.hostId}:${tab.chatId}`}
              hostId={tab.hostId}
              chatId={tab.chatId}
            />
          ))}
        </ChatIndicatorHostScopes>
      </Profiler>,
    ),
  );
}

/**
 * An unread, unresolved approval the cloud snapshot attributes to `originHostId`
 * - the row a cloud-mode probe must light `pendingApproval` from.
 */
function cloudApprovalRow(input: {
  readonly entryId: string;
  readonly originHostId: string;
  readonly chatId: string;
  readonly epicId?: string;
}): HostNotificationsCloudFeedRow {
  const epicId = input.epicId ?? "epic-1";
  return {
    entryId: input.entryId,
    originHostId: input.originHostId,
    coalesceKey: `approval.requested:${input.chatId}`,
    entry: {
      id: input.entryId,
      updatedAt: 1_100,
      readAt: null,
      kind: "approval.requested",
      sourceRef: input.entryId,
      severity: "needs_action",
      outcome: null,
      resolvedAt: null,
      epicId,
      chatId: input.chatId,
      payload: {
        kind: "approval",
        epicId,
        chatId: input.chatId,
        approvalId: input.entryId,
      },
    },
    presentation: { epicTitle: "Epic", chatTitle: "Chat" },
  };
}

afterEach(() => {
  vi.restoreAllMocks();
  cleanup();
  feedMode.value = "local";
  servingHost.value = null;
  clientsByHostId.value = new Map();
  observedDirectories.value = [];
  useAuthStore.setState(useAuthStore.getInitialState(), true);
  useCloudNotificationsStore.setState(
    useCloudNotificationsStore.getInitialState(),
    true,
  );
  __resetHostNotificationsStoreForTests();
  indicatorReadBehavior.hostId = null;
  indicatorReadBehavior.mode = "normal";
  heldIndicatorRead.hostId = null;
  heldIndicatorRead.answer = null;
  useSelectionAuthorityStore.setState({ leases: [] });
  resetNegotiatedManifests();
});

describe("ChatIndicatorHostScopes", () => {
  it("does not duplicate the same whitelist for two unresolved owners", async () => {
    const hostIds = ["unresolved-scope-a", "unresolved-scope-b"];
    const harness = createHarnessForHosts([], []);
    const tabs = hostIds.map((hostId) => ({
      hostId,
      chatId: "shared-whitelist-chat",
    }));
    render(
      <HostScopeSurface
        client={harness.queryClient}
        visible
        freshnessMode="base"
        tabs={tabs}
      >
        {tabs.map((tab) => (
          <Probe key={tab.hostId} hostId={tab.hostId} chatId={tab.chatId} />
        ))}
      </HostScopeSurface>,
    );
    await waitFor(() => {
      expect(harness.queryClient.isFetching()).toBe(0);
      expect(harness.queryClient.getQueryCache().findAll()).toHaveLength(0);
    });
    expect(harness.hosts.size).toBe(0);
  });

  // The burst's time budget is `chat-indicator-host-scopes-burst.measure.ts`.
  it("commits a 500-update observer burst as often as a single update", async () => {
    const hostIds = Array.from(
      { length: 500 },
      (_unused, index) => `burst500-host-${String(index).padStart(3, "0")}`,
    );
    const tabs = hostIds.map((hostId, index) => ({
      hostId,
      chatId: `burst500-chat-${String(index).padStart(3, "0")}`,
    }));
    const harness = createHarnessForHosts([], hostIds);
    for (const tab of tabs)
      primeChatQueries(harness.queryClient, tab.hostId, [tab.chatId]);
    const commits: number[] = [];
    render(
      <QueryClientProvider client={harness.queryClient}>
        <Profiler id="burst500" onRender={() => commits.push(1)}>
          <ChatIndicatorHostScopes
            freshnessMode="base"
            scopes={chatIndicatorHostScopes(tabs)}
          >
            {tabs.map((tab) => (
              <Probe key={tab.hostId} hostId={tab.hostId} chatId={tab.chatId} />
            ))}
          </ChatIndicatorHostScopes>
        </Profiler>
      </QueryClientProvider>,
    );
    await act(async () => {
      await fetchesSettled(harness.queryClient);
    });
    const keys = tabs.map((tab) => [
      ...queryKeys.hostMethod(
        tab.hostId,
        "host.notifications.indicatorState",
        indicatorRequests([], [tab.chatId], {}, undefined)[0],
      ),
      notificationsQueryKeys.indicatorIdentity("user-a"),
    ]);
    const answer = (
      chatId: string,
      flags: Partial<HostNotificationsIndicatorState>,
    ) => ({
      epics: {},
      chats: { [chatId]: lit(flags) },
      complete: true,
    });
    const probeText = (index: number) =>
      screen.getByTestId(`probe-${tabs[index].hostId}-${tabs[index].chatId}`)
        .textContent;

    const beforeSingle = commits.length;
    act(() => {
      harness.queryClient.setQueryData(
        keys[0],
        answer(tabs[0].chatId, { unreadFailure: true }),
      );
    });
    await waitFor(() => expect(probeText(0)).toBe("failure"));
    const singleUpdateCommits = commits.length - beforeSingle;

    const beforeBurst = commits.length;
    act(() => {
      tabs.forEach((tab, index) => {
        harness.queryClient.setQueryData(
          keys[index],
          answer(tab.chatId, { pendingApproval: true }),
        );
      });
    });
    await waitFor(() => {
      expect(probeText(0)).toBe("approval");
      expect(probeText(tabs.length - 1)).toBe("approval");
    });
    expect(singleUpdateCommits).toBeGreaterThan(0);
    expect(commits.length - beforeBurst).toBe(singleUpdateCommits);
  });

  it("keeps unaffected host query options on their own owner slices", async () => {
    const hostIds = Array.from(
      { length: 54 },
      (_unused, index) => `owner-slice-host-${String(index).padStart(3, "0")}`,
    );
    const tabs = Array.from({ length: 4004 }, (_unused, index) => ({
      hostId: hostIds[index % hostIds.length],
      chatId: `owner-slice-chat-${String(index).padStart(5, "0")}`,
    }));
    let currentOwnerValues: Record<string, string> = Object.fromEntries(
      tabs.map((tab) => [tab.chatId, `epic-${tab.hostId}`]),
    );
    // One counter per owner-map generation, plus one across all of them.
    const generations: Array<{ total: number; readonly ids: Set<string> }> = [];
    let readsOfAnyGeneration = 0;
    const makeOwners = (
      values: Record<string, string>,
    ): Readonly<Record<string, string>> => {
      const reads = { total: 0, ids: new Set<string>() };
      generations.push(reads);
      return new Proxy(values, {
        getOwnPropertyDescriptor(target, property) {
          if (typeof property === "string") {
            reads.total += 1;
            reads.ids.add(property);
            readsOfAnyGeneration += 1;
          }
          return Reflect.getOwnPropertyDescriptor(target, property);
        },
      });
    };
    const expectEachChatReadOnce = (generation: number) => {
      expect(generations[generation].ids.size).toBe(tabs.length);
      expect(generations[generation].total).toBe(tabs.length);
    };
    let owners = makeOwners(currentOwnerValues);
    let scopes = chatIndicatorHostScopes(tabs);
    const harness = createHarnessForHosts([], hostIds);
    for (const hostId of hostIds) {
      primeChatQueries(
        harness.queryClient,
        hostId,
        tabs.filter((tab) => tab.hostId === hostId).map((tab) => tab.chatId),
      );
    }
    const firstHostId = hostIds[0];
    const firstTab = tabs[0];
    const ownerMaps: object[] = [currentOwnerValues, owners];
    const optionsSpy = vi.spyOn(hostQueries, "hostQueryOptions");
    const fleetSpy = vi.spyOn(
      fleetIndicators,
      "useFleetNotificationIndicators",
    );
    const latestOptions = (hostId: string) => {
      for (let call = optionsSpy.mock.calls.length - 1; call >= 0; call -= 1) {
        if (optionsSpy.mock.calls[call][2].readiness.hostId === hostId) {
          return optionsSpy.mock.calls[call];
        }
      }
      throw new Error(`No query options were built for ${hostId}`);
    };
    const optionBuilds = (hostId: string) =>
      optionsSpy.mock.calls.filter(
        (call) => call[2].readiness.hostId === hostId,
      ).length;
    const latestFleetHost = (hostId: string) => {
      const result = fleetSpy.mock.results.at(-1);
      if (result?.type !== "return")
        throw new Error("The fleet did not render");
      const host = result.value.find((entry) => entry.hostId === hostId);
      if (host === undefined) throw new Error(`The fleet omitted ${hostId}`);
      return host;
    };
    const tree = () => (
      <QueryClientProvider client={harness.queryClient}>
        <ChatIndicatorHostScopes
          freshnessMode="base"
          scopes={scopes}
          chatEpicIds={owners}
        >
          <Probe hostId={firstHostId} chatId={firstTab.chatId} />
        </ChatIndicatorHostScopes>
      </QueryClientProvider>
    );
    const view = render(tree());
    await act(async () => {
      await fetchesSettled(harness.queryClient);
    });
    expectEachChatReadOnce(0);
    const buildCounts = new Map(
      hostIds.map((hostId) => [hostId, optionBuilds(hostId)]),
    );
    const requestSlicesByHost = new Map(
      hostIds.map((hostId) => [hostId, latestOptions(hostId)[0].requests]),
    );
    const chatIdsByHost = new Map(
      hostIds.map((hostId) => [hostId, latestFleetHost(hostId).chatIds]),
    );

    for (let index = 0; index < hostIds.length; index += 1) {
      const hostId = hostIds[index];
      const chatId = `owner-slice-added-${String(index).padStart(3, "0")}`;
      const earlierTotals = generations.map((reads) => reads.total);
      currentOwnerValues = {
        ...currentOwnerValues,
        [chatId]: `epic-${hostId}`,
      };
      owners = makeOwners(currentOwnerValues);
      ownerMaps.push(currentOwnerValues, owners);
      tabs.push({ hostId, chatId });
      scopes = chatIndicatorHostScopes(tabs);
      const previousRequests = harness.hosts.get(hostId)?.asked.length ?? 0;
      view.rerender(tree());
      await act(async () => {
        await fetchesSettled(harness.queryClient);
      });
      expect(harness.hosts.get(hostId)?.asked.length).toBeGreaterThan(
        previousRequests,
      );
      expectEachChatReadOnce(index + 1);
      expect(generations[index + 1].ids.has(chatId)).toBe(true);
      expect(
        generations.slice(0, earlierTotals.length).map((reads) => reads.total),
      ).toEqual(earlierTotals);
      expect(latestOptions(hostId)[0].requests).not.toBe(
        requestSlicesByHost.get(hostId),
      );
      expect(latestFleetHost(hostId).chatIds).toContain(chatId);
      for (const otherHostId of hostIds) {
        if (otherHostId === hostId) continue;
        expect(optionBuilds(otherHostId)).toBe(buildCounts.get(otherHostId));
        expect(latestOptions(otherHostId)[0].requests).toBe(
          requestSlicesByHost.get(otherHostId),
        );
        expect(latestFleetHost(otherHostId).chatIds).toBe(
          chatIdsByHost.get(otherHostId),
        );
      }
      buildCounts.set(hostId, optionBuilds(hostId));
      requestSlicesByHost.set(hostId, latestOptions(hostId)[0].requests);
      chatIdsByHost.set(hostId, latestFleetHost(hostId).chatIds);

      const readsBeforeUnchangedRender = readsOfAnyGeneration;
      view.rerender(tree());
      expect(readsOfAnyGeneration).toBe(readsBeforeUnchangedRender);
    }

    // What the fleet returns, and every per-host slice its query options were
    // built from, is derived data: no owner-map generation and no directory
    // array is reachable from it.
    const inputs = new Set<unknown>([
      ...ownerMaps,
      ...observedDirectories.value,
    ]);
    expect(observedDirectories.value.length).toBeGreaterThan(hostIds.length);
    for (const hostId of hostIds) {
      const [args, request, readiness] = latestOptions(hostId);
      expect(
        reachesAny([latestFleetHost(hostId), args, request, readiness], inputs),
      ).toBe(false);
    }
  });

  it("does not ask a dead host, and asks it again once its lease recovers", async () => {
    useSelectionAuthorityStore.setState({
      leases: [
        { hostId: HOST_A, status: "ready", dead: null },
        { hostId: HOST_B, status: "dead", dead: { reason: "offline" } },
      ],
    });
    const harness = createHarness([
      [HOST_A, { "chat-a": lit({ pendingApproval: true }) }],
      [HOST_B, { "chat-b": lit({ pendingApproval: true }) }],
    ]);

    renderDefaultStrip(harness, [
      { hostId: HOST_A, chatId: "chat-a" },
      { hostId: HOST_B, chatId: "chat-b" },
    ]);

    // The live host's answer landing is the sync point: by then the dead
    // host's read has had every chance to be issued and none was.
    await waitFor(() => {
      expect(harness.hosts.get(HOST_A)?.asked).toEqual([["chat-a"]]);
    });
    expect(harness.hosts.get(HOST_B)?.asked).toEqual([]);
    expect(screen.getByTestId(`probe-${HOST_B}-chat-b`).textContent).toBe("");

    act(() => {
      useSelectionAuthorityStore.setState({
        leases: [
          { hostId: HOST_A, status: "ready", dead: null },
          { hostId: HOST_B, status: "ready", dead: null },
        ],
      });
    });

    // Recovery re-enables the read with no user gesture, and the dot lights.
    await waitFor(() => {
      expect(harness.hosts.get(HOST_B)?.asked).toEqual([["chat-b"]]);
      expect(screen.getByTestId(`probe-${HOST_B}-chat-b`).textContent).toBe(
        "approval",
      );
    });
  });

  // Owner ruling: when a computer joins or leaves, the other computers do not
  // re-check their dots; their usual refresh triggers still apply.
  it("does not re-ask a surviving computer when an earlier-sorted one joins or leaves", async () => {
    const joiner = { hostId: "join-host-a", chatId: "join-chat-a" };
    const survivor = { hostId: "join-host-b", chatId: "join-chat-b" };
    const harness = createHarnessForHosts(
      [
        [joiner.hostId, { [joiner.chatId]: lit({ pendingApproval: true }) }],
        [survivor.hostId, { [survivor.chatId]: lit({ unreadFailure: true }) }],
      ],
      [joiner.hostId, survivor.hostId],
    );
    const surface = (
      tabs: ReadonlyArray<{ readonly hostId: string; readonly chatId: string }>,
    ) => (
      <HostScopeSurface
        client={harness.queryClient}
        visible
        freshnessMode="activity"
        tabs={tabs}
      >
        {tabs.map((tab) => (
          <Probe key={tab.hostId} hostId={tab.hostId} chatId={tab.chatId} />
        ))}
      </HostScopeSurface>
    );
    const survivorDot = () =>
      screen.getByTestId(`probe-${survivor.hostId}-${survivor.chatId}`)
        .textContent;

    const view = render(surface([survivor]));
    await waitFor(() => {
      expect(harness.queryClient.isFetching()).toBe(0);
      expect(survivorDot()).toBe("failure");
    });
    expect(harness.hosts.get(survivor.hostId)?.asked).toEqual([
      [survivor.chatId],
    ]);

    view.rerender(surface([joiner, survivor]));
    await waitFor(() => {
      expect(harness.queryClient.isFetching()).toBe(0);
      expect(
        screen.getByTestId(`probe-${joiner.hostId}-${joiner.chatId}`)
          .textContent,
      ).toBe("approval");
    });
    expect(harness.hosts.get(joiner.hostId)?.asked).toEqual([[joiner.chatId]]);
    expect(harness.hosts.get(survivor.hostId)?.asked).toEqual([
      [survivor.chatId],
    ]);

    // A re-check would start its fetch in the commit that drops the joiner.
    view.rerender(surface([survivor]));
    expect(harness.queryClient.isFetching()).toBe(0);
    expect(harness.hosts.get(survivor.hostId)?.asked).toEqual([
      [survivor.chatId],
    ]);
    expect(survivorDot()).toBe("failure");
  });

  it("runs the attested fold for status changes and both folds for data changes", async () => {
    const [firstHostId, lastHostId] = [HOST_A, HOST_B].sort();
    const firstChatId = "status-chat-first";
    const lastChatId = "status-chat-last";
    const harness = createHarness([
      [firstHostId, { [firstChatId]: lit({ unreadFailure: true }) }],
      [lastHostId, { [lastChatId]: lit({ unreadFailure: true }) }],
    ]);
    const tabs = [
      { hostId: firstHostId, chatId: firstChatId },
      { hostId: lastHostId, chatId: lastChatId },
    ];
    const queryOptions = vi.spyOn(hostQueries, "hostQueryOptions");
    const responseMerges = vi.spyOn(
      indicatorQueryUtils,
      "mergeIndicatorResponses",
    );
    const foldSnapshots = vi.spyOn(
      NotificationIndicatorAccumulator.prototype,
      "snapshot",
    );
    const foldRenders: number[] = [];
    const foldReferences: Array<{
      readonly displayed: SurfaceNotificationIndicators;
      readonly attested: SurfaceNotificationIndicators;
    }> = [];
    render(
      <QueryClientProvider client={harness.queryClient}>
        <ChatIndicatorHostScopes
          freshnessMode="base"
          scopes={chatIndicatorHostScopes(tabs)}
        >
          <FoldRenderProbe
            hostId={firstHostId}
            chatId={firstChatId}
            renders={foldRenders}
          />
          <FoldRenderProbe
            hostId={lastHostId}
            chatId={lastChatId}
            renders={foldRenders}
          />
          <AttestedProbe
            testId="status-attested-a"
            hostId={firstHostId}
            chatId={firstChatId}
          />
          <AttestedProbe
            testId="status-attested-b"
            hostId={lastHostId}
            chatId={lastChatId}
          />
          <FoldReferenceProbe reads={foldReferences} />
        </ChatIndicatorHostScopes>
      </QueryClientProvider>,
    );

    await waitFor(() => {
      expect(harness.hosts.get(firstHostId)?.asked).toEqual([[firstChatId]]);
      expect(harness.hosts.get(lastHostId)?.asked).toEqual([[lastChatId]]);
      expect(screen.getByTestId("status-attested-a").textContent).toBe(
        "failure",
      );
      expect(screen.getByTestId("status-attested-b").textContent).toBe(
        "failure",
      );
    });

    const lastKey = [
      ...queryKeys.hostMethod(lastHostId, "host.notifications.indicatorState", {
        epicIds: [],
        chatIds: [lastChatId],
      }),
      notificationsQueryKeys.indicatorIdentity("user-a"),
    ];
    const firstKey = [
      ...queryKeys.hostMethod(
        firstHostId,
        "host.notifications.indicatorState",
        { epicIds: [], chatIds: [firstChatId] },
      ),
      notificationsQueryKeys.indicatorIdentity("user-a"),
    ];
    const lastQuery = harness.queryClient
      .getQueryCache()
      .find({ queryKey: lastKey });
    const firstQuery = harness.queryClient
      .getQueryCache()
      .find({ queryKey: firstKey });
    if (lastQuery === undefined || firstQuery === undefined) {
      throw new Error("The owner query keys were not mounted");
    }
    const firstQueryKey = firstQuery.queryKey;
    const firstOptions = firstQuery.options;
    const firstData = firstQuery.state.data;
    const settledFoldRenders = foldRenders.length;
    const settledDisplayedReference = foldReferences.at(-1)?.displayed;
    const firstOptionBuilds = queryOptions.mock.calls.filter(
      (call) => call[2].readiness.hostId === firstHostId,
    ).length;
    const firstResponseMerges = responseMerges.mock.calls.filter((call) =>
      call[0].some((response) =>
        Object.hasOwn(response?.chats ?? {}, firstChatId),
      ),
    ).length;
    const beforeStaleFoldSnapshots = foldSnapshots.mock.results.length;

    await act(async () => {
      await harness.queryClient.invalidateQueries({
        queryKey: lastKey,
        exact: true,
        refetchType: "none",
      });
    });
    await waitFor(() => {
      expect(screen.getByTestId("status-attested-a").textContent).toBe(
        "failure",
      );
      expect(screen.getByTestId("status-attested-b").textContent).toBe("none");
    });
    const staleFoldSnapshots = foldSnapshots.mock.results
      .slice(beforeStaleFoldSnapshots)
      .filter((result) => result.type === "return");
    expect(staleFoldSnapshots).toHaveLength(1);
    expect(staleFoldSnapshots[0]?.value).toBe(foldReferences.at(-1)?.attested);
    expect(foldReferences.at(-1)?.displayed).toBe(settledDisplayedReference);
    expect(foldRenders).toHaveLength(settledFoldRenders);

    indicatorReadBehavior.hostId = lastHostId;
    indicatorReadBehavior.mode = "failed";
    const beforeErrorFoldSnapshots = foldSnapshots.mock.results.length;
    await act(async () => {
      await harness.queryClient.invalidateQueries({
        queryKey: lastKey,
        exact: true,
      });
    });
    await waitFor(() => {
      expect(harness.hosts.get(lastHostId)?.asked).toHaveLength(2);
      expect(lastQuery.state.status).toBe("error");
      expect(screen.getByTestId("status-attested-a").textContent).toBe(
        "failure",
      );
      expect(screen.getByTestId("status-attested-b").textContent).toBe("none");
    });
    expect(foldSnapshots.mock.results).toHaveLength(beforeErrorFoldSnapshots);
    expect(foldReferences.at(-1)?.displayed).toBe(settledDisplayedReference);
    expect(foldRenders).toHaveLength(settledFoldRenders);

    const beforeDataFoldSnapshots = foldSnapshots.mock.results.length;
    act(() => {
      harness.queryClient.setQueryData(lastKey, {
        epics: {},
        chats: { [lastChatId]: lit({}) },
        complete: true,
      });
    });
    await waitFor(() => {
      expect(
        screen.getByTestId(`fold-${lastHostId}-${lastChatId}`).textContent,
      ).toBe("none");
    });
    const dataFoldSnapshots = foldSnapshots.mock.results
      .slice(beforeDataFoldSnapshots)
      .filter((result) => result.type === "return");
    expect(dataFoldSnapshots).toHaveLength(2);
    expect(
      dataFoldSnapshots.some(
        (result) => result.value === foldReferences.at(-1)?.displayed,
      ),
    ).toBe(true);
    expect(
      dataFoldSnapshots.some(
        (result) => result.value === foldReferences.at(-1)?.attested,
      ),
    ).toBe(true);

    expect(
      screen.getByTestId(`fold-${firstHostId}-${firstChatId}`).textContent,
    ).toBe("failure");
    expect(
      screen.getByTestId(`fold-${lastHostId}-${lastChatId}`).textContent,
    ).toBe("none");
    expect(firstQuery.queryKey).toBe(firstQueryKey);
    expect(firstQuery.options).toEqual(firstOptions);
    expect(firstQuery.state.data).toBe(firstData);
    expect(
      queryOptions.mock.calls.filter(
        (call) => call[2].readiness.hostId === firstHostId,
      ),
    ).toHaveLength(firstOptionBuilds);
    expect(
      responseMerges.mock.calls.filter((call) =>
        call[0].some((response) =>
          Object.hasOwn(response?.chats ?? {}, firstChatId),
        ),
      ),
    ).toHaveLength(firstResponseMerges);
    expect(harness.hosts.get(firstHostId)?.asked).toHaveLength(1);
    expect(foldRenders.length).toBeGreaterThan(settledFoldRenders);
  });

  it("skips deep comparisons on add and remove but compares same-size host answers and folded surfaces", async () => {
    const arrivalChatId = "answer-arrival-a";
    const replacementChatId = "answer-replacement-a";
    const tabs = [
      { hostId: HOST_A, chatId: "answer-chat-a" },
      { hostId: HOST_A, chatId: arrivalChatId },
      { hostId: HOST_A, chatId: replacementChatId },
      { hostId: HOST_B, chatId: "answer-chat-b" },
    ];
    const harness = createHarness([
      [HOST_A, { "answer-chat-a": lit({ pendingApproval: true }) }],
      [HOST_B, { "answer-chat-b": lit({ unreadFailure: true }) }],
    ]);
    const answerKey = (hostId: string, chatIds: ReadonlyArray<string>) => {
      const params = indicatorRequests([], chatIds, {}, undefined)[0];
      return [
        ...queryKeys.hostMethod(
          hostId,
          "host.notifications.indicatorState",
          params,
        ),
        notificationsQueryKeys.indicatorIdentity("user-a"),
      ];
    };
    const hostAKey = answerKey(HOST_A, [
      "answer-chat-a",
      arrivalChatId,
      replacementChatId,
    ]);
    const hostBKey = answerKey(HOST_B, ["answer-chat-b"]);
    const reads: Array<{
      readonly displayed: SurfaceNotificationIndicators;
      readonly attested: SurfaceNotificationIndicators;
    }> = [];
    // Only spy on the React Query re-export used by the hook. QueryClient
    // keeps its own structural sharing inside query-core.
    const comparisons = vi.mocked(replaceEqualDeep);
    function chatCount(value: unknown, folded: boolean): number | null {
      if (typeof value !== "object" || value === null) return null;
      if (folded) {
        if (
          !(
            "indicators" in value &&
            "attested" in value &&
            "freshHosts" in value
          )
        )
          return null;
        return chatCount(value.indicators, false);
      }
      if (!("chats" in value && "epics" in value)) return null;
      const chats = value.chats;
      return typeof chats === "object" && chats !== null
        ? Object.keys(chats).length
        : null;
    }
    function expectGuardedComparisons(requireBoth: boolean) {
      for (const folded of [false, true]) {
        const counts = comparisons.mock.calls.flatMap(([left, right]) => {
          const before = chatCount(left, folded);
          const after = chatCount(right, folded);
          return before === null || after === null || left === right
            ? []
            : [[before, after] as const];
        });
        const shape = folded ? "folded surface" : "host answer";
        if (requireBoth) expect(counts.length, shape).toBeGreaterThan(0);
        for (const [before, after] of counts) expect(after, shape).toBe(before);
      }
    }
    render(
      <QueryClientProvider client={harness.queryClient}>
        <ChatIndicatorHostScopes
          freshnessMode="base"
          scopes={chatIndicatorHostScopes(tabs)}
        >
          {tabs.map((tab) => (
            <Probe
              key={`${tab.hostId}:${tab.chatId}`}
              hostId={tab.hostId}
              chatId={tab.chatId}
            />
          ))}
          <FoldReferenceProbe reads={reads} />
        </ChatIndicatorHostScopes>
      </QueryClientProvider>,
    );
    await waitFor(() => {
      expect(harness.hosts.get(HOST_A)?.asked).toEqual([
        [arrivalChatId, "answer-chat-a", replacementChatId],
      ]);
      expect(harness.hosts.get(HOST_B)?.asked).toEqual([["answer-chat-b"]]);
      expect(
        screen.getByTestId(`probe-${HOST_A}-answer-chat-a`).textContent,
      ).toBe("approval");
      expect(
        screen.getByTestId(`probe-${HOST_B}-answer-chat-b`).textContent,
      ).toBe("failure");
    });
    const latest = () => {
      const value = reads.at(-1);
      if (value === undefined) throw new Error("No folded answer was read");
      return value;
    };
    const arrivalKey = `probe-${HOST_A}-${arrivalChatId}`;
    const replacementKey = `probe-${HOST_A}-${replacementChatId}`;
    const unchangedHostAnswer = harness.queryClient.getQueryData(hostBKey);
    if (unchangedHostAnswer === undefined)
      throw new Error("The second host answer was not cached");

    comparisons.mockClear();
    act(() => {
      harness.queryClient.setQueryData(hostAKey, {
        epics: {},
        chats: {
          "answer-chat-a": lit({ pendingApproval: true }),
          [arrivalChatId]: lit({ pendingApproval: true }),
        },
        complete: true,
      });
    });
    await waitFor(() => {
      expect(screen.getByTestId(arrivalKey).textContent).toBe("approval");
    });
    expectGuardedComparisons(false);

    const beforeReplacement = latest().displayed;
    if (beforeReplacement.byOriginHostId?.[HOST_B] === undefined)
      throw new Error("The second host answer was not folded");
    comparisons.mockClear();
    act(() => {
      harness.queryClient.setQueryData(hostAKey, {
        epics: {},
        chats: {
          "answer-chat-a": lit({ pendingApproval: true }),
          [replacementChatId]: lit({ pendingApproval: true }),
        },
        complete: true,
      });
    });
    await waitFor(() => {
      expect(
        screen.getByTestId(`probe-${HOST_A}-answer-chat-a`).textContent,
      ).toBe("approval");
      expect(screen.getByTestId(arrivalKey).textContent).toBe("");
      expect(screen.getByTestId(replacementKey).textContent).toBe("approval");
    });
    expect(latest().displayed).not.toBe(beforeReplacement);
    expect(latest().displayed.byOriginHostId?.[HOST_B]).toEqual(
      beforeReplacement.byOriginHostId[HOST_B],
    );
    expect(
      screen.getByTestId(`probe-${HOST_B}-answer-chat-b`).textContent,
    ).toBe("failure");
    expect(harness.queryClient.getQueryData(hostBKey)).toBe(
      unchangedHostAnswer,
    );
    expectGuardedComparisons(true);

    comparisons.mockClear();
    act(() => {
      harness.queryClient.setQueryData(hostAKey, {
        epics: {},
        chats: {
          "answer-chat-a": lit({ pendingApproval: true }),
          [replacementChatId]: lit({ unreadFailure: true }),
        },
        complete: true,
      });
    });
    await waitFor(() => {
      expect(screen.getByTestId(replacementKey).textContent).toBe("failure");
    });
    expectGuardedComparisons(true);

    comparisons.mockClear();
    act(() => {
      harness.queryClient.setQueryData(hostAKey, {
        epics: {},
        chats: { "answer-chat-a": lit({ pendingApproval: true }) },
        complete: true,
      });
    });
    await waitFor(() => {
      expect(screen.getByTestId(replacementKey).textContent).toBe("");
    });
    expectGuardedComparisons(false);
    expect(screen.getByTestId(arrivalKey).textContent).toBe("");
    expect(
      screen.getByTestId(`probe-${HOST_B}-answer-chat-b`).textContent,
    ).toBe("failure");
    comparisons.mockClear();
  });

  it("has no active indicator query for zero scopes and releases the host observer again", async () => {
    const harness = createHarness([
      [HOST_A, { "zero-scope-chat": lit({ pendingApproval: true }) }],
    ]);
    const mounts: number[] = [];
    const empty: Array<{ hostId: string; chatId: string }> = [];
    const one = [{ hostId: HOST_A, chatId: "zero-scope-chat" }];
    const tree = (tabs: typeof empty) => (
      <QueryClientProvider client={harness.queryClient}>
        <ChatIndicatorHostScopes
          freshnessMode="base"
          scopes={chatIndicatorHostScopes(tabs)}
        >
          <PersistentChild mounts={mounts} />
          {tabs.map((tab) => (
            <Probe key={tab.chatId} hostId={tab.hostId} chatId={tab.chatId} />
          ))}
        </ChatIndicatorHostScopes>
      </QueryClientProvider>
    );
    const view = render(tree(empty));
    const queryCache = harness.queryClient.getQueryCache();
    const indicatorQueries = () =>
      queryCache.findAll({
        predicate: (query) =>
          query.queryKey.includes("host.notifications.indicatorState"),
      });
    expect(indicatorQueries()).toHaveLength(0);

    view.rerender(tree(one));
    await waitFor(() => {
      expect(harness.hosts.get(HOST_A)?.asked).toEqual([["zero-scope-chat"]]);
    });

    view.rerender(tree(empty));
    await waitFor(() => {
      expect(
        indicatorQueries().every((query) => query.getObserversCount() === 0),
      ).toBe(true);
      expect(harness.queryClient.isFetching()).toBe(0);
    });
    expect(mounts).toEqual([1]);
    expect(screen.getByTestId("persistent-child").textContent).toBe("mounted");
  });

  it("cancels and reattaches the Activity read during StrictMode effect replay", async () => {
    const harness = createHarness([
      [HOST_A, { "activity-chat": lit({ unreadFailure: true }) }],
    ]);
    indicatorReadBehavior.hostId = HOST_A;
    indicatorReadBehavior.mode = "pending";
    const lifecycle: string[] = [];

    render(
      <StrictMode>
        <StrictActivitySurface
          client={harness.queryClient}
          lifecycle={lifecycle}
          tabs={[{ hostId: HOST_A, chatId: "activity-chat" }]}
        />
      </StrictMode>,
    );

    await waitFor(() => {
      expect(harness.hosts.get(HOST_A)?.asked.length).toBeGreaterThan(0);
      expect(harness.queryClient.isFetching()).toBe(1);
    });
    expect(lifecycle).toEqual(["setup", "cleanup", "setup"]);
    expect(harness.hosts.get(HOST_A)?.asked).toEqual([
      ["activity-chat"],
      ["activity-chat"],
    ]);
    const activityRequests = harness.hosts.get(HOST_A)?.requestIds ?? [];
    expect(activityRequests).toHaveLength(2);
    expect(harness.hosts.get(HOST_A)?.abortedRequestIds).toEqual([
      activityRequests[0],
    ]);
  });

  it("reveals a retained pane from an exact-key cached response after rekey", async () => {
    const harness = createHarness([
      [HOST_A, { "before-rekey": lit({ pendingApproval: true }) }],
    ]);
    const before = [{ hostId: HOST_A, chatId: "before-rekey" }];
    const after = [{ hostId: HOST_A, chatId: "after-rekey" }];
    const tree = (visible: boolean, tabs: typeof before) => (
      <HostScopeSurface
        client={harness.queryClient}
        visible={visible}
        freshnessMode="base"
        tabs={tabs}
      >
        {tabs.map((tab) => (
          <Probe key={tab.chatId} hostId={tab.hostId} chatId={tab.chatId} />
        ))}
      </HostScopeSurface>
    );
    const view = render(tree(true, before));
    await waitFor(() => {
      expect(harness.hosts.get(HOST_A)?.asked).toEqual([["before-rekey"]]);
      expect(
        screen.getByTestId(`probe-${HOST_A}-before-rekey`).textContent,
      ).toBe("approval");
    });

    act(() => {
      view.rerender(tree(false, after));
      harness.queryClient.setQueryData(
        [
          ...queryKeys.hostMethod(HOST_A, "host.notifications.indicatorState", {
            epicIds: [],
            chatIds: ["after-rekey"],
          }),
          notificationsQueryKeys.indicatorIdentity("user-a"),
        ],
        {
          epics: {},
          chats: { "after-rekey": lit({ pendingApproval: true }) },
          complete: true,
        },
      );
    });
    expect(screen.getByTestId(`probe-${HOST_A}-after-rekey`).textContent).toBe(
      "approval",
    );
    flushSync(() => view.rerender(tree(true, after)));

    expect(screen.getByTestId(`probe-${HOST_A}-after-rekey`).textContent).toBe(
      "approval",
    );
  });

  it("reuses one cache entry when a single-host observer and fleet batch ask the same request", async () => {
    const harness = createHarness([
      [HOST_A, { "shared-chat": lit({ pendingApproval: true }) }],
    ]);
    render(
      <QueryClientProvider client={harness.queryClient}>
        <ChatIndicatorHostScopes
          freshnessMode="base"
          scopes={chatIndicatorHostScopes([
            { hostId: HOST_A, chatId: "shared-chat" },
          ])}
        >
          <Probe hostId={HOST_A} chatId="shared-chat" />
          <SingleHostQueryProbe hostId={HOST_A} chatId="shared-chat" />
        </ChatIndicatorHostScopes>
      </QueryClientProvider>,
    );

    await waitFor(() => {
      expect(harness.hosts.get(HOST_A)?.asked).toEqual([["shared-chat"]]);
      expect(
        screen.getByTestId(`probe-${HOST_A}-shared-chat`).textContent,
      ).toBe("approval");
      expect(screen.getByTestId("single-query").textContent).toBe("approval");
    });
  });

  it("keeps a retained hidden surface constant-depth at 54 and 500 hosts", async () => {
    const commitsBySize: number[] = [];
    for (const count of [54, 500]) {
      const hostIds = Array.from(
        { length: count },
        (_unused, index) => `retained-scale-host-${String(index)}`,
      );
      const tabs = hostIds.map((hostId, index) => ({
        hostId,
        chatId: `retained-scale-chat-${String(index)}`,
      }));
      const harness = createHarnessForHosts([], hostIds);
      for (const tab of tabs) {
        primeChatQueries(harness.queryClient, tab.hostId, [tab.chatId]);
      }
      const tree = (visible: boolean, commits: number[]) => (
        <Profiler
          id={`retained-${String(count)}`}
          onRender={() => commits.push(1)}
        >
          <HostScopeSurface
            client={harness.queryClient}
            visible={visible}
            freshnessMode="base"
            tabs={tabs}
          >
            {tabs.map((tab) => (
              <Probe key={tab.hostId} hostId={tab.hostId} chatId={tab.chatId} />
            ))}
          </HostScopeSurface>
        </Profiler>
      );
      const commits: number[] = [];
      const view = render(tree(true, commits));
      const first = tabs[0];
      const params = { epicIds: [], chatIds: [first.chatId] };
      const cacheKey = [
        ...queryKeys.hostMethod(
          first.hostId,
          "host.notifications.indicatorState",
          params,
        ),
        notificationsQueryKeys.indicatorIdentity("user-a"),
      ];
      await waitFor(() => {
        expect(
          screen.getByTestId(`probe-${first.hostId}-${first.chatId}`)
            .textContent,
        ).toBe("");
      });

      view.rerender(tree(false, commits));
      const beforeHiddenUpdate = commits.length;
      act(() => {
        harness.queryClient.setQueryData(cacheKey, {
          epics: {},
          chats: { [first.chatId]: lit({ pendingApproval: true }) },
          complete: true,
        });
      });
      await waitFor(() => {
        expect(
          screen.getByTestId(`probe-${first.hostId}-${first.chatId}`)
            .textContent,
        ).toBe("approval");
      });
      commitsBySize.push(commits.length - beforeHiddenUpdate);
      view.rerender(tree(true, commits));
      cleanup();
    }
    expect(commitsBySize[0]).toBeGreaterThan(0);
    expect(commitsBySize[1]).toBe(commitsBySize[0]);
  });

  it("commits the same real host-layer update count at 1, 52, and 500 hosts", async () => {
    const commitsBySize: number[] = [];
    for (const count of [1, 52, 500]) {
      const hostIds = Array.from(
        { length: count },
        (_unused, index) => `commit-host-${String(index)}`,
      );
      const tabs = Array.from({ length: 8560 }, (_unused, index) => ({
        hostId: hostIds[index % hostIds.length],
        chatId: `commit-chat-${String(index)}`,
      }));
      const visibleTabs = hostIds
        .map((hostId) => tabs.find((tab) => tab.hostId === hostId))
        .filter((tab) => tab !== undefined);
      const harness = createHarnessForHosts([], hostIds);
      for (const hostId of hostIds) {
        primeChatQueries(
          harness.queryClient,
          hostId,
          tabs.filter((tab) => tab.hostId === hostId).map((tab) => tab.chatId),
        );
      }
      const commits: number[] = [];
      renderSparseStrip(harness, tabs, visibleTabs, () => commits.push(1));
      const before = commits.length;
      const firstHostChats = tabs
        .filter((tab) => tab.hostId === hostIds[0])
        .map((tab) => tab.chatId)
        .sort((left, right) => left.localeCompare(right));
      const params = {
        epicIds: [],
        chatIds: firstHostChats.slice(
          0,
          HOST_NOTIFICATIONS_INDICATOR_BATCH_CAP,
        ),
      };
      harness.queryClient.setQueryData(
        [
          ...queryKeys.hostMethod(
            tabs[0].hostId,
            "host.notifications.indicatorState",
            params,
          ),
          notificationsQueryKeys.indicatorIdentity("user-a"),
        ],
        {
          epics: {},
          chats: {
            ...Object.fromEntries(
              params.chatIds.map((chatId) => [chatId, lit({})]),
            ),
            [visibleTabs[0].chatId]: lit({ pendingApproval: true }),
          },
          complete: true,
        },
      );
      await waitFor(() => {
        expect(
          screen.getByTestId(
            `probe-${visibleTabs[0].hostId}-${visibleTabs[0].chatId}`,
          ).textContent,
        ).toBe("approval");
      });
      commitsBySize.push(commits.length - before);
      cleanup();
    }
    expect(commitsBySize).toEqual([
      commitsBySize[0],
      commitsBySize[0],
      commitsBySize[0],
    ]);
  });

  it("asks only the serving host while the cloud feed is not live, and leaves another host's tab to the cloud rows", async () => {
    feedMode.value = "cloud";
    servingHost.value = HOST_A;
    const harness = createHarness([
      [HOST_A, { "chat-a": lit({ pendingApproval: true }) }],
      [HOST_B, { "chat-b": lit({ pendingApproval: true }) }],
    ]);

    renderDefaultStrip(harness, [
      { hostId: HOST_A, chatId: "chat-a" },
      { hostId: HOST_B, chatId: "chat-b" },
    ]);

    await waitFor(() => {
      expect(harness.hosts.get(HOST_A)?.asked).toEqual([["chat-a"]]);
      expect(harness.hosts.get(HOST_B)?.asked).toEqual([]);
      expect(screen.getByTestId(`probe-${HOST_A}-chat-a`).textContent).toBe(
        "approval",
      );
    });
    // Host B's answer would light chat-b, and nothing asks it. With no cloud
    // row for chat-b, that tab stays dark.
    expect(screen.getByTestId(`probe-${HOST_B}-chat-b`).textContent).toBe("");
  });

  it("asks no host while the cloud feed is live, and lights each tab from the cloud rows", async () => {
    feedMode.value = "cloud";
    servingHost.value = HOST_A;
    const harness = createHarness([
      [HOST_A, { "chat-a": lit({ pendingApproval: true }) }],
      [HOST_B, { "chat-b": lit({ unreadFailure: true }) }],
    ]);
    useCloudNotificationsStore.getState().applySnapshot({
      rows: [
        cloudApprovalRow({
          entryId: "entry-b",
          originHostId: HOST_B,
          chatId: "chat-b",
        }),
      ],
      summary: { totalCount: 1, unreadCount: 1, attentionCount: 1 },
      version: 1,
    });

    renderDefaultStrip(harness, [
      { hostId: HOST_A, chatId: "chat-a" },
      { hostId: HOST_B, chatId: "chat-b" },
    ]);

    await waitFor(() => {
      expect(screen.getByTestId(`probe-${HOST_B}-chat-b`).textContent).toBe(
        "approval",
      );
    });
    await act(() => fetchesSettled(harness.queryClient));
    expect(harness.hosts.get(HOST_A)?.asked).toEqual([]);
    expect(harness.hosts.get(HOST_B)?.asked).toEqual([]);
    expect(screen.getByTestId(`probe-${HOST_A}-chat-a`).textContent).toBe("");
  });

  it("drops a computer's cached answer when it stops being asked, and not again while the same ones stay unasked", async () => {
    feedMode.value = "cloud";
    servingHost.value = HOST_A;
    const harness = createHarness([]);
    const cachedAnswers = (hostId: string) =>
      harness.queryClient.getQueryCache().findAll({
        queryKey: notificationsQueryKeys.indicatorScope(hostId),
      }).length;
    // A new scopes array on every call, naming the same chats.
    const tree = () => (
      <HostScopeSurface
        client={harness.queryClient}
        visible
        freshnessMode="base"
        tabs={[
          { hostId: HOST_A, chatId: "chat-a" },
          { hostId: HOST_B, chatId: "chat-b" },
        ]}
      >
        {null}
      </HostScopeSurface>
    );

    primeChatQueries(harness.queryClient, HOST_B, ["chat-b"]);
    const view = render(tree());
    expect(cachedAnswers(HOST_B)).toBe(0);
    await act(() => fetchesSettled(harness.queryClient));
    expect(cachedAnswers(HOST_A)).toBe(1);

    primeChatQueries(harness.queryClient, HOST_B, ["chat-b"]);
    view.rerender(tree());
    expect(cachedAnswers(HOST_B)).toBe(1);

    act(() => {
      useCloudNotificationsStore.getState().applySnapshot({
        rows: [],
        summary: { totalCount: 0, unreadCount: 0, attentionCount: 0 },
        version: 1,
      });
    });
    expect(cachedAnswers(HOST_A)).toBe(0);
  });

  it.each([
    { name: "no approval", lit: false, shows: "failure" },
    { name: "the approval lit", lit: true, shows: "approval,failure" },
  ])(
    "shows none of the serving host's old answer when the cloud feed stops being live, until its new answer, with $name, lands",
    async ({ lit: approvalLit, shows }) => {
      feedMode.value = "cloud";
      servingHost.value = HOST_A;
      const harness = createHarness([
        [HOST_A, { "chat-a": lit({ pendingApproval: true }) }],
      ]);
      const probeText = () =>
        screen.getByTestId(`probe-${HOST_A}-chat-a`).textContent;

      renderDefaultStrip(harness, [{ hostId: HOST_A, chatId: "chat-a" }]);
      await waitFor(() => {
        expect(probeText()).toBe("approval");
      });

      act(() => {
        useCloudNotificationsStore.getState().applySnapshot({
          rows: [],
          summary: { totalCount: 0, unreadCount: 0, attentionCount: 0 },
          version: 1,
        });
      });
      expect(probeText()).toBe("");

      let settle: (
        response: HostNotificationsIndicatorStateResponse,
      ) => void = () => undefined;
      const next = new Promise<HostNotificationsIndicatorStateResponse>(
        (resolve) => {
          settle = resolve;
        },
      );
      heldIndicatorRead.hostId = HOST_A;
      heldIndicatorRead.answer = next;
      act(() => {
        useCloudNotificationsStore
          .getState()
          .setConnectionState("reconnecting");
      });
      await waitFor(() => {
        expect(harness.hosts.get(HOST_A)?.asked).toHaveLength(2);
      });
      expect(probeText()).toBe("");

      // The new answer carries a failure, so the tab shows when it has landed.
      await act(async () => {
        settle({
          epics: {},
          chats: {
            "chat-a": lit({
              pendingApproval: approvalLit,
              unreadFailure: true,
            }),
          },
          complete: true,
        });
        await next;
      });
      await waitFor(() => {
        expect(probeText()).toContain("failure");
      });
      expect(probeText()).toBe(shows);
      expect(harness.hosts.get(HOST_A)?.asked).toHaveLength(2);
    },
  );

  it("does not ask the serving host while it serves a copy delta, and lights its tab from the delta rows", async () => {
    feedMode.value = "cloud";
    servingHost.value = HOST_A;
    const harness = createHarness([
      [HOST_A, { "chat-a": lit({ pendingApproval: true }) }],
    ]);
    useCloudNotificationsStore.getState().applySnapshot({
      rows: [],
      summary: { totalCount: 0, unreadCount: 0, attentionCount: 0 },
      version: 7,
    });
    useCloudNotificationsStore.getState().setConnectionState("reconnecting");
    const close = openCopyDeltaStream("notificationHost", HOST_A, [
      deltaFailure("failure-a", "chat-a"),
    ]);

    renderDefaultStrip(harness, [{ hostId: HOST_A, chatId: "chat-a" }]);

    await waitFor(() => {
      expect(screen.getByTestId(`probe-${HOST_A}-chat-a`).textContent).toBe(
        "failure",
      );
    });
    await act(() => fetchesSettled(harness.queryClient));
    expect(harness.hosts.get(HOST_A)?.asked).toEqual([]);
    close();
  });

  it("asks each host only about the chats bound to it", async () => {
    const harness = createHarness([
      [HOST_A, { "chat-a": lit({ pendingApproval: true }) }],
      [HOST_B, { "chat-b": lit({ pendingApproval: true }) }],
    ]);

    renderDefaultStrip(harness, [
      { hostId: HOST_A, chatId: "chat-a" },
      { hostId: HOST_B, chatId: "chat-b" },
    ]);

    await waitFor(() => {
      expect(harness.hosts.get(HOST_A)?.asked).toEqual([["chat-a"]]);
      expect(harness.hosts.get(HOST_B)?.asked).toEqual([["chat-b"]]);
    });
  });

  it("builds the same indicator request for every fleet over the same chats and owners", async () => {
    const harness = createHarness([
      [HOST_A, { "chat-a": lit({ pendingApproval: true }) }],
    ]);
    const owners = { "chat-a": "epic-a" };
    const scopes = chatIndicatorHostScopes([
      { hostId: HOST_A, chatId: "chat-a" },
    ]);
    const optionsSpy = vi.spyOn(hostQueries, "hostQueryOptions");

    render(
      <QueryClientProvider client={harness.queryClient}>
        <ChatIndicatorHostScopes
          freshnessMode="base"
          scopes={scopes}
          chatEpicIds={owners}
        >
          <Probe hostId={HOST_A} chatId="chat-a" />
        </ChatIndicatorHostScopes>
        <ChatIndicatorHostScopes
          freshnessMode="base"
          scopes={scopes}
          chatEpicIds={owners}
        >
          {null}
        </ChatIndicatorHostScopes>
      </QueryClientProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId(`probe-${HOST_A}-chat-a`).textContent).toBe(
        "approval",
      );
    });
    const requests = optionsSpy.mock.calls
      .filter((call) => call[2].readiness.hostId === HOST_A)
      .map((call) => call[1]);
    expect(requests.length).toBeGreaterThan(1);
    expect(requests[0].params).toEqual(
      indicatorRequests([], ["chat-a"], owners, undefined)[0],
    );
    for (const request of requests) {
      expect(request).toBe(requests[0]);
    }
    expect(harness.hosts.get(HOST_A)?.asked).toEqual([["chat-a"]]);
  });

  it("does not let one host light a tab bound to another that shares its host-minted id", async () => {
    const harness = createHarness([
      // Both hosts have a chat called `shared` - `chatId` is host-minted and
      // not unique across hosts. Only host A's is lit, and BOTH tabs are on
      // screen at once: the collision is only real when the two same-id tabs
      // render together, and each probe must read its own host's answer.
      [HOST_A, { shared: lit({ pendingApproval: true }) }],
      [HOST_B, { shared: lit({}) }],
    ]);

    renderDefaultStrip(harness, [
      { hostId: HOST_A, chatId: "shared" },
      { hostId: HOST_B, chatId: "shared" },
    ]);

    await waitFor(() => {
      expect(harness.hosts.get(HOST_A)?.asked).toEqual([["shared"]]);
      expect(harness.hosts.get(HOST_B)?.asked).toEqual([["shared"]]);
    });
    // Host A's flag lights host A's tab and ONLY host A's tab - the same-id
    // tab bound to host B stays dark even though the aggregate map now holds
    // an OR of both answers under this one chatId.
    await waitFor(() => {
      expect(screen.getByTestId(`probe-${HOST_A}-shared`).textContent).toBe(
        "approval",
      );
    });
    expect(screen.getByTestId(`probe-${HOST_B}-shared`).textContent).toBe("");
  });

  it("preserves inherited epic indicators while adding scoped chat indicators", async () => {
    feedMode.value = "cloud";
    servingHost.value = HOST_A;
    const harness = createHarness([
      [HOST_A, { "chat-a": lit({ pendingApproval: true }) }],
    ]);
    const inheritedEpic = lit({ unreadDone: true, unreadCount: 2 });
    const inherited: SurfaceNotificationIndicators = {
      epics: { "epic-1": inheritedEpic },
      chats: {},
      byOriginHostId: {
        [HOST_A]: { epics: { "epic-1": inheritedEpic }, chats: {} },
      },
    };

    render(
      <QueryClientProvider client={harness.queryClient}>
        <NotificationIndicatorsProvider indicators={inherited}>
          <ChatIndicatorHostScopes
            freshnessMode="base"
            scopes={chatIndicatorHostScopes([
              { hostId: HOST_A, chatId: "chat-a" },
            ])}
          >
            <EpicProbe />
            <EpicCountProbe />
            <Probe hostId={HOST_A} chatId="chat-a" />
          </ChatIndicatorHostScopes>
        </NotificationIndicatorsProvider>
      </QueryClientProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("probe-epic-1").textContent).toBe("done");
      expect(screen.getByTestId(`probe-${HOST_A}-chat-a`).textContent).toBe(
        "approval",
      );
    });
    // The host answered its whole origin, but only about the chat: the epic it
    // was not asked about keeps the count it was inherited with.
    expect(screen.getByTestId("probe-epic-1-count").textContent).toBe("2");
  });

  it("lights a host-bound tab from the cloud row its host produced, in that host's bucket", async () => {
    // A host-bound probe reads its host's BUCKET (`byOriginHostId`), never the
    // aggregate. RED before the fix: the cloud base folded the snapshot's rows
    // into the aggregate only and inherited the (empty) buckets, so a cloud
    // row for HOST_B's chat lit nothing on HOST_B's tab - and the host layer
    // below could not supply it either, since it folds only the `home: local`
    // partition, which by construction excludes a cloud-homed row.
    feedMode.value = "cloud";
    useCloudNotificationsStore.setState({
      rows: {
        "entry-b": cloudApprovalRow({
          entryId: "entry-b",
          originHostId: HOST_B,
          chatId: "chat-b",
        }),
      },
    });
    const harness = createHarness([]);

    renderDefaultStrip(harness, [{ hostId: HOST_B, chatId: "chat-b" }]);

    await waitFor(() => {
      expect(screen.getByTestId(`probe-${HOST_B}-chat-b`).textContent).toBe(
        "approval",
      );
    });
  });

  it("keeps host B's dot on the resolved copy after its delta slice drops", async () => {
    feedMode.value = "cloud";
    servingHost.value = HOST_A;
    const harness = createHarness([
      [HOST_B, { "chat-b": lit({ pendingApproval: true }) }],
    ]);
    const resolved = resolvedApprovalRow({
      entryId: "resolved-copy-b",
      originHostId: HOST_B,
      chatId: "chat-b",
    });
    useCloudNotificationsStore.getState().applySnapshot({
      rows: [resolved],
      summary: { totalCount: 1, unreadCount: 0, attentionCount: 0 },
      version: 7,
    });
    useCloudNotificationsStore.getState().setConnectionState("reconnecting");
    const close = openCopyDeltaStream("otherOrigin", HOST_B, []);
    renderDefaultStrip(harness, [{ hostId: HOST_B, chatId: "chat-b" }]);

    await waitFor(() => {
      expect(harness.hosts.get(HOST_B)?.asked).toEqual([]);
      expect(screen.getByTestId(`probe-${HOST_B}-chat-b`).textContent).toBe("");
    });

    act(() => {
      useHostNotificationsStore.getState().dropOrigin(HOST_B);
    });
    await waitFor(() => {
      expect(screen.getByTestId(`probe-${HOST_B}-chat-b`).textContent).toBe("");
    });

    act(() => {
      useHostNotificationsStore.getState().forgetDeltaOrigins();
    });
    // The resolved copy stays dark. Host B's own pending approval is not
    // fetched: this window runs on host A.
    await waitFor(() => {
      expect(harness.hosts.get(HOST_B)?.asked).toEqual([]);
      expect(screen.getByTestId(`probe-${HOST_B}-chat-b`).textContent).toBe("");
    });
    close();
  });

  it("keeps a host with no 1.9 report on the released indicator path", async () => {
    feedMode.value = "cloud";
    servingHost.value = HOST_A;
    const harness = createHarness([
      [HOST_B, { "chat-b": lit({ pendingApproval: true }) }],
    ]);
    useCloudNotificationsStore.getState().applySnapshot({
      rows: [
        resolvedApprovalRow({
          entryId: "resolved-copy-b",
          originHostId: HOST_B,
          chatId: "chat-b",
        }),
      ],
      summary: { totalCount: 1, unreadCount: 0, attentionCount: 0 },
      version: 7,
    });
    useCloudNotificationsStore.getState().setConnectionState("reconnecting");

    renderDefaultStrip(harness, [{ hostId: HOST_B, chatId: "chat-b" }]);

    await waitFor(() => {
      expect(harness.hosts.get(HOST_B)?.asked).toEqual([]);
      // The copy already resolved this row. Host B is not asked to light it
      // again, and no delta stream is opened for a host that never reported.
      expect(screen.getByTestId(`probe-${HOST_B}-chat-b`).textContent).toBe("");
    });
    expect(
      useHostNotificationsStore.getState().deltaOriginIds,
    ).not.toHaveProperty(HOST_B);
  });

  it("attests host B's delta failure to Bot Activity without asking host B", async () => {
    feedMode.value = "cloud";
    servingHost.value = HOST_A;
    const harness = createHarness([]);
    useCloudNotificationsStore.getState().applySnapshot({
      rows: [],
      summary: { totalCount: 0, unreadCount: 0, attentionCount: 0 },
      version: 7,
    });
    useCloudNotificationsStore.getState().setConnectionState("reconnecting");
    const close = openCopyDeltaStream("otherOrigin", HOST_B, [
      deltaFailure("failure-b", "chat-b"),
    ]);

    render(
      <QueryClientProvider client={harness.queryClient}>
        <ChatIndicatorHostScopes
          freshnessMode="activity"
          scopes={chatIndicatorHostScopes([
            { hostId: HOST_B, chatId: "chat-b" },
          ])}
        >
          <Probe hostId={HOST_B} chatId="chat-b" />
          <AttestedProbe testId="attested-b" hostId={HOST_B} chatId="chat-b" />
          <HostPositiveProbe
            testId="host-positive-b"
            hostId={HOST_B}
            chatId="chat-b"
          />
        </ChatIndicatorHostScopes>
      </QueryClientProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId(`probe-${HOST_B}-chat-b`).textContent).toBe(
        "failure",
      );
      expect(screen.getByTestId("attested-b").textContent).toBe("failure");
      expect(screen.getByTestId("host-positive-b").textContent).toBe("failure");
    });
    await act(() => fetchesSettled(harness.queryClient));
    expect(harness.hosts.get(HOST_B)?.asked).toEqual([]);
    close();
  });

  it("keeps the notification host's dot on the resolved copy after its binding disappears", async () => {
    feedMode.value = "cloud";
    servingHost.value = HOST_A;
    const harness = createHarness([
      [HOST_A, { "chat-a": lit({ pendingApproval: true }) }],
    ]);
    const resolved = resolvedApprovalRow({
      entryId: "resolved-copy-a",
      originHostId: HOST_A,
      chatId: "chat-a",
    });
    useCloudNotificationsStore.getState().applySnapshot({
      rows: [resolved],
      summary: { totalCount: 1, unreadCount: 0, attentionCount: 0 },
      version: 7,
    });
    useCloudNotificationsStore.getState().setConnectionState("reconnecting");
    const close = openCopyDeltaStream("notificationHost", HOST_A, []);
    const tree = () => (
      <QueryClientProvider client={harness.queryClient}>
        <ChatIndicatorHostScopes
          freshnessMode="base"
          scopes={chatIndicatorHostScopes([
            { hostId: HOST_A, chatId: "chat-a" },
          ])}
        >
          <Probe hostId={HOST_A} chatId="chat-a" />
        </ChatIndicatorHostScopes>
      </QueryClientProvider>
    );
    const view = render(tree());

    await act(() => fetchesSettled(harness.queryClient));
    expect(harness.hosts.get(HOST_A)?.asked).toEqual([]);
    expect(screen.getByTestId(`probe-${HOST_A}-chat-a`).textContent).toBe("");
    servingHost.value = null;
    view.rerender(tree());

    await act(() => fetchesSettled(harness.queryClient));
    expect(harness.hosts.get(HOST_A)?.asked).toEqual([]);
    expect(screen.getByTestId(`probe-${HOST_A}-chat-a`).textContent).toBe("");
    close();
  });

  it("issues no read at all for a surface with no chat tabs", async () => {
    const harness = createHarness([]);

    renderDefaultStrip(harness, []);

    await waitFor(() => {
      expect(harness.hosts.get(HOST_A)?.asked).toEqual([]);
      expect(harness.hosts.get(HOST_B)?.asked).toEqual([]);
    });
  });

  it("keeps asking a host whose lease is restarting-expected", async () => {
    // The hold the authority keeps its effective host through is a hold here
    // too: only `dead` silences a layer, never "not usable right now".
    useSelectionAuthorityStore.setState({
      leases: [{ hostId: HOST_B, status: "restarting-expected", dead: null }],
    });
    const harness = createHarness([
      [HOST_B, { "chat-b": lit({ pendingApproval: true }) }],
    ]);

    renderDefaultStrip(harness, [{ hostId: HOST_B, chatId: "chat-b" }]);

    await waitFor(() => {
      expect(harness.hosts.get(HOST_B)?.asked).toEqual([["chat-b"]]);
      expect(screen.getByTestId(`probe-${HOST_B}-chat-b`).textContent).toBe(
        "approval",
      );
    });
  });

  it("drops a lit unchanged key on the render that purges its query", async () => {
    const harness = createHarness([
      [HOST_A, { "chat-a": lit({ pendingApproval: true }) }],
    ]);
    let commits = 0;
    const tree = () => (
      <QueryClientProvider client={harness.queryClient}>
        <Profiler id="purge-render" onRender={() => (commits += 1)}>
          <ChatIndicatorHostScopes
            freshnessMode="base"
            scopes={chatIndicatorHostScopes([
              { hostId: HOST_A, chatId: "chat-a" },
            ])}
          >
            <Probe hostId={HOST_A} chatId="chat-a" />
          </ChatIndicatorHostScopes>
        </Profiler>
      </QueryClientProvider>
    );
    const view = render(tree());
    await waitFor(() => {
      expect(screen.getByTestId(`probe-${HOST_A}-chat-a`).textContent).toBe(
        "approval",
      );
    });

    act(() => {
      const before = commits;
      clearNotificationIndicatorCaches(harness.queryClient);
      flushSync(() => view.rerender(tree()));
      expect(commits).toBeGreaterThan(before);
      expect(screen.getByTestId(`probe-${HOST_A}-chat-a`).textContent).toBe("");
    });
  });

  it("does not attest a cached Activity answer while its recovered host refetches", async () => {
    const authority = mountTestSelectionAuthority({
      hosts: [
        { hostId: HOST_A, kind: "local", teamOwned: false, route: "relay" },
        { hostId: HOST_B, kind: "remote", teamOwned: false, route: "relay" },
      ],
      localHostId: HOST_A,
      readyComputers: [HOST_B],
      pool: "disabled",
    });
    const harness = createHarness([
      [HOST_B, { "chat-b": lit({ unreadFailure: true }) }],
    ]);
    let commits = 0;
    const tree = () => (
      <QueryClientProvider client={harness.queryClient}>
        <Profiler id="activity-recovery" onRender={() => (commits += 1)}>
          <ChatIndicatorHostScopes
            freshnessMode="activity"
            scopes={chatIndicatorHostScopes([
              { hostId: HOST_B, chatId: "chat-b" },
            ])}
          >
            <Probe hostId={HOST_B} chatId="chat-b" />
            <AttestedProbe
              testId="activity-attested"
              hostId={HOST_B}
              chatId="chat-b"
            />
          </ChatIndicatorHostScopes>
        </Profiler>
      </QueryClientProvider>
    );
    const result = render(tree());
    await waitFor(() => {
      expect(harness.hosts.get(HOST_B)?.asked).toHaveLength(1);
      expect(screen.getByTestId(`probe-${HOST_B}-chat-b`).textContent).toBe(
        "failure",
      );
      expect(screen.getByTestId("activity-attested").textContent).toBe(
        "failure",
      );
    });

    act(() => {
      authority.goCold(HOST_B);
    });
    await waitFor(() => {
      expect(
        authority.snapshot().leases.find((lease) => lease.hostId === HOST_B)
          ?.status,
      ).toBe("dead");
    });

    await act(async () => {
      await harness.queryClient.invalidateQueries({
        predicate: (query) =>
          JSON.stringify(query.queryKey).includes("chat-b") &&
          JSON.stringify(query.queryKey).includes(HOST_B),
      });
    });
    expect(screen.getByTestId(`probe-${HOST_B}-chat-b`).textContent).toBe(
      "failure",
    );

    const beforeRecovery = commits;
    act(() => {
      indicatorReadBehavior.hostId = HOST_B;
      indicatorReadBehavior.mode = "pending";
      authority.connectComputer(HOST_B);
      authority.succeedDial(HOST_B);
      flushSync(() => result.rerender(tree()));
      expect(commits).toBeGreaterThan(beforeRecovery);
      expect(screen.getByTestId(`probe-${HOST_B}-chat-b`).textContent).toBe(
        "failure",
      );
      expect(screen.getByTestId("activity-attested").textContent).toBe("none");
    });
    await waitFor(() => {
      expect(harness.hosts.get(HOST_B)?.asked).toHaveLength(2);
      expect(harness.queryClient.isFetching()).toBeGreaterThan(0);
      expect(screen.getByTestId(`probe-${HOST_B}-chat-b`).textContent).toBe(
        "failure",
      );
      expect(screen.getByTestId("activity-attested").textContent).toBe("none");
    });
    result.unmount();
    indicatorReadBehavior.hostId = null;
    indicatorReadBehavior.mode = "normal";
  });
});

describe("chatIndicatorHostScopes", () => {
  it("groups by host and sorts both levels so tab reordering does not churn the fan-out", () => {
    const scopes = chatIndicatorHostScopes([
      { hostId: "host-z", chatId: "c2" },
      { hostId: "host-a", chatId: "c9" },
      { hostId: "host-z", chatId: "c1" },
      // A duplicate tab of the same chat contributes one id, not two.
      { hostId: "host-a", chatId: "c9" },
    ]);

    expect(scopes).toEqual([
      { hostId: "host-a", chatIds: ["c9"] },
      { hostId: "host-z", chatIds: ["c1", "c2"] },
    ]);
  });
});
