import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import {
  lookupRow,
  rowsAnswer,
  type LookupReply,
} from "@/lib/chats/__tests__/chat-lookup-fixture";
import type { RemoteHostDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import { remoteEntry } from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import type {
  IStreamSession,
  ServerFrameHandler,
  StatusChangeHandler,
} from "@traycer-clients/shared/host-transport/i-stream-session";
import { LogicalStream } from "@traycer-clients/shared/host-transport/remote/logical-stream";
import { TaskMoveSourceActivity } from "@/components/task-move/task-move-source-activity";
import { act, cleanup, render, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  __setHostAgentActivityHealthForTests,
  __setHostAgentActivityStateForTests,
  __resetAgentActivityStoreForTests,
} from "@/stores/agent-activity-store";
import {
  buildTaskMoveMovingModel,
  taskMoveHiddenLine,
} from "@/lib/task-move/task-move-progress";
import { baseMove } from "@/lib/task-move/__tests__/task-move-fixtures";
import { chatRecordKey } from "@/stores/epics/open-epic/chat-record-head";
import type { TaskMove } from "@traycer/protocol/host/epic/task-move-cloud";
import { LIST_CHAT_RECORDS_MAX_IDS } from "@traycer/protocol/host/epic/chat-records";
import type {
  ChatRecordRef,
  ChatRecordRefRemoval,
} from "@/stores/epics/open-epic/chat-record-refs";
import type { PermissionRole } from "@/lib/epic-collaborator-roles";
import { useTaskMoveDialogStore } from "@/stores/task-move/task-move-dialog-store";
import { HOST_STREAM_REOPEN_INITIAL_BACKOFF_MS } from "@traycer-clients/shared/host-client/host-connection-reconnect-engine";
import {
  hostConnectionRefCountForTest,
  resetHostConnectionRegistryForTest,
} from "@traycer-clients/shared/host-client/host-connection-registry";

const harness = vi.hoisted(() => ({
  role: null as PermissionRole | null,
  readTask: vi.fn(),
  projectedUserId: "user-me",
  ownedByViewer: true,
  projectedTitle: "Turn",
  asked: [] as string[],
  poll: vi.fn(),
  directory: [] as RemoteHostDirectoryEntry[],
  readyHostIds: new Set<string>(),
  chatRecordRefsByKey: {} as Record<string, ChatRecordRef>,
  chatRecordRefsRemovedAt: {} as Record<string, ChatRecordRefRemoval>,
}));

interface ExactRead {
  readonly cacheKeyIdentity?: readonly string[];
  readonly params: { readonly select: { readonly ids: readonly string[] } };
}

const namedRows = vi.hoisted(() => ({
  hold: vi.fn(() => () => undefined),
  query: vi.fn(),
  response: undefined as LookupReply | undefined,
  read: null as ((request: ExactRead) => LookupReply) | null,
}));
vi.mock("@/lib/chats/ensure-chats-held", () => ({
  ensureChatsHeld: namedRows.hold,
}));
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: (hostId: string | null) =>
    hostId === null ? null : { hostId },
}));
vi.mock("@/hooks/host/use-host-queries", () => ({
  useHostQueries: (args: {
    options: { enabled: boolean };
    requests: readonly ExactRead[];
    combine: (results: { isSuccess: boolean; data: unknown }[]) => unknown;
  }) => {
    if (!args.options.enabled) return [];
    const read = namedRows.read;
    if (read !== null) {
      return args.combine(
        args.requests.map((request) => ({
          isSuccess: true,
          data: read(request),
        })),
      );
    }
    if (namedRows.response === undefined) return [];
    namedRows.query(args);
    return args.combine([{ isSuccess: true, data: namedRows.response }]);
  },
}));
vi.mock("@/hooks/host/use-host-supports-method", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/host/use-host-supports-method")
  >()),
  useHostMethodSchemaVersion: () => ({ major: 1, minor: 19 }),
}));

function projectedChat() {
  return {
    id: "chat-turn",
    title: harness.projectedTitle,
    hostId: "host-a",
    appearance: null,
    userId: harness.projectedUserId,
    ownedByViewer: harness.ownedByViewer,
  };
}

const registry = vi.hoisted(() => {
  const handle = {
    hostId: "host-a",
    store: {
      getState: () => ({
        permissionRole: harness.role,
        chats: { byId: { "chat-turn": projectedChat() } },
      }),
      subscribe: () => () => undefined,
    },
  };
  return {
    subscribe: () => () => undefined,
    peek: () => (harness.role === null ? null : handle),
  };
});

vi.mock("@/lib/registries/epic-session-registry", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/lib/registries/epic-session-registry")
  >()),
  getOpenEpicRegistry: () => registry,
}));

const stream = vi.hoisted(() => ({
  onServerFrame: vi.fn<(listener: ServerFrameHandler) => void>(),
  onStatusChange: vi.fn<(listener: StatusChangeHandler) => void>(),
  close: vi.fn(),
}));
const subscribeAtVersion = vi.fn<
  () => Pick<IStreamSession, "close" | "onStatusChange" | "onServerFrame">
