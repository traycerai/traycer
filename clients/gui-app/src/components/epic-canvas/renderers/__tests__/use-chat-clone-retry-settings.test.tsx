import {
  bindAccountPreferences,
  boundAccountPreferences,
} from "@/lib/persist/preference-storage";
import { useComposerRunSettingsStore } from "@/stores/composer/composer-run-settings-store";
import {
  installPayers,
  atlas,
} from "@/lib/traycer-accounts/__tests__/paying-accounts";
import { installFakeWebLocks } from "@/lib/persist/test-support/fake-web-locks";
import type { ReactNode } from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook } from "@testing-library/react";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import { toast } from "sonner";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import type { IHostDirectoryService } from "@traycer-clients/shared/host-client/host-runtime";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { MINIMUM_HOST_VERSION } from "@traycer-clients/shared/host-client/minimum-host-version";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import {
  HostRpcError,
  type ResponseOfMethod,
} from "@traycer-clients/shared/host-transport/host-messenger";
import {
  recordNegotiatedHostManifest,
  recordNegotiatedHostMethods,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type { ChatStreamCallbacks } from "@traycer-clients/shared/host-transport/chat-stream-client";
import {
  AUTHENTICATED_USER_FIXTURE_ID,
  createAuthenticatedUserFixture,
} from "@traycer-clients/shared/test-fixtures/authenticated-user";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { agentGuiListHarnessesV91 } from "@traycer/protocol/host/agent/gui/contracts";
import { guiHarnessOptionSchema } from "@traycer/protocol/host/agent/gui/unary-schemas";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import {
  hostRpcRegistry,
  type GuiHarnessOption,
  type HostRpcRegistry,
} from "@traycer/protocol/host/index";
import type { Chat } from "@traycer/protocol/persistence/epic/schemas";
import type { CloudChatSummary } from "@traycer/protocol/host/epic/cloud-chat";
import {
  useChatRunSettings,
  useChatRunSettingsBatch,
} from "@/hooks/chats/use-chat-run-settings-query";
import type { CreateChatMutationInput } from "@/hooks/epic/use-epic-chat-mutations";
import { CLONE_SETTINGS_READ_BUDGET_MS } from "@/lib/commands/actions/clone-settings-read";
import type { CreateChatCommandCallbacks } from "@/lib/commands/actions/new-chat";
import { createAppQueryClient } from "@/lib/query-client";
import { hostRpcSchedulingPolicy } from "@/lib/host-rpc-policy/host-method-policy-table";
import {
  disposeAllChatSessions,
  getChatSessionRegistry,
} from "@/lib/registries/chat-session-registry";
import { useAuthStore } from "@/stores/auth/auth-store";
import type { ChatProjection } from "@/stores/epics/open-epic/types";
import {
  answeringWorkspaceContext,
  createLaneSessionDriver,
  emptyWorkspaceContext,
  laneTask,
} from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import { openStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";
import { EpicSessionContext } from "@/lib/registries/epic-session-registry";
import {
  createChatSessionStore,
  type ChatSessionStoreHandle,
} from "@/stores/chats/chat-session-store";
import { IMMEDIATE_STREAM_FLUSH_COORDINATOR } from "@/stores/chats/stream-flush-coordinator";
import { CHAT_STORE_TEST_ENVIRONMENT } from "@/stores/chats/test-support/chat-store-test-environment";
import { useChatCloneOnHostSwitch } from "../use-chat-clone-on-host-switch";
import { PeerMessenger } from "./peer-messenger-test-support";

/**
 * The real hook, wired to the real clone flow: what the Clone click sends on
 * the fork attempt, and where the settings-only retry finds the source chat's
 * run settings (an open session, the source computer, this window's cache, a
 * cached tuple). Only the edges are faked: the create mutation, the
 * toast and the app-wide host selection. The messenger answers per peer, so a
 * tuple the target is asked for is never the source's.
 */

interface Mocks {
  readonly binding: { current: unknown };
  readonly createChat: {
    current: (
      request: CreateChatMutationInput,
      callbacks: CreateChatCommandCallbacks,
    ) => void;
  };
}

const mocks = vi.hoisted((): Mocks => ({
  binding: { current: null },
  createChat: { current: () => undefined },
}));

vi.mock("sonner", () => ({
  toast: Object.assign(vi.fn(), { error: vi.fn(), info: vi.fn() }),
}));

vi.mock("@/lib/host", () => ({
  useHostBinding: () => mocks.binding.current,
}));

vi.mock("@/hooks/epic/use-chat-target-attachment", () => ({
  useChatTargetAttachment: () => null,
}));

vi.mock("@/hooks/host/use-effective-host-id", () => ({
  useEffectiveHostId: () => "target-host",
  useDerivedEffectiveHostId: () => "target-host",
}));

vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => ({}),
}));

vi.mock("@/hooks/epic/use-epic-chat-mutations", () => ({
  useEpicCreateChatForHostClient: () => ({
    mutateAsync: (request: CreateChatMutationInput) =>
      new Promise((resolve, reject) => {
        mocks.createChat.current(request, {
          onSuccess: resolve,
          onError: reject,
        });
      }),
  }),
}));

vi.mock("@/hooks/epic/use-epic-nested-focus-navigation", () => ({
  useEpicNestedFocusNavigation: () => vi.fn(),
}));

const EPIC_ID = "epic-1";
const CHAT_ID = "chat-1";
/** The person the RPC client speaks for, so the clone's key viewer and the
 *  client's request context agree unless a case says otherwise. */
const VIEWER = AUTHENTICATED_USER_FIXTURE_ID;
const SOURCE_HOST = "source-host";
const TARGET_HOST = "target-host";

const SETTINGS: ChatRunSettings = {
  ultracode: false,
  harnessId: "claude",
  model: "sonnet-4.5",
  permissionMode: "supervised",
  reasoningEffort: null,
  serviceTier: null,
  agentMode: "regular",
  profileId: null,
};
const SESSION_SETTINGS: ChatRunSettings = {
  ...SETTINGS,
  model: "from-session",
};
const ANSWERED_SETTINGS: ChatRunSettings = {
  ...SETTINGS,
  model: "from-source",
};
const PRE_CLICK_SETTINGS: ChatRunSettings = {
  ...SETTINGS,
  model: "from-pre-click-read",
};
/** A tuple stored while the chat ran with Full access; the person may have
 *  narrowed it since. */
