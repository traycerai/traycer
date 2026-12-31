// A chat Traycer cloud serves (its computer is offline, or it is at rest): the
// REAL chat tile reads what the transcript needs from the cloud, or says it is
// on the computer, and sends the offline computer nothing. Dispatch is the
// real `HostClient` through `decideHostRpcDispatch`, with one recording
// transport per peer (`chat-tile-read-at-rest-peers`).
import { WHOLE_LIST_MODE } from "@/stores/epics/open-epic/test-support/whole-list-mode";
import { QueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import {
  POOL_HOST_ID,
  type HostDirectoryEntry,
} from "@traycer-clients/shared/host-client/host-directory";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { collectPanes } from "@/stores/epics/canvas/tile-tree";
import type { ArtifactProjection } from "@/stores/epics/open-epic/types";
import { poolEntry } from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";
import type { ChatStreamCallbacks } from "@traycer-clients/shared/host-transport/chat-stream-client";
import type {
  ToolCallFeedbackDraftStamp,
  ToolCallMcpAppStamp,
} from "@traycer/protocol/persistence/epic/content-blocks";
import type { ChatServing } from "@traycer/protocol/host/chat-serving/index";
import type { OpenChatSubscribeWindowedServerFrame } from "@traycer/protocol/host/agent/gui/subscribe";
import type { SandboxAppRequestHandler } from "@/lib/sandbox/bridge-host";
import { advanceLegendListTime } from "@/components/chat/__tests__/legend-list-test-environment";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import { resetChatAttachmentHostSupport } from "@/lib/attachments/use-chat-image-fetcher";
import {
  HOST_ID,
  SAVED_CREATOR_USER_ID,
  TEAM_ENVIRONMENT_OWNER_ID,
} from "./chat-tile-evicted-send-mock-state";
import {
  CHAT_ARTIFACT,
  EPIC_ID,
  POOL_VIEWER_ACCESS,
  mountOnItsHost,
  mountOnThePoolBoundTo,
  openStream,
  resetEvictedSendFixture,
  serverSays,
  settleEvictedSendHostTier,
  streams,
  teardownEvictedSendFixture,
  snapshotMessages,
  ADMITTED_SAVED_CREATOR_ACCESS,
  type ChatAccessFixture,
  type Mounted,
  type SnapshotMessage,
} from "./chat-tile-evicted-send-support";
import {
  COMPUTER_ENTRY,
  createReadAtRestPeers,
  type ReadAtRestPeers,
} from "./chat-tile-read-at-rest-peers";
import {
  evictActivityGroupOpenStoreForChat,
  evictActivityGroupOpenStores,
} from "@/stores/chats/activity-group-open-store-core";
import {
  evictLastLiveChat,
  readLastLiveChat,
} from "@/stores/chats/last-live-chat";
import {
  publishDirectoryReading,
  readAtRestState,
  tabHostState,
} from "./chat-tile-read-at-rest-state";

// The fixture's task id is fixed, so no sign-in derives it.
const assistant = vi.hoisted(() => ({ task: false }));
vi.mock("@/hooks/epic/use-is-assistant-task", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/epic/use-is-assistant-task")
  >()),
  useIsAssistantTask: (epicId: string | null) =>
    assistant.task && epicId === EPIC_ID,
}));

// A stand-in, except for the cases about what the real selector keeps.
const folderSelector = vi.hoisted(() => ({ real: false }));
vi.mock(
  "@/components/home/host-workspace-selector/host-workspace-selector",
  async (importActual) => {
    const actual =
      await importActual<
        typeof import("@/components/home/host-workspace-selector/host-workspace-selector")
      >();
    return {
      HostWorkspaceSelector: (
        props: Parameters<typeof actual.HostWorkspaceSelector>[0],
      ) =>
        folderSelector.real ? (
          <actual.HostWorkspaceSelector {...props} />
        ) : (
          <div data-testid="host-workspace-selector" />
        ),
      ActiveHostWorkspaceControls: () => null,
    };
  },
);

