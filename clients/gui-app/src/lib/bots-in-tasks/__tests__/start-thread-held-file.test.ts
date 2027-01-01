/**
 * The first Send of a thread draft refused with TASK_UPDATING stays pending
 * and is resent once, unchanged, when the task's status stream says the chat
 * file is ready: live, or on the fresh snapshot after a disconnect. A fatal
 * close before a current-generation ready result leaves the draft intact with a
 * retryable TASK_UPDATING issue.
 */
import "fake-indexeddb/auto";
import { IDBFactory } from "fake-indexeddb";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, renderHook } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { toast } from "sonner";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import type { CreateChatRequestV18 } from "@traycer/protocol/host/epic/unary-schemas";
import {
  hostRpcRegistry,
  type HostRpcRegistry,
} from "@traycer/protocol/host/index";
import { resetHostConnectionRegistryForTest } from "@traycer-clients/shared/host-client/host-connection-registry";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import { NO_SERVING_PEER_DECISION } from "@traycer-clients/shared/host-client/host-rpc-routing";
import { HostRuntime } from "@traycer-clients/shared/host-client/host-runtime";
import { MINIMUM_HOST_VERSION } from "@traycer-clients/shared/host-client/minimum-host-version";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import {
  FakeStreamClient,
  type FakeStreamSession,
} from "@traycer-clients/shared/host-transport/__testing__/fake-stream-client";
import { TabHostContext } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { profileResponse } from "@/lib/auth/__tests__/profile-response";
import { useEpicSendChatDraft } from "@/hooks/epic/use-epic-chat-mutations";
import { useTabHostClient } from "@/hooks/host/use-tab-host-client";
import { AuthService } from "@/lib/auth/auth-service";
import { sendChatDraft } from "@/lib/bots-in-tasks/first-send";
import { HostDirectoryService } from "@/lib/host/host-directory-service";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { HostRuntimeContext } from "@/lib/host/runtime";
import { hostRpcSchedulingPolicy } from "@/lib/host-rpc-policy/host-method-policy-table";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
import type { HostRuntimeBinding } from "@/providers/host-runtime-provider";
import { RunnerHostContext } from "@/providers/runner-host-context";
import { useAccountContextStore } from "@/stores/auth/account-context-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  createChatDraft,
  editChatDraft,
  readChatDraft,
  useChatDrafts,
} from "@/stores/task-bots/chat-draft-store";
import { sendable } from "@/lib/composer/__tests__/supply-files-fixtures";

vi.mock("sonner", () => ({
  toast: Object.assign(vi.fn(), {
    error: vi.fn(),
    success: vi.fn(),
    message: vi.fn(),
    warning: vi.fn(),
    dismiss: vi.fn(),
  }),
}));

const OWNER_ID = "user-held-file";
const EPIC_ID = "epic-held-file";
const HOST_ID = "host-held-file";
const BOT_ID = "bot-held-file";

const HOST_ENTRY: HostDirectoryEntry = {
  ...mockLocalHostEntry,
  hostId: HOST_ID,
  version: MINIMUM_HOST_VERSION,
};

const DRAFT_CONTENT: JsonContent = {
  type: "doc",
  content: [
    {
      type: "paragraph",
      content: [{ type: "text", text: "Check why the build failed." }],
    },
  ],
};

const SETTINGS: ChatRunSettings = {
  harnessId: "claude",
  model: "claude-sonnet",
  permissionMode: "supervised",
  reasoningEffort: null,
  serviceTier: null,
  agentMode: "regular",
  profileId: null,
  ultracode: false,
};

function snapshot(generation: string) {
  return {
    kind: "snapshot",
    authorityEpoch: "epoch",
    securityEpoch: 0,
    permissionRole: "owner",
    cloudSyncStatus: "connected",
    durability: "cloud",
    artifactSync: { rooms: "current", waitingNewArtifacts: 0 },
    dirty: false,
    migration: null,
    deletion: { state: "none" },
    chatMigrationGeneration: generation,
    hasBinaryPayload: false,
  } as const;
}

function result(
  generation: string,
  seq: number,
  chatCreateReadiness: "ready" | "file-converting",
) {
  return {
    kind: "chatMigrationResult",
    authorityEpoch: "epoch",
    generation,
    seq,
    runId: 1,
    quiet: false,
    outcome: "done",
    reason: null,
    kindlessAreUpdating: false,
    chatCreateReadiness,
    uncheckedChatIds: [],
    setAsideChatIds: [],
    counts: { labelled: 0, unchecked: 0, setAside: 0, waiting: 0 },
    hasBinaryPayload: false,
  } as const;
}

function nextEventLoopTurn(): Promise<void> {
  return new Promise<void>((resolve) => {
    setImmediate(resolve);
  });
}