const FULL_ACCESS_SETTINGS: ChatRunSettings = {
  ...SETTINGS,
  model: "full-access-model",
  permissionMode: "full_access",
};

function hostEntry(hostId: string): HostDirectoryEntry {
  return {
    hostId,
    label: hostId,
    kind: "local",
    websocketUrl: `ws://127.0.0.1:0/${hostId}`,
    version: MINIMUM_HOST_VERSION,
    transportDialability: "dialable",
  };
}
const SOURCE_ENTRY = hostEntry(SOURCE_HOST);
const TARGET_ENTRY = hostEntry(TARGET_HOST);
const KNOWN_HOSTS = [SOURCE_ENTRY, TARGET_ENTRY];

const DIRECTORY = {
  onChange: () => ({ dispose() {} }),
  getLocalHostId: () => null,
  list: () => Promise.resolve(KNOWN_HOSTS),
  findById: (hostId) =>
    KNOWN_HOSTS.find((entry) => entry.hostId === hostId) ?? null,
  refresh: () => Promise.resolve(KNOWN_HOSTS),
  awaitsFirstListing: () => false,
  refreshForEra: () => Promise.resolve(KNOWN_HOSTS),
  invalidateInFlightRefresh: () => undefined,
} satisfies IHostDirectoryService & {
  readonly awaitsFirstListing: () => boolean;
  readonly onChange: () => { dispose(): void };
  readonly getLocalHostId: () => null;
};

function harnessOption(
  id: string,
  supportedPermissionModes: GuiHarnessOption["supportedPermissionModes"],
): GuiHarnessOption {
  return guiHarnessOptionSchema.parse({
    id,
    label: "Claude Code",
    available: true,
    error: null,
    modes: ["gui"],
    requiresApiKey: false,
    supportedPermissionModes,
  });
}

/** What the source computer answers `epic.getChatRunSettings` with, per test. */
const sourceComputer = {
  asked: 0,
  /** Resolves once a request has reached the source computer's handler. */
  reached: Promise.resolve(),
  markReached: (): void => undefined,
  answer: (): Promise<{ readonly settings: ChatRunSettings | null }> =>
    Promise.resolve({ settings: null }),
};

/** What the target computer answers for its own catalog, per test. */
const targetComputer: {
  modes: GuiHarnessOption["supportedPermissionModes"];
  modelRequests: number;
  /** Whether the catalog lists the tuple's harness, another, never answers, or
   *  cannot be read. */
  catalog: "answers" | "traycer" | "other-harness" | "hangs" | "unreachable";
} = { modes: [], catalog: "answers", modelRequests: 0 };

let sourceMessenger: MockHostMessenger<HostRpcRegistry>;

function buildSpine(): HostClient<HostRpcRegistry> {
  const messenger = new PeerMessenger();
  sourceMessenger = new MockHostMessenger<HostRpcRegistry>({
    registry: hostRpcRegistry,
    requestId: () => "req-source",
    handlers: {
      "epic.getChatRunSettings": () => {
        sourceComputer.asked += 1;
        sourceComputer.markReached();
        return sourceComputer.answer();
      },
      "epic.getChatRunSettingsBatch": (params) =>
        sourceComputer.answer().then((answer) => ({
          entries: params.chatIds.map((chatId) => ({
            chatId,
            settings: answer.settings,
          })),
        })),
    },
  });
  messenger.addPeer(SOURCE_HOST, sourceMessenger);
  messenger.addPeer(
    TARGET_HOST,
    new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => "req-target",
      handlers: {
        "agent.gui.listModels": () => {
          targetComputer.modelRequests += 1;
          return { harnessId: "claude", models: [] };
        },
        "agent.gui.listHarnesses": () => {
          if (targetComputer.catalog === "hangs")
            return new Promise<never>(() => {
              // Never answers.
            });
          if (targetComputer.catalog === "unreachable")
            throw new Error("the target cannot be read");
          return {
            harnesses:
              targetComputer.catalog === "traycer"
                ? [harnessOption("traycer", ["supervised"])]
                : [
                    harnessOption(
                      targetComputer.catalog === "other-harness"
                        ? "codex"
                        : "claude",
                      targetComputer.modes,
                    ),
                  ],
          };
        },
        "providers.list": () => {
          if (targetComputer.catalog === "hangs")
            return new Promise<never>(() => {
              // Never answers.
            });
          throw new Error("the target lists no accounts here");
        },
      },
    }),
  );
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    schedulingPolicy: hostRpcSchedulingPolicy,
    invalidator: { invalidateHostScope: () => {} },
    findHostById: (hostId) => DIRECTORY.findById(hostId),
    messenger,
  });
  spine.setRequestContext(contextFor(VIEWER));
  return spine;
}

/** A signed-in request context for `userId`. */
function contextFor(userId: string) {
  const base = createAuthenticatedUserFixture(undefined);
  return createRequestContextFixture({
    origin: "renderer",
    bearerToken: "tok-1",
    user: createAuthenticatedUserFixture({
      user: { ...base.user, id: userId },
    }),
  });
}

function checkpointUnavailable(): HostRpcError {
  return new HostRpcError({
    code: "E_FORK_CHECKPOINT_UNAVAILABLE",
    message: "no assistant checkpoint yet",
    requestId: "req-fork",
    method: "epic.createChat",
    fatalDetails: null,
  });
}

interface SentRequest {
  readonly forkSource: CreateChatMutationInput["forkSource"] | null;
  readonly settings: ChatRunSettings | null;
}

/** Answers the fork attempt with `forkRefusal` (or a success), the retry with a
 *  success, and records every request. `settled` resolves once the flow has
 *  nothing left to send. */
function scriptCreateChat(forkRefusal: HostRpcError | null): {
  readonly requests: SentRequest[];
  readonly sent: CreateChatMutationInput[];
  readonly settled: Promise<void>;
} {
  const requests: SentRequest[] = [];
  const sent: CreateChatMutationInput[] = [];
  let finish: () => void = () => undefined;
  const settled = new Promise<void>((resolve) => {
    finish = resolve;
  });
  mocks.createChat.current = (request, callbacks) => {
    sent.push(request);
    const forkSource = request.forkSource ?? null;
    requests.push({ forkSource, settings: request.settings ?? null });
    if (forkSource !== null && forkRefusal !== null) {
      callbacks.onError(forkRefusal);
      return;
    }
    callbacks.onSuccess({ chatId: "cloned-chat" });
    finish();
  };
  return { requests, settled, sent };
}