vi.mock("@/lib/host", async () => {
  const support = await import("./chat-tile-evicted-send-mock-state");
  const state = await import("./chat-tile-read-at-rest-state");
  const { stableTestHostRequester: stable } =
    await import("@/lib/host/test-support/stable-host-requester");
  const requester = (hostId: string | null) =>
    stable(state.requireSpine(), hostId);
  // One object per spine: a binding that changes identity every read would
  // re-render its consumers forever.
  const bindings = new WeakMap<object, object>();
  const binding = () => {
    const spine = state.requireSpine();
    let bound = bindings.get(spine);
    if (bound === undefined) {
      bound = { ...support.MOCK_HOST_BINDING, hostClient: spine };
      bindings.set(spine, bound);
    }
    return bound;
  };
  return {
    useHostBinding: binding,
    useOptionalHostClient: () => requester(support.HOST_ID),
    useHostDirectory: () => support.MOCK_HOST_DIRECTORY,
    useAuthService: () => support.MOCK_HOST_BINDING.auth,
    useHostClient: () => requester(support.HOST_ID),
    useHostRuntimeClient: () => state.requireSpine(),
  };
});
vi.mock("@/hooks/host/use-tab-host-client", async () => {
  const support = await import("./chat-tile-evicted-send-mock-state");
  const state = await import("./chat-tile-read-at-rest-state");
  const { stableTestHostRequester: stable } =
    await import("@/lib/host/test-support/stable-host-requester");
  return {
    useTabHostClient: () =>
      stable(
        state.requireSpine(),
        state.tabHostState.hostId ?? support.HOST_ID,
      ),
  };
});
vi.mock("@/hooks/epic/use-epic-chat-mutations", async (importActual) => ({
  ...(await importActual<
    typeof import("@/hooks/epic/use-epic-chat-mutations")
  >()),
  useEpicCreateChatForHost: () => ({
    mutate: () => undefined,
    isPending: false,
  }),
}));
// The reachability reading's one source: the host directory as the chat
// computer's entry stands in it (see `computerIs`), redrawing its readers
// when it moves.
vi.mock("@/hooks/host/use-host-directory-reading", async (importActual) => {
  const state = await import("./chat-tile-read-at-rest-state");
  const { useSyncExternalStore } = await import("react");
  const read = () => state.directoryState.reading;
  return {
    ...(await importActual<
      typeof import("@/hooks/host/use-host-directory-reading")
    >()),
    useHostDirectoryReading: () =>
      useSyncExternalStore(state.subscribeDirectoryReading, read, read),
  };
});
// The real folder selector's client for the chat's host.
vi.mock("@/hooks/host/use-host-client-for", async () => {
  const state = await import("./chat-tile-read-at-rest-state");
  const { stableTestHostRequester: stable } =
    await import("@/lib/host/test-support/stable-host-requester");
  return {
    useHostClientFor: (entry: HostDirectoryEntry | null) =>
      entry === null ? null : stable(state.requireSpine(), entry.hostId),
  };
});
vi.mock("@/hooks/host/use-host-client-for-host-id", async (importActual) => {
  const support = await import("./chat-tile-evicted-send-mock-state");
  const state = await import("./chat-tile-read-at-rest-state");
  const { stableTestHostRequester: stable } =
    await import("@/lib/host/test-support/stable-host-requester");
  return {
    ...(await importActual<
      typeof import("@/hooks/host/use-host-client-for-host-id")
    >()),
    useHostClientForHostId: (hostId: string | null) =>
      hostId === null ? null : stable(state.requireSpine(), hostId),
    useHostDirectoryEntryForHostId: (hostId: string | null) =>
      hostId === null ? null : support.MOCK_HOST_DIRECTORY.findById(hostId),
  };
});
vi.mock("@/hooks/host/use-host-stream-client-for", async (importActual) => ({
  ...(await importActual<
    typeof import("@/hooks/host/use-host-stream-client-for")
  >()),
  useHostStreamClientFor: () => null,
  useHostStreamClientBindingFor: () => null,
}));
vi.mock("@/hooks/host/use-surface-host-stream-binding", () => ({
  useSurfaceHostStreamBinding: () => null,
}));
vi.mock("@/lib/host/stream-runtime-context", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/lib/host/stream-runtime-context")
  >()),
  useWsStreamClient: () => null,
  useStreamMethodSupport: () => null,
  useStreamMethodSchemaVersion: () => null,
}));
vi.mock("@/hooks/host/use-addressable-host-id", async () => {
  const support = await import("./chat-tile-evicted-send-mock-state");
  return { useAddressableHostId: () => support.HOST_ID };
});
vi.mock("@/hooks/host/use-effective-host-id", async () => {
  const support = await import("./chat-tile-evicted-send-mock-state");
  return {
    useEffectiveHostId: () => support.HOST_ID,
    useDerivedEffectiveHostId: () => support.HOST_ID,
  };
});
// How often a mounted reader of the team list was switched off after it had
// been on. Switched on again, the real query would read at once, also within
// the pause it keeps after a failure.
const teamList = vi.hoisted(() => ({ switchedOff: 0 }));
vi.mock("@/hooks/environment/use-environment-list-query", async () => {
  const support = await import("./chat-tile-evicted-send-mock-state");
  const { useEffect } = await import("react");
  return {
    useEnvironmentListQuery: (
      enabled:
        | boolean
        | "personal"
        | "history"
        | "at-once"
        | "personal-at-once"
        | "on-mount"
        | "personal-on-mount"
        | "while-open",
    ) => {
      // A different mount or recovery policy can leave the same reader on.
      const on = enabled !== false;
      useEffect(() => {
        if (!on) return undefined;
        return () => {
          teamList.switchedOff += 1;
        };
      }, [on]);
      return {
        data: support.environmentListTestState.data,
        error: null,
        isError: false,
        refetch: () => Promise.resolve(),
      };
    },
  };
});

vi.mock("@/hooks/chats/use-chat-hydrate-mutation", async (importActual) => {
  const support = await import("./chat-tile-evicted-send-mock-state");
  const actual =
    await importActual<
      typeof import("@/hooks/chats/use-chat-hydrate-mutation")
    >();
  return {
    ...actual,
    useChatHydrateMutation: (input: {
      readonly client: HostClient<HostRpcRegistry> | null;
      readonly hostId: string;
      readonly chatId: string;
    }) =>
      actual.useChatHydrateMutation({
        ...input,
        client: support.hydrateBoundary.client,
      }),
  };
});

const saved = vi.hoisted(() => ({
  saveBlobToDisk: vi.fn<(blob: Blob, fileName: string) => Promise<null>>(),
}));
vi.mock("@/lib/files/save-blob-to-disk", () => ({
  saveBlobToDisk: saved.saveBlobToDisk,
  openSavedFile: vi.fn(),
}));
vi.mock("@/lib/files/saved-file-toast", () => ({ toastSavedFile: vi.fn() }));

// This tree mounts no ThemeProvider.
vi.mock("@/providers/use-resolved-theme", () => ({
  useResolvedTheme: () => ({ resolvedTheme: "dark", themePreset: "neutral" }),
}));
// jsdom has no iframe document to run an app in; the stand-in keeps the
// request handler the sandbox bridge would call for the app.
const appFrame = vi.hoisted(() => ({
  appRequests: null as SandboxAppRequestHandler | null,
}));
vi.mock("@/components/sandbox/sandbox-frame", () => ({
  SandboxFrame: (props: {
    readonly appRequests: SandboxAppRequestHandler | null;
  }) => {
    appFrame.appRequests = props.appRequests;
    return <div data-testid="sandbox-frame" />;
  },
}));

type AcceptedUserMessage = Extract<
  OpenChatSubscribeWindowedServerFrame,
  { readonly kind: "messageAccepted" }
>["message"];

// One hash per case: a resolved hash is served from the app-wide image cache.
const CLOUD_IMAGE_HASH = "c".repeat(64);
const LIVE_IMAGE_HASH = "e".repeat(64);
const MOVED_IMAGE_HASH = "9".repeat(64);
const POOL_BYTES_BASE64 = "AQID";
const OWNER_LIVE: ChatServing = {
  ownerHostId: HOST_ID,
  state: "live",
  catchingUp: null,
};
const SOURCE = {
  ownerUserId: TEAM_ENVIRONMENT_OWNER_ID,
  starterUserId: SAVED_CREATOR_USER_ID,
};

const FILE_HASH = "f".repeat(64);

function userMessageWithFile(): AcceptedUserMessage {
  return {
    role: "user",
    messageId: "message-file",
    sender: { type: "user", userId: "owner-1" },
    message: {
      kind: "user",
      content: {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [
              {
                type: "fileAttachment",
                attrs: {
                  id: "file-1",
                  hash: FILE_HASH,
                  fileName: "report.pdf",
                  mediaType: "application/pdf",
                  size: 2048,
                },
              },
            ],
          },
        ],
      },
      browserAnnotations: [],
    },
    timestamp: 3,
    sessionAnchor: null,
  };
}

const CHANGED_FILE = "/Users/test/project/src/app.ts";