>(() => stream);
vi.mock("@/hooks/host/use-host-stream-client-for", () => ({
  useHostStreamClientFor: () => ({
    subscribeAtVersion,
    subscribe: () => stream,
  }),
}));
vi.mock("@/lib/host/stream-auth-revalidator", () => ({
  useStreamAuthRevalidator: () => null,
}));

vi.mock("@/lib/epic-selectors", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/epic-selectors")>()),
  useEpicPermissionRole: () => harness.role,
}));
vi.mock("@/hooks/host/use-request-context-user-id", () => ({
  useRequestContextUserId: () => "user-me",
}));
vi.mock("@/hooks/use-epic-store", () => ({
  useMaybeEpicStore: (
    selector: (state: {
      readonly chats: {
        readonly byId: Readonly<
          Record<
            string,
            {
              readonly id: string;
              readonly title: string;
              readonly hostId: string | null;
              readonly appearance: null;
              readonly userId: string | null;
              readonly ownedByViewer: boolean;
            }
          >
        >;
      };
      readonly chatRecordRefs: {
        readonly byKey: Readonly<Record<string, ChatRecordRef>>;
        readonly removedAt: Readonly<Record<string, ChatRecordRefRemoval>>;
        readonly seq: number;
        readonly viewerGeneration: number;
      };
    }) => unknown,
  ) =>
    selector({
      chats: {
        byId: {
          "chat-turn": projectedChat(),
          "chat-bg": {
            id: "chat-bg",
            title: "Background",
            hostId: "host-b",
            appearance: null,
            userId: "user-me",
            ownedByViewer: true,
          },
          "chat-idle": {
            id: "chat-idle",
            title: "Idle",
            hostId: "host-a",
            appearance: null,
            userId: "user-me",
            ownedByViewer: true,
          },
        },
      },
      chatRecordRefs: {
        byKey: harness.chatRecordRefsByKey,
        removedAt: harness.chatRecordRefsRemovedAt,
        seq: 0,
        viewerGeneration: 0,
      },
    }),
}));
vi.mock("@/hooks/environment/use-environment-list-query", () => ({
  useEnvironmentListQuery: () => ({ data: { environments: [] } }),
}));
vi.mock("@/hooks/epics/use-epic-collaborators-query", () => ({
  useEpicCollaboratorsQuery: () => ({ data: undefined }),
}));
vi.mock("@/hooks/chats/use-cloud-chat-queries", () => ({
  useCloudChatViewerId: () => "user-me",
}));
vi.mock("@/stores/notifications/merged-notifications", () => ({
  useMergedNotificationSelector: (
    select: (rows: readonly object[]) => unknown,
  ) =>
    select(
      harness.asked.map((moveId) => ({
        payload: { kind: "taskMoveRequest", epicId: "task-1", moveId },
      })),
    ),
}));
vi.mock("@/hooks/task-move/use-task-move-calls", () => ({
  useTaskMoveQuery: (taskId: string | null, poll: unknown) => {
    harness.readTask(taskId);
    harness.poll(poll);
    return { data: undefined };
  },
}));
vi.mock("@/hooks/host/use-host-directory-list-query", () => ({
  useHostDirectoryList: () => ({ data: harness.directory }),
}));
vi.mock("@/hooks/host/use-host-lease", () => ({
  useHostLeases: () => [],
}));
vi.mock("@/hooks/host/use-remote-sessions-poll-readiness", () => ({
  useRemoteSessionsPollReadiness: () => (hostId: string) =>
    harness.readyHostIds.has(hostId),
}));
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useOptionalHostClient: () => ({ getRequestContextUserId: () => "user-me" }),
  useHostBinding: () => ({
    directory: {
      findById: (id: string) =>
        harness.directory.find((row) => row.hostId === id),
    },
  }),
}));

const {
  movedChatOwnersOf,
  useMovedChatPlacements,
  useTaskMove,
  useTaskMoveSurroundings,
} = await import("../use-task-move-progress");

beforeEach(() => {
  namedRows.hold.mockClear();
  namedRows.query.mockClear();
  namedRows.response = undefined;
  namedRows.read = null;
  stream.onServerFrame.mockClear();
  stream.onStatusChange.mockClear();
  stream.close.mockClear();
  subscribeAtVersion.mockClear();
  harness.role = null;
  harness.readTask.mockClear();
  harness.projectedUserId = "user-me";
  harness.ownedByViewer = true;
  harness.projectedTitle = "Turn";
  harness.asked = [];
  harness.poll.mockClear();
  harness.directory = [];
  harness.readyHostIds = new Set();
  harness.chatRecordRefsByKey = {};
  harness.chatRecordRefsRemovedAt = {};
  useTaskMoveDialogStore.getState().reset();
});

afterEach(() => {
  cleanup();
  resetHostConnectionRegistryForTest();
  vi.useRealTimers();
  __resetAgentActivityStoreForTests();
});