/** Like {@link scriptCreateChat}, but the fork attempt stays out until the test
 *  calls `refuseFork`, so something can change between the click and the
 *  refusal. */
function scriptDeferredFork(): {
  readonly requests: SentRequest[];
  readonly settled: Promise<void>;
  readonly refuseFork: () => void;
} {
  const requests: SentRequest[] = [];
  let refuse: () => void = () => undefined;
  let finish: () => void = () => undefined;
  const settled = new Promise<void>((resolve) => {
    finish = resolve;
  });
  mocks.createChat.current = (request, callbacks) => {
    const forkSource = request.forkSource ?? null;
    requests.push({ forkSource, settings: request.settings ?? null });
    if (forkSource !== null) {
      refuse = () => callbacks.onError(checkpointUnavailable());
      return;
    }
    callbacks.onSuccess({ chatId: "cloned-chat" });
    finish();
  };
  return { requests, settled, refuseFork: () => refuse() };
}

/** A session of the chat under the source computer's key, holding `settings`:
 *  its stream connected, retained from before the computer went away, or served
 *  by the pool from a published copy. */
function openSession(
  settings: ChatRunSettings,
  connection: "connected" | "retained" | "pool" | "reopened",
): ChatSessionStoreHandle {
  const stream: { current: ChatStreamCallbacks | null } = { current: null };
  const handle = createChatSessionStore({
    environment: CHAT_STORE_TEST_ENVIRONMENT,
    hostId: SOURCE_HOST,
    ...(connection === "pool" ? { servingHostId: POOL_HOST_ID } : {}),
    epicId: EPIC_ID,
    chatId: CHAT_ID,
    userId: VIEWER,
    onAuthError: null,
    onProviderAuthError: null,
    wakeTransport: null,
    streamFlushCoordinator: IMMEDIATE_STREAM_FLUSH_COORDINATOR,
    streamClientFactory: (_epicId, _chatId, next) => {
      stream.current = next;
      return {
        sendAction: () => undefined,
        sameTurnSteeringProtocolSupported: () => true,
        draftBlobBridgeSupported: () => true,
        requestTranscriptRange: () => undefined,
        requestResnapshot: () => undefined,
        heldRecordsLine: () => null,
        close: () => undefined,
      };
    },
  });
  getChatSessionRegistry().acquire(
    {
      epicId: EPIC_ID,
      chatId: CHAT_ID,
      hostId: SOURCE_HOST,
      scopeKey: "clone-retry-test",
    },
    () => handle,
  );
  if (stream.current === null) throw new Error("expected the stream callbacks");
  const chat: Chat = {
    id: CHAT_ID,
    parentId: null,
    userId: VIEWER,
    hostId: SOURCE_HOST,
    title: "Chat",
    createdAt: 1,
    updatedAt: 1,
    isTitleEditedByUser: false,
    settings,
    activeSessionChain: null,
    claudePendingWakes: [],
    messages: [],
    events: [],
    archivedAt: null,
    pinnedUserProviderHandle: null,
  };
  stream.current.onConnectionStatus("open", null, null, null);
  stream.current.onSnapshot({
    kind: "snapshot",
    hasBinaryPayload: false,
    epicId: EPIC_ID,
    chatId: CHAT_ID,
    snapshot: {
      chat,
      access: { role: "owner", ownerUserId: VIEWER, canAct: true },
      queue: { status: "idle", items: [] },
      runStatus: "idle",
      activeTurn: null,
      pendingApprovals: [],
      pendingInterviews: [],
      pendingRequests: [],
      worktreeBinding: null,
      missingWorktreePaths: [],
      pendingFileEditApprovals: [],
      accumulatedFileChanges: [],
      managedCommands: [],
      heldUpdates: [],
      portForwards: [],
    },
  });
  if (connection === "retained") {
    stream.current.onConnectionStatus("reconnecting", null, null, null);
  }
  if (connection === "reopened") {
    // The transport drops and comes back before the new snapshot arrives, so
    // the store is connected again and still shows the tuple it had.
    stream.current.onConnectionStatus("reconnecting", null, null, null);
    stream.current.onConnectionStatus("open", null, null, null);
  }
  return handle;
}

function hookArgs() {
  return {
    epicId: EPIC_ID,
    tabId: "tab-1",
    chatId: CHAT_ID,
    sourceHostId: SOURCE_HOST,
    sourceTitle: "",
    sourceOwnerUserId: "user-1",
  };
}

let queryClient = createAppQueryClient();
let spine = buildSpine();

function Wrapper(props: { readonly children: ReactNode }): ReactNode {
  return (
    <QueryClientProvider client={queryClient}>
      {props.children}
    </QueryClientProvider>
  );
}

/** Press Clone on the hook either entry point mounts. */
function pressClone() {
  const rendered = renderHook(() => useChatCloneOnHostSwitch(hookArgs()), {
    wrapper: Wrapper,
  });
  act(() => {
    rendered.result.current.clone();
  });
  return rendered.result;
}

/** The slots a tile's `useChatRunSettings` read of the source's chats fills. */
function runSettingsSlots() {
  return queryClient
    .getQueryCache()
    .findAll({ queryKey: ["host", SOURCE_HOST, "epic.getChatRunSettings"] })
    .map((slot) => {
      const state = queryClient.getQueryState<
        ResponseOfMethod<HostRpcRegistry, "epic.getChatRunSettings">
      >(slot.queryKey);
      return {
        key: slot.queryKey,
        settings: state?.data?.settings ?? null,
        updatedAt: state?.dataUpdatedAt ?? 0,
      };
    });
}

/** Resolves when the next answer settles into the query cache. */
function nextAnswerCached(): Promise<void> {
  return new Promise<void>((resolve) => {
    const stop = queryClient.getQueryCache().subscribe((event) => {
      if (event.type === "updated" && event.action.type === "success") {
        stop();
        resolve();
      }
    });
  });
}

/** The target computer runs `auto`, as a current one does. */
function targetKnowsAutoMode(): void {
  recordNegotiatedHostManifest(TARGET_HOST, {
    "agent.gui.listHarnesses": agentGuiListHarnessesV91.schemaVersion,
  });
}