const MCP_APP_STAMP: ToolCallMcpAppStamp = {
  server: "Sheets",
  tool: "open_budget",
  resourceUri: "ui://sheets/budget",
  snapshot: { path: "files/mcp-apps/budget.html", sha256: "a".repeat(64) },
  csp: {
    connectDomains: [],
    resourceDomains: [],
    frameDomains: [],
    baseUriDomains: [],
  },
  permissions: [],
  prefersBorder: false,
  toolInput: { year: 2026 },
  toolResult: { content: [{ type: "text", text: "ok" }] },
  source: {
    originChatId: CHAT_ARTIFACT.id,
    harnessId: "claude",
    nativeSessionId: "session-1",
    serverKey: "b".repeat(64),
  },
  modelContext: null,
};

function assistantMessageWithMcpApp(): SnapshotMessage {
  return {
    role: "assistant",
    messageId: "assistant-mcp-app",
    sender: {
      type: "agent",
      harnessId: "codex",
      agentId: "codex",
      displayName: "Codex",
      reply: { expectsReply: false },
      inReplyTo: null,
    },
    blocks: [
      {
        type: "tool_call",
        blockId: "mcp-app-1",
        toolName: "open_budget",
        inputSummary: "open_budget",
        inputDetail: null,
        taskTodoItems: null,
        error: null,
        agentMessageSend: null,
        managedCommand: null,
        sandbox: null,
        agentMessageReceipt: null,
        agentMessageDelivery: null,
        botSendReceipt: null,
        artifact: null,
        mcpApp: MCP_APP_STAMP,
        feedbackDraft: null,
        progress: null,
        backgroundOutput: null,
        backgroundTask: false,
        stopped: false,
        status: "completed",
        timestamp: 5,
        startedAt: 5,
        endedAt: 5,
        imageResults: [],
        request: null,
      },
    ],
    startedAt: 5,
    timestamp: 5,
    turnId: "turn-mcp-app",
    usage: null,
    reasoningEffort: null,
    serviceTier: null,
    envCredentialVar: null,
    imageResolutions: [],
  };
}

function assistantMessageWithFileChange(): Extract<
  SnapshotMessage,
  { role: "assistant" }
> {
  return {
    role: "assistant",
    messageId: "assistant-file-change",
    sender: {
      type: "agent",
      harnessId: "codex",
      agentId: "codex",
      displayName: "Codex",
      reply: { expectsReply: false },
      inReplyTo: null,
    },
    blocks: [
      {
        type: "file_change",
        blockId: "file-change-1",
        filePath: CHANGED_FILE,
        operation: "edit",
        diffSource: "snapshot",
        beforeHash: "a".repeat(64),
        afterHash: "b".repeat(64),
        additions: 1,
        deletions: 1,
        reason: "snapshot",
        status: "completed",
        timestamp: 4,
        request: null,
      },
    ],
    startedAt: 3,
    timestamp: 4,
    turnId: "turn-file-change",
    usage: null,
    reasoningEffort: null,
    serviceTier: null,
    envCredentialVar: null,
    imageResolutions: [],
  };
}

function userMessageWithImage(hash: string): AcceptedUserMessage {
  return {
    role: "user",
    messageId: "message-image",
    sender: { type: "user", userId: "owner-1" },
    message: {
      kind: "user",
      content: {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [
              {
                type: "imageAttachment",
                attrs: {
                  id: "image-1",
                  fileName: "shot.png",
                  b64content: null,
                  hash,
                  mimeType: "image/png",
                  size: 3,
                  byHashEligible: true,
                },
              },
              { type: "text", text: "A screenshot" },
            ],
          },
        ],
      },
      browserAnnotations: [],
    },
    timestamp: 2,
    sessionAnchor: null,
  };
}

/** Appends one user message to the open chat's transcript, as the host accepts it. */
function appendMessage(
  callbacks: ChatStreamCallbacks,
  message: AcceptedUserMessage,
): void {
  act(() => {
    callbacks.onMessageAccepted({
      kind: "messageAccepted",
      hasBinaryPayload: false,
      epicId: EPIC_ID,
      chatId: CHAT_ARTIFACT.id,
      message,
    });
  });
}

function poolServes(methods: readonly string[]): void {
  recordNegotiatedHostManifest(
    poolEntry.hostId,
    Object.fromEntries(
      methods.map((method) => [method, { major: 1, minor: 1 }]),
    ),
  );
}

/** The witness changes what serves the chat (its owner, or the cloud), and the chat reopens there. */
async function servingMovesTo(
  mounted: Mounted,
  serving: ChatServing,
  access: ChatAccessFixture,
): Promise<void> {
  const streamsBefore = streams.length;
  serverSays(mounted, serving);
  await openNextStream(streamsBefore, access);
}

/**
 * The running host's list says that it dropped the chat. Its stream is lost
 * first: a chat the app has open from its host does not count as dropped.
 */
async function hostDropsTheChat(access: ChatAccessFixture): Promise<void> {
  const streamsBefore = streams.length;
  act(() => {
    streams[streamsBefore - 1].callbacks.onConnectionStatus(
      "reconnecting",
      null,
      null,
      null,
    );
  });
  act(() => {
    __getOpenEpicRegistryForTests()
      .peek(EPIC_ID)
      ?.store.getState()
      .applyChatRecordEvictions([{ chatId: CHAT_ARTIFACT.id, evicted: true }]);
  });
  await openNextStream(streamsBefore, access);
}

async function openNextStream(
  streamsBefore: number,
  access: ChatAccessFixture,
): Promise<void> {
  await waitFor(() => {
    expect(streams.length).toBeGreaterThan(streamsBefore);
  });
  openStream(
    streams[streams.length - 1],
    { ...access, ownerUserId: SOURCE.ownerUserId },
    undefined,
    SOURCE.ownerUserId,
  );
}

interface Opened {
  readonly mounted: Mounted;
  readonly peers: ReadAtRestPeers;
}