let disposeActiveRig: (() => void) | null = null;

beforeEach(() => {
  globalThis.indexedDB = new IDBFactory();
  localStorage.clear();
});

afterEach(() => {
  cleanup();
  disposeActiveRig?.();
  disposeActiveRig = null;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.mocked(toast.error).mockClear();
  getEpicSessionController().__resetForTests();
  resetHostConnectionRegistryForTest();
  resetNegotiatedManifests();
  useAuthStore.setState(useAuthStore.getInitialState(), true);
  useAccountContextStore.setState(
    useAccountContextStore.getInitialState(),
    true,
  );
  useChatDrafts.setState(new Map(), true);
  localStorage.clear();
});

/** A thread draft whose first Send was refused with TASK_UPDATING, and the status stream it waits on. */
async function refusedThreadDraftSend() {
  vi.stubGlobal("fetch", () => Promise.resolve(profileResponse(OWNER_ID)));
  const runnerHost = new MockRunnerHost({
    signInUrl: "https://auth.test.invalid/sign-in",
    authnBaseUrl: "https://authn.test.invalid",
    localHost: {
      hostId: HOST_ID,
      websocketUrl: HOST_ENTRY.websocketUrl ?? "ws://127.0.0.1:4917/rpc",
      version: MINIMUM_HOST_VERSION,
      pid: 1234,
      systemHostName: "test-host",
      displayName: "Test Host",
      availability: "available",
    },
    hosts: [HOST_ENTRY],
    workspaceFolderPickerPaths: undefined,
    hasLocalHost: true,
    traycerCli: null,
    lastKnownLocalHostId: HOST_ID,
  });
  await runnerHost.tokenStore.signIn(
    { token: "token-held", refreshToken: "token-held-refresh" },
    { id: OWNER_ID, email: `${OWNER_ID}@test.dev`, name: OWNER_ID },
  );
  const auth = new AuthService({ runnerHost });
  await auth.start();
  const directory = new HostDirectoryService({
    runnerHost,
    remoteFetcher: () =>
      Promise.resolve({ kind: "hosts", entries: [HOST_ENTRY] }),
    onRegistryPollTick: null,
    authContextId: () => auth.currentAuthEra().identity,
    credentialGeneration: () => auth.getCredentialGeneration(),
    localHostIdSeeder: () => Promise.resolve(HOST_ID),
  });
  await directory.startSeeded();

  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const requests: CreateChatRequestV18[] = [];
  const firstDispatched = Promise.withResolvers<void>();
  let requestCounter = 0;
  const messenger = new MockHostMessenger<HostRpcRegistry>({
    registry: hostRpcRegistry,
    requestId: () => {
      requestCounter += 1;
      return `held-file-req-${String(requestCounter)}`;
    },
    handlers: {
      "epic.createChat": (request) => {
        requests.push(request);
        if (requests.length === 1) {
          firstDispatched.resolve();
          throw new HostRpcError({
            code: "TASK_UPDATING",
            message: "The host refused this create. Nothing was changed.",
            requestId: "req-held-file",
            method: "epic.createChat",
            fatalDetails: null,
          });
        }
        return {
          chatId: request.chatId,
          initialTurnStarted: false,
          resolution: "created",
        };
      },
    },
  });
  const runtime = new HostRuntime<HostRpcRegistry>({
    runnerHost,
    onHostTokenRenewal: () => undefined,
    registry: hostRpcRegistry,
    messenger,
    singleAttemptMessenger: messenger,
    requestContextProvider: auth.getRequestContextProvider(),
    directory,
    invalidator: createHostQueryInvalidator(queryClient),
    schedulingPolicy: hostRpcSchedulingPolicy,
    authorityRegistry: null,
    requestCoordinator: null,
    selectedHostId: () => HOST_ID,
    servingDecision: () => NO_SERVING_PEER_DECISION,
    connectionRegistry: {
      directory: {
        findById: (hostId) => directory.findById(hostId),
        onDirectoryChanged: (listener) => directory.onChange(listener),
      },
      leases: null,
    },
  });
  runtime.start();
  recordNegotiatedHostManifest(HOST_ID, {
    "epic.createChat": { major: 1, minor: 8, supportedMajors: [1] },
  });
  const binding: HostRuntimeBinding<HostRpcRegistry> = {
    runtime,
    hostClient: runtime.hostClient,
    directory,
    auth,
    hostId: null,
  };
  disposeActiveRig = () => {
    runtime.dispose();
    runtime.hostClient.dispose();
    directory.dispose();
    auth.dispose();
    queryClient.clear();
  };

  const socket = new FakeStreamClient(true);
  const subscribed = Promise.withResolvers<FakeStreamSession>();
  const subscribe = socket.subscribe.bind(socket);
  vi.spyOn(socket, "subscribe").mockImplementation((method, params) => {
    const session = subscribe(method, params);
    subscribed.resolve(session);
    return session;
  });
  vi.spyOn(getEpicSessionController(), "openStatusTransport").mockReturnValue({
    wsStreamClient: socket,
    close: () => undefined,
    closeWithReason: () => undefined,
  });

  const wrapper = (props: { readonly children: ReactNode }) =>
    createElement(
      QueryClientProvider,
      { client: queryClient },
      createElement(
        RunnerHostContext.Provider,
        { value: runnerHost },
        createElement(
          HostRuntimeContext.Provider,
          { value: binding },
          createElement(
            TabHostContext.Provider,
            { value: HOST_ID },
            props.children,
          ),
        ),
      ),
    );
  const hook = renderHook(
    () => useEpicSendChatDraft(useTabHostClient(), OWNER_ID),
    { wrapper },
  );

  const created = await createChatDraft(
    {
      userId: OWNER_ID,
      epicId: EPIC_ID,
      hostId: HOST_ID,
      thread: { botChatId: BOT_ID, anchorMessageId: null, anchorAt: null },
      fork: null,
      anchorTitle: null,
      anchorText: null,
      startMessage: null,
    },
    null,
  );
  await editChatDraft(created, { content: DRAFT_CONTENT });
  const draft = await readChatDraft(OWNER_ID, created.id);
  if (draft === undefined) {
    throw new Error("expected draft after setup");
  }

  const sending = sendChatDraft(draft, {
    settings: SETTINGS,
    showsAnotherPick: false,
    shownPayer: null,
    chatWasMade: () => Promise.reject(new Error("not asked")),
    threadIsAway: false,
    workspaceMode: null,
    flushLocalDraft: null,
    readPendingEdit: null,
    onFlushError: null,
    dispatch: (request) =>
      hook.result.current.mutateAsync({
        ...request,
        initialMessage: request.initialMessage && {
          ...request.initialMessage,
          content: sendable(request.initialMessage.content),
        },
      }),
  });

  await firstDispatched.promise;
  const session = await subscribed.promise;
  session.negotiatedSchemaVersion = { major: 1, minor: 3 };
  expect(requests).toHaveLength(1);

  return { draftId: draft.id, requests, session, sending };
}

