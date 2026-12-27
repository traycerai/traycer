import { useMemo, type ReactNode } from "react";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useAuthStore } from "@/stores/auth/auth-store";
import type {
  ChatRunSettings,
  GuiHarnessId,
} from "@traycer/protocol/persistence/epic/schemas";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import {
  deriveEpicCloudFreshnessView,
  epicNodeRecency,
  epicNodeRefForNodeId,
  liveAgentIdsSnapshot,
  useEpicArtifactRecords,
  useEpicBotAndThreadRecords,
  useEpicChatRecords,
  useEpicChatBackupHasNoCloudTask,
  useEpicAgentReference,
  useEpicCommentsHaveNoUsableRoom,
  useEpicFileArtifactViewer,
  useEpicSyncPillState,
  useHeldChatRecords,
  useRegisteredEpicFileArtifactViewer,
  useRegisteredEpicDrawnAgents,
  useRegisteredEpicLiveAgents,
} from "@/lib/epic-selectors";

// The app-wide addressable host, deliberately DIFFERENT from any session
// host below: the record fallback must never read it.
vi.mock("@/hooks/host/use-addressable-host-id", () => ({
  useAddressableHostId: () => "host-addressable",
}));

const build = vi.hoisted(() => ({ hasPool: false }));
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
        build.hasPool
          ? actual.createHostRpcTierPlan(poolEntry)
          : actual.NO_POOL_HOST_RPC_TIER_PLAN,
    };
  },
);
import {
  openStoreForTest,
  type OpenedStoreForTest,
} from "@/stores/epics/open-epic/test-support/open-store-for-test";
import type { ChatProjection } from "@/stores/epics/open-epic/types";
import { chatRecordKey } from "@/stores/epics/open-epic/chat-record-head";
import { poolEntry } from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import { silentLaneFactories } from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import {
  coolAllEpics,
  rowAhead,
  warmEpicAhead,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";

const handles: OpenedStoreForTest[] = [];

afterEach(() => {
  cleanup();
  coolAllEpics();
  for (const handle of handles) {
    handle.dispose();
  }
  handles.length = 0;
  build.hasPool = false;
});

describe("agents that came ahead of their task's own list", () => {
  it("are there for what draws them, and for what acts once the list has them", () => {
    const EPIC = "epic-ahead";
    const refs = [{ epicId: EPIC, agentId: "bot" }];
    const { listed } = warmEpicAhead(EPIC, [rowAhead("bot", {})]);
    const live = renderHook(() => useRegisteredEpicLiveAgents(refs));
    const drawn = renderHook(() => useRegisteredEpicDrawnAgents(refs));
    const bot = {
      title: "The bot",
      hostId: "host-a",
      userId: "viewer",
      titleKind: "bot",
    };
    expect(live.result.current).toEqual([null]);
    expect(drawn.result.current).toEqual([bot]);

    listed();
    expect(live.result.current).toEqual([bot]);
    expect(drawn.result.current).toEqual([bot]);
  });
});

describe("useRegisteredEpicLiveAgents", () => {
  it("subscribes when a registered handle initially has no title", () => {
    const registry = __getOpenEpicRegistryForTests();
    const { result } = renderHook(() =>
      useRegisteredEpicLiveAgents([
        { epicId: "epic-late-handle", agentId: "chat-1" },
      ]),
    );
    expect(result.current).toEqual([null]);

    const handle = openStoreForTest({
      epicId: "epic-late-handle",
      userId: null,
      factories: silentLaneFactories(),
      writeCommand: null,
    });
    handle.store.setState({
      chats: {
        allIds: ["chat-1"],
        byId: { "chat-1": { ...chat("chat-1", null), title: "" } },
      },
    });
    act(() => {
      registry.acquire("epic-late-handle", () => handle);
    });
    expect(result.current).toEqual([
      { title: null, hostId: "host-a", userId: null, titleKind: "bot" },
    ]);

    act(() => {
      handle.store.setState({
        chats: {
          allIds: ["chat-1"],
          byId: {
            "chat-1": {
              ...chat("chat-1", null),
              title: "Generated title",
              userId: "user-1",
            },
          },
        },
      });
    });

    expect(result.current).toEqual([
      {
        title: "Generated title",
        hostId: "host-a",
        userId: "user-1",
        titleKind: "bot",
      },
    ]);
  });

  it("subscribes to a late handle when the refs identity is stable", () => {
    const registry = __getOpenEpicRegistryForTests();
    const { result } = renderHook(() => {
      const refs = useMemo(
        () => [{ epicId: "epic-stable-refs", agentId: "chat-1" }],
        [],
      );
      return useRegisteredEpicLiveAgents(refs);
    });
    expect(result.current).toEqual([null]);

    const handle = openStoreForTest({
      epicId: "epic-stable-refs",
      userId: null,
      factories: silentLaneFactories(),
      writeCommand: null,
    });
    handle.store.setState({
      chats: {
        allIds: ["chat-1"],
        byId: { "chat-1": { ...chat("chat-1", null), title: "" } },
      },
    });
    act(() => {
      registry.acquire("epic-stable-refs", () => handle);
    });
    expect(result.current).toEqual([
      { title: null, hostId: "host-a", userId: null, titleKind: "bot" },
    ]);

    act(() => {
      handle.store.setState({
        chats: {
          allIds: ["chat-1"],
          byId: {
            "chat-1": { ...chat("chat-1", null), title: "Stable refs title" },
          },
        },
      });
    });

    expect(result.current).toEqual([
      {
        title: "Stable refs title",
        hostId: "host-a",
        userId: null,
        titleKind: "bot",
      },
    ]);
  });

  it("names a chat by its kind from the record that gives its host: a worker under another chat, a bot at the top", () => {
    const handle = createHandle("epic-title-kinds");
    handle.store.setState({
      chats: {
        allIds: ["bot-1", "worker-1"],
        byId: {
          "bot-1": chat("bot-1", null),
          "worker-1": {
            ...chat("worker-1", null),
            parentId: "bot-1",
            parentKind: "chat",
          },
        },
      },
    });
    const registry = __getOpenEpicRegistryForTests();
    act(() => {
      registry.acquire("epic-title-kinds", () => handle);
    });
    const { result } = renderHook(() =>
      useRegisteredEpicLiveAgents([
        { epicId: "epic-title-kinds", agentId: "bot-1" },
        { epicId: "epic-title-kinds", agentId: "worker-1" },
      ]),
    );
    expect(result.current.map((live) => live?.titleKind)).toEqual([
      "bot",
      "agent",
    ]);
  });
});

/** A session holding `chats`, and the wrapper that reads it. */
function sessionHolding(chats: ReadonlyArray<ChatProjection>) {
  const handle = openStoreForTest({
    epicId: "epic-held-chats",
    userId: null,
    factories: silentLaneFactories(),
    writeCommand: null,
  });
  handles.push(handle);
  const hold = (next: ReadonlyArray<ChatProjection>): void => {
    handle.store.setState({
      chats: {
        allIds: next.map((entry) => entry.id),
        byId: Object.fromEntries(next.map((entry) => [entry.id, entry])),
      },
    });
  };
  hold(chats);
  return {
    hold,
    wrapper: (props: { readonly children: ReactNode }) => (
      <EpicSessionContext.Provider value={handle}>
        {props.children}
      </EpicSessionContext.Provider>
    ),
  };
}

const ofKind = (
  id: string,
  chatKind: ChatProjection["chatKind"],
): ChatProjection => ({ ...chat(id, null), chatKind });

describe("useEpicBotAndThreadRecords", () => {
  const bot = ofKind("bot", "bot");
  const thread = ofKind("thread", "thread");
  const unstated = chat("unstated", null);
  const worker = ofKind("worker", "agent");

  it("leaves out workers, and only workers", () => {
    const session = sessionHolding([bot, thread, unstated, worker]);
    const { result } = renderHook(() => useEpicBotAndThreadRecords(), {
      wrapper: session.wrapper,
    });

    expect(result.current.map((entry) => entry.id)).toEqual([
      "bot",
      "thread",
      "unstated",
    ]);
  });

  it.each([
    { parent: "a chat of the task", parentKind: "chat", kept: false },
    { parent: "an artifact", parentKind: "artifact", kept: true },
  ] as const)(
    "goes by its place in the task for a chat of $parent whose record says no kind",
    ({ parentKind, kept }) => {
      const child: ChatProjection = {
        ...chat("child", null),
        parentId: parentKind === "chat" ? "bot" : "spec",
        parentKind,
      };
      const session = sessionHolding([bot, child]);
      const { result } = renderHook(() => useEpicBotAndThreadRecords(), {
        wrapper: session.wrapper,
      });

      expect(result.current.map((entry) => entry.id)).toEqual(
        kept ? ["bot", "child"] : ["bot"],
      );
    },
  );

  it("keeps the same list when only a worker's record changes", () => {
    const session = sessionHolding([bot, worker]);
    const { result } = renderHook(() => useEpicBotAndThreadRecords(), {
      wrapper: session.wrapper,
    });
    const before = result.current;

    act(() => {
      session.hold([bot, { ...worker, title: "Renamed" }]);
    });

    expect(result.current).toBe(before);
  });
});

describe("useHeldChatRecords", () => {
  it("gives the asked chats the session holds, the same list while they stay as they are", () => {
    const asked = chat("asked", null);
    const other = chat("other", null);
    const session = sessionHolding([asked, other]);
    const ids: ReadonlySet<string> = new Set(["asked", "not-held"]);
    const { result } = renderHook(() => useHeldChatRecords(ids), {
      wrapper: session.wrapper,
    });
    const before = result.current;
    expect(before).toEqual([asked]);

    act(() => {
      session.hold([asked, { ...other, title: "Renamed" }]);
    });

    expect(result.current).toBe(before);

    const renamed = { ...asked, title: "Renamed" };
    act(() => {
      session.hold([renamed, other]);
    });

    expect(result.current).toEqual([renamed]);
  });
});

describe("useEpicArtifactRecords", () => {
  it("preserves a persisted chat owner and uses the SESSION host only as its legacy fallback", () => {
    const handle = createHandle("epic-records-host");
    handleHostIds.set(handle, "host-session");
    handle.store.setState({
      chats: {
        allIds: ["owned-chat", "legacy-chat"],
        byId: {
          "owned-chat": chat("owned-chat", "claude"),
          "legacy-chat": {
            ...chat("legacy-chat", "claude"),
            hostId: null,
          },
        },
      },
    });
    const { result } = renderHook(() => useEpicArtifactRecords(), {
      wrapper: openEpicWrapper(handle),
    });

    expect(result.current.find((row) => row.id === "owned-chat")?.hostId).toBe(
      "host-a",
    );
    expect(result.current.find((row) => row.id === "legacy-chat")?.hostId).toBe(
      "host-session",
    );
    expect(
      epicNodeRefForNodeId(
        handle.store.getState(),
        "owned-chat",
        "host-session",
        "host-session",
      )?.hostId,
    ).toBe("host-a");
  });

  it.each([
    { copy: "with a copy in Traycer cloud", owner: "env_team" },
    { copy: "without one", owner: undefined },
  ])("names the owner $owner in the reference of a chat $copy", ({ owner }) => {
    build.hasPool = true;
    const handle = createHandle("epic-published-owner");
    handleHostIds.set(handle, "host-session");
    handle.store.setState({
      chats: {
        allIds: ["env-owned-chat"],
        byId: {
          "env-owned-chat": {
            ...chat("env-owned-chat", "claude"),
            userId: "env_team",
            hostId: "host-team-sandbox",
          },
        },
      },
      chatRecordHeads:
        owner === undefined
          ? {}
          : {
              [chatRecordKey(owner, "host-team-sandbox", "env-owned-chat")]: {
                headSha256: "a".repeat(64),
                throughRecordSeq: 1,
                publishedAt: 1,
              },
            },
    });

    const reference = epicNodeRefForNodeId(
      handle.store.getState(),
      "env-owned-chat",
      "host-session",
      "host-session",
    );
    if (reference?.type !== "chat") throw new Error("expected a chat");
    expect(reference.hostId).toBe("host-team-sandbox");
    expect(reference.ownerUserId).toBe(owner);
  });
});

describe("useEpicAgentReference", () => {
  const chatId = "9600b202-1111-4111-8111-111111111111";

  function handleWithAgents(epicId: string): OpenedStoreForTest {
    const handle = createHandle(epicId);
    handle.store.setState({
      chats: {
        allIds: [chatId],
        byId: { [chatId]: chat(chatId, "claude") },
      },
    });
    return handle;
  }

  it("resolves exact ids and unique prefixes of chats", () => {
    const handle = handleWithAgents("epic-agent-reference");
    const { result, rerender } = renderHook(
      ({ referenceId }) => useEpicAgentReference(referenceId),
      {
        initialProps: { referenceId: chatId },
        wrapper: openEpicWrapper(handle),
      },
    );

    expect(result.current?.id).toBe(chatId);

    rerender({ referenceId: "9600b202" });
    expect(result.current?.id).toBe(chatId);

    rerender({ referenceId: "beef" });
    expect(result.current).toBeNull();
  });

  it("rejects short and ambiguous prefixes", () => {
    const handle = handleWithAgents("epic-unresolved-agent-reference");
    const secondChatId = "9600b202-3333-4333-8333-333333333333";
    handle.store.setState({
      chats: {
        allIds: [chatId, secondChatId],
        byId: {
          [chatId]: chat(chatId, "claude"),
          [secondChatId]: chat(secondChatId, "codex"),
        },
      },
    });

    const { result, rerender } = renderHook(
      ({ referenceId }) => useEpicAgentReference(referenceId),
      {
        initialProps: { referenceId: "960" },
        wrapper: openEpicWrapper(handle),
      },
    );

    expect(result.current).toBeNull();

    rerender({ referenceId: "9600b202" });
    expect(result.current).toBeNull();
  });
});

describe("useEpicSyncPillState", () => {
  function healthyBaseline(handle: OpenedStoreForTest): void {
    handle.store.setState({
      hostTransportStatus: "open",
      cloudSyncStatus: "connected",
      hasFreshCloudSyncStatus: true,
      hasConnectedOnce: true,
      isDirty: false,
      rootDirty: false,
      hasDirtySnapshotForOpenCycle: true,
      artifactRoomDirtyByArtifactRoomId: {},
    });
  }

  it("treats an artifact-room record absent from a received snapshot as clean", () => {
    const handle = createHandle("epic-dirty-absent");
    healthyBaseline(handle);

    const { result } = renderHook(() => useEpicSyncPillState(), {
      wrapper: openEpicWrapper(handle),
    });

    expect(result.current).toBe("synced");
  });

  it("treats an empty pre-snapshot map as unknown, never synced", () => {
    const handle = createHandle("epic-dirty-unknown");
    healthyBaseline(handle);
    handle.store.setState({
      rootDirty: null,
      hasDirtySnapshotForOpenCycle: false,
      artifactRoomDirtyByArtifactRoomId: {},
    });

    const { result } = renderHook(() => useEpicSyncPillState(), {
      wrapper: openEpicWrapper(handle),
    });

    expect(result.current).toBe("connected");
  });

  it("treats an explicit false record the same as an absent one", () => {
    const handle = createHandle("epic-dirty-false");
    healthyBaseline(handle);
    handle.store.setState({
      artifactRoomDirtyByArtifactRoomId: { "room-a": false },
    });

    const { result } = renderHook(() => useEpicSyncPillState(), {
      wrapper: openEpicWrapper(handle),
    });

    expect(result.current).toBe("synced");
  });

  it("is dirty when any one room in the map is dirty, not only when all are", () => {
    const handle = createHandle("epic-dirty-any");
    healthyBaseline(handle);
    handle.store.setState({
      artifactRoomDirtyByArtifactRoomId: { "room-a": false, "room-b": true },
    });

    const { result } = renderHook(() => useEpicSyncPillState(), {
      wrapper: openEpicWrapper(handle),
    });

    expect(result.current).toBe("hostPending");
  });

  it("flips hostPending -> synced live as a room's dirty flag flips true -> false", () => {
    const handle = createHandle("epic-dirty-transition");
    healthyBaseline(handle);
    handle.store.setState({
      artifactRoomDirtyByArtifactRoomId: { "room-a": true },
    });

    const { result } = renderHook(() => useEpicSyncPillState(), {
      wrapper: openEpicWrapper(handle),
    });

    expect(result.current).toBe("hostPending");

    act(() => {
      handle.store.setState({
        artifactRoomDirtyByArtifactRoomId: { "room-a": false },
      });
    });

    expect(result.current).toBe("synced");
  });

  it("includes the root doc in host dirtiness", () => {
    const handle = createHandle("epic-root-dirty");
    healthyBaseline(handle);
    handle.store.setState({ rootDirty: true });

    const { result } = renderHook(() => useEpicSyncPillState(), {
      wrapper: openEpicWrapper(handle),
    });

    expect(result.current).toBe("hostPending");

    act(() => {
      handle.store.setState({ rootDirty: false });
    });

    expect(result.current).toBe("synced");
  });
});

function createHandle(epicId: string): OpenedStoreForTest {
  const handle = openStoreForTest({
    epicId: epicId,
    userId: null,
    factories: silentLaneFactories(),
    writeCommand: null,
  });
  handles.push(handle);
  return handle;
}

describe("useEpicCommentsHaveNoUsableRoom", () => {
  // The gate has a second question beside the structural one - whether this
  // session may reach a cloud-backed room - so every structural case below
  // runs under a session that holds a cloud verdict. The verdict cases are
  // at the end.
  beforeEach(() => {
    useAuthStore
      .getState()
      .setSignedIn(
        { userId: "user-gate", userName: "U", email: "u@example.com" },
        { userId: "user-gate", username: "U" },
        [],
      );
  });

  afterEach(() => {
    useAuthStore.getState().setSignedOut();
  });

  const demoteToUnverified = (): void => {
    useAuthStore
      .getState()
      .setUnverifiedSession(
        { userId: "user-gate", userName: "U", email: "u@example.com" },
        { userId: "user-gate", username: "U" },
      );
  };

  it("gates a cloud-backed room once the session holds no cloud verdict", () => {
    // The room exists and is reachable - structurally `available` - but the
    // poll and every write would go through the local-host context, which
    // carries no renderer verdict. A demotion while the epic stays mounted
    // must close the gate on the next render.
    const handle = createHandle("epic-comment-gate-unverified-cloud");
    handle.store.setState({
      durabilityStatus: "cloud",
      durabilityPauseReason: null,
      retainedDurabilityStatus: null,
      durabilityLegsNegotiated: true,
    });
    const { result } = renderHook(() => useEpicCommentsHaveNoUsableRoom(), {
      wrapper: openEpicWrapper(handle),
    });
    expect(result.current).toBe(false);

    act(() => {
      demoteToUnverified();
    });
    expect(result.current).toBe(true);
  });

  it("keeps a local-homed room open without a cloud verdict", () => {
    // The exemption: a local room is on this disk and spends nothing.
    demoteToUnverified();
    const handle = createHandle("epic-comment-gate-unverified-local");
    handle.store.setState({
      durabilityStatus: "local",
      durabilityPauseReason: null,
      retainedDurabilityStatus: null,
      durabilityLegsNegotiated: true,
    });
    const { result } = renderHook(() => useEpicCommentsHaveNoUsableRoom(), {
      wrapper: openEpicWrapper(handle),
    });
    expect(result.current).toBe(false);
  });

  it("gates a legacy peer's room without a cloud verdict - it has no local homes", () => {
    demoteToUnverified();
    const handle = createHandle("epic-comment-gate-unverified-legacy");
    handle.store.setState({
      durabilityStatus: null,
      durabilityPauseReason: null,
      retainedDurabilityStatus: null,
      durabilityStatusNegotiated: false,
      durabilityLegsNegotiated: false,
    });
    const { result } = renderHook(() => useEpicCommentsHaveNoUsableRoom(), {
      wrapper: openEpicWrapper(handle),
    });
    expect(result.current).toBe(true);
  });

  it("keeps local-home comments enabled across a subscription cycle's reset", () => {
    // Local artifact rooms now carry a disconnected provider backed by their
    // WAL, so the retained local answer must not disable the comment surface.
    const handle = createHandle("epic-comment-gate-sticky");
    handle.store.setState({
      durabilityStatus: null,
      durabilityPauseReason: null,
      retainedDurabilityStatus: "local",
      retainedDurabilityPauseReason: null,
      durabilityLegsNegotiated: true,
    });

    const { result } = renderHook(() => useEpicCommentsHaveNoUsableRoom(), {
      wrapper: openEpicWrapper(handle),
    });

    expect(result.current).toBe(false);
  });

  it("gates comments during the promoting window before the cloud room is ready", () => {
    const handle = createHandle("epic-comment-gate-promoting");
    handle.store.setState({
      durabilityStatus: "promoting",
      durabilityPauseReason: null,
      retainedDurabilityStatus: "local",
      retainedDurabilityPauseReason: null,
      durabilityLegsNegotiated: true,
    });

    const { result } = renderHook(() => useEpicCommentsHaveNoUsableRoom(), {
      wrapper: openEpicWrapper(handle),
    });

    expect(result.current).toBe(true);
  });

  it("holds a HAS-cloud-room answer across the same reset", () => {
    // The load-bearing half. Both the latch and a blanket
    // "gate whenever silent" answer `true` above, so that case alone cannot
    // tell them apart - and a blanket gate would disable comments on every
    // ordinary cloud epic for the whole reconnect window. Only the retained
    // fact distinguishes an epic KNOWN to have a room from one nothing has
    // spoken about.
    const handle = createHandle("epic-comment-gate-cloud");
    handle.store.setState({
      durabilityStatus: null,
      durabilityPauseReason: null,
      retainedDurabilityStatus: "cloud",
      retainedDurabilityPauseReason: null,
      durabilityLegsNegotiated: true,
    });

    const { result } = renderHook(() => useEpicCommentsHaveNoUsableRoom(), {
      wrapper: openEpicWrapper(handle),
    });

    expect(result.current).toBe(false);
  });

  it("keeps comments enabled for a peer that never negotiated the durability legs", () => {
    // The cohort a conservative default would otherwise disable FOREVER: a
    // pre-`@1.6` host cannot emit `durability` at all, so its `null` is not a
    // cycle that has yet to answer - it is a peer that never will, and it has
    // always had working comments.
    const handle = createHandle("epic-comment-gate-legacy");
    handle.store.setState({
      durabilityStatus: null,
      durabilityPauseReason: null,
      retainedDurabilityStatus: null,
      durabilityLegsNegotiated: false,
    });

    const { result } = renderHook(() => useEpicCommentsHaveNoUsableRoom(), {
      wrapper: openEpicWrapper(handle),
    });

    expect(result.current).toBe(false);
  });

  it("gates a pre-status @1.4 peer independently of the @1.6 durability legs", () => {
    // @1.4 peers can report durability status even when they do not have the
    // later local/cloud legs. Initial silence is therefore a settling window,
    // not legacy reassurance.
    const handle = createHandle("epic-comment-gate-status-only");
    handle.store.setState({
      durabilityStatus: null,
      durabilityPauseReason: null,
      retainedDurabilityStatus: null,
      durabilityStatusNegotiated: true,
      durabilityLegsNegotiated: false,
    });

    const { result } = renderHook(() => useEpicCommentsHaveNoUsableRoom(), {
      wrapper: openEpicWrapper(handle),
    });

    expect(result.current).toBe(true);
  });

  it("reads a @1.4/@1.5 peer's frame without the datum as the cloud answer, not as pending", () => {
    // Through @1.5 the enum has no `cloud` member: an ordinary cloud-homed
    // epic is the ABSENT key on every frame such a peer sends. RED before the
    // fix: `checking` forever, comments disabled on a healthy cloud epic.
    const handle = createHandle("epic-comment-gate-pre16-frame");
    handle.store.setState({
      durabilityStatus: null,
      durabilityPauseReason: null,
      retainedDurabilityStatus: null,
      durabilityStatusNegotiated: true,
      durabilityLegsNegotiated: false,
      hasFreshCloudSyncStatus: true,
    });

    const { result } = renderHook(() => useEpicCommentsHaveNoUsableRoom(), {
      wrapper: openEpicWrapper(handle),
    });

    expect(result.current).toBe(false);
  });

  it("keeps a @1.6 peer's frame without the datum pending: its absence means unknown", () => {
    // The @1.6 peer can say `cloud`; a frame that does not is the
    // indeterminate state the widening exists to express.
    const handle = createHandle("epic-comment-gate-16-frame");
    handle.store.setState({
      durabilityStatus: null,
      durabilityPauseReason: null,
      retainedDurabilityStatus: null,
      durabilityStatusNegotiated: true,
      durabilityLegsNegotiated: true,
      hasFreshCloudSyncStatus: true,
    });

    const { result } = renderHook(() => useEpicCommentsHaveNoUsableRoom(), {
      wrapper: openEpicWrapper(handle),
    });

    expect(result.current).toBe(true);
  });

  it("does not gate a peer with only the later @1.6 legs negotiated", () => {
    // The @1.6 legs are not evidence that this peer can emit the status this
    // selector waits for. Treating them as the old gate would disable every
    // pre-status peer forever.
    const handle = createHandle("epic-comment-gate-legs-only");
    handle.store.setState({
      durabilityStatus: null,
      durabilityPauseReason: null,
      retainedDurabilityStatus: null,
      durabilityStatusNegotiated: false,
      durabilityLegsNegotiated: true,
    });

    const { result } = renderHook(() => useEpicCommentsHaveNoUsableRoom(), {
      wrapper: openEpicWrapper(handle),
    });

    expect(result.current).toBe(false);
  });

  it("holds the retained answer through the state a real reconnect produces", () => {
    // The two tests above hand-set `durabilityLegsNegotiated: true` beside a
    // null status, and no production transition produces that pair. A
    // reconnect runs `startedSubscriptionCycle`, which nulls the status AND
    // resets the legs to `false` in the same block, while deliberately
    // leaving the retained pair standing - so the real state is the exact
    // inverse of the fixture, and a gate that consulted the legs before the
    // retained value answered `false` precisely when the latch was needed.
    //
    // Distinguished from the legacy-peer case below it by the retained value
    // alone: that cohort has never emitted a durability status, so it can
    // never hold one.
    const handle = createHandle("epic-comment-gate-reconnect");
    handle.store.setState({
      durabilityStatus: null,
      durabilityPauseReason: null,
      retainedDurabilityStatus: "paused",
      retainedDurabilityPauseReason: "orphaned-local-edits-after-cloud-delete",
      // What the reconnect actually leaves behind.
      durabilityLegsNegotiated: false,
    });

    const { result } = renderHook(() => useEpicCommentsHaveNoUsableRoom(), {
      wrapper: openEpicWrapper(handle),
    });

    expect(result.current).toBe(true);
  });

  it("prefers THIS cycle's statement over the retained one", () => {
    // The retained fact is a fallback for silence, never an override: an epic
    // that finishes promoting says `cloud` and comments must come back at once
    // rather than waiting for the retained value to age out.
    const handle = createHandle("epic-comment-gate-current-wins");
    handle.store.setState({
      durabilityStatus: "cloud",
      durabilityPauseReason: null,
      retainedDurabilityStatus: "local",
      retainedDurabilityPauseReason: null,
      durabilityLegsNegotiated: true,
    });

    const { result } = renderHook(() => useEpicCommentsHaveNoUsableRoom(), {
      wrapper: openEpicWrapper(handle),
    });

    expect(result.current).toBe(false);
  });
});

describe("useEpicChatBackupHasNoCloudTask", () => {
  it("uses the retained orphaned pause during a real reconnect shape", () => {
    const handle = createHandle("epic-chat-backup-reconnect");
    handle.store.setState({
      durabilityStatus: null,
      durabilityPauseReason: null,
      retainedDurabilityStatus: "paused",
      retainedDurabilityPauseReason: "orphaned-local-edits-after-cloud-delete",
      durabilityLegsNegotiated: false,
    });

    const { result } = renderHook(() => useEpicChatBackupHasNoCloudTask(), {
      wrapper: openEpicWrapper(handle),
    });

    expect(result.current).toBe(true);
  });

  it("prefers a live cloud statement over retained local state", () => {
    const handle = createHandle("epic-chat-backup-current-wins");
    handle.store.setState({
      durabilityStatus: "cloud",
      durabilityPauseReason: null,
      retainedDurabilityStatus: "local",
      retainedDurabilityPauseReason: null,
      durabilityLegsNegotiated: true,
    });

    const { result } = renderHook(() => useEpicChatBackupHasNoCloudTask(), {
      wrapper: openEpicWrapper(handle),
    });

    expect(result.current).toBe(false);
  });

  it("leaves legacy peers without a retained statement ungated", () => {
    const handle = createHandle("epic-chat-backup-legacy");
    handle.store.setState({
      durabilityStatus: null,
      durabilityPauseReason: null,
      retainedDurabilityStatus: null,
      retainedDurabilityPauseReason: null,
      durabilityLegsNegotiated: false,
    });

    const { result } = renderHook(() => useEpicChatBackupHasNoCloudTask(), {
      wrapper: openEpicWrapper(handle),
    });

    expect(result.current).toBe(false);
  });
});

function openEpicWrapper(handle: OpenedStoreForTest) {
  return function OpenEpicWrapper(props: { readonly children: ReactNode }) {
    return (
      <EpicSessionContext.Provider value={handle}>
        {props.children}
      </EpicSessionContext.Provider>
    );
  };
}

function chat(id: string, harnessId: GuiHarnessId | null): ChatProjection {
  const settings: ChatRunSettings | null =
    harnessId === null
      ? null
      : {
          ultracode: false,
          harnessId,
          model: "test-model",
          permissionMode: "supervised",
          reasoningEffort: null,
          serviceTier: null,
          agentMode: "regular",
          profileId: null,
        };
  return {
    id,
    title: "Chat",
    parentId: null,
    createdAt: 0,
    updatedAt: 0,
    userId: null,
    ownedByViewer: true,
    hostId: "host-a",
    isTitleEditedByUser: false,
    // Ordinary registry-backed chat - this suite exercises selector
    // behavior, not doc residency.
    docResident: false,
    pendingMove: false,
    archivedAt: null,
    settings,
  };
}

/**
 * `deriveEpicCloudFreshnessView` - `s5-mirror-first-serving`.
 *
 * The ONE reading of the wire datum, and the place the class-level correction
 * lives: the host derives an honest state, and before the s5 pass each
 * renderer resolved a missing one into the calm value independently. There is
 * deliberately no arm below that turns an absence into `current`.
 */
describe("deriveEpicCloudFreshnessView", () => {
  it("reads an absent datum as unknown, never as current", () => {
    const view = deriveEpicCloudFreshnessView(null);
    expect(view).toEqual({ kind: "unknown" });
    // Stated as its own assertion because it is the inference the whole s5
    // status pass exists to break, and `toEqual` above would still pass if
    // `unknown` were ever redefined to mean "fine".
    expect(view.kind === "stated" ? view.state : null).not.toBe("current");
  });

  it("carries the persisted stamp through, which is what licenses a current claim", () => {
    expect(
      deriveEpicCloudFreshnessView({
        kind: "lastCloudSyncAt",
        reconciledAtEpochMs: 1_700_000_000_000,
        state: "current",
      }),
    ).toEqual({
      kind: "stated",
      state: "current",
      reconciledAtEpochMs: 1_700_000_000_000,
    });
  });

  it("flattens the timestamp-less arm to a null stamp while keeping its state", () => {
    // `current` is not a member of that arm's enum on the wire, so a renderer
    // reading this view can never be handed a currency claim with nothing
    // behind it - the impossibility is structural, not conventional.
    expect(
      deriveEpicCloudFreshnessView({
        kind: "freshnessUnknown",
        state: "stale",
      }),
    ).toEqual({ kind: "stated", state: "stale", reconciledAtEpochMs: null });
  });
});

describe("epicNodeRecency", () => {
  it("maps chats to their projected updatedAt", () => {
    const one = { ...chat("chat-1", "claude"), updatedAt: 100 };

    const recency = epicNodeRecency({
      chats: { allIds: [one.id], byId: { [one.id]: one } },
    });

    expect(recency).toEqual({ "chat-1": 100 });
  });

  it("answers an empty map when the projection holds no agent rows", () => {
    const recency = epicNodeRecency({
      chats: { allIds: [], byId: {} },
    });

    expect(recency).toEqual({});
  });
});

describe("useEpicFileArtifactViewer", () => {
  it("resolves extension-based viewers from relativePath when folderName holds only the stem", () => {
    const registry = __getOpenEpicRegistryForTests();
    const handle = openStoreForTest({
      epicId: "epic-file-viewer",
      userId: null,
      factories: silentLaneFactories(),
      writeCommand: null,
    });
    handle.store.setState({
      artifacts: {
        allIds: ["docx-1", "fallback-1"],
        byId: {
          "docx-1": {
            id: "docx-1",
            kind: "file",
            layout: "file",
            title: "proposal.docx",
            folderName: "proposal",
            relativePath: "docs/proposal.docx",
            parentId: null,
            artifactRoomId: null,
            createdAt: 0,
            updatedAt: 0,
            status: null,
            createdManually: false,
            object: {
              sha256: "a".repeat(64),
              byteLength: 100,
              mediaType: "application/octet-stream",
              status: "published",
            },
          },
          "fallback-1": {
            id: "fallback-1",
            kind: "file",
            layout: "file",
            title: "report.pdf",
            folderName: "report.pdf",
            parentId: null,
            artifactRoomId: null,
            createdAt: 0,
            updatedAt: 0,
            status: null,
            createdManually: false,
            object: {
              sha256: "b".repeat(64),
              byteLength: 100,
              mediaType: "application/octet-stream",
              status: "published",
            },
          },
        },
      },
    });
    registry.acquire("epic-file-viewer", () => handle);
    const wrapper = ({ children }: { readonly children: ReactNode }) => (
      <EpicSessionContext.Provider value={handle}>
        {children}
      </EpicSessionContext.Provider>
    );

    const { result: direct } = renderHook(
      () => ({
        docx: useEpicFileArtifactViewer("docx-1"),
        fallback: useEpicFileArtifactViewer("fallback-1"),
      }),
      { wrapper },
    );
    expect(direct.current).toEqual({ docx: "docx", fallback: "pdf" });

    const { result: registered } = renderHook(() =>
      useRegisteredEpicFileArtifactViewer("epic-file-viewer", "docx-1"),
    );
    expect(registered.current).toBe("docx");
  });
});

describe("liveAgentIdsSnapshot", () => {
  it("skips an unchanged ID list and keeps membership stable across order changes", () => {
    expect(liveAgentIdsSnapshot(null)).toBeNull();
    const handle = createHandle("live-ids");
    const reads = vi.fn();
    const publish = (ids: string[]) => {
      const allIds = new Proxy(ids, {
        get(target, key, receiver): unknown {
          if (key === "0") reads();
          return Reflect.get(target, key, receiver);
        },
      });
      handle.store.setState({
        chats: {
          allIds,
          byId: Object.fromEntries(ids.map((id) => [id, chat(id, null)])),
        },
      });
      reads.mockClear();
    };
    publish(["b", "a"]);
    const initial = liveAgentIdsSnapshot(handle);
    expect(initial).toEqual(new Set(["b", "a"]));
    expect(reads).toHaveBeenCalled();
    reads.mockClear();
    handle.store.setState({ chats: { ...handle.store.getState().chats } });
    expect(liveAgentIdsSnapshot(handle)).toBe(initial);
    expect(reads).not.toHaveBeenCalled();
    publish(["a", "b"]);
    expect(liveAgentIdsSnapshot(handle)).toBe(initial);
    expect(reads).toHaveBeenCalled();
    reads.mockClear();
    expect(liveAgentIdsSnapshot(handle)).toBe(initial);
    expect(reads).not.toHaveBeenCalled();
    publish(["a", "c"]);
    expect(liveAgentIdsSnapshot(handle)).toEqual(new Set(["a", "c"]));
    publish([]);
    expect(liveAgentIdsSnapshot(handle)).toEqual(new Set());
    expect(liveAgentIdsSnapshot(null)).toBeNull();
  });
});

describe("useEpicChatRecords", () => {
  it("uses the empty fallback between sessions and follows only the current store", () => {
    const one = createHandle("optional-one");
    const two = createHandle("optional-two");
    const a = chat("a", null);
    const b = { ...a, title: "second" };
    one.store.setState({ chats: { allIds: ["a"], byId: { a } } });
    two.store.setState({ chats: { allIds: ["a"], byId: { a: b } } });
    let current: OpenedStoreForTest | null = null;
    const { result, rerender } = renderHook(() => useEpicChatRecords(), {
      wrapper: ({ children }: { readonly children: ReactNode }) => (
        <EpicSessionContext.Provider value={current}>
          {children}
        </EpicSessionContext.Provider>
      ),
    });
    const empty = result.current;
    expect(empty).toEqual([]);
    current = one;
    rerender();
    expect(result.current[0]).toBe(a);
    current = null;
    rerender();
    expect(result.current).toBe(empty);
    current = two;
    rerender();
    expect(result.current[0]).toBe(b);
    const second = result.current;
    act(() => one.store.setState({ chats: { allIds: [], byId: {} } }));
    expect(result.current).toBe(second);
    act(() => two.store.setState({ chats: { allIds: [], byId: {} } }));
    expect(result.current).toBe(empty);
  });

  it("keeps the published chat array across unchanged slices and equal rebuilds", () => {
    const handle = createHandle("equal-miss");
    handleHostIds.set(handle, "served-a");
    const a = chat("a", null);
    const chats = { allIds: ["a"], byId: { a } };
    handle.store.setState({ chats });
    const { result, rerender } = renderHook(() => useEpicChatRecords(), {
      wrapper: openEpicWrapper(handle),
    });
    const first = result.current;
    const chatEntries = vi.spyOn(first, "entries");
    try {
      act(() => handle.store.setState({ chats: { ...chats } }));
      expect(result.current).toBe(first);
      chatEntries.mockClear();
      act(() => handle.store.setState({}));
      act(() => handle.store.setState({}));
      rerender();
      expect(chatEntries).not.toHaveBeenCalled();
      expect(result.current).toBe(first);
    } finally {
      chatEntries.mockRestore();
    }
  });
});