async function openChat(input: {
  readonly serving: ChatServing;
  /** User messages the host accepts once the chat is open. */
  readonly messages: readonly AcceptedUserMessage[];
  /** Messages already in the transcript the stream opens with. */
  readonly snapshotMessages: readonly SnapshotMessage[];
  readonly poolHandlers: Parameters<ReadAtRestPeers["setPoolHandlers"]>[0];
  /** A hash the task document's attachment map holds. */
  /** What a live computer answers; `null` keeps it offline. */
  readonly computerHandlers:
    | Parameters<ReadAtRestPeers["setComputerHandlers"]>[0]
    | null;
}): Promise<Opened> {
  const queryClient = new QueryClient();
  const peers = createReadAtRestPeers(queryClient, SAVED_CREATOR_USER_ID);
  peers.setPoolHandlers(input.poolHandlers);
  if (input.computerHandlers !== null) {
    peers.setComputerHandlers(input.computerHandlers);
  }
  snapshotMessages.push(...input.snapshotMessages);
  const mounted = await mountOnThePoolBoundTo(
    tabHostState.hostId ?? HOST_ID,
    POOL_VIEWER_ACCESS,
    SOURCE,
  );
  if (input.serving.state !== "at-rest") {
    await servingMovesTo(mounted, input.serving, POOL_VIEWER_ACCESS);
  }
  for (const message of input.messages) {
    appendMessage(streams[streams.length - 1].callbacks, message);
  }
  await advanceLegendListTime(0);
  return { mounted, peers };
}

const AT_REST: ChatServing = {
  ownerHostId: HOST_ID,
  state: "at-rest",
  catchingUp: null,
};

beforeAll(settleEvictedSendHostTier);

type ComputerReachability =
  | "reachable"
  | "unreachable"
  | "checking"
  | "host-starting";

/** What the host directory says of the chat's computer, as `useHostReachability` reads it. */
function computerIs(reachability: ComputerReachability): void {
  const entry = { ...COMPUTER_ENTRY, label: "Studio Mac" };
  const readings = {
    reachable: { entries: [entry], loading: false },
    unreachable: {
      entries: [{ ...entry, transportDialability: "not-dialable" as const }],
      loading: false,
    },
    checking: { entries: undefined, loading: true },
    "host-starting": { entries: [], loading: false },
  };
  act(() => {
    publishDirectoryReading(readings[reachability]);
  });
}

beforeEach(() => {
  // The transcript's activity groups remember what the reader opened, per tile
  // instance and per chat, at module scope: a case that opens "Edited 1 file"
  // would otherwise start the next case with it already open.
  evictActivityGroupOpenStores([CHAT_ARTIFACT.instanceId]);
  evictActivityGroupOpenStoreForChat({
    epicId: EPIC_ID,
    chatId: CHAT_ARTIFACT.id,
  });
  computerIs("reachable");
  resetEvictedSendFixture();
  resetNegotiatedManifests();
  resetChatAttachmentHostSupport();
});

afterEach(() => {
  teardownEvictedSendFixture();
  readAtRestState.peers = null;
  tabHostState.hostId = null;
  assistant.task = false;
});

function renderedImage(): HTMLElement | null {
  return screen.queryByRole("img", { name: "shot.png" });
}

function readImageFromPool(): Parameters<
  ReadAtRestPeers["setPoolHandlers"]
>[0] {
  return {
    "epic.readChatAttachment": () => ({
      ok: true,
      bytesBase64: POOL_BYTES_BASE64,
      mediaType: "image/png",
    }),
  };
}

function attachmentRequestsTo(messenger: ReadAtRestPeers["pool"]): unknown[] {
  return messenger.calls
    .filter((call) => call.method === "epic.readChatAttachment")
    .map((call) => call.params);
}

describe("a chat read from Traycer cloud: its images", () => {
  it("reads each image from the cloud with the chat id and hash, and sends the offline computer nothing", async () => {
    poolServes(["epic.readChatAttachment"]);
    const { peers } = await openChat({
      serving: AT_REST,
      computerHandlers: null,
      messages: [userMessageWithImage(CLOUD_IMAGE_HASH)],
      snapshotMessages: [],
      poolHandlers: readImageFromPool(),
    });

    await waitFor(() => {
      expect(renderedImage()).not.toBeNull();
    });
    expect(attachmentRequestsTo(peers.pool)).toEqual([
      { epicId: EPIC_ID, chatId: CHAT_ARTIFACT.id, hash: CLOUD_IMAGE_HASH },
    ]);
    expect(attachmentRequestsTo(peers.computer)).toEqual([]);
  });

  it("keeps reading from the owner computer while it serves the chat live", async () => {
    poolServes(["epic.readChatAttachment"]);
    recordNegotiatedHostManifest(COMPUTER_ENTRY.hostId, {
      "epic.readChatAttachment": { major: 1, minor: 1 },
    });
    const { peers } = await openChat({
      serving: OWNER_LIVE,
      messages: [userMessageWithImage(LIVE_IMAGE_HASH)],
      snapshotMessages: [],
      poolHandlers: readImageFromPool(),
      computerHandlers: readImageFromPool(),
    });

    await waitFor(() => {
      expect(renderedImage()).not.toBeNull();
    });
    expect(attachmentRequestsTo(peers.computer)).toEqual([
      { epicId: EPIC_ID, chatId: CHAT_ARTIFACT.id, hash: LIVE_IMAGE_HASH },
    ]);
    expect(attachmentRequestsTo(peers.pool)).toEqual([]);
  });
});