describe("a thread draft whose first Send is refused while the task's chat file converts", () => {
  it("is sent again, unchanged and once, when the stream says ready, settling the stored draft destination", async () => {
    const { draftId, requests, session, sending } =
      await refusedThreadDraftSend();

    session.emit(snapshot("g1"), null);
    session.emit(result("g1", 1, "file-converting"), null);
    await nextEventLoopTurn();
    expect(requests).toHaveLength(1);

    session.emit(result("g1", 2, "ready"), null);
    session.emit(result("g1", 3, "ready"), null);
    await sending;

    const [first, second, ...rest] = requests;
    expect(rest).toEqual([]);
    expect(second).toEqual(first);
    const stored = await readChatDraft(OWNER_ID, draftId);
    expect(stored?.destination).toBe(first.chatId);
    expect(stored?.issue).toBeNull();
  });

  it("ignores stale-generation ready frames while reconnecting and resends once on the fresh ready snapshot", async () => {
    const { draftId, requests, session, sending } =
      await refusedThreadDraftSend();

    session.emit(snapshot("g1"), null);
    session.emit(result("g1", 1, "file-converting"), null);
    await nextEventLoopTurn();
    expect(requests).toHaveLength(1);

    session.emitStatus("reconnecting");
    session.emit(result("g1", 2, "ready"), null);
    await nextEventLoopTurn();
    expect(requests).toHaveLength(1);

    session.emitStatus("open");
    session.emit(snapshot("g2"), null);
    session.emit(result("g2", 1, "ready"), null);
    await sending;

    const [first, second, ...rest] = requests;
    expect(rest).toEqual([]);
    expect(second).toEqual(first);
    const stored = await readChatDraft(OWNER_ID, draftId);
    expect(stored?.destination).toBe(first.chatId);
    expect(stored?.issue).toBeNull();
  });

  it("is not sent again when the stream only sees another generation's ready before closing fatally, keeping the draft retryable", async () => {
    const { draftId, requests, session, sending } =
      await refusedThreadDraftSend();

    session.emit(snapshot("g1"), null);
    session.emit(result("other-generation", 1, "ready"), null);
    session.emitFatal("closed by the host");
    await sending;

    expect(requests).toHaveLength(1);
    const stored = await readChatDraft(OWNER_ID, draftId);
    expect(stored?.content).toEqual(DRAFT_CONTENT);
    expect(stored?.destination).toBeNull();
    expect(stored?.issue).toMatchObject({
      retryable: true,
      code: "TASK_UPDATING",
    });
  });
});