describe("useTaskMove", () => {
  it("does not read for a recipient whose task role is unresolved and has no request", () => {
    harness.role = null;
    renderHook(() => useTaskMove("task-1"));
    expect(harness.readTask).toHaveBeenCalledWith(null);
  });

  it("refreshes an open editor task for each new invitation even with an older notice present", () => {
    harness.role = "editor";
    const view = renderHook(() => useTaskMove("task-1"));
    expect(harness.poll).toHaveBeenLastCalledWith("while-moving");
    harness.asked = ["first"];
    view.rerender();
    expect(harness.poll).toHaveBeenLastCalledWith({ invitations: "first" });
    harness.asked = ["first", "second"];
    view.rerender();
    expect(harness.poll).toHaveBeenLastCalledWith({
      invitations: "first,second",
    });
  });

  it("reads while a request is present and keeps reading after the request clears once start was recorded", () => {
    harness.role = null;
    harness.asked = ["first"];
    const view = renderHook(() => useTaskMove("task-1"));
    expect(harness.readTask).toHaveBeenLastCalledWith("task-1");
    harness.asked = [];
    useTaskMoveDialogStore.getState().showStarted({
      taskId: "task-1",
      moveId: "move-1",
      teamName: "Acme",
      viewerId: "user-me",
    });
    view.rerender();
    expect(harness.readTask).toHaveBeenLastCalledWith("task-1");
  });

  it("keeps reading when role drops to null while a task freeze is published", () => {
    harness.role = null;
    useTaskMoveDialogStore.getState().setFrozenTask("task-1", {
      moveId: "move-1",
      toName: "Acme",
      line: "Moving to Acme",
    });
    renderHook(() => useTaskMove("task-1"));
    expect(harness.readTask).toHaveBeenLastCalledWith("task-1");
  });

  it("reads for owners and editors", () => {
    harness.role = "owner";
    const owner = renderHook(() => useTaskMove("task-1"));
    expect(harness.readTask).toHaveBeenLastCalledWith("task-1");
    owner.unmount();
    harness.role = "editor";
    renderHook(() => useTaskMove("task-1"));
    expect(harness.readTask).toHaveBeenLastCalledWith("task-1");
  });
});