describe("a chat read from Traycer cloud: its files and diffs", () => {
  it("downloads a file attachment from the cloud, and sends the offline computer nothing", async () => {
    poolServes(["epic.readChatFile"]);
    saved.saveBlobToDisk.mockResolvedValue(null);
    const { peers } = await openChat({
      serving: AT_REST,
      computerHandlers: null,
      messages: [userMessageWithFile()],
      snapshotMessages: [],
      poolHandlers: {
        "epic.readChatFile": () => ({ ok: true, bytesBase64: "aGk=" }),
      },
    });

    fireEvent.click(
      await screen.findByRole("button", { name: "Download report.pdf" }),
    );

    await waitFor(() => {
      expect(saved.saveBlobToDisk).toHaveBeenCalledTimes(1);
    });
    expect(saved.saveBlobToDisk.mock.calls[0][1]).toBe("report.pdf");
    expect(
      peers.pool.calls
        .filter((call) => call.method === "epic.readChatFile")
        .map((call) => call.params),
    ).toMatchObject([
      { epicId: EPIC_ID, chatId: CHAT_ARTIFACT.id, hash: FILE_HASH },
    ]);
    expect(peers.methodsSentTo("computer")).not.toContain("epic.readChatFile");
  });

  it("says a file-change row's diff is on the computer, and asks for no snapshot, when the computer is unreachable", async () => {
    computerIs("unreachable");
    const { peers } = await openChat({
      serving: AT_REST,
      computerHandlers: null,
      messages: [],
      snapshotMessages: [assistantMessageWithFileChange()],
      poolHandlers: {},
    });

    fireEvent.click(await screen.findByText(/Edited 1 file/));
    fireEvent.click(
      await screen.findByRole("button", { name: /^Edit.*app\.ts/ }),
    );

    const line = await screen.findByTestId("snapshot-diff-on-computer");
    expect(line.textContent).toContain(
      "which is currently unreachable. The diff will load once that host is back.",
    );
    expect(peers.methodsSentTo("computer")).not.toContain(
      "snapshots.readSnapshotDiff",
    );
    expect(peers.methodsSentTo("pool")).not.toContain(
      "snapshots.readSnapshotDiff",
    );
  });

  it("says only that the change is on the host, and never calls its snapshot missing, when the tile is bound to Traycer cloud", async () => {
    tabHostState.hostId = POOL_HOST_ID;
    await openChat({
      serving: AT_REST,
      computerHandlers: null,
      messages: [],
      snapshotMessages: [assistantMessageWithFileChange()],
      poolHandlers: {},
    });

    fireEvent.click(await screen.findByText(/Edited 1 file/));
    fireEvent.click(
      await screen.findByRole("button", { name: /^Edit.*app\.ts/ }),
    );

    const line = await screen.findByTestId("snapshot-diff-on-computer");
    expect(line.textContent).toBe("This change is on the host.");
    expect(screen.queryByText("Skipped - snapshot blob missing.")).toBeNull();
  });

  async function openFileChangeRow(): Promise<Opened> {
    const opened = await openChat({
      serving: AT_REST,
      computerHandlers: null,
      messages: [],
      snapshotMessages: [assistantMessageWithFileChange()],
      poolHandlers: {},
    });
    fireEvent.click(await screen.findByText(/Edited 1 file/));
    fireEvent.click(
      await screen.findByRole("button", { name: /^Edit.*app\.ts/ }),
    );
    return opened;
  }

  it("asks the computer for the snapshot diff when the cloud serves a chat its reachable computer evicted", async () => {
    const { peers } = await openFileChangeRow();

    await waitFor(() => {
      expect(peers.methodsSentTo("computer")).toContain(
        "snapshots.readSnapshotDiff",
      );
    });
    expect(screen.queryByTestId("snapshot-diff-on-computer")).toBeNull();
  });

  it.each(["checking", "host-starting"] as const)(
    'draws no "on the computer" line while the computer is %s, and asks it for the diff',
    async (reachability) => {
      computerIs(reachability);
      const { peers } = await openFileChangeRow();

      await waitFor(() => {
        expect(peers.methodsSentTo("computer")).toContain(
          "snapshots.readSnapshotDiff",
        );
      });
      expect(screen.queryByTestId("snapshot-diff-on-computer")).toBeNull();
    },
  );
});

describe("a chat that moves between Traycer cloud and its computer", () => {
  it("keeps a rendered image, asking neither peer again", async () => {
    poolServes(["epic.readChatAttachment"]);
    recordNegotiatedHostManifest(COMPUTER_ENTRY.hostId, {
      "epic.readChatAttachment": { major: 1, minor: 1 },
    });
    const { mounted, peers } = await openChat({
      serving: AT_REST,
      computerHandlers: readImageFromPool(),
      messages: [userMessageWithImage(MOVED_IMAGE_HASH)],
      snapshotMessages: [],
      poolHandlers: readImageFromPool(),
    });
    await waitFor(() => {
      expect(renderedImage()).not.toBeNull();
    });
    expect(attachmentRequestsTo(peers.pool)).toHaveLength(1);

    // The computer comes back and serves the chat live; the same message is
    // in the transcript it opens with.
    serverSays(mounted, OWNER_LIVE);
    await waitFor(() => {
      expect(streams.length).toBeGreaterThan(1);
    });
    openStream(
      streams[streams.length - 1],
      { ...POOL_VIEWER_ACCESS, ownerUserId: SOURCE.ownerUserId },
      undefined,
      SOURCE.ownerUserId,
    );
    appendMessage(
      streams[streams.length - 1].callbacks,
      userMessageWithImage(MOVED_IMAGE_HASH),
    );
    await advanceLegendListTime(0);

    // Rendered straight from what the tile already holds: no loading state.
    expect(renderedImage()).not.toBeNull();
    expect(attachmentRequestsTo(peers.pool)).toHaveLength(1);
    expect(attachmentRequestsTo(peers.computer)).toEqual([]);
  });
});

describe("an MCP App in a chat the cloud serves while its computer is reachable", () => {
  it("sends the app's call to the computer, and draws no offline notice", async () => {
    const { peers } = await openChat({
      serving: AT_REST,
      computerHandlers: {
        "chat.mcpApp.callTool": () => ({
          kind: "result",
          result: { content: [{ type: "text", text: "42" }] },
        }),
      },
      messages: [],
      snapshotMessages: [assistantMessageWithMcpApp()],
      poolHandlers: {
        "epic.readArtifactObject": () => ({
          kind: "text",
          text: "<main>budget</main>",
          mediaType: "text/html",
          networkPolicy: "https-only",
        }),
      },
    });
    await screen.findByTestId("sandbox-frame");

    await act(async () => {
      await appFrame.appRequests?.("tools/call", {
        name: "t",
        arguments: {},
      });
    });

    expect(
      peers
        .methodsSentTo("computer")
        .filter((method) => method.startsWith("chat.mcpApp.")),
    ).toEqual(["chat.mcpApp.callTool"]);
    expect(
      peers
        .methodsSentTo("pool")
        .filter((method) => method.startsWith("chat.mcpApp.")),
    ).toEqual([]);
    expect(
      peers.computer.calls
        .filter((call) => call.method === "chat.mcpApp.callTool")
        .map((call) => call.authority.endpoint.hostId),
    ).toEqual([COMPUTER_ENTRY.hostId]);
    expect(screen.queryByTestId("mcp-app-unreachable")).toBeNull();
  });
});

const PENDING_FEEDBACK_DRAFT: ToolCallFeedbackDraftStamp = {
  category: "tool_problem",
  toolName: "traycer_run_shell",
  goal: "Restart a shell with a new working directory.",
  observed: "The process kept the old directory.",
  suggestion: null,
  suggestDiagnostics: false,
  state: "pending",
  decidedAt: null,
  failureReason: null,
};