beforeEach(() => {
  queryClient = createAppQueryClient();
  vi.mocked(toast).mockClear();
  vi.mocked(toast.error).mockReset();
  spine = buildSpine();
  mocks.binding.current = { directory: DIRECTORY, hostClient: spine };
  sourceComputer.asked = 0;
  sourceComputer.reached = new Promise<void>((resolve) => {
    sourceComputer.markReached = resolve;
  });
  sourceComputer.answer = () => Promise.resolve({ settings: null });
  targetComputer.modes = [];
  targetComputer.catalog = "answers";
  targetComputer.modelRequests = 0;
  useAuthStore.setState({
    contextMetadata: { userId: VIEWER, username: VIEWER },
  });
  recordNegotiatedHostMethods(SOURCE_HOST, ["epic.getChatRunSettings"]);
});

afterEach(() => {
  cleanup();
  disposeAllChatSessions();
  resetNegotiatedManifests();
  vi.useRealTimers();
  useAuthStore.setState(useAuthStore.getInitialState(), true);
});

describe("the Clone click's fork attempt", () => {
  it("keeps the clone lock through unmount until the dispatched create settles", async () => {
    const locks = installFakeWebLocks();
    onTestFinished(() => locks.restore());
    const firstDispatch = Promise.withResolvers<void>();
    const secondDispatch = Promise.withResolvers<void>();
    const pendingCreates: CreateChatCommandCallbacks[] = [];
    mocks.createChat.current = (_, callbacks) => {
      pendingCreates.push(callbacks);
      if (pendingCreates.length === 1) firstDispatch.resolve();
      else secondDispatch.resolve();
    };
    const first = renderHook(() => useChatCloneOnHostSwitch(hookArgs()), {
      wrapper: Wrapper,
    });
    await act(async () => {
      first.result.current.clone();
      await firstDispatch.promise;
    });
    expect(pendingCreates).toHaveLength(1);
    const [name] = locks.heldNames();
    first.unmount();

    const second = renderHook(() => useChatCloneOnHostSwitch(hookArgs()), {
      wrapper: Wrapper,
    });
    const attempt = vi.spyOn(navigator.locks, "request");
    onTestFinished(() => {
      attempt.mockRestore();
    });
    await act(async () => {
      // Another window's click is a separate task, after dialog teardown.
      await new Promise<void>((resolve) => {
        const channel = new MessageChannel();
        channel.port1.onmessage = () => {
          channel.port1.close();
          channel.port2.close();
          second.result.current.clone();
          resolve();
        };
        channel.port2.postMessage(null);
      });
      const request = attempt.mock.results[0];
      if (request.type !== "return")
        throw new Error("missing second lock request");
      await Promise.race([request.value, secondDispatch.promise]);
    });
    expect(pendingCreates).toHaveLength(1);

    const released = navigator.locks.request(name, () => undefined);
    pendingCreates[0].onSuccess({ chatId: "clone-chat-1" });
    await released;
    await act(async () => {
      second.result.current.clone();
      await secondDispatch.promise;
      pendingCreates[1].onSuccess({ chatId: "clone-chat-2" });
    });
    expect(pendingCreates).toHaveLength(2);
    second.unmount();
  });

  it("isolates and removes its cancelled read while ordinary active and queued reads settle", async () => {
    const active = Promise.withResolvers<{
      settings: ChatRunSettings | null;
    }>();
    const clone = Promise.withResolvers<{ settings: ChatRunSettings | null }>();
    const tail = Promise.withResolvers<{ settings: ChatRunSettings | null }>();
    const cloneReached = Promise.withResolvers<void>();
    const tailReached = Promise.withResolvers<void>();
    sourceComputer.answer = () => {
      if (sourceComputer.asked === 1) return active.promise;
      if (sourceComputer.asked === 2) {
        cloneReached.resolve();
        return clone.promise;
      }
      tailReached.resolve();
      return tail.promise;
    };
    const cached = nextAnswerCached();
    renderHook(
      () =>
        useChatRunSettings({
          client: spine.createRequester(SOURCE_ENTRY),
          epicId: EPIC_ID,
          chatId: CHAT_ID,
          enabled: true,
        }),
      { wrapper: Wrapper },
    );
    await sourceComputer.reached;
    const ordinaryEntries = queryClient.getQueryCache().getAll();
    const requester = spine.createRequester(SOURCE_ENTRY);
    const queued = requester.request("epic.getChatRunSettings", {
      epicId: EPIC_ID,
      chatId: CHAT_ID,
    });
    const { refuseFork } = scriptDeferredFork();
    const cloneHook = renderHook(() => useChatCloneOnHostSwitch(hookArgs()), {
      wrapper: Wrapper,
    });
    act(() => {
      cloneHook.result.current.clone();
    });
    await cloneReached.promise;
    expect(sourceComputer.asked).toBe(2);
    const cloneEntries = queryClient
      .getQueryCache()
      .getAll()
      .filter((entry) => !ordinaryEntries.includes(entry));
    expect(cloneEntries).toHaveLength(1);
    expect(
      queryClient.getQueryCache().findAll({
        queryKey: ["host", SOURCE_HOST, "epic.getChatRunSettings"],
      }),
    ).toEqual(ordinaryEntries);
    expect(sourceMessenger.calls).toHaveLength(2);
    expect(sourceMessenger.calls[1].params).toEqual({
      epicId: EPIC_ID,
      chatId: CHAT_ID,
    });
    const removed = new Promise<void>((resolve) => {
      const stop = queryClient.getQueryCache().subscribe((event) => {
        if (event.type === "removed" && event.query === cloneEntries[0]) {
          stop();
          resolve();
        }
      });
    });
    cloneHook.unmount();
    refuseFork();
    await removed;
    expect(sourceMessenger.calls[0].authority.abortSignal.aborted).toBe(false);
    expect(sourceMessenger.calls[1].authority.abortSignal.aborted).toBe(true);
    expect(queryClient.getQueryCache().getAll()).toEqual(ordinaryEntries);
    active.resolve({ settings: PRE_CLICK_SETTINGS });
    await cached;
    await tailReached.promise;
    tail.resolve({ settings: ANSWERED_SETTINGS });
    expect(await queued).toEqual({ settings: ANSWERED_SETTINGS });
    expect(sourceComputer.asked).toBe(3);
    expect(runSettingsSlots().map((slot) => slot.settings)).toEqual([
      PRE_CLICK_SETTINGS,
    ]);
    clone.resolve({ settings: SESSION_SETTINGS });
  });

  it("names no settings and the latest-checkpoint fork source, though a tuple is known, and is sent before the source computer has answered", async () => {
    sourceComputer.answer = () =>
      new Promise<never>(() => {
        // The source computer never answers.
      });
    const { requests, settled } = scriptCreateChat(null);

    openSession(SESSION_SETTINGS, "retained");
    const cloning = pressClone();

    expect(requests).toEqual([
      {
        forkSource: {
          boundary: "latest",
          sourceChatId: CHAT_ID,
          sourceOwnerUserId: "user-1",
        },
        settings: null,
      },
    ]);
    await act(() => settled);
    expect(cloning.current.cloning).toBe(false);
  });

  it("has already asked the source computer when the refusal arrives after the click returned, which only that computer's own answer can satisfy", async () => {
    sourceComputer.answer = () =>
      Promise.resolve({ settings: ANSWERED_SETTINGS });
    const { requests, settled, refuseFork } = scriptDeferredFork();

    pressClone();
    await sourceComputer.reached;
    expect(requests).toHaveLength(1);
    refuseFork();
    await settled;

    expect(requests.map((request) => request.settings)).toEqual([
      null,
      ANSWERED_SETTINGS,
    ]);
  });
});