describe("useTaskMoveSurroundings", () => {
  it("uses directory offline evidence, leaves unknown evidence indeterminate, and lets a ready session prove return", () => {
    const move = baseMove({
      chats: [{ chatId: "chat-1", sourceHostId: "host-a", state: "pending" }],
    });
    const source = remoteEntry("host-a", null);
    const unavailable = {
      ...source,
      transportDialability: "not-dialable" as const,
    };
    harness.directory = [
      {
        ...unavailable,
        remoteStatus: { ...source.remoteStatus, connectivity: "offline" },
      },
    ];
    const view = renderHook(() =>
      useTaskMoveSurroundings("task-1", move, null, true),
    );
    expect([...view.result.current.offlineHostIds]).toEqual(["host-a"]);
    expect([...view.result.current.onlineHostIds]).toEqual([]);

    harness.directory = [
      {
        ...unavailable,
        remoteStatus: { ...source.remoteStatus, connectivity: "unknown" },
      },
    ];
    view.rerender();
    expect([...view.result.current.offlineHostIds]).toEqual([]);
    expect([...view.result.current.onlineHostIds]).toEqual([]);

    harness.readyHostIds = new Set(["host-a"]);
    view.rerender();
    expect([...view.result.current.onlineHostIds]).toEqual(["host-a"]);
    expect([...view.result.current.offlineHostIds]).toEqual([]);
  });

  const pending = {
    chatId: "chat-turn",
    sourceHostId: "host-a",
    fromOwnerUserId: "user-me",
    state: "pending",
  } as const;
  function turnOn(hostId: string) {
    __setHostAgentActivityHealthForTests(hostId, { connectionStatus: "open" });
    __setHostAgentActivityStateForTests(
      hostId,
      { "task-1": { working: ["chat-turn"], turn: ["chat-turn"] } },
      "local",
      null,
    );
  }

  function turnOnCloudUnion(hostId: string, chatIds: readonly string[]) {
    __setHostAgentActivityHealthForTests(hostId, {
      connectionStatus: "open",
    });
    __setHostAgentActivityStateForTests(
      hostId,
      { "task-1": { working: [...chatIds], turn: [...chatIds] } },
      "cloud",
      "connected",
    );
  }

  it("holds the named move rows while the task is visible", () => {
    harness.role = "editor";
    const move = baseMove({ chats: [pending] });
    renderHook(() => useTaskMoveSurroundings("task-1", move, null, true));

    expect(namedRows.hold).toHaveBeenCalledWith(
      expect.objectContaining({ hostId: "host-a" }),
      ["chat-turn"],
      "host-a",
    );
  });

  it("reads only the move's IDs from the cloud when the task is closed", () => {
    const chats = [
      { ...pending, chatId: "first", sourceHostId: "host-a" },
      { ...pending, chatId: "second", sourceHostId: "host-b" },
      { ...pending, chatId: "mismatch" },
    ];
    namedRows.response = rowsAnswer({
      chats: [
        lookupRow("first", {
          title: "First",
          originHostId: "host-a",
          ownerUserId: "user-me",
        }),
        lookupRow("second", {
          title: "Second",
          originHostId: "host-b",
          ownerUserId: "user-me",
        }),
        lookupRow("mismatch", { ownerUserId: "another-owner" }),
      ],
    });
    const move = baseMove({ chats });
    const { result } = renderHook(() =>
      useTaskMoveSurroundings("task-1", move, null, true),
    );

    expect(namedRows.query).toHaveBeenCalledWith(
      expect.objectContaining({
        client: { hostId: POOL_HOST_ID },
        requests: [
          expect.objectContaining({
            method: "epic.listChatRecords",
            params: {
              epicId: "task-1",
              hasDocReplica: false,
              knownRevision: null,
              select: { kind: "ids", ids: ["first", "mismatch", "second"] },
            },
          }),
        ],
      }),
    );
    expect(result.current.agentTitles.get("first")).toBe("First");
    expect(result.current.agentTitles.get("second")).toBe("Second");
    expect(result.current.agentTitles.has("mismatch")).toBe(false);
  });

  it("reads the rekeyed row again without refreshing an unchanged batch", () => {
    harness.role = null;
    const movingJob = { ...pending, chatId: "a-moved" };
    const jobs = [
      movingJob,
      ...Array.from({ length: LIST_CHAT_RECORDS_MAX_IDS }, (_, index) => ({
        ...pending,
        chatId: `other-${index}`,
      })),
    ];
    const moving = baseMove({
      chats: jobs,
      to: { kind: "team", environmentId: "env-new" },
      targetHostId: "host-new",
    });
    const answers = new Map<string, LookupReply>();
    const sent: string[][] = [];
    let atDestination = false;
    namedRows.read = (request) => {
      const ids = request.params.select.ids;
      const key = JSON.stringify([ids, request.cacheKeyIdentity]);
      const cached = answers.get(key);
      if (cached !== undefined) return cached;
      sent.push([...ids]);
      const answer = rowsAnswer({
        absent: ids.filter((id) => id !== movingJob.chatId),
        chats: ids.includes(movingJob.chatId)
          ? [
              lookupRow(
                movingJob.chatId,
                atDestination
                  ? {
                      title: "Destination title",
                      ownerUserId: "env-new",
                      originHostId: "host-new",
                      ownerEpoch: 2,
                    }
                  : {
                      title: "Source title",
                      ownerUserId: movingJob.fromOwnerUserId,
                      originHostId: movingJob.sourceHostId,
                    },
              ),
            ]
          : [],
      });
      answers.set(key, answer);
      return answer;
    };
    const view = renderHook(
      ({ move }: { readonly move: TaskMove }) =>
        useTaskMoveSurroundings("task-1", move, null, true),
      { initialProps: { move: moving } },
    );
    expect(sent).toHaveLength(2);
    expect(view.result.current.agentTitles.get(movingJob.chatId)).toBe(
      "Source title",
    );

    atDestination = true;
    view.rerender({
      move: {
        ...moving,
        chats: [
          { ...movingJob, state: "rekeyed", ownerEpoch: 2 },
          ...jobs.slice(1),
        ],
      },
    });
    expect(view.result.current.agentTitles.get(movingJob.chatId)).toBe(
      "Destination title",
    );
    expect(sent).toHaveLength(3);
    expect(sent[2]).toEqual(sent[0]);
  });

  it("only counts a live answer on the source computer even when another has the same chat id", () => {
    const move = baseMove({ chats: [pending] });
    harness.role = "editor";
    harness.directory = [remoteEntry("host-a", null)];
    turnOn("host-b");
    const view = renderHook(() =>
      useTaskMoveSurroundings("task-1", move, null, true),
    );
    expect(view.result.current.busyChatIds.has("chat-turn")).toBe(false);
    act(() => turnOn("host-a"));
    expect(view.result.current.stoppableChatIds.has("chat-turn")).toBe(true);
    act(() =>
      __setHostAgentActivityHealthForTests("host-a", {
        connectionStatus: "reconnecting",
      }),
    );
    expect(view.result.current.busyChatIds.has("chat-turn")).toBe(false);
  });

  it("watches only computers still saving and releases them when the save step ends", () => {
    const a = remoteEntry("host-a", null);
    const b = remoteEntry("host-b", null);
    harness.directory = [a, b];
    const second = { ...pending, chatId: "other", sourceHostId: "host-b" };
    const view = renderHook(
      (move: TaskMove) => useTaskMoveSurroundings("task-1", move, null, true),
      { initialProps: baseMove({ chats: [pending, second] }) },
    );
    expect(view.result.current.localSources).toEqual([a, b]);
    view.rerender(
      baseMove({ chats: [pending, { ...second, state: "published" }] }),
    );
    expect(view.result.current.localSources).toEqual([a]);
    view.rerender(
      baseMove({ chats: [pending, { ...second, state: "unknown" }] }),
    );
    expect(view.result.current.localSources).toEqual([]);
    view.rerender(baseMove({ chats: [{ ...pending, state: "copying" }] }));
    expect(view.result.current.localSources).toEqual([]);
  });

  const state = {
    kind: "state",
    hasBinaryPayload: false,
    servedBy: "local",
    byEpic: { "task-1": { working: ["chat-turn"], turn: ["chat-turn"] } },
  };
  const lost = {
    kind: "fatalError",
    signInVerdict: null,
    details: {
      code: "TRANSPORT_LOST",
      reason: "The transport closed.",
      incompatibleMethods: null,
      upgradeGuidance: null,
    },
  } as const;

  function mountSource() {
    harness.role = "editor";
    harness.directory = [remoteEntry("host-a", null)];
    turnOnCloudUnion("host-a", ["chat-turn"]);
    const move = baseMove({ chats: [pending] });
    const view = renderHook(() =>
      useTaskMoveSurroundings("task-1", move, null, true),
    );
    const { localSources, recordTurns } = view.result.current;
    const watch = render(
      <TaskMoveSourceActivity
        source={localSources[0]}
        taskId="task-1"
        record={recordTurns}
      />,
    );
    return { view, watch };
  }

  function watchSource() {
    const { view, watch } = mountSource();
    const [[status]] = stream.onStatusChange.mock.calls;
    const [[frame]] = stream.onServerFrame.mock.calls;
    act(() => {
      status("open", null, null, null);
      frame(state, null);
    });
    const { canStopNow } = view.result.current;
    function expectStop(allowed: boolean) {
      expect(view.result.current.stoppableChatIds.has("chat-turn")).toBe(
        allowed,
      );
      expect(canStopNow("chat-turn")).toBe(allowed);
    }
    expectStop(true);
    return { status, frame, expectStop, hide: watch.unmount };
  }

  it("keeps Stop unavailable and releases the lease when an older host immediately refuses local activity", () => {
    vi.useFakeTimers();
    const refused = new LogicalStream({
      streamId: 1,
      method: "agent.activity.subscribe",
      paramsProvider: () => ({ plane: "local-only" }),
      schemaVersion: { major: 1, minor: 2 },
      requiredSchemaVersion: { major: 1, minor: 2 },
      qos: 1,
      port: {
        sendStreamFrame: () => undefined,
        closeStream: () => undefined,
        requestSessionReconnect: () => undefined,
        streamOutboundDebtBytes: () => 0,
      },
    });
    refused.goFatal({
      ...lost.details,
      code: "INCOMPATIBLE",
      reason: "Unsupported stream version",
    });
    subscribeAtVersion.mockReturnValueOnce(refused);

    const { view, watch } = mountSource();
    expect(view.result.current.stoppableChatIds.has("chat-turn")).toBe(false);
    expect(view.result.current.canStopNow("chat-turn")).toBe(false);
    expect(hostConnectionRefCountForTest("host-a")).toBe(1);
    vi.advanceTimersByTime(HOST_STREAM_REOPEN_INITIAL_BACKOFF_MS * 2);
    expect(subscribeAtVersion).toHaveBeenCalledTimes(1);
    watch.unmount();
    expect(hostConnectionRefCountForTest("host-a")).toBe(0);
  });

  it("restores the source turn on continued without another snapshot", () => {
    const { status, expectStop } = watchSource();
    expect(subscribeAtVersion).toHaveBeenCalledWith(
      "agent.activity.subscribe",
      expect.anything(),
      { plane: "local-only" },
    );
    act(() => status("reconnecting", null, null, "held"));
    expectStop(false);
    act(() => status("open", null, null, "continued"));
    expectStop(true);
  });

  it("keeps updates during a hold private until the stream continues", () => {
    const { status, frame, expectStop } = watchSource();
    act(() => frame({ ...state, byEpic: {} }, null));
    expectStop(false);
    act(() => {
      status("reconnecting", null, null, "held");
      frame(state, null);
    });
    expectStop(false);
    act(() => status("open", null, null, "continued"));
    expectStop(true);
  });

  it("drops held turns until a fresh local frame after an ordinary reconnect", () => {
    const { status, frame, expectStop, hide } = watchSource();
    act(() => {
      status("reconnecting", null, null, "held");
      status("reconnecting", null, null, null);
      status("open", null, null, null);
    });
    expectStop(false);
    act(() => frame({ ...state, servedBy: "cloud" }, null));
    expectStop(false);
    act(() => frame(state, null));
    expectStop(true);
    hide();
    expect(stream.close).toHaveBeenCalledTimes(1);
  });

  it("reopens a lost stream and accepts turns only from its replacement", () => {
    vi.useFakeTimers();
    const { status, frame, expectStop } = watchSource();
    act(() => status("closed", lost, null, null));
    expectStop(false);
    expect(subscribeAtVersion).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(HOST_STREAM_REOPEN_INITIAL_BACKOFF_MS);
    expect(subscribeAtVersion).toHaveBeenCalledTimes(2);
    const [, [nextStatus]] = stream.onStatusChange.mock.calls;
    const [, [nextFrame]] = stream.onServerFrame.mock.calls;
    act(() => {
      nextStatus("open", null, null, null);
      status("open", null, null, "continued");
      frame(state, null);
    });
    expectStop(false);
    act(() => nextFrame(state, null));
    expectStop(true);
    act(() => nextStatus("closed", lost, null, null));
    vi.advanceTimersByTime(HOST_STREAM_REOPEN_INITIAL_BACKOFF_MS);
    expect(subscribeAtVersion).toHaveBeenCalledTimes(3);
  });

  it("cancels a pending reopen when Hide unmounts the tracker", () => {
    vi.useFakeTimers();
    const { status, hide } = watchSource();
    const before = vi.getTimerCount();
    act(() => status("closed", lost, null, null));
    expect(vi.getTimerCount()).toBe(before + 1);
    hide();
    vi.advanceTimersByTime(HOST_STREAM_REOPEN_INITIAL_BACKOFF_MS);
    expect(subscribeAtVersion).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["another host", "host-b"],
    ["the source host", "host-a"],
  ])(
    "does not enable Stop from a connected cloud union on %s",
    (_case, unionHostId) => {
      const move = baseMove({ chats: [pending] });
      harness.role = "editor";
      harness.directory = [remoteEntry("host-a", null)];
      turnOnCloudUnion(unionHostId, ["chat-turn"]);

      const view = renderHook(() =>
        useTaskMoveSurroundings("task-1", move, null, true),
      );
      const model = buildTaskMoveMovingModel(move, view.result.current);
      expect(view.result.current.busyChatIds.has("chat-turn")).toBe(false);
      expect(view.result.current.stoppableChatIds.has("chat-turn")).toBe(false);
      expect(view.result.current.canStopNow("chat-turn")).toBe(false);
      expect(model.rows[0]?.canStop).toBe(false);
    },
  );

  it("does not enable Stop after the source changes from local activity to a connected cloud union", () => {
    const move = baseMove({ chats: [pending] });
    harness.role = "editor";
    harness.directory = [remoteEntry("host-a", null)];
    turnOn("host-a");
    const view = renderHook(() =>
      useTaskMoveSurroundings("task-1", move, null, true),
    );
    expect(view.result.current.stoppableChatIds.has("chat-turn")).toBe(true);

    const check = view.result.current.canStopNow;
    expect(check("chat-turn")).toBe(true);
    act(() => turnOnCloudUnion("host-a", ["chat-turn"]));
    expect(check("chat-turn")).toBe(false);
    const model = buildTaskMoveMovingModel(move, view.result.current);
    expect(view.result.current.busyChatIds.has("chat-turn")).toBe(false);
    expect(view.result.current.stoppableChatIds.has("chat-turn")).toBe(false);
    expect(view.result.current.canStopNow("chat-turn")).toBe(false);
    expect(model.rows[0]?.canStop).toBe(false);
  });

  it.each([
    "no route",
    "no directory row",
    "no task role",
    "unknown owner",
    "different owner",
    "someone else's chat",
  ])("keeps Stop off an answering chat with %s", (reason) => {
    turnOn("host-a");
    harness.role = reason === "no task role" ? null : "editor";
    harness.ownedByViewer = reason !== "someone else's chat";
    if (reason === "different owner") harness.projectedUserId = "other";
    const entry = remoteEntry("host-a", null);
    if (reason !== "no directory row")
      harness.directory = [
        reason === "no route" ? { ...entry, websocketUrl: null } : entry,
      ];
    const move = baseMove({
      chats: [
        reason === "unknown owner"
          ? { ...pending, fromOwnerUserId: null }
          : pending,
      ],
    });
    const view = renderHook(() =>
      useTaskMoveSurroundings("task-1", move, null, true),
    );
    const model = buildTaskMoveMovingModel(move, view.result.current);
    expect(model.rows[0]?.status).toBe("Still answering");
    expect(model.rows[0]?.canStop).toBe(false);
    if (reason === "different owner" || reason === "unknown owner")
      expect(view.result.current.agentTitles.has("chat-turn")).toBe(false);
  });

  it("uses the started team name only when the start matches the move id", () => {
    const move = baseMove({});
    const started = {
      taskId: "task-1",
      moveId: move.moveId,
      teamName: "Started team",
      viewerId: "user-me",
    };
    const view = renderHook(
      ({ currentStarted }: { readonly currentStarted: typeof started }) =>
        useTaskMoveSurroundings("task-1", move, currentStarted, true),
      { initialProps: { currentStarted: started } },
    );
    expect(view.result.current.toName).toBe("Started team");
    const matched = view.result.current.startedHere;

    view.rerender({ currentStarted: { ...started, moveId: "different-move" } });
    expect(view.result.current.toName).toBe("the team");
    expect([matched, view.result.current.startedHere]).toEqual([true, false]);
  });

  it("does not attribute another viewer’s start to the current account", () => {
    const move = baseMove({});
    const view = renderHook(() =>
      useTaskMoveSurroundings(
        "task-1",
        move,
        {
          taskId: "task-1",
          moveId: move.moveId,
          teamName: "Started team",
          viewerId: "user-other",
        },
        true,
      ),
    );
    expect(view.result.current.startedHere).toBe(false);
  });

  it("keeps the destination owner's chat title after a completed move", () => {
    harness.projectedUserId = "env-acme";
    harness.projectedTitle = "Moved conversation";
    const move = baseMove({
      state: "done",
      chats: [
        {
          chatId: "chat-turn",
          sourceHostId: "host-a",
          fromOwnerUserId: "user-me",
          state: "rekeyed",
        },
      ],
    });
    const view = renderHook(() =>
      useTaskMoveSurroundings("task-1", move, null, true),
    );
    expect(view.result.current.agentTitles.get("chat-turn")).toBe(
      "Moved conversation",
    );
  });

  it.each(["host-a", "owner@example.invalid", "192.0.2.1"])(
    "keeps offline evidence without showing the label %s",
    (label) => {
      const entry = remoteEntry("host-a", null);
      harness.directory = [
        {
          ...entry,
          label,
          transportDialability: "not-dialable",
          remoteStatus: { ...entry.remoteStatus, connectivity: "offline" },
        },
      ];
      const move = baseMove({ chats: [pending] });
      const view = renderHook(() =>
        useTaskMoveSurroundings("task-1", move, null, true),
      );
      const model = buildTaskMoveMovingModel(move, view.result.current);
      expect(taskMoveHiddenLine(model)).toContain(
        "Unnamed computer went offline",
      );
      expect(model.rows[0]?.status).toBe("Waiting for Unnamed computer");
    },
  );

  it("reads the task's chats only while there is a move", () => {
    const view = renderHook(
      ({ move }: { readonly move: TaskMove | null }) =>
        useTaskMoveSurroundings("task-1", move, null, true),
      { initialProps: { move: null as TaskMove | null } },
    );
    expect(view.result.current.agentTitles.size).toBe(0);

    view.rerender({ move: baseMove({}) });
    expect(view.result.current.agentTitles.get("chat-turn")).toBe("Turn");
    expect(view.result.current.agentHosts.get("chat-bg")).toBe("host-b");
    expect(view.result.current.agentAppearances.size).toBe(3);
  });

  it("returns empty session-backed maps when parked and inactive", () => {
    turnOn("host-a");
    const view = renderHook(() =>
      useTaskMoveSurroundings(
        "task-1",
        baseMove({ chats: [pending] }),
        null,
        false,
      ),
    );
    expect([...view.result.current.busyChatIds]).toEqual([]);
    expect(view.result.current.agentTitles.size).toBe(0);
    expect(view.result.current.agentHosts.size).toBe(0);
  });
});