function assistantMessageWithFeedbackDraft(): SnapshotMessage {
  return {
    role: "assistant",
    messageId: "assistant-feedback-draft",
    sender: {
      type: "agent",
      harnessId: "codex",
      agentId: "codex",
      displayName: "Codex",
      reply: { expectsReply: false },
      inReplyTo: null,
    },
    blocks: [
      {
        type: "tool_call",
        blockId: "feedback-draft-1",
        toolName: "report_feedback",
        inputSummary: "report_feedback",
        inputDetail: null,
        taskTodoItems: null,
        error: null,
        agentMessageSend: null,
        managedCommand: null,
        sandbox: null,
        agentMessageReceipt: null,
        agentMessageDelivery: null,
        botSendReceipt: null,
        artifact: null,
        mcpApp: null,
        feedbackDraft: PENDING_FEEDBACK_DRAFT,
        progress: null,
        backgroundOutput: null,
        backgroundTask: false,
        stopped: false,
        status: "completed",
        timestamp: 5,
        startedAt: 5,
        endedAt: 5,
        imageResults: [],
        request: null,
      },
    ],
    startedAt: 5,
    timestamp: 5,
    turnId: "turn-feedback-draft",
    usage: null,
    reasoningEffort: null,
    serviceTier: null,
    envCredentialVar: null,
    imageResolutions: [],
  };
}

function recordFeedbackDraftSupport(): void {
  recordNegotiatedHostManifest(HOST_ID, {
    "chat.feedbackDraft.decide": { major: 1, minor: 0 },
    "chat.feedbackDraft.preview": { major: 1, minor: 0 },
  });
}

const FEEDBACK_UNAVAILABLE =
  "This feedback draft is unavailable. Try again when its computer is connected.";

/** The card's own controls: the composer has a Send of its own. */
function feedbackCard(): HTMLElement {
  const card = screen
    .getByText("Include diagnostic data")
    .closest("div.flex-col.gap-2");
  if (!(card instanceof HTMLElement)) throw new Error("expected the card");
  return card;
}

function feedbackButton(name: "Send" | "Skip"): HTMLElement {
  return within(feedbackCard()).getByRole("button", {
    name: new RegExp(`^${name}`),
  });
}

function feedbackRequestsTo(peer: "computer" | "pool"): string[] {
  const methods = readAtRestPeers().methodsSentTo(peer);
  return methods.filter((method) => method.startsWith("chat.feedbackDraft."));
}

function readAtRestPeers(): ReadAtRestPeers {
  const { peers } = readAtRestState;
  if (peers === null) throw new Error("No peers mounted");
  return peers as ReadAtRestPeers;
}

function expectHeldCard(): void {
  for (const name of ["Send", "Skip"] as const) {
    expect(feedbackButton(name).hasAttribute("disabled")).toBe(true);
  }
  expect(
    feedbackButton("Send").querySelector('[aria-hidden="true"]'),
  ).toBeNull();
}