describe("a source listing on the clone click", () => {
  const listing: Pick<
    ChatProjection,
    "hostId" | "userId" | "runSettingsSummary"
  > = {
    hostId: SOURCE_HOST,
    userId: "user-1",
    runSettingsSummary: "unknown-harness",
  };
  const defaultsNotice =
    "The clone uses the destination computer’s default settings.";
  const published: CloudChatSummary = {
    identity: { taskId: EPIC_ID, chatId: CHAT_ID, ownerUserId: "user-1" },
    ownerHostId: SOURCE_HOST,
    createdAt: 1,
    visibility: "task",
    title: null,
    isTitleEditedByUser: false,
    parentChatId: null,
    isArchived: false,
    runSettingsSummary: "unknown-harness",
    metadataUpdatedAt: 1,
    headSha256: null,
    publishedAt: null,
    throughRecordSeq: null,
    isOwnedByViewer: false,
  };

  function pressListedClone(input: {
    readonly listing: typeof listing;
    readonly owner: string | null;
    readonly sourceOwner?: string | null;
    readonly published?: CloudChatSummary | null;
  }) {
    const lanes = createLaneSessionDriver({
      unaries: answeringWorkspaceContext(
        emptyWorkspaceContext({
          epicId: EPIC_ID,
          title: "Listed task",
          permissionRole: "owner",
        }),
      ),
      onLanesOpened: null,
    });
    const opened = openStoreForTest({
      epicId: EPIC_ID,
      userId: VIEWER,
      factories: lanes.factories,
      writeCommand: null,
    });
    lanes.serve(laneTask({ title: "Listed task", permissionRole: "owner" }));
    opened.store.getState().applyChatRecordRefs(
      [
        {
          chatId: CHAT_ID,
          ownerUserId: input.listing.userId ?? "",
          originHostId: input.listing.hostId ?? "",
          ownerEpoch: 0,
          title: "Listed chat",
          pendingMove: false,
          runSettingsSummary: input.listing.runSettingsSummary ?? null,
        },
      ],
      null,
      false,
      VIEWER,
    );
    onTestFinished(() => opened.dispose());
    const rendered = renderHook(
      () =>
        useChatCloneOnHostSwitch({
          ...hookArgs(),
          sourceOwnerUserId:
            input.sourceOwner === undefined
              ? hookArgs().sourceOwnerUserId
              : input.sourceOwner,
          listedSourceOwnerUserId: input.owner,
          publishedSourceListing: input.published ?? null,
        }),
      {
        wrapper: (props: { readonly children: ReactNode }) => (
          <Wrapper>
            <EpicSessionContext value={opened}>
              {props.children}
            </EpicSessionContext>
          </Wrapper>
        ),
      },
    );
    act(() => {
      rendered.result.current.clone();
    });
    return rendered;
  }

  it("stops the settings retry when the target lacks Traycer for the named team", async () => {
    installPayers(TARGET_HOST, atlas);
    targetComputer.catalog = "other-harness";
    sourceComputer.answer = () =>
      Promise.resolve({
        settings: {
          ...SETTINGS,
          harnessId: "traycer",
          profileId: "traycer:team:team-a",
        },
      });
    const { requests, settled } = scriptCreateChat(checkpointUnavailable());
    const stopped = Promise.withResolvers<void>();
    vi.mocked(toast.error).mockImplementationOnce(() => {
      stopped.resolve();
      return "toast";
    });
    pressClone();
    await act(() => Promise.race([stopped.promise, settled]));
    expect(requests).toHaveLength(1);
    expect(toast.error).toHaveBeenCalledWith(
      "That computer cannot use the account this chat pays with. Update Traycer on it, or choose another computer.",
    );
  });

  it.each(["mine", "unknown", "someone else", "older"])(
    "protects a listed Traycer payer when source settings fail (%s)",
    async (who) => {
      const owner = who === "someone else" ? "team-mate" : VIEWER;
      const previous = boundAccountPreferences();
      bindAccountPreferences({ accountId: VIEWER, legacyEmail: null });
      onTestFinished(() => {
        useComposerRunSettingsStore.getState().resetForTests();
        bindAccountPreferences(previous);
      });
      installPayers(TARGET_HOST, atlas);
      recordNegotiatedHostManifest(SOURCE_HOST, {
        "epic.getChatRunSettings": { major: 1, minor: 0 },
        "providers.list": { major: 10, minor: who === "older" ? 25 : 26 },
      });
      useComposerRunSettingsStore
        .getState()
        .setGlobalRunSettings(
          TARGET_HOST,
          { ...SETTINGS, harnessId: "traycer" },
          1,
        );
      targetComputer.catalog = "traycer";
      sourceComputer.answer = () => Promise.reject(new Error("offline"));
      const { sent, settled } = scriptCreateChat(checkpointUnavailable());
      const stopped = Promise.withResolvers<void>();
      vi.mocked(toast.error)
        .mockReset()
        .mockImplementation(() => {
          stopped.resolve();
          return "toast";
        });
      pressListedClone({
        listing: { ...listing, userId: owner, runSettingsSummary: "traycer" },
        owner,
        sourceOwner: who === "unknown" ? null : owner,
      });
      await act(() => Promise.race([stopped.promise, settled]));
      expect(sourceComputer.asked).toBe(1);
      if (who === "mine" || who === "unknown") {
        expect(sent).toHaveLength(1);
        expect(toast.error).toHaveBeenCalledWith(
          "Can't tell which account pays for this chat. Try again when its computer is on, or start a new chat.",
        );
      } else {
        expect(sent).toHaveLength(2);
        expect(sent[1].settings).toMatchObject({
          harnessId: "traycer",
          profileId: null,
        });
        expect(JSON.stringify(sent[1])).not.toContain(atlas.teamId);
      }
    },
  );

  it("reports destination defaults once after a successful retry for an unknown listed harness", async () => {
    const { requests, settled } = scriptCreateChat(checkpointUnavailable());
    pressListedClone({ listing, owner: "user-1" });
    await act(() => settled);
    expect(requests.map((request) => request.settings)).toEqual([null, null]);
    expect(
      vi
        .mocked(toast)
        .mock.calls.filter(([message]) => message === defaultsNotice),
    ).toHaveLength(1);
  });

  it.each([
    ["matching identity", published, true],
    [
      "another task",
      { ...published, identity: { ...published.identity, taskId: "another" } },
      false,
    ],
    [
      "another chat",
      { ...published, identity: { ...published.identity, chatId: "another" } },
      false,
    ],
    [
      "another owner",
      {
        ...published,
        identity: { ...published.identity, ownerUserId: "another" },
      },
      false,
    ],
    ["another host", { ...published, ownerHostId: "another" }, false],
  ])(
    "uses a published listing only for the source identity: %s",
    async (_case, row, matches) => {
      useAuthStore.setState({ status: "signed-in" });
      const { requests, settled } = scriptCreateChat(checkpointUnavailable());
      pressListedClone({
        listing: { ...listing, runSettingsSummary: undefined },
        owner: "user-1",
        published: row,
      });
      await act(() => settled);
      expect(requests.map((request) => request.settings)).toEqual([null, null]);
      const notices = vi
        .mocked(toast)
        .mock.calls.filter(([message]) => message === defaultsNotice);
      expect(notices).toHaveLength(matches ? 1 : 0);
    },
  );

  it.each([
    ["another host", { ...listing, hostId: "other-host" }, "user-1"],
    ["another owner", { ...listing, userId: "other-user" }, "user-1"],
    ["unknown owner", listing, null],
    ["empty summary", { ...listing, runSettingsSummary: "" }, "user-1"],
    ["absent summary", { ...listing, runSettingsSummary: undefined }, "user-1"],
  ])("ignores a listing with %s", async (_case, row, owner) => {
    const { requests, settled } = scriptCreateChat(checkpointUnavailable());
    pressListedClone({ listing: row, owner });
    await act(() => settled);
    expect(requests.map((request) => request.settings)).toEqual([null, null]);
    expect(toast).not.toHaveBeenCalledWith(defaultsNotice);
  });

  it("keeps a live tuple ahead of the listing without a defaults notice", async () => {
    sourceComputer.answer = () =>
      Promise.resolve({ settings: ANSWERED_SETTINGS });
    const { requests, settled } = scriptCreateChat(checkpointUnavailable());
    pressListedClone({ listing, owner: "user-1" });
    await act(() => settled);
    expect(requests.map((request) => request.settings)).toEqual([
      null,
      ANSWERED_SETTINGS,
    ]);
    expect(toast).not.toHaveBeenCalledWith(defaultsNotice);
  });

  it("uses defaults without fetching models when the listed harness has no local model", async () => {
    const { requests, settled } = scriptCreateChat(checkpointUnavailable());
    pressListedClone({
      listing: { ...listing, runSettingsSummary: "claude" },
      owner: "user-1",
    });
    await act(() => settled);
    expect(requests.map((request) => request.settings)).toEqual([null, null]);
    expect(targetComputer.modelRequests).toBe(0);
    expect(toast).toHaveBeenCalledWith(defaultsNotice);
  });

  it("does not report defaults when the history fork succeeds", async () => {
    const { requests, settled } = scriptCreateChat(null);
    pressListedClone({ listing, owner: "user-1" });
    await act(() => settled);
    expect(requests.map((request) => request.settings)).toEqual([null]);
    expect(toast).not.toHaveBeenCalledWith(defaultsNotice);
  });
});

