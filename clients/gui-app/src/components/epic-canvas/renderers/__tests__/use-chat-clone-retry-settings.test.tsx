import type { ReactNode } from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import type { IHostDirectoryService } from "@traycer-clients/shared/host-client/host-runtime";
import { MINIMUM_HOST_VERSION } from "@traycer-clients/shared/host-client/minimum-host-version";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import {
  recordNegotiatedHostMethods,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type { ChatStreamCallbacks } from "@traycer-clients/shared/host-transport/chat-stream-client";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import {
  hostRpcRegistry,
  type HostRpcRegistry,
} from "@traycer/protocol/host/index";
import type { Chat } from "@traycer/protocol/persistence/epic/schemas";
import {
  useChatRunSettings,
  useChatRunSettingsBatch,
} from "@/hooks/chats/use-chat-run-settings-query";
import type { CreateChatMutationInput } from "@/hooks/epic/use-epic-chat-mutations";
import { CLONE_SOURCE_READ_BUDGET_MS } from "@/lib/commands/actions/clone-source-read";
import type { CreateChatCommandCallbacks } from "@/lib/commands/actions/new-chat";
import { createAppQueryClient } from "@/lib/query-client";
import {
  disposeAllChatSessions,
  getChatSessionRegistry,
} from "@/lib/registries/chat-session-registry";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  createChatSessionStore,
  type ChatSessionStoreHandle,
} from "@/stores/chats/chat-session-store";
import { IMMEDIATE_STREAM_FLUSH_COORDINATOR } from "@/stores/chats/stream-flush-coordinator";
import { CHAT_STORE_TEST_ENVIRONMENT } from "@/stores/chats/test-support/chat-store-test-environment";
import { useChatCloneOnHostSwitch } from "../use-chat-clone-on-host-switch";

/**
 * The real hook, wired to the real clone flow: what the Clone click sends on
 * the fork attempt, and where the settings-only retry finds the source chat's
 * run settings (an open session, the source computer, this window's cache).
 * Only the edges are faked: the create mutation, the toast and the app-wide
 * host selection.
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

vi.mock("@/hooks/host/use-effective-host-id", () => ({
  useEffectiveHostId: () => "target-host",
  useDerivedEffectiveHostId: () => "target-host",
}));

vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => ({}),
}));

vi.mock("@/hooks/epic/use-epic-chat-mutations", () => ({
  useEpicCreateChatForHostClient: () => ({
    mutate: (
      request: CreateChatMutationInput,
      callbacks: CreateChatCommandCallbacks,
    ) => {
      mocks.createChat.current(request, callbacks);
    },
  }),
}));

vi.mock("@/hooks/epic/use-epic-nested-focus-navigation", () => ({
  useEpicNestedFocusNavigation: () => vi.fn(),
}));

const EPIC_ID = "epic-1";
const CHAT_ID = "chat-1";
const VIEWER = "viewer-1";
const SOURCE_HOST = "source-host";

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
const TARGET_ENTRY = hostEntry("target-host");
const KNOWN_HOSTS = [SOURCE_ENTRY, TARGET_ENTRY];

const DIRECTORY = {
  onChange: () => ({ dispose() {} }),
  getLocalHostId: () => null,
  list: () => Promise.resolve(KNOWN_HOSTS),
  findById: (hostId) =>
    KNOWN_HOSTS.find((entry) => entry.hostId === hostId) ?? null,
  refresh: () => Promise.resolve(KNOWN_HOSTS),
  refreshForEra: () => Promise.resolve(KNOWN_HOSTS),
  invalidateInFlightRefresh: () => undefined,
} satisfies IHostDirectoryService & {
  readonly onChange: () => { dispose(): void };
  readonly getLocalHostId: () => null;
};

/** What the source computer answers `epic.getChatRunSettings` with, per test. */
const sourceComputer = {
  asked: 0,
  answer: (): Promise<{ readonly settings: ChatRunSettings | null }> =>
    Promise.resolve({ settings: null }),
};