describe("a feedback draft in a chat Traycer cloud serves", () => {
  beforeEach(recordFeedbackDraftSupport);

  async function openDraftAtRest(): Promise<Opened> {
    const opened = await openChat({
      serving: AT_REST,
      computerHandlers: null,
      messages: [],
      snapshotMessages: [assistantMessageWithFeedbackDraft()],
      poolHandlers: {},
    });
    await screen.findByText("Include diagnostic data");
    return opened;
  }

  it("holds Send and Skip with no spinner, says why, and asks neither peer, while the computer is unreachable", async () => {
    computerIs("unreachable");
    await openDraftAtRest();

    expectHeldCard();
    expect(screen.getByText(FEEDBACK_UNAVAILABLE)).not.toBeNull();
    expect(feedbackRequestsTo("computer")).toEqual([]);
    expect(feedbackRequestsTo("pool")).toEqual([]);
  });

  it("holds Send and Skip with no spinner and no line while the cloud serves a chat its reachable computer evicted", async () => {
    computerIs("reachable");
    await openDraftAtRest();

    expectHeldCard();
    expect(screen.queryByText(FEEDBACK_UNAVAILABLE)).toBeNull();
    expect(feedbackRequestsTo("computer")).toEqual([]);
    expect(feedbackRequestsTo("pool")).toEqual([]);
  });

  it("enables Send once the computer serves the chat again, and sends the decision to it", async () => {
    computerIs("unreachable");
    const { mounted, peers } = await openDraftAtRest();
    expectHeldCard();

    computerIs("reachable");
    peers.setComputerHandlers({
      "chat.feedbackDraft.decide": () => ({
        kind: "settled",
        feedbackDraft: {
          ...PENDING_FEEDBACK_DRAFT,
          state: "sent",
          decidedAt: 6,
        },
      }),
    });
    await servingMovesTo(mounted, OWNER_LIVE, ADMITTED_SAVED_CREATOR_ACCESS);

    await waitFor(() => {
      expect(feedbackButton("Send").hasAttribute("disabled")).toBe(false);
    });
    expect(screen.queryByText(FEEDBACK_UNAVAILABLE)).toBeNull();
    fireEvent.click(feedbackButton("Send"));

    await waitFor(() => {
      expect(feedbackRequestsTo("computer")).toEqual([
        "chat.feedbackDraft.decide",
      ]);
    });
    expect(feedbackRequestsTo("pool")).toEqual([]);
  });

  /** A chat its computer has from the first pass, as the computer's list says. */
  async function openDraftLive(
    access: ChatAccessFixture,
    computerHandlers: Parameters<ReadAtRestPeers["setComputerHandlers"]>[0],
  ): Promise<ReadAtRestPeers> {
    const peers = createReadAtRestPeers(
      new QueryClient(),
      SAVED_CREATOR_USER_ID,
    );
    peers.setComputerHandlers(computerHandlers);
    snapshotMessages.push(assistantMessageWithFeedbackDraft());
    await mountOnItsHost(access, SOURCE);
    await advanceLegendListTime(0);
    await screen.findByText(/Include diagnostic data|Only someone who can act/);
    return peers;
  }

  it("sends Skip to the computer in a chat live on it from the first pass", async () => {
    await openDraftLive(ADMITTED_SAVED_CREATOR_ACCESS, {
      "chat.feedbackDraft.decide": () => ({
        kind: "settled",
        feedbackDraft: {
          ...PENDING_FEEDBACK_DRAFT,
          state: "skipped",
          decidedAt: 6,
        },
      }),
    });

    await waitFor(() => {
      expect(feedbackButton("Skip").hasAttribute("disabled")).toBe(false);
    });
    fireEvent.click(feedbackButton("Skip"));

    await waitFor(() => {
      expect(feedbackRequestsTo("computer")).toEqual([
        "chat.feedbackDraft.decide",
      ]);
    });
    expect(feedbackRequestsTo("pool")).toEqual([]);
  });

  /** The card's four controls, which the unavailable line disables together. */
  function expectUnavailableCard(): void {
    expectHeldCard();
    const card = feedbackCard();
    expect(
      within(card)
        .getByRole("button", { name: "View" })
        .hasAttribute("disabled"),
    ).toBe(true);
    expect(within(card).getByRole("checkbox").hasAttribute("disabled")).toBe(
      true,
    );
    expect(screen.getByText(FEEDBACK_UNAVAILABLE)).not.toBeNull();
  }

  it("holds the controls and says it is unavailable when the computer becomes unreachable while the session stays attached to it", async () => {
    await openDraftLive(ADMITTED_SAVED_CREATOR_ACCESS, {});
    await waitFor(() => {
      expect(feedbackButton("Send").hasAttribute("disabled")).toBe(false);
    });

    computerIs("unreachable");

    await screen.findByText(FEEDBACK_UNAVAILABLE);
    expectUnavailableCard();
    expect(feedbackRequestsTo("computer")).toEqual([]);
    expect(feedbackRequestsTo("pool")).toEqual([]);
  });

  it("makes the card live again when that computer is reachable again, and Send decides on it", async () => {
    await openDraftLive(ADMITTED_SAVED_CREATOR_ACCESS, {
      "chat.feedbackDraft.decide": () => ({
        kind: "settled",
        feedbackDraft: {
          ...PENDING_FEEDBACK_DRAFT,
          state: "sent",
          decidedAt: 6,
        },
      }),
    });
    computerIs("unreachable");
    await screen.findByText(FEEDBACK_UNAVAILABLE);

    computerIs("reachable");

    await waitFor(() => {
      expect(feedbackButton("Send").hasAttribute("disabled")).toBe(false);
    });
    expect(screen.queryByText(FEEDBACK_UNAVAILABLE)).toBeNull();
    fireEvent.click(feedbackButton("Send"));

    await waitFor(() => {
      expect(feedbackRequestsTo("computer")).toEqual([
        "chat.feedbackDraft.decide",
      ]);
    });
    expect(feedbackRequestsTo("pool")).toEqual([]);
  });

  it("keeps View pressable while a Send is in flight", async () => {
    await openDraftLive(ADMITTED_SAVED_CREATOR_ACCESS, {
      "chat.feedbackDraft.decide": () => new Promise(() => undefined),
      "chat.feedbackDraft.preview": () => ({
        kind: "preview",
        details: [{ label: "Host version", value: "1.6.0" }],
        logTail: "started",
        logTailTruncated: false,
      }),
    });
    await waitFor(() => {
      expect(feedbackButton("Send").hasAttribute("disabled")).toBe(false);
    });

    fireEvent.click(feedbackButton("Send"));

    await waitFor(() => {
      expect(feedbackButton("Send").hasAttribute("disabled")).toBe(true);
    });
    expect(
      feedbackButton("Send").querySelector('[aria-hidden="true"]'),
    ).not.toBeNull();
    const view = within(feedbackCard()).getByRole("button", { name: "View" });
    expect(view.hasAttribute("disabled")).toBe(false);
    fireEvent.click(view);
    expect(await screen.findByText("Diagnostic data")).not.toBeNull();
  });

  it("tells a viewer who cannot act that only someone who can may send it, in a chat live on its computer from the first pass", async () => {
    await openDraftLive(POOL_VIEWER_ACCESS, {});

    expect(
      await screen.findByText(
        "Only someone who can act in this bot can send it.",
      ),
    ).not.toBeNull();
    expect(screen.queryByText("Include diagnostic data")).toBeNull();
    expect(feedbackRequestsTo("computer")).toEqual([]);
  });

  it("keeps telling a viewer who cannot act that only someone who can may send it when the computer becomes unreachable", async () => {
    await openDraftLive(POOL_VIEWER_ACCESS, {});
    await screen.findByText(
      "Only someone who can act in this bot can send it.",
    );

    computerIs("unreachable");

    expect(
      screen.getByText("Only someone who can act in this bot can send it."),
    ).not.toBeNull();
    expect(screen.queryByText("Include diagnostic data")).toBeNull();
    expect(screen.queryByText(FEEDBACK_UNAVAILABLE)).toBeNull();
    expect(feedbackRequestsTo("computer")).toEqual([]);
    expect(feedbackRequestsTo("pool")).toEqual([]);
  });
});

const LINKED_SPEC_ID = "artifact-linked-spec";
const LINKED_SPEC: ArtifactProjection = {
  id: LINKED_SPEC_ID,
  kind: "spec",
  title: "Some spec",
  folderName: "some-spec",
  parentId: null,
  artifactRoomId: null,
  createdAt: 1,
  updatedAt: 1,
  status: null,
  createdManually: false,
};

function assistantMessageWithArtifactLink(): SnapshotMessage {
  return {
    role: "assistant",
    messageId: "assistant-artifact-link",
    sender: {
      type: "agent",
      harnessId: "codex",
      agentId: "codex",
      displayName: "Codex",
      reply: { expectsReply: false },
      inReplyTo: null,
    },
    blocks: [
      {
        type: "text",
        blockId: "artifact-link-text",
        status: "completed",
        timestamp: 5,
        text: `Read [the spec](/Users/me/.traycer/epics/${EPIC_ID}/artifacts/some-spec/index.md).`,
        providerNotice: null,
      },
    ],
    startedAt: 5,
    timestamp: 5,
    turnId: "turn-artifact-link",
    usage: null,
    reasoningEffort: null,
    serviceTier: null,
    envCredentialVar: null,
    imageResolutions: [],
  };
}

/** The content id of the tile the tab's only pane previews, or `null`. */
function previewedTileContentId(tabId: string): string | null {
  const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
  if (canvas === undefined) return null;
  const panes = collectPanes(canvas.root);
  const previewTabId = panes.length === 1 ? panes[0].previewTabId : null;
  return previewTabId === null
    ? null
    : (canvas.tilesByInstanceId[previewTabId]?.id ?? null);
}

describe("a chat link in a tile bound to Traycer cloud", () => {
  it("opens the task's artifact from its projection, with no failure toast", async () => {
    const tabId = "tab-evicted-send";
    useEpicCanvasStore.getState().openEpicTabWithId(tabId, EPIC_ID, "Task");
    onTestFinished(() => {
      useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
    });
    tabHostState.hostId = POOL_HOST_ID;
    await openChat({
      serving: AT_REST,
      computerHandlers: null,
      messages: [],
      snapshotMessages: [assistantMessageWithArtifactLink()],
      poolHandlers: {},
    });
    __getOpenEpicRegistryForTests()
      .peek(EPIC_ID)
      ?.store.setState({
        artifactRecordMode: WHOLE_LIST_MODE,
        artifacts: {
          byId: { [LINKED_SPEC_ID]: LINKED_SPEC },
          allIds: [LINKED_SPEC_ID],
        },
      });

    fireEvent.click(await screen.findByText("the spec"));

    await waitFor(() => {
      expect(previewedTileContentId(tabId)).toBe(LINKED_SPEC_ID);
    });
    expect(
      toast
        .getToasts()
        .some(
          (entry) => "title" in entry && entry.title === "Couldn't open link",
        ),
    ).toBe(false);
  });
});