describe("the settings-only retry's tuple", () => {
  it("drops a source answer after monotonic expiry even while its deadline timer is pending", async () => {
    vi.useFakeTimers();
    let now = 0;
    const clock = vi.spyOn(performance, "now").mockImplementation(() => now);
    try {
      const answer = Promise.withResolvers<{
        settings: ChatRunSettings | null;
      }>();
      sourceComputer.answer = () => answer.promise;
      const { requests, settled } = scriptCreateChat(checkpointUnavailable());

      pressClone();
      await sourceComputer.reached;
      now = CLONE_SETTINGS_READ_BUDGET_MS + 1;
      answer.resolve({ settings: ANSWERED_SETTINGS });
      await settled;

      expect(requests.map((request) => request.settings)).toEqual([null, null]);
    } finally {
      clock.mockRestore();
    }
  });

  it("is the source computer's live answer when it answers before the deadline, with its mode kept", async () => {
    sourceComputer.answer = () =>
      Promise.resolve({ settings: ANSWERED_SETTINGS });
    const { requests, settled } = scriptCreateChat(checkpointUnavailable());

    pressClone();
    await settled;

    expect(requests.map((request) => request.settings)).toEqual([
      null,
      ANSWERED_SETTINGS,
    ]);
    expect(sourceComputer.asked).toBe(1);
  });

  it("is the live answer, not an open session's tuple, when a reopened source stream has not yet delivered its first new snapshot", async () => {
    const handle = openSession(FULL_ACCESS_SETTINGS, "reopened");
    expect(handle.store.getState().connectionStatus).toBe("open");
    expect(handle.store.getState().chat?.settings).toEqual(
      FULL_ACCESS_SETTINGS,
    );
    sourceComputer.answer = () =>
      Promise.resolve({ settings: ANSWERED_SETTINGS });
    const { requests, settled } = scriptCreateChat(checkpointUnavailable());

    pressClone();
    await settled;

    expect(requests.map((request) => request.settings)).toEqual([
      null,
      ANSWERED_SETTINGS,
    ]);
    expect(sourceComputer.asked).toBe(1);
  });

  it("is the target's defaults when the source computer fails to answer and nothing else holds a tuple, asked once with no wait", async () => {
    sourceComputer.answer = () => Promise.reject(new Error("source is gone"));
    const { requests, settled } = scriptCreateChat(checkpointUnavailable());

    pressClone();
    await settled;

    expect(requests.map((request) => request.settings)).toEqual([null, null]);
    expect(sourceComputer.asked).toBe(1);
  });

  it("is the target's defaults when the source computer answers after the budget, and the late answer reaches no cache", async () => {
    vi.useFakeTimers();
    let answerLate: () => void = () => undefined;
    sourceComputer.answer = () =>
      new Promise((resolve) => {
        answerLate = () => resolve({ settings: ANSWERED_SETTINGS });
      });
    const { requests, settled } = scriptCreateChat(checkpointUnavailable());

    pressClone();
    await vi.advanceTimersByTimeAsync(CLONE_SETTINGS_READ_BUDGET_MS - 1);
    expect(requests).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    await settled;
    answerLate();
    await vi.advanceTimersByTimeAsync(CLONE_SETTINGS_READ_BUDGET_MS);

    expect(requests.map((request) => request.settings)).toEqual([null, null]);
    expect(runSettingsSlots()).toEqual([]);
  });

  it("leaves the shared run-settings slot of that chat and viewer exactly as it was after a live read", async () => {
    sourceComputer.answer = () =>
      Promise.resolve({ settings: PRE_CLICK_SETTINGS });
    const cached = nextAnswerCached();
    renderHook(
      () =>
        useChatRunSettings({
          client: spine.createRequester(SOURCE_ENTRY),
          epicId: EPIC_ID,
          chatId: CHAT_ID,
          enabled: true,
        }),
      { wrapper: Wrapper },
    );
    await cached;
    const before = runSettingsSlots();
    sourceComputer.answer = () =>
      Promise.resolve({ settings: ANSWERED_SETTINGS });
    const { requests, settled } = scriptCreateChat(checkpointUnavailable());

    pressClone();
    await settled;

    expect(requests.map((request) => request.settings)).toEqual([
      null,
      ANSWERED_SETTINGS,
    ]);
    expect(runSettingsSlots()).toEqual(before);
    expect(before.map((slot) => slot.settings)).toEqual([PRE_CLICK_SETTINGS]);
  });

  it("does not ask a source computer that does not serve the method", async () => {
    resetNegotiatedManifests();
    recordNegotiatedHostMethods(SOURCE_HOST, ["epic.createChat"]);
    sourceComputer.answer = () =>
      Promise.resolve({ settings: ANSWERED_SETTINGS });
    const { requests, settled } = scriptCreateChat(checkpointUnavailable());

    pressClone();
    await settled;

    expect(requests.map((request) => request.settings)).toEqual([null, null]);
    expect(sourceComputer.asked).toBe(0);
  });

  it("is the clone's own answer, sent as its own request, though a read of the same chat started before the click is still in flight", async () => {
    let answerPreClick: () => void = () => undefined;
    sourceComputer.answer = () =>
      sourceComputer.asked === 1
        ? new Promise((resolve) => {
            answerPreClick = () => resolve({ settings: PRE_CLICK_SETTINGS });
          })
        : Promise.resolve({ settings: ANSWERED_SETTINGS });
    renderHook(
      () =>
        useChatRunSettings({
          client: spine.createRequester(SOURCE_ENTRY),
          epicId: EPIC_ID,
          chatId: CHAT_ID,
          enabled: true,
        }),
      { wrapper: Wrapper },
    );
    await sourceComputer.reached;
    expect(sourceComputer.asked).toBe(1);
    const { requests, settled } = scriptCreateChat(checkpointUnavailable());

    pressClone();
    // The clone's own request must carry its answer, not the pre-click one.
    answerPreClick();
    await settled;

    expect(sourceComputer.asked).toBe(2);
    expect(requests.map((request) => request.settings)).toEqual([
      null,
      ANSWERED_SETTINGS,
    ]);
  });

  it("goes out five seconds after the refusal, not later, when the source and the target both hang", async () => {
    vi.useFakeTimers();
    sourceComputer.answer = () =>
      new Promise<never>(() => {
        // The source computer never answers.
      });
    targetComputer.catalog = "hangs";
    const { requests, settled } = scriptCreateChat(checkpointUnavailable());

    openSession(FULL_ACCESS_SETTINGS, "retained");
    pressClone();
    await vi.advanceTimersByTimeAsync(CLONE_SETTINGS_READ_BUDGET_MS - 1);
    expect(requests).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    await settled;

    expect(requests.map((request) => request.settings)).toEqual([
      null,
      { ...FULL_ACCESS_SETTINGS, permissionMode: "supervised" },
    ]);
  });

  it("is sent with no settings when the target's catalog answers without the tuple's harness", async () => {
    targetComputer.catalog = "other-harness";
    sourceComputer.answer = () =>
      Promise.resolve({ settings: ANSWERED_SETTINGS });
    const { requests, settled } = scriptCreateChat(checkpointUnavailable());

    pressClone();
    await settled;

    expect(requests.map((request) => request.settings)).toEqual([null, null]);
  });

  it("is sent as the tuple, with its mode under the rule, when the target's catalog does not answer", async () => {
    targetComputer.catalog = "unreachable";
    sourceComputer.answer = () =>
      Promise.resolve({ settings: FULL_ACCESS_SETTINGS });
    const { requests, settled } = scriptCreateChat(checkpointUnavailable());

    pressClone();
    await settled;

    expect(requests.map((request) => request.settings)).toEqual([
      null,
      FULL_ACCESS_SETTINGS,
    ]);
  });

  it("is abandoned, with no retry request, when another person signed in between the click and the refusal", async () => {
    vi.useFakeTimers();
    openSession(SESSION_SETTINGS, "connected");
    const { requests, refuseFork } = scriptDeferredFork();

    const cloning = pressClone();
    spine.setRequestContext(contextFor("viewer-2"));
    act(() => {
      useAuthStore.setState({
        contextMetadata: { userId: "viewer-2", username: "viewer-2" },
      });
    });
    await act(async () => {
      refuseFork();
      await vi.advanceTimersByTimeAsync(CLONE_SETTINGS_READ_BUDGET_MS);
    });

    expect(requests).toHaveLength(1);
    expect(cloning.current.cloning).toBe(false);
  });
});