describe("useMovedChatPlacements", () => {
  it("reads host, owner, and highest ownerEpoch atomically from chatRecordRefs and skips reads when disabled", () => {
    harness.chatRecordRefsByKey = {
      stale: {
        chatId: "chat-a",
        ownerUserId: "user-a",
        hostId: "host-a1",
        ownerEpoch: 0,
        title: "Old",
        publicId: null,
        pendingMove: false,
        listedHarnessId: null,
        runSettingsSummary: null,
        deltaSeq: null,
      },
      fresh: {
        chatId: "chat-a",
        ownerUserId: "user-a",
        hostId: "host-a2",
        ownerEpoch: 2,
        title: "New",
        publicId: null,
        pendingMove: false,
        listedHarnessId: null,
        runSettingsSummary: null,
        deltaSeq: 1,
      },
    };
    const owners = {
      taskFromOwner: "env-b",
      destinationOwner: "user-a",
      fromOwnerByChatId: new Map<string, string>(),
    };
    const live = renderHook(() =>
      useMovedChatPlacements("task-1", true, owners),
    );
    expect(live.result.current.recordsLoaded).toBe(true);
    expect(live.result.current.placements.get("chat-a")).toEqual({
      hostId: "host-a2",
      ownerUserId: "user-a",
      ownerEpoch: 2,
    });
    expect(live.result.current.hostLineage.get("chat-a")).toEqual({
      lineageHostIds: new Set(["host-a1", "host-a2"]),
      foreignHostIds: new Set(),
    });
    live.unmount();
    const parked = renderHook(() =>
      useMovedChatPlacements("task-1", false, owners),
    );
    expect(parked.result.current.recordsLoaded).toBe(false);
    expect(parked.result.current.placements.size).toBe(0);
    expect(parked.result.current.hostLineage.size).toBe(0);
  });

  it("includes removedAt keys in hostLineage without promoting removed hosts to placements", () => {
    harness.chatRecordRefsRemovedAt = {
      [chatRecordKey("user-me", "host-a0", "chat-a")]: { seq: 1, watermark: 1 },
      [chatRecordKey("user-x", "host-staying", "chat-a")]: {
        seq: 2,
        watermark: 2,
      },
    };
    const view = renderHook(() =>
      useMovedChatPlacements("task-1", true, {
        taskFromOwner: "user-me",
        destinationOwner: "env-acme",
        fromOwnerByChatId: new Map<string, string>(),
      }),
    );
    expect(view.result.current.placements.size).toBe(0);
    expect(view.result.current.hostLineage.get("chat-a")).toEqual({
      lineageHostIds: new Set(["host-a0"]),
      foreignHostIds: new Set(["host-staying"]),
    });
  });

  it("classifies a collaborator chat's lineage against chat.fromOwnerUserId so the task owner's staying private same-id host lands in foreignHostIds", () => {
    harness.chatRecordRefsByKey = {
      collabMoving: {
        chatId: "chat-a",
        ownerUserId: "user-collab",
        hostId: "host-collab",
        ownerEpoch: 1,
        title: "Collab shared",
        publicId: null,
        pendingMove: false,
        listedHarnessId: null,
        runSettingsSummary: null,
        deltaSeq: null,
      },
      ownerStaying: {
        chatId: "chat-a",
        ownerUserId: "user-owner",
        hostId: "host-owner",
        ownerEpoch: 5,
        title: "Owner private",
        publicId: null,
        pendingMove: false,
        listedHarnessId: null,
        runSettingsSummary: null,
        deltaSeq: 2,
      },
      movedTarget: {
        chatId: "chat-a",
        ownerUserId: "env-new",
        hostId: "host-new",
        ownerEpoch: 2,
        title: "Collab moved",
        publicId: null,
        pendingMove: false,
        listedHarnessId: null,
        runSettingsSummary: null,
        deltaSeq: 1,
      },
    };
    harness.chatRecordRefsRemovedAt = {
      [chatRecordKey("user-collab", "host-collab-old", "chat-a")]: {
        seq: 1,
        watermark: 0,
      },
      [chatRecordKey("user-owner", "host-owner-old", "chat-a")]: {
        seq: 2,
        watermark: 4,
      },
    };
    const move = baseMove({
      from: { kind: "personal", userId: "user-owner" },
      to: { kind: "team", environmentId: "env-new" },
      targetHostId: "host-new",
      chats: [
        {
          chatId: "chat-a",
          state: "rekeyed",
          sourceHostId: "host-collab",
          fromOwnerUserId: "user-collab",
          ownerEpoch: 2,
        },
      ],
    });
    const view = renderHook(() =>
      useMovedChatPlacements("task-1", true, movedChatOwnersOf(move)),
    );
    expect(view.result.current.placements.get("chat-a")).toEqual({
      hostId: "host-new",
      ownerUserId: "env-new",
      ownerEpoch: 2,
    });
    expect(view.result.current.hostLineage.get("chat-a")).toEqual({
      lineageHostIds: new Set(["host-collab", "host-collab-old", "host-new"]),
      foreignHostIds: new Set(["host-owner", "host-owner-old"]),
    });
  });

  it("filters by destinationOwner before ranking and separates third-owner hosts into foreignHostIds", () => {
    harness.chatRecordRefsByKey = {
      sourceHost: {
        chatId: "chat-a",
        ownerUserId: "user-me",
        hostId: "host-a",
        ownerEpoch: 1,
        title: "Prior source",
        publicId: null,
        pendingMove: false,
        listedHarnessId: null,
        runSettingsSummary: null,
        deltaSeq: null,
      },
      stayingOtherOwner: {
        chatId: "chat-a",
        ownerUserId: "user-x",
        hostId: "host-x",
        ownerEpoch: 4,
        title: "Staying namesake",
        publicId: null,
        pendingMove: false,
        listedHarnessId: null,
        runSettingsSummary: null,
        deltaSeq: 2,
      },
      movedContinuation: {
        chatId: "chat-a",
        ownerUserId: "env-acme",
        hostId: "host-c",
        ownerEpoch: 3,
        title: "Moved continuation",
        publicId: null,
        pendingMove: false,
        listedHarnessId: null,
        runSettingsSummary: null,
        deltaSeq: 1,
      },
    };
    const view = renderHook(() =>
      useMovedChatPlacements("task-1", true, {
        taskFromOwner: "user-me",
        destinationOwner: "env-acme",
        fromOwnerByChatId: new Map<string, string>(),
      }),
    );
    expect(view.result.current.placements.get("chat-a")).toEqual({
      hostId: "host-c",
      ownerUserId: "env-acme",
      ownerEpoch: 3,
    });
    expect(view.result.current.hostLineage.get("chat-a")).toEqual({
      lineageHostIds: new Set(["host-a", "host-c"]),
      foreignHostIds: new Set(["host-x"]),
    });
  });
});