function buildSpine(): HostClient<HostRpcRegistry> {
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: { invalidateHostScope: () => {} },
    findHostById: (hostId) => DIRECTORY.findById(hostId),
    messenger: new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => "req-1",
      handlers: {
        "epic.getChatRunSettings": () => {
          sourceComputer.asked += 1;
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
    }),
  });
  spine.setRequestContext(
    createRequestContextFixture({ origin: "renderer", bearerToken: "tok-1" }),
  );
  return spine;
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
  readonly settled: Promise<void>;
} {
  const requests: SentRequest[] = [];
  let finish: () => void = () => undefined;
  const settled = new Promise<void>((resolve) => {
    finish = resolve;
  });
  mocks.createChat.current = (request, callbacks) => {
    const forkSource = request.forkSource ?? null;
    requests.push({ forkSource, settings: request.settings ?? null });
    if (forkSource !== null && forkRefusal !== null) {
      callbacks.onError(forkRefusal);
      return;
    }
    callbacks.onSuccess({ chatId: "cloned-chat" });
    finish();
  };
  return { requests, settled };
}

/** An open session of the chat on its own computer, holding `settings`. */
function openSession(settings: ChatRunSettings): ChatSessionStoreHandle {
  const stream: { current: ChatStreamCallbacks | null } = { current: null };
  const handle = createChatSessionStore({
    environment: CHAT_STORE_TEST_ENVIRONMENT,
    hostId: SOURCE_HOST,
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
  return handle;
}

function hookArgs(askSourceComputer: boolean) {
  return {
    epicId: EPIC_ID,
    tabId: "tab-1",
    chatId: CHAT_ID,
    sourceHostId: SOURCE_HOST,
    askSourceComputer,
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

/** Press Clone on the hook the given entry point mounts. */
function pressClone(askSourceComputer: boolean): void {
  const { result } = renderHook(
    () => useChatCloneOnHostSwitch(hookArgs(askSourceComputer)),
    { wrapper: Wrapper },
  );
  act(() => {
    result.current.clone();
  });
}

beforeEach(() => {
  queryClient = createAppQueryClient();
  spine = buildSpine();
  mocks.binding.current = { directory: DIRECTORY, hostClient: spine };
  sourceComputer.asked = 0;
  sourceComputer.answer = () => Promise.resolve({ settings: null });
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
  it("names no settings and the latest-checkpoint fork source, and is sent before the source computer has answered", () => {
    sourceComputer.answer = () =>
      new Promise<never>(() => {
        // The source computer never answers.
      });
    const { requests } = scriptCreateChat(null);

    pressClone(true);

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
  });
});

describe("the settings-only retry's tuple", () => {
  it("is the open session's, and the source computer is not asked", async () => {
    openSession(SESSION_SETTINGS);
    sourceComputer.answer = () =>
      Promise.resolve({ settings: ANSWERED_SETTINGS });
    const { requests, settled } = scriptCreateChat(checkpointUnavailable());

    pressClone(true);
    await settled;

    expect(requests.map((request) => request.settings)).toEqual([
      null,
      SESSION_SETTINGS,
    ]);
    expect(sourceComputer.asked).toBe(0);
  });

  it("is the source computer's answer when no session holds one, within the budget", async () => {
    sourceComputer.answer = () =>
      Promise.resolve({ settings: ANSWERED_SETTINGS });
    const { requests, settled } = scriptCreateChat(checkpointUnavailable());

    pressClone(true);
    await settled;

    expect(requests.map((request) => request.settings)).toEqual([
      null,
      ANSWERED_SETTINGS,
    ]);
    expect(sourceComputer.asked).toBe(1);
  });

  it("is the target's defaults when the source computer fails to answer, with no wait", async () => {
    sourceComputer.answer = () => Promise.reject(new Error("source is gone"));
    const { requests, settled } = scriptCreateChat(checkpointUnavailable());

    pressClone(true);
    await settled;

    expect(requests.map((request) => request.settings)).toEqual([null, null]);
    expect(sourceComputer.asked).toBe(1);
  });

  it("is the target's defaults when the source computer answers after the budget, and the retry waits no longer than it", async () => {
    vi.useFakeTimers();
    let answerLate: () => void = () => undefined;
    sourceComputer.answer = () =>
      new Promise((resolve) => {
        answerLate = () => resolve({ settings: ANSWERED_SETTINGS });
      });
    const { requests, settled } = scriptCreateChat(checkpointUnavailable());

    pressClone(true);
    await vi.advanceTimersByTimeAsync(CLONE_SOURCE_READ_BUDGET_MS - 1);
    expect(requests).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    await settled;
    answerLate();

    expect(requests.map((request) => request.settings)).toEqual([null, null]);
  });

  it("does not ask the source computer from a surface offered while that computer is down", async () => {
    sourceComputer.answer = () =>
      Promise.resolve({ settings: ANSWERED_SETTINGS });
    const { requests, settled } = scriptCreateChat(checkpointUnavailable());

    pressClone(false);
    await settled;

    expect(requests.map((request) => request.settings)).toEqual([null, null]);
    expect(sourceComputer.asked).toBe(0);
  });

  it("does not ask a source computer that does not serve the method", async () => {
    resetNegotiatedManifests();
    recordNegotiatedHostMethods(SOURCE_HOST, ["epic.createChat"]);
    sourceComputer.answer = () =>
      Promise.resolve({ settings: ANSWERED_SETTINGS });
    const { requests, settled } = scriptCreateChat(checkpointUnavailable());

    pressClone(true);
    await settled;

    expect(requests.map((request) => request.settings)).toEqual([null, null]);
    expect(sourceComputer.asked).toBe(0);
  });
});

describe("the settings-only retry's tuple from this window's cache", () => {
  /** Reads the chat's run settings the way a tile does, so the cache is filled by
   *  the real consumer; resolves once the read has settled. Returns its unmount. */
  async function readRunSettingsLikeATile(): Promise<() => void> {
    const { result, unmount } = renderHook(
      () =>
        useChatRunSettings({
          client: spine.createRequester(SOURCE_ENTRY),
          epicId: EPIC_ID,
          chatId: CHAT_ID,
          enabled: true,
        }),
      { wrapper: Wrapper },
    );
    await waitFor(() => {
      expect(result.current.isSuccess).toBe(true);
    });
    sourceComputer.asked = 0;
    return unmount;
  }

  it("is a settled answer from the chat's computer, whatever its age, when nothing else holds one", async () => {
    sourceComputer.answer = () =>
      Promise.resolve({ settings: ANSWERED_SETTINGS });
    await readRunSettingsLikeATile();
    const { requests, settled } = scriptCreateChat(checkpointUnavailable());

    pressClone(false);
    await settled;

    expect(requests.map((request) => request.settings)).toEqual([
      null,
      ANSWERED_SETTINGS,
    ]);
    expect(sourceComputer.asked).toBe(0);
  });

  it("is the chat's entry in a cached batch answer", async () => {
    resetNegotiatedManifests();
    recordNegotiatedHostMethods(SOURCE_HOST, [
      "epic.getChatRunSettings",
      "epic.getChatRunSettingsBatch",
    ]);
    sourceComputer.answer = () =>
      Promise.resolve({ settings: ANSWERED_SETTINGS });
    const { result } = renderHook(
      () =>
        useChatRunSettingsBatch({
          client: spine.createRequester(SOURCE_ENTRY),
          epicId: EPIC_ID,
          chatIds: [CHAT_ID],
          enabled: true,
        }),
      { wrapper: Wrapper },
    );
    await waitFor(() => {
      expect(result.current[0]?.data?.settings).toEqual(ANSWERED_SETTINGS);
    });
    const { requests, settled } = scriptCreateChat(checkpointUnavailable());

    pressClone(false);
    await settled;

    expect(requests.map((request) => request.settings)).toEqual([
      null,
      ANSWERED_SETTINGS,
    ]);
  });

  it("is not a cached answer that holds no tuple for this viewer", async () => {
    await readRunSettingsLikeATile();
    const { requests, settled } = scriptCreateChat(checkpointUnavailable());

    pressClone(false);
    await settled;

    expect(requests.map((request) => request.settings)).toEqual([null, null]);
  });

  it("is not another viewer's cached answer", async () => {
    sourceComputer.answer = () =>
      Promise.resolve({ settings: ANSWERED_SETTINGS });
    const stopReading = await readRunSettingsLikeATile();
    stopReading();
    act(() => {
      useAuthStore.setState({
        contextMetadata: { userId: "viewer-2", username: "viewer-2" },
      });
    });
    const { requests, settled } = scriptCreateChat(checkpointUnavailable());

    pressClone(false);
    await settled;

    expect(requests.map((request) => request.settings)).toEqual([null, null]);
  });
});