describe("the folders row over the cloud's copy of a chat", () => {
  const LAST_KNOWN_CHAT = {
    epicId: EPIC_ID,
    chatId: CHAT_ARTIFACT.id,
    hostId: HOST_ID,
  };

  beforeEach(() => {
    folderSelector.real = true;
    evictLastLiveChat(LAST_KNOWN_CHAT);
  });

  afterEach(() => {
    folderSelector.real = false;
  });

  /** The requests about folders that the chat's computer has had. */
  function folderRequests(peers: ReadAtRestPeers): string[] {
    return peers
      .methodsSentTo("computer")
      .filter((method) => /^(worktree|workspace)\./.test(method));
  }

  /** A chat open live on its computer, which the cloud then takes over. */
  async function openLiveThenFromCloud(): Promise<
    Opened & { readonly askedWhileLive: string[] }
  > {
    const peers = createReadAtRestPeers(
      new QueryClient(),
      SAVED_CREATOR_USER_ID,
    );
    peers.setComputerHandlers({});
    const mounted = await mountOnItsHost(ADMITTED_SAVED_CREATOR_ACCESS, SOURCE);
    await screen.findByTestId("host-workspace-selector-host-slot");
    await advanceLegendListTime(0);
    const askedWhileLive = folderRequests(peers);
    await hostDropsTheChat(POOL_VIEWER_ACCESS);
    await advanceLegendListTime(0);
    return { mounted, peers, askedWhileLive };
  }

  it("shows what the chat had live in place of the selector, and asks its computer nothing, opened or not", async () => {
    const { peers, askedWhileLive } = await openLiveThenFromCloud();
    const askedAtRest = folderRequests(peers);

    const row = await screen.findByTestId("last-known-workspace");
    expect(within(row).getByText("Last known")).toBeTruthy();
    expect(
      within(row).getByTestId("workspace-summary-trigger").textContent,
    ).toContain("project");
    expect(
      screen.queryByTestId("host-workspace-selector-host-slot"),
    ).toBeNull();
    fireEvent.click(within(row).getByTestId("workspace-summary-trigger"));
    await screen.findByTestId("workspace-readonly-folders-popover");
    await advanceLegendListTime(1_000);

    // The tile reads its binding again as the cloud takes over; the row adds
    // no read of its own.
    expect(folderRequests(peers)).toEqual(askedAtRest);
    expect(new Set(askedAtRest)).toEqual(new Set(askedWhileLive));
  });

  it("names the computer with no folders in the assistant task", async () => {
    assistant.task = true;
    await openLiveThenFromCloud();

    const row = await screen.findByTestId("last-known-workspace");
    expect(within(row).getByText("Test host")).toBeTruthy();
    expect(within(row).getByText("Last known")).toBeTruthy();
    expect(within(row).queryByTestId("workspace-summary-trigger")).toBeNull();
  });

  it("shows the context use the chat had live", async () => {
    snapshotMessages.push({
      ...assistantMessageWithFileChange(),
      usage: {
        inputTokens: 50_000,
        outputTokens: 1_000,
        totalTokens: 51_000,
        contextTokens: 50_000,
        contextWindow: 200_000,
      },
    });
    await openLiveThenFromCloud();

    await screen.findByTestId("last-known-workspace");
    expect(screen.getByTestId("context-usage-chip")).toBeTruthy();
  });

  it("shows no row for a chat that was never live in this app", async () => {
    await openChat({
      serving: AT_REST,
      computerHandlers: null,
      messages: [],
      snapshotMessages: [],
      poolHandlers: {},
    });

    expect(screen.queryByTestId("last-known-workspace")).toBeNull();
    expect(
      screen.queryByTestId("host-workspace-selector-host-slot"),
    ).toBeNull();
  });

  /** A way the chat's host or the cloud says this person has no such chat. */
  function refuseRead(code: "task-denied" | "not-live-owner"): void {
    streams[streams.length - 1].callbacks.onAccessPublicationChanged({
      kind: "accessPublicationChanged",
      hasBinaryPayload: false,
      epicId: EPIC_ID,
      chatId: CHAT_ARTIFACT.id,
      chatRole: { kind: "bot" },
      accessVerdict: { kind: "refused", code },
      publication: { kind: "published" },
    });
  }

  function closeAsNotVisible(): void {
    streams[streams.length - 1].callbacks.onConnectionStatus(
      "closed",
      {
        kind: "fatalError",
        signInVerdict: null,
        details: {
          code: "CHAT_NOT_VISIBLE",
          reason: "CHAT_NOT_VISIBLE",
          incompatibleMethods: [],
          upgradeGuidance: null,
        },
      },
      null,
      null,
    );
  }

  it.each([
    { answer: "CHAT_NOT_VISIBLE", say: closeAsNotVisible },
    { answer: "task-denied", say: () => refuseRead("task-denied") },
    { answer: "not-live-owner", say: () => refuseRead("not-live-owner") },
  ])(
    "drops what it had when the reader is refused with $answer",
    async ({ say }) => {
      await openLiveThenFromCloud();
      await screen.findByTestId("last-known-workspace");
      expect(
        readLastLiveChat(SAVED_CREATOR_USER_ID, LAST_KNOWN_CHAT),
      ).not.toBeNull();

      act(say);

      expect(screen.queryByTestId("last-known-workspace")).toBeNull();
      expect(
        readLastLiveChat(SAVED_CREATOR_USER_ID, LAST_KNOWN_CHAT),
      ).toBeNull();
    },
  );
});

describe("the list of the person's teams", () => {
  it("stays switched on when a mounted chat leaves its rest", async () => {
    const { mounted } = await openChat({
      serving: AT_REST,
      messages: [],
      snapshotMessages: [],
      poolHandlers: {},
      computerHandlers: null,
    });
    teamList.switchedOff = 0;

    await servingMovesTo(mounted, OWNER_LIVE, POOL_VIEWER_ACCESS);

    expect(teamList.switchedOff).toBe(0);
  });
});
