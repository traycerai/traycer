// A chat Traycer cloud serves (its computer is offline, or it is at rest): the
// REAL chat tile reads what the transcript needs from the cloud, or says it is
// on the computer, and sends the offline computer nothing. Dispatch is the
// real `HostClient` through `decideHostRpcDispatch`, with one recording
// transport per peer (`chat-tile-read-at-rest-peers`).
import { QueryClient } from "@tanstack/react-query";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { poolEntry } from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";
import type { ChatStreamCallbacks } from "@traycer-clients/shared/host-transport/chat-stream-client";
import type { ChatServing } from "@traycer/protocol/host/chat-serving/index";
import type { OpenChatSubscribeWindowedServerFrame } from "@traycer/protocol/host/agent/gui/subscribe";
import { advanceLegendListTime } from "@/components/chat/__tests__/legend-list-test-environment";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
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
  mountOnThePool,
  openStream,
  resetEvictedSendFixture,
  settleEvictedSendHostTier,
  streams,
  teardownEvictedSendFixture,
  snapshotMessages,
  type Mounted,
  type SnapshotMessage,
} from "./chat-tile-evicted-send-support";
import {
  COMPUTER_ENTRY,
  createReadAtRestPeers,
  type ReadAtRestPeers,
} from "./chat-tile-read-at-rest-peers";
import { readAtRestState } from "./chat-tile-read-at-rest-state";

vi.mock(
  "@/components/home/host-workspace-selector/host-workspace-selector",
  () => ({
    HostWorkspaceSelector: () => <div data-testid="host-workspace-selector" />,
    ActiveHostWorkspaceControls: () => null,
  }),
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
    useTabHostClient: () => stable(state.requireSpine(), support.HOST_ID),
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
vi.mock("@/hooks/bots/use-environment-list-query", async () => {
  const support = await import("./chat-tile-evicted-send-mock-state");
  return {
    useEnvironmentListQuery: () => ({
      data: support.environmentListTestState.data,
      error: null,
      isError: false,
      refetch: () => Promise.resolve(),
    }),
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

type AcceptedUserMessage = Extract<
  OpenChatSubscribeWindowedServerFrame,
  { readonly kind: "messageAccepted" }
>["message"];

// One hash per case: a resolved hash is served from the app-wide image cache.
const CLOUD_IMAGE_HASH = "c".repeat(64);
const OLDER_CLOUD_IMAGE_HASH = "d".repeat(64);
const LIVE_IMAGE_HASH = "e".repeat(64);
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

function assistantMessageWithFileChange(): SnapshotMessage {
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
  readonly documentHash: string | null;
  /** What a live computer answers; `null` keeps it offline. */
  readonly computerHandlers:
    | Parameters<ReadAtRestPeers["setComputerHandlers"]>[0]
    | null;
}): Promise<Opened> {
  const queryClient = new QueryClient();
  const peers = createReadAtRestPeers(queryClient);
  peers.setPoolHandlers(input.poolHandlers);
  if (input.computerHandlers !== null) {
    peers.setComputerHandlers(input.computerHandlers);
  }
  snapshotMessages.push(...input.snapshotMessages);
  const mounted = await mountOnThePool(POOL_VIEWER_ACCESS, SOURCE);
  if (input.serving.state !== "at-rest") {
    // The owner comes back: the witness now says it serves the chat live.
    act(() => {
      mounted.witnessClient.sessions[0]?.emit(
        { kind: "serving", hasBinaryPayload: false, serving: input.serving },
        null,
      );
    });
    await waitFor(() => {
      expect(streams.length).toBeGreaterThan(1);
    });
    openStream(
      streams[streams.length - 1],
      { ...POOL_VIEWER_ACCESS, ownerUserId: SOURCE.ownerUserId },
      undefined,
      SOURCE.ownerUserId,
    );
  }
  const { documentHash } = input;
  if (documentHash !== null) {
    __getOpenEpicRegistryForTests()
      .peek(EPIC_ID)
      ?.store.setState({
        readAttachmentBytes: (hash) =>
          Promise.resolve(
            hash === documentHash ? new Uint8Array([9, 9]) : null,
          ),
      });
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

beforeEach(() => {
  resetEvictedSendFixture();
  resetNegotiatedManifests();
  resetChatAttachmentHostSupport();
});

afterEach(() => {
  teardownEvictedSendFixture();
  readAtRestState.peers = null;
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
      documentHash: null,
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

  it("falls back to the task document's copy after one cloud request when an older cloud lacks the method", async () => {
    poolServes(["epic.readChatAttachment"]);
    const { peers } = await openChat({
      serving: AT_REST,
      computerHandlers: null,
      messages: [userMessageWithImage(OLDER_CLOUD_IMAGE_HASH)],
      snapshotMessages: [],
      documentHash: OLDER_CLOUD_IMAGE_HASH,
      poolHandlers: {
        "epic.readChatAttachment": () => {
          throw new HostRpcError({
            code: "E_HOST_UNSUPPORTED",
            message: "epic.readChatAttachment is not served by this host",
            requestId: "req-pool",
            method: "epic.readChatAttachment",
            fatalDetails: null,
          });
        },
      },
    });
    await waitFor(() => {
      expect(renderedImage()).not.toBeNull();
    });
    expect(attachmentRequestsTo(peers.pool)).toHaveLength(1);
    expect(attachmentRequestsTo(peers.computer)).toEqual([]);
  });

  it("keeps reading from the owner computer while it serves the chat live", async () => {
    poolServes(["epic.readChatAttachment"]);
    recordNegotiatedHostManifest(COMPUTER_ENTRY.hostId, {
      "epic.readChatAttachment": { major: 1, minor: 1 },
    });
    const { peers } = await openChat({
      serving: OWNER_LIVE,
      documentHash: null,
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
      documentHash: null,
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

  it("says a file-change row's diff is on the computer, and asks for no snapshot", async () => {
    const { peers } = await openChat({
      serving: AT_REST,
      documentHash: null,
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
});