describe("a stale tuple that holds Full access, with the source since tightened", () => {
  const expectedOnAuto: ChatRunSettings = {
    ...FULL_ACCESS_SETTINGS,
    permissionMode: "auto",
  };

  beforeEach(() => {
    targetKnowsAutoMode();
    targetComputer.modes = ["auto", "full_access"];
  });

  it("is never retried as Full access when it comes from the cache", async () => {
    sourceComputer.answer = () =>
      Promise.resolve({ settings: FULL_ACCESS_SETTINGS });
    const cached = nextAnswerCached();
    renderHook(
      () =>
        useChatRunSettings({
          client: spine.createRequester(SOURCE_ENTRY),
          epicId: EPIC_ID,
          chatId: CHAT_ID,
          enabled: true,
        }),
      { wrapper: Wrapper },
    );
    await cached;
    // The source has since stopped answering.
    sourceComputer.answer = () => Promise.reject(new Error("source is gone"));
    const { requests, settled } = scriptCreateChat(checkpointUnavailable());

    pressClone();
    await settled;

    expect(requests.map((request) => request.settings)).toEqual([
      null,
      expectedOnAuto,
    ]);
  });

  it("is never retried as Full access when it comes from a retained session", async () => {
    openSession(FULL_ACCESS_SETTINGS, "retained");
    const { requests, settled } = scriptCreateChat(checkpointUnavailable());

    pressClone();
    await settled;

    expect(requests.map((request) => request.settings)).toEqual([
      null,
      expectedOnAuto,
    ]);
  });

  it("is never retried as Full access when it comes from a pool-served session under the source key, holding published settings", async () => {
    openSession(FULL_ACCESS_SETTINGS, "pool");
    const { requests, settled } = scriptCreateChat(checkpointUnavailable());

    pressClone();
    await settled;

    expect(requests.map((request) => request.settings)).toEqual([
      null,
      expectedOnAuto,
    ]);
  });
});

