import { hostDispatchIsCurrent } from "@traycer/protocol/host-transport/dispatch-lifetime";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type Mock,
} from "vitest";
import type { ReactNode } from "react";
import type { DraftBlobClient } from "@/lib/drafts/draft-blob-transport";
import { createElement } from "react";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { hostRpcRegistry, type HostRpcRegistry } from "@traycer/protocol/host";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import {
  createRealSignInBinding,
  type RealSignInBinding,
} from "@/hooks/environment/__tests__/real-sign-in-binding";

const archiveAuth = vi.hoisted(
  (): { current: RealSignInBinding["auth"] | null } => ({ current: null }),
);

vi.mock("sonner", () => ({
  toast: Object.assign(vi.fn(), {
    message: vi.fn(),
    error: vi.fn(),
    success: vi.fn(),
  }),
}));

vi.mock("@/lib/host/runtime", async () => {
  const { HostRpcError } =
    await import("@traycer-clients/shared/host-transport/host-messenger");
  return {
    useHostClient: () => ({
      // `epic.deleteChat` names no host on the wire, so the delete hook reads
      // the client's own host to scope its session teardown.
      getActiveHostId: () => "host-test",
      request: () =>
        Promise.reject(
          new HostRpcError({
            code: "RPC_ERROR",
            message: "test",
            requestId: "test",
            method: "test",
            fatalDetails: null,
          }),
        ),
    }),
    useHostBinding: hostBinding,
  };
});

vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostBinding: hostBinding,
}));

// The directory's label for a computer a chat is aimed at, which a refusal
// names: one row per host with a label set here, none for the rest.
const directoryLabels = vi.hoisted(() => new Map<string, string>());
vi.mock(
  "@traycer-clients/shared/host-client/host-connection-registry",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@traycer-clients/shared/host-client/host-connection-registry")
      >();
    return {
      ...actual,
      readHostDirectoryEntry: (hostId: string) => {
        const label = directoryLabels.get(hostId);
        return label === undefined
          ? actual.readHostDirectoryEntry(hostId)
          : { ...mockLocalHostEntry, hostId, label };
      },
    };
  },
);

vi.mock("@/hooks/host/use-addressable-host-id", () => ({
  useAddressableHostId: () => "host-test",
}));

interface MockNamedHostClient {
  readonly getActiveHostId: () => string;
  readonly request: Mock;
}

const {
  archiveChatMutateAsync,
  epicSessionHostClient,
  forceReleaseChatSession,
  beginPendingChatCreation,
  clearPendingChatCreation,
  namedHostClients,
  hostBinding,
} = vi.hoisted(() => {
  const clients = new Map<string, MockNamedHostClient>();
  const namedHostClients = {
    get(hostId: string) {
      const existing = clients.get(hostId);
      if (existing !== undefined) return existing;
      const created = {
        getActiveHostId: () => hostId,
        request: vi.fn(),
      };
      clients.set(hostId, created);
      return created;
    },
    reset() {
      clients.clear();
    },
  };
  return {
    archiveChatMutateAsync: vi.fn(),
    epicSessionHostClient: {
      request: vi.fn(),
      // The archive hook's `onMutate` captures this at mutate time, per the
      // host-swap convention; the lifecycle tests below invoke it for real.
      getActiveHostId: () => "host-test",
    },
    forceReleaseChatSession: vi.fn(),
    beginPendingChatCreation: vi.fn(),
    clearPendingChatCreation: vi.fn(),
    namedHostClients,
    hostBinding: () => ({
      auth: archiveAuth.current,
      hostClient: {
        createRequesterForHostId: (hostId: string) =>
          namedHostClients.get(hostId),
      },
      hostId: null,
    }),
  };
});
const { invalidateDraftBlobConfirmations, putDraftBlobs } = vi.hoisted(() => ({
  invalidateDraftBlobConfirmations: vi.fn(),
  putDraftBlobs: vi.fn<
    (hostId: string, client: DraftBlobClient) => Promise<void>
  >(() => Promise.resolve()),
}));
// The pending-creation registry is the open-epic store's seam
// (`stores/epics/open-epic/pending-chat-creations.ts`), covered on its own
// terms in that store's tests. Mocked at its facade leaf here so these tests
// pin the WIRING - that the create hooks call it with the right facts on
// success/error - without dragging in a live open-epic session.
vi.mock("@/lib/chats/pending-chat-creations", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/chats/pending-chat-creations")>();
  return {
    beginPendingChatCreation: (
      epicId: string,
      pending: Parameters<typeof actual.beginPendingChatCreation>[1],
    ) => {
      beginPendingChatCreation(epicId, pending);
      actual.beginPendingChatCreation(epicId, pending);
    },
    clearPendingChatCreation,
  };
});
vi.mock("@/lib/drafts/draft-blob-transport", () => ({
  currentDraftBlobOwnerId: () => "user-1",
  invalidateDraftBlobConfirmations,
  putDraftBlobs,
}));
vi.mock("@/hooks/host/use-tab-host-client", () => ({
  useTabHostClient: () => ({ request: vi.fn() }),
}));
vi.mock("@/hooks/epic/use-epic-session-host-client", () => ({
  useEpicSessionHostClient: () => epicSessionHostClient,
}));
vi.mock("@/lib/registries/chat-session-registry", () => ({
  getChatSessionRegistry: () => ({
    forceRelease: forceReleaseChatSession,
  }),
}));

import type { WritePress } from "@/hooks/use-write-press";
import { PressLegs } from "@/hooks/use-write-press";
import type {
  ArchiveChatMutationInput,
  CreateChatMutationInput,
  DeleteChatMutationInput,
  DeleteChatMutationOptions,
  PendingChatMutationInput,
  RenameChatMutationInput,
} from "@/hooks/epic/use-epic-chat-mutations";

interface CapturedMutationArgs {
  readonly client: unknown;
  readonly method: string;
  readonly options: unknown;
  readonly mapVariables: ((variables: never) => unknown) | undefined;
  readonly resolveResponse?: (
    response: CreateChatResponseV12,
    variables: CreateChatMutationInput | PendingChatMutationInput,
    redispatch: () => Promise<CreateChatResponseV12>,
    press: WritePress,
  ) => Promise<CreateChatResponseV12>;
  readonly dispatchSignalFor?: (
    variables: PendingChatMutationInput,
  ) => object | undefined;
}

const capturedMutations: Partial<Record<string, CapturedMutationArgs>> = {};
vi.mock("@/hooks/host/use-host-query", () => ({
  useHostMutation: (args: CapturedMutationArgs) => {
    capturedMutations[args.method] = args;
    return {
      mutate: vi.fn(),
      mutateAsync: archiveChatMutateAsync,
      isPending: false,
    };
  },
}));

import { toast } from "sonner";
import { TASK_UPDATING_MESSAGE } from "@/lib/chats/task-updating-copy";
import {
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { PRESTART_SETTINGS } from "@/lib/epics/__tests__/new-chat-prestart-fixtures";
import { OLDER_TASK_COMPUTER_NOTICE } from "@/lib/bots-in-tasks/older-computer";
import {
  __getOpenEpicRegistryForTests,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import {
  recordNegotiatedHostMethods,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { act, renderHook, waitFor } from "@testing-library/react";
import {
  QueryClient,
  QueryClientProvider,
  type MutationFunctionContext,
} from "@tanstack/react-query";
import {
  useEpicArchiveChat,
  useEpicArchiveChats,
  useEpicCreateChatForHostClient,
  useEpicCreateChatForPendingSandbox,
  useEpicRenameChat,
  useEpicDeleteChat,
  useEpicDeleteChatInBatch,
} from "@/hooks/epic/use-epic-chat-mutations";
import {
  HostRequestAbortedError,
  HostRpcError,
  HostTransportFailureError,
  RetryableTransportError,
} from "@traycer-clients/shared/host-transport/host-messenger";
import { hostQueryKeys } from "@/lib/query-keys";
import type { RpcErrorCode } from "@traycer/protocol/framework/index";
import type {
  CreateChatResponse,
  CreateChatResponseV12,
  SetChatArchivedRequest,
  SetChatArchivedResponse,
} from "@traycer/protocol/host/epic/unary-schemas";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import {
  setDraftTargetsGoneListener,
  type DraftTargetsGone,
} from "@/lib/drafts/draft-local-edits";
import { useAuthStore } from "@/stores/auth/auth-store";
import { currentViewerGeneration } from "@/stores/auth/viewer-generation";
import { makePublishedChatTileRef } from "@/stores/epics/canvas/tile-schema/published-chat-tile";
import type { EpicCanvasTileRef } from "@/stores/epics/canvas/types";
import {
  EPIC_CREATE_SEED_HOLD_TIMEOUT_MS,
  clearEpicCreateSeedPending,
  markEpicCreateSeedPending,
  readEpicCreateSeed,
} from "@/lib/worktree/pending-epic-create-seeds";
import {
  BASE_COMPUTER_METHODS,
  BRANCH_COMPUTER_METHODS,
} from "@/lib/bots-in-tasks/test-support/negotiated-methods";
import { chatCreatedHere } from "@/lib/bots-in-tasks/created-here";
import { sendable } from "@/lib/composer/__tests__/supply-files-fixtures";

function makeError(code: RpcErrorCode): HostRpcError {
  return new HostRpcError({
    code,
    message: "test",
    requestId: "test",
    method: "test",
    fatalDetails: null,
  });
}

const UNREACHABLE_NOTICE =
  "Traycer can't reach that host right now, so nothing on it was changed. Try again once it is reachable.";
const BATCH_ONE_HOST_NOTICE =
  "Traycer can't reach the host these agents run on, so nothing on it was changed. Try again once it is reachable.";
const BATCH_HOSTS_NOTICE =
  "Traycer can't reach the hosts these agents run on, so nothing on them was changed. Try again once they are reachable.";

function hostUnreachable(method: string): RetryableTransportError {
  return new RetryableTransportError({
    replaySafetyFromKey: false,
    code: "RPC_ERROR",
    message: "Remote session is not ready",
    requestId: "req-offline",
    method,
    fatalDetails: null,
  });
}

const UNKNOWN_OUTCOME_NOTICE =
  "No reply came back, so this may or may not have gone through.";

function aborted(
  method: string,
  mayHaveDispatched: boolean,
): HostRequestAbortedError {
  return new HostRequestAbortedError({
    message: "aborted",
    requestId: "req-aborted",
    method,
    mayHaveDispatched,
  });
}

/** The ids every notice the test raised was given, in order. */
function noticeIds(): unknown[] {
  return vi
    .mocked(toast)
    .mock.calls.map((call) =>
      typeof call[1] === "object" ? call[1].id : undefined,
    );
}

function makeWrapperWithClient(): {
  readonly wrapper: ({ children }: { children: ReactNode }) => ReactNode;
  readonly queryClient: QueryClient;
} {
  const queryClient = new QueryClient({
    defaultOptions: { mutations: { retry: false } },
  });
  return {
    wrapper: ({ children }) =>
      createElement(QueryClientProvider, { client: queryClient }, children),
    queryClient,
  };
}

function makeWrapper(): ({ children }: { children: ReactNode }) => ReactNode {
  return makeWrapperWithClient().wrapper;
}

function getCapturedMutation(method: string): CapturedMutationArgs {
  const mutation = capturedMutations[method];
  if (mutation === undefined) {
    throw new Error(`expected ${method} mutation capture`);
  }
  return mutation;
}

interface ArchiveChatContext {
  readonly hostId: string | null;
  readonly viewerHostId: string | null;
  readonly viewerUserId: string | null;
  readonly servingHostId: string | null;
}

type ChatMutationClientResolver = (variables: {
  readonly hostId: string | null;
}) => unknown;

function isChatMutationClientResolver(
  value: unknown,
): value is ChatMutationClientResolver {
  return typeof value === "function";
}

function resolveCapturedClient(method: string, hostId: string | null): unknown {
  const client = getCapturedMutation(method).client;
  if (!isChatMutationClientResolver(client)) {
    throw new Error(`expected ${method} client resolver`);
  }
  return client({ hostId });
}

function isCreateChatMapper(
  mapper: CapturedMutationArgs["mapVariables"],
): mapper is (variables: CreateChatMutationInput) => unknown {
  return mapper !== undefined;
}

function isPendingChatMapper(
  mapper: CapturedMutationArgs["mapVariables"],
): mapper is (variables: PendingChatMutationInput) => unknown {
  return mapper !== undefined;
}

function signInAs(userId: string): void {
  useAuthStore
    .getState()
    .setSignedIn(
      { userId, userName: userId, email: `${userId}@example.com` },
      { userId, username: userId },
      [],
    );
}

function contextForUser(userId: string) {
  return createRequestContextFixture({
    origin: "renderer",
    bearerToken: `pending-create-token-${userId}`,
    identity: { userId, username: userId, providerHandle: null },
  });
}

/** A pending sandbox send's dispatch host, whose request context is `userId`'s until `signInAs` moves it. */
function makeChatMutationClient(
  hostId: string,
  queryClient: QueryClient,
  userId: string,
): {
  readonly requester: HostClient<HostRpcRegistry>;
  readonly messenger: MockHostMessenger<HostRpcRegistry>;
  readonly signInAs: (userId: string) => void;
} {
  const entry = { ...mockLocalHostEntry, hostId };
  const messenger = new MockHostMessenger<HostRpcRegistry>({
    registry: hostRpcRegistry,
    requestId: () => "req-pending-create",
    handlers: { "drafts.putBlob": () => ({ ok: true }) },
  });
  const client = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: createHostQueryInvalidator(queryClient),
    findHostById: (requestedHostId) =>
      requestedHostId === hostId ? entry : null,
    messenger,
  });
  client.setRequestContext(contextForUser(userId));
  return {
    messenger,
    requester: client.createRequester(entry),
    signInAs: (next) => client.setRequestContext(contextForUser(next)),
  };
}

function hashOnlyAttachmentDoc(hash: string): JsonContent {
  return {
    type: "doc",
    content: [
      {
        type: "imageAttachment",
        attrs: {
          id: "img-1",
          fileName: "image.png",
          mimeType: "image/png",
          size: 10,
          hash,
          b64content: null,
          byHashEligible: true,
        },
      },
    ],
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  namedHostClients.reset();
  useAuthStore.getState().setSignedOut();
  for (const method of Object.keys(capturedMutations)) {
    delete capturedMutations[method];
  }
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
});

describe("useEpicCreateChatForHostClient", () => {
  afterEach(() => {
    vi.useRealTimers();
    clearEpicCreateSeedPending("e2", "c2");
    clearEpicCreateSeedPending("e-none", "c-none");
  });

  it("starts no chat on the task's own computer while it runs an older Traycer", () => {
    warmEpic("e-older", []);
    const handle = __getOpenEpicRegistryForTests().peek("e-older");
    if (handle === null) throw new Error("expected the task's session");
    handleHostIds.set(handle, "host-older");
    recordNegotiatedHostMethods("host-older", BASE_COMPUTER_METHODS);
    try {
      renderHook(() => useEpicCreateChatForHostClient(null), {
        wrapper: makeWrapper(),
      });
      const mapVariables = getCapturedMutation("epic.createChat").mapVariables;
      if (!isCreateChatMapper(mapVariables)) {
        throw new Error("expected createChat mapVariables");
      }

      expect(() =>
        mapVariables({
          hostId: "host-older",
          epicId: "e-older",
          chatId: "c-older",
          parentId: null,
          title: "",
        }),
      ).toThrow(OLDER_TASK_COMPUTER_NOTICE);
    } finally {
      coolAllEpics();
      resetNegotiatedManifests();
    }
  });

  it("starts no chat on another computer that runs an older Traycer, and names it", () => {
    warmEpic("e-other", []);
    const handle = __getOpenEpicRegistryForTests().peek("e-other");
    if (handle === null) throw new Error("expected the task's session");
    handleHostIds.set(handle, "host-task");
    recordNegotiatedHostMethods("host-task", BRANCH_COMPUTER_METHODS);
    recordNegotiatedHostMethods("host-elsewhere", BASE_COMPUTER_METHODS);
    directoryLabels.set("host-elsewhere", "Studio Mac");
    try {
      renderHook(() => useEpicCreateChatForHostClient(null), {
        wrapper: makeWrapper(),
      });
      const mapVariables = getCapturedMutation("epic.createChat").mapVariables;
      if (!isCreateChatMapper(mapVariables)) {
        throw new Error("expected createChat mapVariables");
      }

      expect(() =>
        mapVariables({
          hostId: "host-elsewhere",
          epicId: "e-other",
          chatId: "c-other",
          parentId: null,
          title: "",
        }),
      ).toThrow(
        "Studio Mac runs an older Traycer. Update Traycer there to use it from here.",
      );
      expect(epicSessionHostClient.request).not.toHaveBeenCalled();
      expect(
        namedHostClients.get("host-elsewhere").request,
      ).not.toHaveBeenCalled();
      expect(beginPendingChatCreation).not.toHaveBeenCalled();
      expect(chatCreatedHere("c-other")).toBe(false);

      // The task's own computer is still said for the whole task.
      recordNegotiatedHostMethods("host-task", BASE_COMPUTER_METHODS);
      expect(() =>
        mapVariables({
          hostId: "host-task",
          epicId: "e-other",
          chatId: "c-task",
          parentId: null,
          title: "",
        }),
      ).toThrow(OLDER_TASK_COMPUTER_NOTICE);
    } finally {
      directoryLabels.delete("host-elsewhere");
      coolAllEpics();
      resetNegotiatedManifests();
    }
  });

  it("retains the created chat on success", () => {
    renderHook(() => useEpicCreateChatForHostClient(null), {
      wrapper: makeWrapper(),
    });
    const opts = getCapturedMutation("epic.createChat").options as {
      onSuccess: (
        data: CreateChatResponse,
        params: CreateChatMutationInput,
        ctx: { hostId: string | null; ownerUserId: string | null },
      ) => void;
    };

    opts.onSuccess(
      { chatId: "host-chat" },
      {
        hostId: "host-test",
        epicId: "e2",
        chatId: "c2",
        parentId: null,
        title: "",
      },
      { hostId: "host-test", ownerUserId: "user-at-submit" },
    );

    expect(beginPendingChatCreation).toHaveBeenCalledWith("e2", {
      chatId: "host-chat",
      hostId: "host-test",
      parentChatId: null,
      title: "",
      ownerUserId: "user-at-submit",
      fromFork: false,
      thread: undefined,
      harnessId: undefined,
    });
  });

  it("files the create settings harness on the pending row", () => {
    warmEpic("e2", []);
    const handle = __getOpenEpicRegistryForTests().peek("e2");
    if (handle === null) throw new Error("expected the task's session");
    renderHook(() => useEpicCreateChatForHostClient(null), {
      wrapper: makeWrapper(),
    });
    const opts = getCapturedMutation("epic.createChat").options as {
      onSuccess: (
        data: CreateChatResponse,
        params: CreateChatMutationInput,
        ctx: { hostId: string | null; ownerUserId: string | null },
      ) => void;
    };

    opts.onSuccess(
      { chatId: "settings-chat" },
      {
        hostId: "host-test",
        epicId: "e2",
        chatId: "settings-chat",
        parentId: null,
        title: "",
        settings: { ...PRESTART_SETTINGS, harnessId: "codex" },
      },
      { hostId: "host-test", ownerUserId: "user-at-submit" },
    );

    expect(beginPendingChatCreation).toHaveBeenCalledWith(
      "e2",
      expect.objectContaining({ chatId: "settings-chat", harnessId: "codex" }),
    );
    expect(
      handle.store.getState().chats.byId["settings-chat"].runSettingsSummary,
    ).toBe("codex");
    coolAllEpics();
  });

  it("uses the opening harness ahead of the create settings", () => {
    warmEpic("e2", []);
    const handle = __getOpenEpicRegistryForTests().peek("e2");
    if (handle === null) throw new Error("expected the task's session");
    renderHook(() => useEpicCreateChatForHostClient(null), {
      wrapper: makeWrapper(),
    });
    const opts = getCapturedMutation("epic.createChat").options as {
      onSuccess: (
        data: CreateChatResponse,
        params: CreateChatMutationInput,
        ctx: { hostId: string | null; ownerUserId: string | null },
      ) => void;
    };

    opts.onSuccess(
      { chatId: "opening-chat" },
      {
        hostId: "host-test",
        epicId: "e2",
        chatId: "opening-chat",
        parentId: null,
        title: "",
        settings: { ...PRESTART_SETTINGS, harnessId: "codex" },
        initialMessage: {
          messageId: "message-1",
          clientActionId: "action-1",
          content: sendable({ type: "doc", content: [] }),
          sender: { type: "user", userId: "user-at-submit" },
          settings: { ...PRESTART_SETTINGS, harnessId: "claude" },
          accountContext: { type: "PERSONAL" },
          sentFromHostId: null,
        },
      },
      { hostId: "host-test", ownerUserId: "user-at-submit" },
    );

    expect(beginPendingChatCreation).toHaveBeenCalledWith(
      "e2",
      expect.objectContaining({ chatId: "opening-chat", harnessId: "claude" }),
    );
    expect(
      handle.store.getState().chats.byId["opening-chat"].runSettingsSummary,
    ).toBe("claude");
    coolAllEpics();
  });

  it("retains a created thread with its bot", () => {
    renderHook(() => useEpicCreateChatForHostClient(null), {
      wrapper: makeWrapper(),
    });
    const opts = getCapturedMutation("epic.createChat").options as {
      onSuccess: (
        data: CreateChatResponse,
        params: CreateChatMutationInput,
        ctx: { hostId: string | null; ownerUserId: string | null },
      ) => void;
    };
    const thread = {
      botChatId: "bot-1",
      anchorMessageId: null,
      anchorAt: null,
    };

    opts.onSuccess(
      { chatId: "thread-chat" },
      {
        hostId: "host-test",
        epicId: "e2",
        chatId: "thread-chat",
        parentId: "bot-1",
        title: "",
        thread,
      },
      { hostId: "host-test", ownerUserId: "user-at-submit" },
    );

    expect(beginPendingChatCreation).toHaveBeenCalledWith(
      "e2",
      expect.objectContaining({ chatId: "thread-chat", thread }),
    );
  });

  describe("a thread create that fails", () => {
    const THREAD_REQUEST: CreateChatMutationInput = {
      hostId: "host-test",
      epicId: "e2",
      chatId: "thread-chat",
      parentId: "bot-1",
      title: "",
      thread: { botChatId: "bot-1", anchorMessageId: null, anchorAt: null },
    };

    function failThreadCreate(code: RpcErrorCode): string[] {
      renderHook(() => useEpicCreateChatForHostClient(null), {
        wrapper: makeWrapper(),
      });
      const opts = getCapturedMutation("epic.createChat").options as {
        onError: (e: HostRpcError, variables: CreateChatMutationInput) => void;
      };
      opts.onError(makeError(code), THREAD_REQUEST);
      return vi
        .mocked(toast.error)
        .mock.calls.map(([text]) => (typeof text === "string" ? text : ""));
    }

    it("says the task can't hold threads yet, not that an agent failed", () => {
      expect(failThreadCreate("CHAT_STORE_FEATURE_UNAVAILABLE")).toEqual([
        "This task can't hold threads yet.",
      ]);
    });

    it("says the task's chats are being updated, and nothing else", () => {
      expect(failThreadCreate("TASK_UPDATING")).toEqual([
        TASK_UPDATING_MESSAGE,
      ]);
    });

    it("says a thread, not an agent, couldn't be created for any other failure", () => {
      const toasts = failThreadCreate("RPC_ERROR");
      expect(toasts).toHaveLength(1);
      expect(toasts[0].startsWith("Couldn't create the thread.")).toBe(true);
    });
  });

  it("releases the pending creation on error", () => {
    renderHook(() => useEpicCreateChatForHostClient(null), {
      wrapper: makeWrapper(),
    });
    const opts = getCapturedMutation("epic.createChat").options as {
      onError: (e: HostRpcError, variables: CreateChatMutationInput) => void;
    };

    opts.onError(makeError("RPC_ERROR"), {
      hostId: "host-test",
      epicId: "e2",
      chatId: "c2",
      parentId: null,
      title: "",
    });

    expect(clearPendingChatCreation).toHaveBeenCalledWith("e2", "c2");
  });

  it("onSuccess arms its own pair's timer and is a no-op for a surface that registered nothing", () => {
    vi.useFakeTimers();
    const released: string[] = [];
    markEpicCreateSeedPending("e2", "c2", {
      hostId: "host-test",
      seededMessageId: "msg-1",
      seedRows: false,
      heldForDeferredCreate: false,
      release: () => {
        released.push("c2");
      },
    });
    renderHook(() => useEpicCreateChatForHostClient(null), {
      wrapper: makeWrapper(),
    });
    const opts = getCapturedMutation("epic.createChat").options as {
      onSuccess: (
        data: CreateChatResponse,
        params: CreateChatMutationInput,
        ctx: { hostId: string | null; ownerUserId: string | null },
      ) => void;
    };

    opts.onSuccess(
      { chatId: "c-none" },
      {
        hostId: "host-test",
        epicId: "e-none",
        chatId: "c-none",
        parentId: null,
        title: "",
      },
      { hostId: "host-test", ownerUserId: "user-at-submit" },
    );
    vi.advanceTimersByTime(EPIC_CREATE_SEED_HOLD_TIMEOUT_MS);
    expect(released).toEqual([]);
    expect(readEpicCreateSeed("e2", "c2")).not.toBeNull();

    opts.onSuccess(
      { chatId: "c2" },
      {
        hostId: "host-test",
        epicId: "e2",
        chatId: "c2",
        parentId: null,
        title: "",
      },
      { hostId: "host-test", ownerUserId: "user-at-submit" },
    );
    vi.advanceTimersByTime(EPIC_CREATE_SEED_HOLD_TIMEOUT_MS);
    expect(released).toEqual(["c2"]);
    expect(readEpicCreateSeed("e2", "c2")).toBeNull();
  });

  it("onError clears the pair, including an armed timer", () => {
    vi.useFakeTimers();
    const released: string[] = [];
    markEpicCreateSeedPending("e2", "c2", {
      hostId: "host-test",
      seededMessageId: "msg-1",
      seedRows: false,
      heldForDeferredCreate: false,
      release: () => {
        released.push("c2");
      },
    });
    renderHook(() => useEpicCreateChatForHostClient(null), {
      wrapper: makeWrapper(),
    });
    const successOpts = getCapturedMutation("epic.createChat").options as {
      onSuccess: (
        data: CreateChatResponse,
        params: CreateChatMutationInput,
        ctx: { hostId: string | null; ownerUserId: string | null },
      ) => void;
      onError: (e: HostRpcError, variables: CreateChatMutationInput) => void;
    };
    successOpts.onSuccess(
      { chatId: "c2" },
      {
        hostId: "host-test",
        epicId: "e2",
        chatId: "c2",
        parentId: null,
        title: "",
      },
      { hostId: "host-test", ownerUserId: "user-at-submit" },
    );
    expect(readEpicCreateSeed("e2", "c2")).not.toBeNull();

    successOpts.onError(makeError("RPC_ERROR"), {
      hostId: "host-test",
      epicId: "e2",
      chatId: "c2",
      parentId: null,
      title: "",
    });
    expect(readEpicCreateSeed("e2", "c2")).toBeNull();
    vi.advanceTimersByTime(EPIC_CREATE_SEED_HOLD_TIMEOUT_MS);
    expect(released).toEqual([]);
  });
});

/** A press whose sign-in holds, or has ended. */
function pressOf(current: boolean): WritePress {
  return {
    signIn: { isCurrent: () => current },
    notice: { shows: () => true, hold: () => undefined },
    legs: new PressLegs(),
  };
}

function currentPress(): WritePress {
  return pressOf(true);
}

const pendingOwner = "user-1";

function pendingCreateVariables(): PendingChatMutationInput {
  return {
    request: {
      epicId: "epic-2",
      hostId: "host-test",
      parentId: null,
      title: "",
      chatId: "chat-2",
      settings: {
        ultracode: false,
        harnessId: "codex",
        model: "gpt-6.1-sol",
        permissionMode: "supervised",
        reasoningEffort: "high",
        serviceTier: null,
        agentMode: "regular",
        profileId: null,
      },
      initialMessage: {
        messageId: "message-2",
        clientActionId: "action-2",
        content: sendable(hashOnlyAttachmentDoc("a".repeat(64))),
        sender: { type: "user", userId: pendingOwner },
        settings: {
          ultracode: false,
          harnessId: "codex",
          model: "gpt-6.1-sol",
          permissionMode: "supervised",
          reasoningEffort: "high",
          serviceTier: null,
          agentMode: "regular",
          profileId: null,
        },
        accountContext: { type: "PERSONAL" },
        attachmentsByHash: true,
        sentFromHostId: null,
      },
    },
    issueCurrent: null,
  };
}

describe("useEpicCreateChatForPendingSandbox", () => {
  it("fences mapping, attachment repair, and lifecycle effects to the captured account", async () => {
    signInAs("user-1");
    const { wrapper, queryClient } = makeWrapperWithClient();
    const dispatchHost = makeChatMutationClient(
      "host-test",
      queryClient,
      "user-1",
    );
    renderHook(
      () =>
        useEpicCreateChatForPendingSandbox(dispatchHost.requester, "user-1"),
      { wrapper },
    );
    const mutation = getCapturedMutation("epic.createChat");
    const mapVariables = mutation.mapVariables;
    if (!isPendingChatMapper(mapVariables)) {
      throw new Error("expected createChat mapVariables");
    }
    const callbacks = mutation.options as {
      readonly onSuccess: (
        data: CreateChatResponseV12,
        variables: PendingChatMutationInput,
        context: {
          readonly hostId: string | null;
          readonly ownerUserId: string | null;
        },
      ) => void;
      readonly onError: (
        error: HostRpcError,
        variables: PendingChatMutationInput,
      ) => void;
    };
    const variables = pendingCreateVariables();
    const invalidation = vi.spyOn(queryClient, "invalidateQueries");
    const refusal = {
      chatId: "chat-2",
      refusal: {
        kind: "missing-attachment-bytes" as const,
        message: "The host could not find the image bytes.",
        remedy: "Retry the upload.",
      },
    };
    const redispatch = vi.fn(() => Promise.resolve({ chatId: "chat-2" }));

    signInAs("user-2");
    dispatchHost.signInAs("user-2");
    // Moving the client's context invalidates its host scope; only what the
    // lifecycle callbacks invalidate is asserted below.
    invalidation.mockClear();
    expect(() => mapVariables(variables)).toThrow(HostRpcError);
    callbacks.onSuccess({ chatId: "chat-2" }, variables, {
      hostId: "host-test",
      ownerUserId: "user-1",
    });
    callbacks.onError(makeError("RPC_ERROR"), variables);
    const resolveResponse = mutation.resolveResponse;
    if (resolveResponse === undefined) {
      throw new Error("expected createChat response repair");
    }
    const result = await resolveResponse(
      refusal,
      variables,
      redispatch,
      currentPress(),
    );

    expect(result).toEqual(refusal);
    expect(redispatch).not.toHaveBeenCalled();
    expect(invalidateDraftBlobConfirmations).not.toHaveBeenCalled();
    expect(putDraftBlobs).not.toHaveBeenCalled();
    expect(beginPendingChatCreation).not.toHaveBeenCalled();
    expect(clearPendingChatCreation).not.toHaveBeenCalled();
    expect(invalidation).not.toHaveBeenCalled();
    expect(toast.error).not.toHaveBeenCalled();

    signInAs("user-1");
    dispatchHost.signInAs("user-1");
    const upload = Promise.withResolvers<void>();
    putDraftBlobs.mockImplementationOnce(() => upload.promise);
    const repair = resolveResponse(
      refusal,
      variables,
      redispatch,
      currentPress(),
    );
    await waitFor(() => expect(putDraftBlobs).toHaveBeenCalledTimes(1));

    signInAs("user-2");
    dispatchHost.signInAs("user-2");
    await act(async () => {
      upload.resolve();
      await repair;
    });

    expect(await repair).toEqual(refusal);
    expect(redispatch).not.toHaveBeenCalled();
    expect(invalidateDraftBlobConfirmations).toHaveBeenCalledTimes(1);
    expect(putDraftBlobs).toHaveBeenCalledTimes(1);
    invalidation.mockClear();
    callbacks.onSuccess(refusal, variables, {
      hostId: "host-test",
      ownerUserId: "user-1",
    });
    callbacks.onError(makeError("RPC_ERROR"), variables);
    expect(beginPendingChatCreation).not.toHaveBeenCalled();
    expect(clearPendingChatCreation).not.toHaveBeenCalled();
    expect(invalidation).not.toHaveBeenCalled();
    expect(toast.error).not.toHaveBeenCalled();
  });
  function mountPendingCreate(hostUser: string) {
    signInAs(pendingOwner);
    const { wrapper, queryClient } = makeWrapperWithClient();
    const dispatchHost = makeChatMutationClient(
      pendingCreateVariables().request.hostId,
      queryClient,
      hostUser,
    );
    renderHook(
      () =>
        useEpicCreateChatForPendingSandbox(
          dispatchHost.requester,
          pendingOwner,
        ),
      { wrapper },
    );
    const mutation = getCapturedMutation("epic.createChat");
    const mapVariables = mutation.mapVariables;
    const resolveResponse = mutation.resolveResponse;
    if (!isPendingChatMapper(mapVariables) || resolveResponse === undefined) {
      throw new Error("expected createChat mapVariables and response repair");
    }
    return { dispatchHost, mapVariables, resolveResponse };
  }

  function getCapturedMutationAfter(
    mount: () => {
      readonly resolveResponse: NonNullable<
        CapturedMutationArgs["resolveResponse"]
      >;
    },
  ) {
    const { resolveResponse } = mount();
    const { dispatchSignalFor } = getCapturedMutation("epic.createChat");
    return { resolveResponse, dispatchSignalFor };
  }

  const MISSING_BYTES = {
    chatId: "chat-2",
    refusal: {
      kind: "missing-attachment-bytes" as const,
      message: "The host could not find the image bytes.",
      remedy: "Retry the upload.",
    },
  };

  it("sends nothing while the dispatch host's context is another account's, though the owner is still the profile", () => {
    const { mapVariables } = mountPendingCreate("user-2");

    expect(() => mapVariables(pendingCreateVariables())).toThrow(HostRpcError);
  });

  it("creates when the dispatch host's context is the owner's", async () => {
    const { mapVariables, resolveResponse } = mountPendingCreate(pendingOwner);
    const redispatch = vi.fn(() => Promise.resolve({ chatId: "chat-2" }));

    expect(() => mapVariables(pendingCreateVariables())).not.toThrow();
    await resolveResponse(
      MISSING_BYTES,
      pendingCreateVariables(),
      redispatch,
      currentPress(),
    );

    expect(redispatch).toHaveBeenCalledTimes(1);
  });

  it("re-uploads nothing and sends no second create once the claimed send is no longer current at the attachment redispatch", async () => {
    const { resolveResponse } = mountPendingCreate(pendingOwner);
    const redispatch = vi.fn(() => Promise.resolve({ chatId: "chat-2" }));

    await expect(
      resolveResponse(
        MISSING_BYTES,
        { ...pendingCreateVariables(), issueCurrent: () => false },
        redispatch,
        currentPress(),
      ),
    ).rejects.toBeInstanceOf(HostRequestAbortedError);

    expect(putDraftBlobs).not.toHaveBeenCalled();
    expect(redispatch).not.toHaveBeenCalled();
  });

  it("gives the redispatched create a dispatch signal that is no longer current when the claimed send stops being current during the re-upload", async () => {
    const mutation = getCapturedMutationAfter(() =>
      mountPendingCreate(pendingOwner),
    );
    let current = true;
    const variables: PendingChatMutationInput = {
      ...pendingCreateVariables(),
      issueCurrent: () => current,
    };
    putDraftBlobs.mockImplementationOnce(() => {
      current = false;
      return Promise.resolve();
    });
    const redispatched: (object | undefined)[] = [];
    const redispatch = vi.fn(() => {
      redispatched.push(mutation.dispatchSignalFor?.(variables));
      return Promise.resolve({ chatId: "chat-2" });
    });

    await mutation.resolveResponse(
      MISSING_BYTES,
      variables,
      redispatch,
      currentPress(),
    );

    expect(putDraftBlobs).toHaveBeenCalledTimes(1);
    expect(redispatched).toHaveLength(1);
    expect(hostDispatchIsCurrent(redispatched[0] ?? null)).toBe(false);
  });

  it("does not report the terminal refusal after the requester leaves its queue owner while the viewer press remains live", async () => {
    const { dispatchHost, resolveResponse } = mountPendingCreate(pendingOwner);
    const upload = Promise.withResolvers<void>();
    const redispatchStarted = Promise.withResolvers<void>();
    const terminalResponse = Promise.withResolvers<CreateChatResponseV12>();
    putDraftBlobs.mockImplementationOnce(() => upload.promise);
    const redispatch = vi.fn(() => {
      redispatchStarted.resolve();
      return terminalResponse.promise;
    });
    const press = currentPress();
    const repair = resolveResponse(
      MISSING_BYTES,
      pendingCreateVariables(),
      redispatch,
      press,
    );

    await waitFor(() => expect(putDraftBlobs).toHaveBeenCalledTimes(1));
    expect(toast.error).not.toHaveBeenCalled();
    upload.resolve();
    await redispatchStarted.promise;

    dispatchHost.signInAs("user-2");
    expect(dispatchHost.requester.getRequestContextUserId()).toBe("user-2");
    expect(useAuthStore.getState().contextMetadata?.userId).toBe(pendingOwner);
    expect(press.signIn?.isCurrent()).toBe(true);
    terminalResponse.resolve(MISSING_BYTES);

    await expect(repair).resolves.toEqual(MISSING_BYTES);
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("reports the terminal refusal when the requester remains its queue owner and the viewer press is live", async () => {
    const { dispatchHost, resolveResponse } = mountPendingCreate(pendingOwner);
    const upload = Promise.withResolvers<void>();
    const redispatchStarted = Promise.withResolvers<void>();
    const terminalResponse = Promise.withResolvers<CreateChatResponseV12>();
    putDraftBlobs.mockImplementationOnce(() => upload.promise);
    const redispatch = vi.fn(() => {
      redispatchStarted.resolve();
      return terminalResponse.promise;
    });
    const press = currentPress();
    const repair = resolveResponse(
      MISSING_BYTES,
      pendingCreateVariables(),
      redispatch,
      press,
    );

    await waitFor(() => expect(putDraftBlobs).toHaveBeenCalledTimes(1));
    expect(toast.error).not.toHaveBeenCalled();
    upload.resolve();
    await redispatchStarted.promise;

    expect(dispatchHost.requester.getRequestContextUserId()).toBe(pendingOwner);
    expect(useAuthStore.getState().contextMetadata?.userId).toBe(pendingOwner);
    expect(press.signIn?.isCurrent()).toBe(true);
    terminalResponse.resolve(MISSING_BYTES);

    await expect(repair).resolves.toEqual(MISSING_BYTES);
    expect(toast.error).toHaveBeenCalledTimes(1);
    expect(toast.error).toHaveBeenCalledWith(MISSING_BYTES.refusal.message, {
      description: MISSING_BYTES.refusal.remedy,
    });
  });

  it("does not resend after the upload when the host's context moved to another account meanwhile", async () => {
    const { dispatchHost, resolveResponse } = mountPendingCreate(pendingOwner);
    const redispatch = vi.fn(() => Promise.resolve({ chatId: "chat-2" }));
    const upload = Promise.withResolvers<void>();
    putDraftBlobs.mockImplementationOnce(() => upload.promise);

    const repair = resolveResponse(
      MISSING_BYTES,
      pendingCreateVariables(),
      redispatch,
      currentPress(),
    );
    await waitFor(() => expect(putDraftBlobs).toHaveBeenCalledTimes(1));
    dispatchHost.signInAs("user-2");
    upload.resolve();

    await expect(repair).resolves.toEqual(MISSING_BYTES);
    expect(redispatch).not.toHaveBeenCalled();
  });

  it("uploads the images only on the press's own sign-in", async () => {
    const { dispatchHost, resolveResponse } = mountPendingCreate(pendingOwner);
    const uploads = () =>
      dispatchHost.messenger.calls.filter(
        (call) => call.method === "drafts.putBlob",
      );
    putDraftBlobs.mockImplementation(async (_hostId, blobClient) => {
      await blobClient.requestWithOptions(
        "drafts.putBlob",
        { sha256: "a".repeat(64), bytesBase64: "" },
        {
          idempotencyKey: null,
          responseTimeoutMs: null,
          requiredHostMethodVersion: null,
          signal: undefined,
        },
      );
    });
    const redispatch = vi.fn(() => Promise.resolve({ chatId: "chat-2" }));

    await resolveResponse(
      MISSING_BYTES,
      pendingCreateVariables(),
      redispatch,
      currentPress(),
    );
    expect(uploads()).toHaveLength(1);
    expect(redispatch).toHaveBeenCalledTimes(1);
    redispatch.mockClear();

    await expect(
      resolveResponse(
        MISSING_BYTES,
        pendingCreateVariables(),
        redispatch,
        pressOf(false),
      ),
    ).resolves.toEqual(MISSING_BYTES);
    expect(uploads()).toHaveLength(1);
    expect(redispatch).not.toHaveBeenCalled();
  });
});

describe("useEpicRenameChat", () => {
  it("shows fallback on error", () => {
    renderHook(() => useEpicRenameChat(), { wrapper: makeWrapper() });
    const opts = getCapturedMutation("epic.renameChat").options as {
      onError: (e: HostRpcError) => void;
    };
    opts.onError(makeError("RPC_ERROR"));
    expect(toast.error).toHaveBeenCalledWith("Couldn't rename agent.");
  });

  // The caller names the record's owning host on the mutation input
  // (`RenameChatMutationInput.hostId`), like archive/delete above - a rename
  // is a write to that row's owning host, not to whatever the Epic session
  // happens to be bound to. `useEpicRecordMutationClient()` still prefers the
  // session client when it already addresses the named host (avoids minting
  // a second requester for the common case) and falls through to the binding
  // otherwise.
  it("uses the session client for the session host and the binding otherwise", () => {
    renderHook(() => useEpicRenameChat(), { wrapper: makeWrapper() });
    expect(resolveCapturedClient("epic.renameChat", "host-test")).toBe(
      epicSessionHostClient,
    );
    expect(resolveCapturedClient("epic.renameChat", "remote-host")).toBe(
      namedHostClients.get("remote-host"),
    );
  });

  it("fails closed for a null host without dispatching anywhere", () => {
    renderHook(() => useEpicRenameChat(), { wrapper: makeWrapper() });
    expect(resolveCapturedClient("epic.renameChat", null)).toBeNull();
  });

  it("strips hostId from the wire request", () => {
    renderHook(() => useEpicRenameChat(), { wrapper: makeWrapper() });
    const mapVariables = getCapturedMutation("epic.renameChat").mapVariables;
    if (mapVariables === undefined) {
      throw new Error("expected renameChat mapVariables");
    }
    const variables: RenameChatMutationInput = {
      epicId: "epic-1",
      chatId: "chat-1",
      title: "New title",
      hostId: "remote-host",
    };
    expect(mapVariables(variables as never)).toEqual({
      epicId: "epic-1",
      chatId: "chat-1",
      title: "New title",
    });
  });

  it("refreshes both the target and viewer caches after a remote rename", () => {
    const { wrapper, queryClient } = makeWrapperWithClient();
    const invalidateQueries = vi
      .spyOn(queryClient, "invalidateQueries")
      .mockResolvedValue();
    renderHook(() => useEpicRenameChat(), { wrapper });
    const opts = getCapturedMutation("epic.renameChat").options as {
      onMutate: (variables: RenameChatMutationInput) => {
        readonly hostId: string | null;
        readonly viewerHostId: string | null;
      };
      onSuccess: (
        data: unknown,
        variables: RenameChatMutationInput,
        ctx: {
          readonly hostId: string | null;
          readonly viewerHostId: string | null;
        },
        mutationContext: MutationFunctionContext,
      ) => void;
    };

    const variables: RenameChatMutationInput = {
      epicId: "epic-1",
      chatId: "chat-1",
      title: "New title",
      hostId: "remote-host",
    };
    const ctx = opts.onMutate(variables);
    expect(ctx).toEqual({ hostId: "remote-host", viewerHostId: "host-test" });
    opts.onSuccess(undefined, variables, ctx, {
      client: queryClient,
      meta: undefined,
    });

    expect(invalidateQueries).toHaveBeenCalledWith({
      queryKey: hostQueryKeys.methodScope(
        "remote-host",
        "epic.listChatRecords",
      ),
    });
    expect(invalidateQueries).toHaveBeenCalledWith({
      queryKey: hostQueryKeys.methodScope("host-test", "epic.listChatRecords"),
    });
  });
});

describe("useEpicDeleteChat", () => {
  const gone: DraftTargetsGone[] = [];
  beforeEach(() => {
    gone.length = 0;
    setDraftTargetsGoneListener((targets) => {
      gone.push(targets);
    });
  });
  afterEach(() => {
    setDraftTargetsGoneListener(null);
  });

  it("names only the deleted chat's drafts as gone", () => {
    renderHook(() => useEpicDeleteChat(), { wrapper: makeWrapper() });
    const opts = getCapturedMutation("epic.deleteChat")
      .options as DeleteChatMutationOptions;
    if (opts.onSuccess === undefined) {
      throw new Error("expected deleteChat success handler");
    }

    opts.onSuccess(
      { deleted: true, publicationChatId: null, outcome: "applied" },
      { epicId: "epic-1", chatId: "chat-1", hostId: "host-test" },
      {
        hostId: "host-test",
        viewerHostId: "host-test",
        viewerUserId: null,
        viewerGeneration: currentViewerGeneration(),
        ownerUserId: null,
        servingHostId: "host-test",
        cloudDeletionToken: null,
      },
      { client: new QueryClient(), meta: undefined },
    );

    expect(gone.map(({ hostId }) => hostId)).toEqual(["host-test"]);
    expect(
      [
        { epicId: "epic-1", chatId: "chat-1", blockId: null },
        { epicId: "epic-1", chatId: "chat-1", blockId: "block-1" },
        { epicId: "epic-1", chatId: "chat-2", blockId: null },
        { epicId: "epic-1", chatId: null, blockId: null },
        { epicId: "epic-2", chatId: "chat-1", blockId: null },
      ].map((target) => gone[0]?.includes(target, null)),
    ).toEqual([true, true, false, false, false]);
  });

  it("invalidates archived counts for the task after deleting a chat", async () => {
    const { wrapper, queryClient } = makeWrapperWithClient();
    const method = "epic.listArchivedChatRecords";
    const key = (epicId: string) =>
      hostQueryKeys.method<HostRpcRegistry, typeof method>(
        "host-test",
        method,
        {
          kind: "counts",
          epicId,
          hasDocReplica: false,
          groups: [{ kind: "bots" }],
        },
      );
    const task = key("epic-1");
    const other = key("epic-2");
    queryClient.setQueryData(task, 1);
    queryClient.setQueryData(other, 1);

    renderHook(() => useEpicDeleteChat(), { wrapper });
    const opts = getCapturedMutation("epic.deleteChat")
      .options as DeleteChatMutationOptions;
    if (!opts.onSuccess) throw new Error("Missing delete handler");
    opts.onSuccess(
      { deleted: true, publicationChatId: null, outcome: "applied" },
      { epicId: "epic-1", chatId: "chat-1", hostId: "host-test" },
      {
        hostId: "host-test",
        viewerHostId: "host-test",
        viewerUserId: null,
        viewerGeneration: currentViewerGeneration(),
        ownerUserId: null,
        servingHostId: "host-test",
        cloudDeletionToken: null,
      },
      { client: queryClient, meta: undefined },
    );

    await waitFor(() =>
      expect(queryClient.getQueryState(task)?.isInvalidated).toBe(true),
    );
    expect(queryClient.getQueryState(other)?.isInvalidated).toBe(false);
  });

  it("names none when the host answers that nothing was deleted", () => {
    renderHook(() => useEpicDeleteChat(), { wrapper: makeWrapper() });
    const opts = getCapturedMutation("epic.deleteChat")
      .options as DeleteChatMutationOptions;
    if (opts.onSuccess === undefined) {
      throw new Error("expected deleteChat success handler");
    }

    opts.onSuccess(
      { deleted: false, publicationChatId: null, outcome: "applied" },
      { epicId: "epic-1", chatId: "chat-1", hostId: "host-test" },
      {
        hostId: "host-test",
        viewerHostId: "host-test",
        viewerUserId: null,
        viewerGeneration: currentViewerGeneration(),
        ownerUserId: null,
        servingHostId: "host-test",
        cloudDeletionToken: null,
      },
      { client: new QueryClient(), meta: undefined },
    );

    expect(gone).toEqual([]);
  });

  it("force-releases the deleted chat session on success", () => {
    const store = useEpicCanvasStore.getState();
    const targetTabId = store.openEpicTab("epic-1", "Target");
    const peerTabId = store.openEpicTab("epic-1", "Peer");
    const target: EpicCanvasTileRef = {
      id: "chat-1",
      instanceId: "target-chat-instance",
      type: "chat",
      name: "Target chat",
      hostId: "host-test",
    };
    const sameIdOtherHost: EpicCanvasTileRef = {
      ...target,
      instanceId: "peer-chat-instance",
      hostId: "peer-host",
    };
    store.openTileInTab(targetTabId, target);
    store.openTileInTab(peerTabId, sameIdOtherHost);

    renderHook(() => useEpicDeleteChat(), { wrapper: makeWrapper() });
    const opts = getCapturedMutation("epic.deleteChat")
      .options as DeleteChatMutationOptions;
    if (opts.onSuccess === undefined) {
      throw new Error("expected deleteChat success handler");
    }
    const mutationContext: MutationFunctionContext = {
      client: new QueryClient(),
      meta: undefined,
    };

    opts.onSuccess(
      { deleted: true, publicationChatId: null, outcome: "applied" },
      { epicId: "epic-1", chatId: "chat-1", hostId: "host-test" },
      // The host captured at mutate time - `epic.deleteChat` carries no host
      // on the wire, so the teardown is told which machine's session to close.
      {
        hostId: "host-test",
        viewerHostId: "host-test",
        viewerUserId: null,
        viewerGeneration: currentViewerGeneration(),
        ownerUserId: null,
        servingHostId: "host-test",
        cloudDeletionToken: null,
      },
      mutationContext,
    );

    expect(forceReleaseChatSession).toHaveBeenCalledWith(
      "epic-1",
      "chat-1",
      "host-test",
    );
    expect(
      useEpicCanvasStore.getState().canvasByTabId[targetTabId]
        ?.tilesByInstanceId[target.instanceId],
    ).toBeUndefined();
    expect(
      useEpicCanvasStore.getState().canvasByTabId[peerTabId]?.tilesByInstanceId[
        sameIdOtherHost.instanceId
      ],
    ).toEqual(sameIdOtherHost);
  });

  it.each(["owner-host", "reader-host"])(
    "uses only the enacted computer's redirect on an older answer (mapping from %s)",
    (host) => {
      signInAs("viewer");
      const { wrapper, queryClient } = makeWrapperWithClient();
      const epicId = "epic-1";
      const chatId = "local";
      const hostId = "owner-host";
      const copy = makePublishedChatTileRef({
        taskId: epicId,
        hostId: "reader-host",
        ownerHostId: hostId,
        chatId: "published",
        ownerUserId: "viewer",
        name: "Published",
      });
      const store = useEpicCanvasStore.getState();
      const tab = store.openEpicTab(epicId, "Task");
      store.openTileInTab(tab, copy);
      const method = "epic.listChatPublicationTargets";
      queryClient.setQueryData(
        [
          ...hostQueryKeys.method<HostRpcRegistry, typeof method>(
            host,
            method,
            { epicId, chatIds: [chatId] },
          ),
          "viewer",
        ],
        { redirected: [{ chatId, publicationChatId: copy.chatId }] },
      );
      renderHook(() => useEpicDeleteChat(), { wrapper });
      const opts = getCapturedMutation("epic.deleteChat")
        .options as DeleteChatMutationOptions;
      if (!opts.onSuccess) throw new Error("Missing delete handler");
      opts.onSuccess(
        { deleted: true, publicationChatId: null, outcome: "applied" },
        { epicId, chatId, hostId },
        {
          hostId,
          viewerHostId: "reader-host",
          viewerUserId: "viewer",
          viewerGeneration: currentViewerGeneration(),
          ownerUserId: "viewer",
          servingHostId: hostId,
          cloudDeletionToken: null,
        },
        { client: queryClient, meta: undefined },
      );
      const open =
        useEpicCanvasStore.getState().canvasByTabId[tab]?.tilesByInstanceId[
          copy.instanceId
        ];
      expect(!!open).toBe(host !== hostId);
    },
  );

  it("ignores a successful deletion answered after another sign-in, even under the same viewer id", () => {
    signInAs("viewer");
    const store = useEpicCanvasStore.getState();
    const tab = store.openEpicTab("epic-1", "Task");
    const target: EpicCanvasTileRef = {
      type: "chat",
      id: "chat-1",
      instanceId: "current",
      name: "Current",
      hostId: "host-test",
    };
    store.openTileInTab(tab, target);
    renderHook(() => useEpicDeleteChat(), { wrapper: makeWrapper() });
    const opts = getCapturedMutation("epic.deleteChat")
      .options as DeleteChatMutationOptions;
    if (!opts.onSuccess) throw new Error("Missing delete handler");
    opts.onSuccess(
      { deleted: true, publicationChatId: "chat-1", outcome: "applied" },
      { epicId: "epic-1", chatId: "chat-1", hostId: "host-test" },
      {
        hostId: "host-test",
        viewerHostId: "host-test",
        viewerUserId: "viewer",
        viewerGeneration: currentViewerGeneration() - 1,
        ownerUserId: "viewer",
        servingHostId: "host-test",
        cloudDeletionToken: null,
      },
      { client: new QueryClient(), meta: undefined },
    );
    expect(forceReleaseChatSession).not.toHaveBeenCalled();
    expect(gone).toEqual([]);
    expect(
      useEpicCanvasStore.getState().canvasByTabId[tab]?.tilesByInstanceId[
        target.instanceId
      ],
    ).toEqual(target);
  });

  it("does not force-release anything when no host was active at mutate time", () => {
    const store = useEpicCanvasStore.getState();
    const tabId = store.openEpicTab("epic-1", "Target");
    const target: EpicCanvasTileRef = {
      id: "chat-1",
      instanceId: "target-chat-instance",
      type: "chat",
      name: "Target chat",
      hostId: "host-test",
    };
    store.openTileInTab(tabId, target);

    renderHook(() => useEpicDeleteChat(), { wrapper: makeWrapper() });
    const opts = getCapturedMutation("epic.deleteChat")
      .options as DeleteChatMutationOptions;
    if (opts.onSuccess === undefined) {
      throw new Error("expected deleteChat success handler");
    }

    opts.onSuccess(
      { deleted: true, publicationChatId: null, outcome: "applied" },
      { epicId: "epic-1", chatId: "chat-1", hostId: null },
      {
        hostId: null,
        viewerHostId: "host-test",
        viewerUserId: null,
        viewerGeneration: currentViewerGeneration(),
        ownerUserId: null,
        servingHostId: null,
        cloudDeletionToken: null,
      },
      { client: new QueryClient(), meta: undefined },
    );

    // Guessing a host here would dispose a same-id chat session belonging to
    // whichever machine happened to be active - the exact cross-host teardown
    // this scoping exists to prevent.
    expect(forceReleaseChatSession).not.toHaveBeenCalled();
    expect(
      useEpicCanvasStore.getState().canvasByTabId[tabId]?.tilesByInstanceId[
        target.instanceId
      ],
    ).toEqual(target);
    expect(gone).toEqual([]);
  });

  it("scopes gone draft targets to the deleted chat's owning computer", () => {
    renderHook(() => useEpicDeleteChat(), { wrapper: makeWrapper() });
    const opts = getCapturedMutation("epic.deleteChat")
      .options as DeleteChatMutationOptions;
    if (opts.onSuccess === undefined) {
      throw new Error("expected deleteChat success handler");
    }

    opts.onSuccess(
      { deleted: true, publicationChatId: null, outcome: "applied" },
      { epicId: "epic-1", chatId: "chat-1", hostId: "host-test" },
      {
        hostId: "host-test",
        viewerHostId: "host-test",
        viewerUserId: null,
        viewerGeneration: currentViewerGeneration(),
        ownerUserId: null,
        servingHostId: "host-test",
        cloudDeletionToken: null,
      },
      { client: new QueryClient(), meta: undefined },
    );

    expect(gone).toHaveLength(1);
    const notified = gone[0];
    expect(notified.hostId).toBe("host-test");
    const target = { epicId: "epic-1", chatId: "chat-1", blockId: null };
    expect(notified.includes(target, "host-test")).toBe(true);
    expect(notified.includes(target, null)).toBe(true);
    expect(notified.includes(target, "host-other")).toBe(false);
  });

  it("shows fallback on error", () => {
    useEpicCanvasStore.getState().markArtifactSelfDeleted("chat-1");
    renderHook(() => useEpicDeleteChat(), { wrapper: makeWrapper() });
    const opts = getCapturedMutation("epic.deleteChat").options as {
      onError: (e: HostRpcError, variables: DeleteChatMutationInput) => void;
    };
    opts.onError(makeError("RPC_ERROR"), {
      epicId: "epic-1",
      chatId: "chat-1",
      hostId: "host-test",
    });
    expect(
      useEpicCanvasStore.getState().selfDeletedArtifactIds.has("chat-1"),
    ).toBe(false);
    expect(toast.error).toHaveBeenCalledWith("Couldn't delete agent.");
    expect(gone).toEqual([]);
  });

  it("says the owning host is unreachable when the delete never reached it", () => {
    renderHook(() => useEpicDeleteChat(), { wrapper: makeWrapper() });
    const opts = getCapturedMutation("epic.deleteChat").options as {
      onError: (e: HostRpcError, variables: DeleteChatMutationInput) => void;
    };
    opts.onError(hostUnreachable("epic.deleteChat"), {
      epicId: "epic-1",
      chatId: "chat-1",
      hostId: "host-test",
    });
    expect(toast.message).toHaveBeenCalledWith(
      UNREACHABLE_NOTICE,
      expect.anything(),
    );
    expect(toast.error).not.toHaveBeenCalled();
  });

  // An abort after the send may have deleted the agent, so it is not silent.
  it("says no reply came back when an individual delete was aborted after its send", () => {
    renderHook(() => useEpicDeleteChat(), { wrapper: makeWrapper() });
    const opts = getCapturedMutation("epic.deleteChat").options as {
      onError: (e: HostRpcError, variables: DeleteChatMutationInput) => void;
    };
    const variables = {
      epicId: "epic-1",
      chatId: "chat-1",
      hostId: "host-test",
    };
    opts.onError(aborted("epic.deleteChat", true), variables);
    opts.onError(aborted("epic.deleteChat", true), variables);
    expect(vi.mocked(toast).mock.calls.map((call) => call[0])).toEqual([
      UNKNOWN_OUTCOME_NOTICE,
      UNKNOWN_OUTCOME_NOTICE,
    ]);
    // One id per action: the second delete's notice does not replace the
    // first's.
    const ids = noticeIds();
    expect(new Set(ids).size).toBe(2);
    expect(toast.error).not.toHaveBeenCalled();
    expect(toast.message).not.toHaveBeenCalled();
  });

  it("stays silent when an individual delete was cancelled before its send", () => {
    renderHook(() => useEpicDeleteChat(), { wrapper: makeWrapper() });
    const opts = getCapturedMutation("epic.deleteChat").options as {
      onError: (e: HostRpcError, variables: DeleteChatMutationInput) => void;
    };
    opts.onError(aborted("epic.deleteChat", false), {
      epicId: "epic-1",
      chatId: "chat-1",
      hostId: "host-test",
    });
    expect(toast).not.toHaveBeenCalled();
    expect(toast.error).not.toHaveBeenCalled();
    expect(toast.message).not.toHaveBeenCalled();
  });

  it("leaves a batch member's failure to its caller and still rolls back the row", () => {
    renderHook(() => useEpicDeleteChatInBatch(), { wrapper: makeWrapper() });
    useEpicCanvasStore.getState().markArtifactSelfDeleted("chat-1");
    const opts = getCapturedMutation("epic.deleteChat").options as {
      onError: (e: HostRpcError, variables: DeleteChatMutationInput) => void;
    };
    opts.onError(hostUnreachable("epic.deleteChat"), {
      epicId: "epic-1",
      chatId: "chat-1",
      hostId: "host-test",
    });
    expect(toast.message).not.toHaveBeenCalled();
    expect(toast.error).not.toHaveBeenCalled();
    expect(
      useEpicCanvasStore.getState().selfDeletedArtifactIds.has("chat-1"),
    ).toBe(false);
  });

  it("uses the session client when the named host is the session host", () => {
    renderHook(() => useEpicDeleteChat(), { wrapper: makeWrapper() });
    expect(resolveCapturedClient("epic.deleteChat", "host-test")).toBe(
      epicSessionHostClient,
    );
  });

  it("resolves a named non-session host through the binding", () => {
    renderHook(() => useEpicDeleteChat(), { wrapper: makeWrapper() });
    expect(resolveCapturedClient("epic.deleteChat", "remote-host")).toBe(
      namedHostClients.get("remote-host"),
    );
  });

  it("fails closed when the named host is null", () => {
    renderHook(() => useEpicDeleteChat(), { wrapper: makeWrapper() });
    expect(resolveCapturedClient("epic.deleteChat", null)).toBeNull();
  });

  it("strips hostId from the wire request", () => {
    renderHook(() => useEpicDeleteChat(), { wrapper: makeWrapper() });
    const mapVariables = getCapturedMutation("epic.deleteChat").mapVariables;
    if (mapVariables === undefined) {
      throw new Error("expected deleteChat mapVariables");
    }
    expect(
      mapVariables({
        epicId: "epic-1",
        chatId: "chat-1",
        hostId: "remote-host",
      } as never),
    ).toEqual({ epicId: "epic-1", chatId: "chat-1" });
  });
});

describe("useEpicArchiveChat", () => {
  const ARCHIVE_INPUT: ArchiveChatMutationInput = {
    epicId: "epic-1",
    chatId: "agent-or-chat-id",
    hostId: "host-test",
    archived: true,
  };

  it("registers epic.setChatArchived with no optimistic cache write (B9)", () => {
    renderHook(() => useEpicArchiveChat(), { wrapper: makeWrapper() });

    const mutation = getCapturedMutation("epic.setChatArchived");
    expect(typeof mutation.client).toBe("function");
    expect(mutation.method).toBe("epic.setChatArchived");
    // hostId is caller-captured routing context and must not go on the wire.
    if (mutation.mapVariables === undefined) {
      throw new Error("expected setChatArchived mapVariables");
    }
    const mapVariables = mutation.mapVariables as (
      vars: ArchiveChatMutationInput,
    ) => SetChatArchivedRequest;
    expect(mapVariables(ARCHIVE_INPUT)).toEqual({
      epicId: "epic-1",
      chatId: "agent-or-chat-id",
      archived: true,
    });

    const opts = mutation.options as {
      onSuccess: ((data: SetChatArchivedResponse) => void) | undefined;
      onMutate:
        | ((variables: ArchiveChatMutationInput) => ArchiveChatContext)
        | undefined;
      onError: (e: HostRpcError) => void;
    };
    // Refresh chat records without inventing an optimistic archive state.
    // The chat database owns archivedAt, so a swept chat could stay visible
    // until the next poll without a refresh.
    expect(opts.onMutate).toBeDefined();
    expect(opts.onSuccess).toBeDefined();
  });

  it("uses the session client for the session host and the binding otherwise", () => {
    renderHook(() => useEpicArchiveChat(), { wrapper: makeWrapper() });
    expect(resolveCapturedClient("epic.setChatArchived", "host-test")).toBe(
      epicSessionHostClient,
    );
    expect(resolveCapturedClient("epic.setChatArchived", "remote-host")).toBe(
      namedHostClients.get("remote-host"),
    );
    expect(resolveCapturedClient("epic.setChatArchived", null)).toBeNull();
  });

  it("treats { updated: false } as success and does not toast (B9)", () => {
    const { wrapper, queryClient } = makeWrapperWithClient();
    const invalidateQueries = vi
      .spyOn(queryClient, "invalidateQueries")
      .mockResolvedValue();
    renderHook(() => useEpicArchiveChat(), { wrapper });
    const opts = getCapturedMutation("epic.setChatArchived").options as {
      onMutate:
        | ((variables: ArchiveChatMutationInput) => ArchiveChatContext)
        | undefined;
      onSuccess:
        | ((
            data: SetChatArchivedResponse,
            variables: ArchiveChatMutationInput,
            ctx: ArchiveChatContext,
            mutationContext: MutationFunctionContext,
          ) => void)
        | undefined;
      onError: (e: HostRpcError) => void;
    };
    if (opts.onMutate === undefined || opts.onSuccess === undefined) {
      throw new Error("expected setChatArchived lifecycle handlers");
    }

    // Idempotent "already in requested state" is a success response, DRIVEN
    // here rather than merely present: `onMutate` captures the named target
    // and the viewing session, and `onSuccess` for `{ updated: false }` must
    // still refresh both record lists while announcing nothing.
    const variables: ArchiveChatMutationInput = {
      epicId: "epic-1",
      chatId: "chat-1",
      hostId: "host-test",
      archived: true,
    };
    const ctx = opts.onMutate(variables);
    expect(ctx).toEqual({
      hostId: "host-test",
      viewerHostId: "host-test",
      viewerUserId: null,
      viewerGeneration: currentViewerGeneration(),
      servingHostId: "host-test",
    });
    opts.onSuccess({ updated: false, outcome: "applied" }, variables, ctx, {
      client: queryClient,
      meta: undefined,
    });

    expect(invalidateQueries).toHaveBeenCalledWith({
      queryKey: hostQueryKeys.methodScope("host-test", "epic.listChatRecords"),
    });
    expect(toast.error).not.toHaveBeenCalled();
    expect(toast.success).not.toHaveBeenCalled();
  });

  it("refreshes both the target and viewer caches after a remote archive", () => {
    const { wrapper, queryClient } = makeWrapperWithClient();
    const invalidateQueries = vi
      .spyOn(queryClient, "invalidateQueries")
      .mockResolvedValue();
    renderHook(() => useEpicArchiveChat(), { wrapper });
    const opts = getCapturedMutation("epic.setChatArchived").options as {
      onMutate: (variables: ArchiveChatMutationInput) => ArchiveChatContext;
      onSuccess: (
        data: SetChatArchivedResponse,
        variables: ArchiveChatMutationInput,
        ctx: ArchiveChatContext,
        mutationContext: MutationFunctionContext,
      ) => void;
    };

    const variables: ArchiveChatMutationInput = {
      epicId: "epic-1",
      chatId: "chat-1",
      hostId: "remote-host",
      archived: true,
    };
    const ctx = opts.onMutate(variables);
    expect(ctx).toEqual({
      hostId: "remote-host",
      viewerHostId: "host-test",
      viewerUserId: null,
      viewerGeneration: currentViewerGeneration(),
      servingHostId: "remote-host",
    });
    opts.onSuccess({ updated: true, outcome: "applied" }, variables, ctx, {
      client: queryClient,
      meta: undefined,
    });

    expect(invalidateQueries).toHaveBeenCalledWith({
      queryKey: hostQueryKeys.methodScope(
        "remote-host",
        "epic.listChatRecords",
      ),
    });
    expect(invalidateQueries).toHaveBeenCalledWith({
      queryKey: hostQueryKeys.methodScope("host-test", "epic.listChatRecords"),
    });
  });

  it("says the owning host is unreachable, not a generic transport toast, when archive never reached it", () => {
    renderHook(() => useEpicArchiveChat(), { wrapper: makeWrapper() });
    const opts = getCapturedMutation("epic.setChatArchived").options as {
      onError: (e: HostRpcError, variables: ArchiveChatMutationInput) => void;
    };
    opts.onError(hostUnreachable("epic.setChatArchived"), ARCHIVE_INPUT);
    expect(toast.message).toHaveBeenCalledWith(
      UNREACHABLE_NOTICE,
      expect.anything(),
    );
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("says no reply came back when an individual archive was aborted after its send", () => {
    renderHook(() => useEpicArchiveChat(), { wrapper: makeWrapper() });
    const opts = getCapturedMutation("epic.setChatArchived").options as {
      onError: (e: HostRpcError, variables: ArchiveChatMutationInput) => void;
    };
    opts.onError(aborted("epic.setChatArchived", true), ARCHIVE_INPUT);
    expect(toast).toHaveBeenCalledTimes(1);
    expect(vi.mocked(toast).mock.calls.map((call) => call[0])).toEqual([
      UNKNOWN_OUTCOME_NOTICE,
    ]);
    expect(vi.mocked(toast).mock.calls[0][1]?.id).toMatch(
      /^owner-host-batch-result:/,
    );
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("stays silent when an individual archive was cancelled before its send", () => {
    renderHook(() => useEpicArchiveChat(), { wrapper: makeWrapper() });
    const opts = getCapturedMutation("epic.setChatArchived").options as {
      onError: (e: HostRpcError, variables: ArchiveChatMutationInput) => void;
    };
    opts.onError(aborted("epic.setChatArchived", false), ARCHIVE_INPUT);
    expect(toast).not.toHaveBeenCalled();
    expect(toast.error).not.toHaveBeenCalled();
    expect(toast.message).not.toHaveBeenCalled();
  });

  it.each([
    { archived: true, toasted: "Couldn't archive agent." },
    { archived: false, toasted: "Couldn't unarchive agent." },
  ])("toasts $toasted on a real failure (B9)", ({ archived, toasted }) => {
    renderHook(() => useEpicArchiveChat(), { wrapper: makeWrapper() });
    const opts = getCapturedMutation("epic.setChatArchived").options as {
      onError: (e: HostRpcError, variables: ArchiveChatMutationInput) => void;
    };
    opts.onError(makeError("RPC_ERROR"), { ...ARCHIVE_INPUT, archived });
    expect(toast.error).toHaveBeenCalledWith(toasted);
    // One generic toast only - do not assert on status codes or parse messages.
    expect(toast.error).toHaveBeenCalledTimes(1);
  });

  it("surfaces E_HOST_UNSUPPORTED with the host-upgrade toast", () => {
    renderHook(() => useEpicArchiveChat(), { wrapper: makeWrapper() });
    const opts = getCapturedMutation("epic.setChatArchived").options as {
      onError: (e: HostRpcError, variables: ArchiveChatMutationInput) => void;
    };
    opts.onError(makeError("E_HOST_UNSUPPORTED"), ARCHIVE_INPUT);
    // Archive is user-initiated, so it follows the FOREGROUND convention:
    // `toastFromHostError` reports the failure rather than swallowing it (only
    // the background helper swallows capability gaps, since nobody asked for
    // that work). Silence here would read as a broken button. The capability
    // gate keeps this path cold - reaching it means the host changed under a
    // live session. `toastFromHostError` maps E_HOST_UNSUPPORTED to a specific
    // host-upgrade message (a version gap, not a failed archive), which is the
    // right actionable copy for this exact case, so the fallback never shows.
    expect(toast.error).toHaveBeenCalledWith(
      "This needs a newer Traycer host. Update the host to continue.",
    );
  });
});

describe("useEpicArchiveChats", () => {
  function archiveSelection(size: number) {
    return {
      epicId: "epic-1",
      chats: Array.from({ length: size }, (_, index) => ({
        chatId: `worker-${index}`,
        hostId: "host-test",
        selectedRows: 1,
        coveredRows: () => 1,
      })),
    };
  }

  it("bounds a large archive to four in flight and finishes all 200 in order", async () => {
    const selection = archiveSelection(200);
    const started: string[] = [];
    const first = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    let active = 0;
    let peak = 0;
    archiveChatMutateAsync.mockImplementation(
      async (input: ArchiveChatMutationInput) => {
        started.push(input.chatId);
        active++;
        peak = Math.max(peak, active);
        first.resolve();
        await release.promise;
        active--;
        return { updated: true, outcome: "applied" };
      },
    );
    const { result } = renderHook(() => useEpicArchiveChats(), {
      wrapper: makeWrapper(),
    });

    await act(async () => {
      const pending = result.current.mutateAsync(selection);
      await first.promise;
      release.resolve();
      const outcomes = await pending;
      expect(outcomes).toHaveLength(200);
      expect(outcomes.every((entry) => entry.status === "fulfilled")).toBe(
        true,
      );
    });
    expect(started).toEqual(selection.chats.map((chat) => chat.chatId));
    expect(active).toBe(0);
    expect(peak).toBe(4);
  });

  it("keeps the first four successes but sends no later archives on a new sign-in", async () => {
    const session = await createRealSignInBinding();
    archiveAuth.current = session.auth;
    const held = Promise.withResolvers<SetChatArchivedResponse>();
    try {
      archiveChatMutateAsync.mockReturnValue(held.promise);
      const { result } = renderHook(() => useEpicArchiveChats(), {
        wrapper: makeWrapper(),
      });
      const pending = result.current.mutateAsync(archiveSelection(6));
      await waitFor(() =>
        expect(archiveChatMutateAsync).toHaveBeenCalledTimes(4),
      );
      await act(async () => {
        await session.switchTo("user-b");
        held.resolve({ updated: true, outcome: "applied" });
        const outcomes = await pending;
        expect(archiveChatMutateAsync).toHaveBeenCalledTimes(4);
        expect(outcomes.map((entry) => entry.status)).toEqual([
          "fulfilled",
          "fulfilled",
          "fulfilled",
          "fulfilled",
          "skipped",
          "skipped",
        ]);
      });
    } finally {
      archiveAuth.current = null;
      session.dispose();
      vi.unstubAllGlobals();
    }
  });

  it("drains the active archives on backend pressure and reports the unsent rows", async () => {
    const pressure = new HostRpcError({
      code: "RPC_ERROR",
      message: "BACKEND_PRESSURE",
      requestId: "archive",
      method: "epic.setChatArchived",
      fatalDetails: null,
    });
    const first = Promise.withResolvers<SetChatArchivedResponse>();
    const refused = Promise.withResolvers<void>();
    archiveChatMutateAsync.mockImplementation(
      (input: ArchiveChatMutationInput) => {
        if (input.chatId === "worker-0") return first.promise;
        if (input.chatId === "worker-1") {
          refused.resolve();
          return Promise.reject(pressure);
        }
        return Promise.resolve({ updated: true, outcome: "applied" });
      },
    );
    const { result } = renderHook(() => useEpicArchiveChats(), {
      wrapper: makeWrapper(),
    });

    await act(async () => {
      const pending = result.current.mutateAsync(archiveSelection(6));
      await refused.promise;
      first.resolve({ updated: true, outcome: "applied" });
      const outcomes = await pending;
      expect(archiveChatMutateAsync).toHaveBeenCalledTimes(4);
      expect(outcomes.map((entry) => entry.status)).toEqual([
        "fulfilled",
        "rejected",
        "fulfilled",
        "fulfilled",
        "skipped",
        "skipped",
      ]);
      expect(outcomes[1]).toEqual({ status: "rejected", reason: pressure });
    });
    expect(toast.error).toHaveBeenCalledTimes(1);
    expect(toast.error).toHaveBeenCalledWith(
      expect.stringContaining(
        "Couldn't confirm all 6 selected agents were archived.",
      ),
      expect.anything(),
    );
  });

  it("tracks the aggregate archive batch with a Query mutation", async () => {
    let resolveArchive: (value: SetChatArchivedResponse) => void = () => {
      throw new Error("Archive resolver is unavailable");
    };
    const pendingArchive = new Promise<SetChatArchivedResponse>((resolve) => {
      resolveArchive = resolve;
    });
    archiveChatMutateAsync.mockReturnValue(pendingArchive);
    const { result } = renderHook(() => useEpicArchiveChats(), {
      wrapper: makeWrapper(),
    });

    act(() => {
      result.current.mutate({
        epicId: "epic-1",
        chats: [
          {
            chatId: "chat-1",
            hostId: "host-test",
            selectedRows: 1,
            coveredRows: () => 1,
          },
          {
            chatId: "chat-2",
            hostId: "remote-host",
            selectedRows: 1,
            coveredRows: () => 1,
          },
        ],
      });
    });

    await waitFor(() => {
      expect(result.current.isPending).toBe(true);
    });
    expect(archiveChatMutateAsync).toHaveBeenCalledTimes(2);
    expect(archiveChatMutateAsync).toHaveBeenNthCalledWith(1, {
      epicId: "epic-1",
      chatId: "chat-1",
      hostId: "host-test",
      archived: true,
    });
    expect(archiveChatMutateAsync).toHaveBeenNthCalledWith(2, {
      epicId: "epic-1",
      chatId: "chat-2",
      hostId: "remote-host",
      archived: true,
    });

    resolveArchive({ updated: true, outcome: "applied" });

    await waitFor(() => {
      expect(result.current.isPending).toBe(false);
      expect(result.current.data?.map((entry) => entry.status)).toEqual([
        "fulfilled",
        "fulfilled",
      ]);
    });
  });

  it("keeps mixed outcomes ordered and reports one batch failure", async () => {
    archiveChatMutateAsync.mockImplementation(
      (input: ArchiveChatMutationInput) =>
        input.chatId === "chat-1"
          ? Promise.resolve({ updated: true })
          : Promise.reject(makeError("RPC_ERROR")),
    );
    const { result } = renderHook(() => useEpicArchiveChats(), {
      wrapper: makeWrapper(),
    });
    const childOptions = getCapturedMutation("epic.setChatArchived")
      .options as { readonly onError: unknown };
    // The per-row callback only refreshes the lists a failed write could
    // have changed; the batch reports the failure once (asserted below, and
    // with a real per-row mutation in the archive-routing stand-in suite).
    expect(typeof childOptions.onError).toBe("function");

    act(() => {
      result.current.mutate({
        epicId: "epic-1",
        chats: [
          {
            chatId: "chat-1",
            hostId: "host-test",
            selectedRows: 1,
            coveredRows: () => 1,
          },
          {
            chatId: "chat-2",
            hostId: "remote-host",
            selectedRows: 1,
            coveredRows: () => 1,
          },
        ],
      });
    });

    await waitFor(() => {
      expect(result.current.data?.map((entry) => entry.status)).toEqual([
        "fulfilled",
        "rejected",
      ]);
    });
    expect(toast.error).toHaveBeenCalledWith(
      "Archived 1 of 2 selected agents. 1 couldn't be archived.",
      expect.anything(),
    );
    expect(toast.error).toHaveBeenCalledTimes(1);
  });

  // A record whose owner is gone is archived by a
  // stand-in host, which writes the cloud row and answers `requested`. When
  // the row already had that state it answers `updated: false` as well. The
  // per-record mutation reports it as accepted, so the batch must count it
  // as accepted too, never as unconfirmed.
  describe("a requested no-op from a stand-in host", () => {
    function allNotices(): string[] {
      return [
        ...vi.mocked(toast).mock.calls,
        ...vi.mocked(toast.error).mock.calls,
        ...vi.mocked(toast.message).mock.calls,
      ].map((call) => {
        const [message] = call;
        return typeof message === "string" ? message : JSON.stringify(message);
      });
    }

    async function settleBatch(
      answers: Readonly<Record<string, () => Promise<SetChatArchivedResponse>>>,
    ): Promise<void> {
      vi.mocked(toast).mockClear();
      vi.mocked(toast.error).mockClear();
      vi.mocked(toast.message).mockClear();
      const answerByChat = new Map(Object.entries(answers));
      archiveChatMutateAsync.mockImplementation(
        (input: ArchiveChatMutationInput) => {
          const answer = answerByChat.get(input.chatId);
          if (answer === undefined)
            throw new Error(`unexpected ${input.chatId}`);
          return answer();
        },
      );
      const { result, unmount } = renderHook(() => useEpicArchiveChats(), {
        wrapper: makeWrapper(),
      });
      act(() => {
        result.current.mutate({
          epicId: "epic-1",
          chats: Object.keys(answers).map((chatId) => ({
            chatId,
            hostId: "remote-host",
            selectedRows: 2,
            coveredRows: () => 2,
          })),
        });
      });
      await waitFor(() => {
        expect(result.current.isSuccess).toBe(true);
      });
      unmount();
    }

    it("says nothing about confirmation when every row was accepted", async () => {
      await settleBatch({
        "chat-1": () =>
          Promise.resolve({ updated: false, outcome: "requested" }),
        "chat-2": () => Promise.resolve({ updated: true, outcome: "applied" }),
      });

      expect(allNotices()).toEqual([]);
    });

    it("counts the requested no-op's rows as applied beside a failure", async () => {
      await settleBatch({
        "chat-1": () =>
          Promise.resolve({ updated: false, outcome: "requested" }),
        "chat-2": () => Promise.reject(makeError("RPC_ERROR")),
      });

      expect(allNotices()).toEqual([
        "Archived 2 of 4 selected agents. 2 couldn't be archived.",
      ]);
    });
  });

  // `updated: false` is an already-satisfied
  // no-op, or a chat deleted while its archive write waited its turn: neither
  // applied nor failed as far as the batch can tell. Every mix of two and
  // three rows holds four invariants:
  //  1. a count names the whole selection;
  //  2. a not-updated row is never counted as applied or as failed;
  //  3. every guidance sentence the same mix shows without its not-updated
  //     rows is still shown with them;
  //  4. a mix of only updated and not-updated rows says nothing.
  type ArchiveRow =
    | "updated"
    | "not-updated"
    | "refused"
    | "unreachable"
    | "dropped";

  const ARCHIVE_ROWS: readonly ArchiveRow[] = [
    "updated",
    "not-updated",
    "refused",
    "unreachable",
    "dropped",
  ];

  function archiveMixesOf(size: number, from: number): ArchiveRow[][] {
    if (size === 0) return [[]];
    return ARCHIVE_ROWS.slice(from).flatMap((row, offset) =>
      archiveMixesOf(size - 1, from + offset).map((rest) => [row, ...rest]),
    );
  }

  const ARCHIVE_MIXES = [...archiveMixesOf(2, 0), ...archiveMixesOf(3, 0)].map(
    (mix) => ({ name: `[${mix.join(", ")}]`, mix }),
  );

  const GUIDANCE_SENTENCES = [
    UNREACHABLE_NOTICE,
    BATCH_ONE_HOST_NOTICE,
    BATCH_HOSTS_NOTICE,
    "You don't have permission to do that.",
  ];

  interface SelectedArchiveRow {
    readonly row: ArchiveRow;
    readonly chatId: string;
    readonly hostId: string;
  }

  function archiveRowAnswer(row: ArchiveRow): Promise<{ updated: boolean }> {
    switch (row) {
      case "updated":
        return Promise.resolve({ updated: true });
      case "not-updated":
        return Promise.resolve({ updated: false });
      case "refused":
        return Promise.reject(makeError("FORBIDDEN"));
      case "unreachable":
        return Promise.reject(hostUnreachable("epic.setChatArchived"));
      case "dropped":
        return Promise.reject(
          new HostTransportFailureError({
            code: "RPC_ERROR",
            message: "socket closed after the request was sent",
            requestId: "req-dropped",
            method: "epic.setChatArchived",
            fatalDetails: null,
          }),
        );
    }
  }

  function noticeText(call: readonly unknown[]): string {
    const [message] = call;
    return typeof message === "string" ? message : JSON.stringify(message);
  }

  /** Every notice the batch raised, as text. */
  async function archiveBatchNotices(
    rows: readonly SelectedArchiveRow[],
  ): Promise<string[]> {
    vi.mocked(toast).mockClear();
    vi.mocked(toast.error).mockClear();
    vi.mocked(toast.message).mockClear();
    const rowByChat = new Map(rows.map((entry) => [entry.chatId, entry.row]));
    archiveChatMutateAsync.mockImplementation(
      (input: ArchiveChatMutationInput) => {
        const row = rowByChat.get(input.chatId);
        if (row === undefined) throw new Error(`unexpected ${input.chatId}`);
        return archiveRowAnswer(row);
      },
    );
    const { result, unmount } = renderHook(() => useEpicArchiveChats(), {
      wrapper: makeWrapper(),
    });
    act(() => {
      result.current.mutate({
        epicId: "epic-1",
        chats: rows.map(({ chatId, hostId }) => ({
          chatId,
          hostId,
          selectedRows: 1,
          coveredRows: () => 1,
        })),
      });
    });
    await waitFor(() => {
      expect(result.current.isSuccess).toBe(true);
    });
    unmount();
    return [
      ...vi.mocked(toast).mock.calls,
      ...vi.mocked(toast.error).mock.calls,
      ...vi.mocked(toast.message).mock.calls,
    ].map(noticeText);
  }

  it.each(ARCHIVE_MIXES)("$name", async ({ mix }) => {
    const rows = mix.map((row, index) => ({
      row,
      chatId: `chat-${String(index)}`,
      hostId: `host-${String(index)}`,
    }));
    const notices = await archiveBatchNotices(rows);
    const said = notices.join(" | ");

    // 4. Only applied and not-updated rows: nothing to report.
    if (mix.every((row) => row === "updated" || row === "not-updated")) {
      expect(notices).toEqual([]);
      return;
    }
    // 1. Any count names the whole selection.
    for (const [, count] of said.matchAll(/(\d+) selected/g)) {
      expect(count).toBe(String(mix.length));
    }
    if (!mix.includes("not-updated")) return;
    // 2. Never counted as applied, and never as failed.
    expect(said).not.toMatch(/Archived \d+ of/);
    expect(said).not.toContain("any of the");
    expect(said).not.toContain("couldn't be archived");
    expect(said).not.toContain("Couldn't archive agent.");
    // 3. The guidance the mix gives without its not-updated rows survives.
    const withoutNotUpdated = rows.filter(
      (entry) => entry.row !== "not-updated",
    );
    if (withoutNotUpdated.length === 0) return;
    const saidWithout = (await archiveBatchNotices(withoutNotUpdated)).join(
      " | ",
    );
    for (const sentence of GUIDANCE_SENTENCES) {
      if (saidWithout.includes(sentence)) expect(said).toContain(sentence);
    }
  });

  it("reports one plural notice when the unreachable batch spans several hosts", async () => {
    archiveChatMutateAsync.mockImplementation(() =>
      Promise.reject(hostUnreachable("epic.setChatArchived")),
    );
    const { result } = renderHook(() => useEpicArchiveChats(), {
      wrapper: makeWrapper(),
    });

    act(() => {
      result.current.mutate({
        epicId: "epic-1",
        chats: [
          {
            chatId: "chat-1",
            hostId: "host-test",
            selectedRows: 1,
            coveredRows: () => 1,
          },
          {
            chatId: "chat-2",
            hostId: "remote-host",
            selectedRows: 1,
            coveredRows: () => 1,
          },
        ],
      });
    });

    await waitFor(() => {
      expect(toast.message).toHaveBeenCalledWith(
        BATCH_HOSTS_NOTICE,
        expect.anything(),
      );
    });
    expect(toast.message).toHaveBeenCalledTimes(1);
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("names one host when every agent in the unreachable batch runs on it", async () => {
    archiveChatMutateAsync.mockImplementation(() =>
      Promise.reject(hostUnreachable("epic.setChatArchived")),
    );
    const { result } = renderHook(() => useEpicArchiveChats(), {
      wrapper: makeWrapper(),
    });

    act(() => {
      result.current.mutate({
        epicId: "epic-1",
        chats: [
          {
            chatId: "chat-1",
            hostId: "remote-host",
            selectedRows: 1,
            coveredRows: () => 1,
          },
          {
            chatId: "chat-2",
            hostId: "remote-host",
            selectedRows: 1,
            coveredRows: () => 1,
          },
        ],
      });
    });

    await waitFor(() => {
      expect(toast.message).toHaveBeenCalledWith(
        BATCH_ONE_HOST_NOTICE,
        expect.anything(),
      );
    });
    expect(toast.message).toHaveBeenCalledTimes(1);
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("does not call a partly archived batch unreachable", async () => {
    // One agent archived and one host unreachable is a partial failure: the
    // offline notice says nothing was changed, which is false here.
    archiveChatMutateAsync.mockImplementation(
      (input: ArchiveChatMutationInput) =>
        input.chatId === "chat-1"
          ? Promise.resolve({ updated: true })
          : Promise.reject(hostUnreachable("epic.setChatArchived")),
    );
    const { result } = renderHook(() => useEpicArchiveChats(), {
      wrapper: makeWrapper(),
    });

    act(() => {
      result.current.mutate({
        epicId: "epic-1",
        chats: [
          {
            chatId: "chat-1",
            hostId: "host-test",
            selectedRows: 1,
            coveredRows: () => 1,
          },
          {
            chatId: "chat-2",
            hostId: "remote-host",
            selectedRows: 1,
            coveredRows: () => 1,
          },
        ],
      });
    });

    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledWith(
        "Archived 1 of 2 selected agents. 1 couldn't be archived.",
        expect.anything(),
      );
    });
    expect(toast.error).toHaveBeenCalledTimes(1);
    expect(toast).not.toHaveBeenCalled();
    expect(toast.message).not.toHaveBeenCalled();
  });
  // Archiving a parent hides its subtree, so
  // the sidebar sends only the topmost selected rows. Each carries the
  // selected rows it covers, and the notice counts those, not the requests.
  type WeightedArchiveRow =
    | "updated"
    | "not-updated"
    | "refused"
    | "unreachable";

  async function weightedArchiveNotice(
    rows: readonly {
      readonly row: WeightedArchiveRow;
      readonly selectedRows: number;
      readonly coveredRows: number;
    }[],
  ): Promise<unknown> {
    archiveChatMutateAsync.mockImplementation(
      (input: ArchiveChatMutationInput) => {
        const row = rows[Number(input.chatId.slice("root-".length))]?.row;
        if (row === "refused") return Promise.reject(makeError("FORBIDDEN"));
        if (row === "unreachable") {
          return Promise.reject(hostUnreachable("epic.setChatArchived"));
        }
        return Promise.resolve({ updated: row === "updated" });
      },
    );
    const { result } = renderHook(() => useEpicArchiveChats(), {
      wrapper: makeWrapper(),
    });

    act(() => {
      result.current.mutate({
        epicId: "epic-1",
        chats: rows.map((entry, index) => ({
          chatId: `root-${String(index)}`,
          hostId: `host-${String(index)}`,
          selectedRows: entry.selectedRows,
          coveredRows: () => entry.coveredRows,
        })),
      });
    });

    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledTimes(1);
    });
    return vi.mocked(toast.error).mock.calls[0]?.[0];
  }

  it("counts an unreachable parent with its selected child as two of three selected", async () => {
    await expect(
      weightedArchiveNotice([
        { row: "unreachable", selectedRows: 2, coveredRows: 2 },
        { row: "updated", selectedRows: 1, coveredRows: 1 },
      ]),
    ).resolves.toBe("Archived 1 of 3 selected agents. 2 couldn't be archived.");
  });

  it("counts an archived parent with its selected child as two of three selected", async () => {
    await expect(
      weightedArchiveNotice([
        { row: "updated", selectedRows: 2, coveredRows: 2 },
        { row: "refused", selectedRows: 1, coveredRows: 1 },
      ]),
    ).resolves.toBe(
      "Archived 2 of 3 selected agents. 1 couldn't be archived. You don't have permission to do that.",
    );
  });

  it("keeps a not-updated parent's selected child in the selection's count", async () => {
    await expect(
      weightedArchiveNotice([
        { row: "not-updated", selectedRows: 2, coveredRows: 2 },
        { row: "refused", selectedRows: 1, coveredRows: 1 },
      ]),
    ).resolves.toBe(
      "Couldn't confirm all 3 selected agents were archived. Check them and archive any that weren't. You don't have permission to do that.",
    );
  });

  // A selected child moved out of the parent while the
  // archive was in flight is not archived with it. The request stands for
  // fewer rows at settlement than at the gesture, and the rows it no longer
  // covers are unconfirmed - never archived, never failed.
  it("counts a selected child moved out of an archived parent as unconfirmed", async () => {
    await expect(
      weightedArchiveNotice([
        { row: "updated", selectedRows: 2, coveredRows: 1 },
        { row: "refused", selectedRows: 1, coveredRows: 1 },
      ]),
    ).resolves.toBe(
      "Couldn't confirm all 3 selected agents were archived. Check them and archive any that weren't. You don't have permission to do that.",
    );
  });
});