describe("the settings-only retry's tuple from this window's cache", () => {
  /** Reads the chat's run settings the way a tile does, so the cache is filled
   *  by the real consumer; resolves once the answer has settled into it. The
   *  source computer then stops answering, so only the cache can supply it. */
  async function readRunSettingsLikeATile() {
    const cached = nextAnswerCached();
    const rendered = renderHook(
      () =>
        useChatRunSettings({
          client: spine.createRequester(SOURCE_ENTRY),
          epicId: EPIC_ID,
          chatId: CHAT_ID,
          enabled: true,
        }),
      { wrapper: Wrapper },
    );
    await cached;
    sourceComputer.answer = () => Promise.reject(new Error("source is gone"));
    return rendered;
  }

  it("is a settled answer from the chat's computer, however old", async () => {
    vi.useFakeTimers();
    sourceComputer.answer = () =>
      Promise.resolve({ settings: ANSWERED_SETTINGS });
    await readRunSettingsLikeATile();
    // Far past the read's stale time.
    await vi.advanceTimersByTimeAsync(24 * 60 * 60 * 1000);
    const { requests, settled } = scriptCreateChat(checkpointUnavailable());

    pressClone();
    await settled;

    expect(requests.map((request) => request.settings)).toEqual([
      null,
      ANSWERED_SETTINGS,
    ]);
  });

  it("is the tuple a failed refresh left in the slot, whose status is error", async () => {
    sourceComputer.answer = () =>
      Promise.resolve({ settings: FULL_ACCESS_SETTINGS });
    const reader = await readRunSettingsLikeATile();
    const refreshFailed = new Promise<void>((resolve) => {
      const stop = queryClient.getQueryCache().subscribe((event) => {
        if (event.type === "updated" && event.action.type === "error") {
          stop();
          resolve();
        }
      });
    });
    sourceComputer.answer = () =>
      Promise.reject(
        new HostRpcError({
          code: "E_HOST_UNSUPPORTED",
          message: "the computer no longer serves this",
          requestId: "req-refresh",
          method: "epic.getChatRunSettings",
          fatalDetails: null,
        }),
      );
    void reader.result.current.refetch();
    await refreshFailed;
    const { requests, settled } = scriptCreateChat(checkpointUnavailable());

    pressClone();
    await settled;

    const slots = queryClient
      .getQueryCache()
      .findAll({ queryKey: ["host", SOURCE_HOST, "epic.getChatRunSettings"] });
    expect(slots.map((slot) => slot.state.status)).toEqual(["error"]);
    // Still a stale tuple: Full access does not carry.
    expect(requests.map((request) => request.settings)).toEqual([
      null,
      { ...FULL_ACCESS_SETTINGS, permissionMode: "supervised" },
    ]);
  });

  it("is the chat's entry in a cached batch answer", async () => {
    resetNegotiatedManifests();
    recordNegotiatedHostMethods(SOURCE_HOST, [
      "epic.getChatRunSettings",
      "epic.getChatRunSettingsBatch",
    ]);
    sourceComputer.answer = () =>
      Promise.resolve({ settings: ANSWERED_SETTINGS });
    const cached = nextAnswerCached();
    renderHook(
      () =>
        useChatRunSettingsBatch({
          client: spine.createRequester(SOURCE_ENTRY),
          epicId: EPIC_ID,
          chatIds: [CHAT_ID],
          enabled: true,
        }),
      { wrapper: Wrapper },
    );
    await cached;
    sourceComputer.answer = () => Promise.reject(new Error("source is gone"));
    const { requests, settled } = scriptCreateChat(checkpointUnavailable());

    pressClone();
    await settled;

    expect(requests.map((request) => request.settings)).toEqual([
      null,
      ANSWERED_SETTINGS,
    ]);
  });

  it("is not a cached answer that holds no tuple for this viewer", async () => {
    await readRunSettingsLikeATile();
    const { requests, settled } = scriptCreateChat(checkpointUnavailable());

    pressClone();
    await settled;

    expect(requests.map((request) => request.settings)).toEqual([null, null]);
  });

  it("is not another viewer's cached answer", async () => {
    sourceComputer.answer = () =>
      Promise.resolve({ settings: ANSWERED_SETTINGS });
    const reader = await readRunSettingsLikeATile();
    reader.unmount();
    act(() => {
      useAuthStore.setState({
        contextMetadata: { userId: "viewer-2", username: "viewer-2" },
      });
    });
    const { requests, settled } = scriptCreateChat(checkpointUnavailable());

    pressClone();
    await settled;

    expect(requests.map((request) => request.settings)).toEqual([null, null]);
  });
});
