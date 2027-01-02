import {
  closeQueueEditStaging,
  openQueueEditStaging,
  queueEditStagingKey,
  readStagedWorktreeIntent,
  useWorktreeIntentStagingStore,
  type WorktreeStagingKey,
} from "@/stores/worktree/worktree-intent-staging-store";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import { persistKey, STORE_KEYS } from "@/lib/persist/keys";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useUnsentMessageStore } from "@/stores/chats/unsent-message-store";
import { useKeptPicksStore } from "@/stores/composer/kept-picks-store";
import {
  act,
  cleanup,
  render,
  renderHook,
  screen,
  type RenderHookResult,
} from "@testing-library/react";
import { toast } from "sonner";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import {
  recordNegotiatedHostMethods,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type { WorktreeIntent } from "@traycer/protocol/host/worktree-schemas";
import type { HydrateChatResponse } from "@traycer/protocol/host/epic/chat-hydration";
import type { RpcErrorCode } from "@traycer/protocol/framework/versioned-rpc-types";
import type { UserMessageSender } from "@traycer/protocol/persistence/epic/schemas";
import type { ChatComposerSubmitInput } from "@/components/chat/composer/chat-composer";
import {
  authSessionForUser,
  hostIdsOf,
  mountTeamPage,
  poolSource,
  requireTeamHostClient,
  type TeamPageHarness,
} from "@/components/settings/environment/__tests__/team-configuration-test-support";
import {
  MESSAGE_CONTENT,
  PICKED_SETTINGS,
} from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { BrowserAnnotationRecord } from "@traycer/protocol/persistence/epic/messages";
import { Toaster } from "@/components/ui/sonner";
import {
  __resetComposerContentImageRootsForTests,
  heldComposerContents,
} from "@/lib/composer/composer-content-image-roots";
import { landingLiveImageRootHashes } from "@/lib/composer/landing-image-budget";
import { blobHashesFromContent } from "@/lib/drafts/draft-write-codec";

vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => requireTeamHostClient(),
}));

import {
  useEvictedChatSend,
  type EvictedChatSend,
  type ParkedEvictedSend,
} from "@/hooks/chats/use-evicted-chat-send";
import { useChatContinuingOnItsHost } from "@/lib/chats/chat-continuing-on-host";
import { EVICTED_SEND_FAILED_MESSAGE } from "@/lib/chats/evicted-chat-refusal";
import {
  disposeAllChatSessions,
  getChatSessionRegistry,
} from "@/lib/registries/chat-session-registry";
import {
  accessRefusesSend,
  connectionChatAccessVerdict,
  createChatSessionStore,
} from "@/stores/chats/chat-session-store";
import { IMMEDIATE_STREAM_FLUSH_COORDINATOR } from "@/stores/chats/stream-flush-coordinator";
import { CHAT_STORE_TEST_ENVIRONMENT } from "@/stores/chats/test-support/chat-store-test-environment";
import { useComposerDraftStore } from "@/stores/composer/composer-draft-store";
import { epic1Chat } from "@/lib/drafts/__tests__/epic-1-chat";
import { chatDraftKey } from "@/lib/drafts/chat-draft-address";
import { NO_FILES } from "@/lib/composer/message-files";
import {
  installHostDirectoryRows,
  sandboxHostEntry,
  sandboxHostEntryWithoutOwner,
} from "@/lib/sandboxes/__tests__/sandbox-host-directory-fixture";

const CHAT = {
  hostId: mockLocalHostEntry.hostId,
  epicId: "epic-1",
  chatId: "chat-1",
};
const SENDER = {
  type: "user",
  userId: "user-1",
} as const satisfies UserMessageSender;
const HASH = "a".repeat(64);

function textDoc(text: string): JsonContent {
  return {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text }] }],
  };
}

/** A message with an image held only by the parked send. */
const IMAGE_CONTENT: JsonContent = {
  type: "doc",
  content: [
    ...(MESSAGE_CONTENT.content ?? []),
    {
      type: "imageAttachment",
      attrs: {
        id: "img-1",
        fileName: "screenshot.png",
        mimeType: "image/png",
        size: 128,
        hash: HASH,
      },
    },
  ],
};

const ANNOTATION: BrowserAnnotationRecord = {
  kind: "browser-annotation",
  annotationId: "annotation-1",
  tabId: "tab-1",
  sessionId: "session-1",
  origin: "https://example.test",
  pageUrl: "https://example.test/page",
  pageTitle: "Example",
  source: {
    kind: "browser",
    tabId: "tab-1",
    sessionId: "session-1",
    origin: "https://example.test",
    pageUrl: "https://example.test/page",
    pageTitle: "Example",
  },
  capturedAt: 1,
  comment: "this button",
  counts: { elements: 1, regions: 0, strokes: 0 },
  elements: [],
  imageFileName: "crop.png",
  imageHash: "c".repeat(64),
  droppedElementCount: 0,
};

function submission(
  content: JsonContent,
  annotations: ReadonlyArray<BrowserAnnotationRecord>,
): ChatComposerSubmitInput {
  return {
    content,
    files: NO_FILES,
    contentText: "fix the login bug",
    attachments: [],
    settings: PICKED_SETTINGS,
    deliveryPolicy: "auto",
    restartConfirmed: false,
    restore: { content, browserAnnotations: annotations },
  };
}

const INPUT = submission(IMAGE_CONTENT, [ANNOTATION]);
const SECOND_CONTENT = textDoc("then update the tests");
const SECOND_INPUT = submission(SECOND_CONTENT, []);

const SEND_FAILED = "Couldn't send this message.";

interface Deferred {
  readonly resolve: (response: HydrateChatResponse) => void;
  readonly reject: (error: unknown) => void;
}

const hydrates: Deferred[] = [];
const statusMethods: string[][] = [];
const directoryState = vi.hoisted(() => ({ version: "host-version-1" }));

vi.mock("@/hooks/host/use-host-directory-entry", () => ({
  useHostDirectoryEntry: (hostId: string | null) =>
    hostId === "mock-local"
      ? {
          hostId,
          label: "Host chat",
          kind: "remote",
          websocketUrl: "wss://host.example.test/socket",
          version: directoryState.version,
          transportDialability: "dialable",
        }
      : null,
}));

function refusal(code: RpcErrorCode): HostRpcError {
  return new HostRpcError({
    code,
    message: "refused",
    requestId: "req-1",
    method: "epic.hydrateChat",
    fatalDetails: null,
  });
}

interface Props {
  readonly served: boolean;
  readonly held: boolean;
}

type SendRender = RenderHookResult<EvictedChatSend, Props>;

function mount(initial: Props): {
  readonly send: SendRender;
  readonly hold: RenderHookResult<boolean, undefined>;
  readonly page: TeamPageHarness;
} {
  const page = mountTeamPage(poolSource("owner"), {
    "host.status": () => {
      recordNegotiatedHostMethods(CHAT.hostId, statusMethods.shift() ?? []);
      return {
        ready: true,
        hostVersion: directoryState.version,
        protocolVersion: { major: 1, minor: 0 },
        busy: false,
        busySessionCount: 0,
        updateProgress: null,
        busyBreakdown: null,
        updateOperation: null,
        updateTransaction: null,
        storeFormats: null,
        install: null,
        processMemory: null,
        crossHostMessaging: null,
        sessions: null,
        updatesExternallyManaged: null,
        previousExit: null,
        recordsHub: false,
      };
    },
    "epic.hydrateChat": () =>
      new Promise<HydrateChatResponse>((resolve, reject) => {
        hydrates.push({ resolve, reject });
      }),
  });
  act(() => {
    page.auth.applyExternalSession(
      authSessionForUser(SENDER.userId, "evicted-send-test-session"),
    );
  });
  // Outside the hook's tree, so a toast the unmount raises still shows.
  render(<Toaster />);
  const send = renderHook(
    (props: Props) =>
      useEvictedChatSend({
        epicId: CHAT.epicId,
        chatId: CHAT.chatId,
        hostId: CHAT.hostId,
        hostRefuses: false,
        ...props,
      }),
    { wrapper: page.Wrapper, initialProps: initial },
  );
  // A second observer that outlives the first one's unmount.
  const hold = renderHook(() => useChatContinuingOnItsHost(CHAT));
  return { send, hold, page };
}

function answer(index: number, settle: (deferred: Deferred) => void): void {
  const deferred = hydrates.at(index);
  if (deferred === undefined) throw new Error("no hydrate request");
  settle(deferred);
}

function park(
  send: SendRender,
  ...inputs: readonly ChatComposerSubmitInput[]
): void {
  act(() => {
    for (const input of inputs) send.result.current.park(input, SENDER);
  });
}

async function parkAndHydrate(
  send: SendRender,
  ...inputs: readonly ChatComposerSubmitInput[]
): Promise<void> {
  park(send, ...inputs);
  await vi.waitFor(() => expect(hydrates).toHaveLength(1));
  act(() => {
    answer(0, (d) => d.resolve({ outcome: "hydrated" }));
  });
  await vi.waitFor(() => expect(send.result.current.ready).toBe(true));
}

function draftOf(chatId: string) {
  return useComposerDraftStore.getState().drafts[
    chatDraftKey(epic1Chat(chatId))
  ];
}

function take(send: SendRender): readonly ParkedEvictedSend[] {
  let taken: readonly ParkedEvictedSend[] = [];
  act(() => {
    taken = send.result.current.take();
  });
  return taken;
}

function settle(
  send: SendRender,
  parked: ParkedEvictedSend | undefined,
  accepted: boolean,
): void {
  if (parked === undefined) throw new Error("nothing was parked");
  act(() => send.result.current.settle(parked, accepted));
}

/** Whether a parked send still holds the image: a restored draft roots it too. */
function imageRootHeld(): boolean {
  return heldComposerContents().flatMap(blobHashesFromContent).includes(HASH);
}

beforeEach(() => {
  hydrates.length = 0;
  statusMethods.length = 0;
  directoryState.version = "host-version-1";
  useComposerDraftStore.setState({ drafts: {} });
});
afterEach(() => {
  cleanup();
  toast.dismiss();
  disposeAllChatSessions();
  resetNegotiatedManifests();
  __resetComposerContentImageRootsForTests();
});

describe("useEvictedChatSend", () => {
  it("lists parked messages oldest first as full pending rows and asks the host once", async () => {
    const { send } = mount({ served: false, held: false });
    expect(send.result.current.parks).toBe(false);

    park(send, INPUT, SECOND_INPUT);

    const { parked } = send.result.current;
    expect(parked.map((entry) => entry.input)).toEqual([INPUT, SECOND_INPUT]);
    expect(parked[0]?.row).toMatchObject({
      content: INPUT.content,
      attachments: INPUT.attachments,
      sender: SENDER,
      settings: PICKED_SETTINGS,
      restore: INPUT.restore,
      deliveryPolicy: "auto",
    });
    expect(parked[0]?.row.clientActionId).not.toBe(
      parked[1]?.row.clientActionId,
    );
    expect(send.result.current.parks).toBe(true);
    await vi.waitFor(() => expect(hydrates).toHaveLength(1));

    act(() => {
      answer(0, (d) => d.resolve({ outcome: "hydrated" }));
    });
    await vi.waitFor(() => expect(send.result.current.ready).toBe(true));
    expect(hydrates).toHaveLength(1);
  });

  it("hands parked sends over one at a time and keeps the next ready while one is unsettled", async () => {
    const { send, hold } = mount({ served: true, held: true });
    park(send, INPUT, SECOND_INPUT);
    await vi.waitFor(() => expect(hydrates).toHaveLength(1));
    expect(send.result.current.ready).toBe(false);

    act(() => {
      answer(0, (d) => d.resolve({ outcome: "hydrated" }));
    });
    await vi.waitFor(() => expect(send.result.current.ready).toBe(true));

    expect(send.result.current.ready).toBe(true);
    expect(hold.result.current).toBe(true);
    const [first] = take(send);
    expect(first.input).toEqual(INPUT);
    expect(send.result.current.take()).toEqual([]);
    expect(send.result.current.parked.map((entry) => entry.input)).toEqual([
      INPUT,
      SECOND_INPUT,
    ]);
    expect(send.result.current.ready).toBe(true);

    settle(send, first, true);
    const [second] = take(send);
    expect(second.input).toEqual(SECOND_INPUT);
    expect(send.result.current.take()).toEqual([]);
    settle(send, second, true);
    expect(send.result.current.parked).toEqual([]);
  });

  it("roots a parked message's images until it is accepted", async () => {
    const { send } = mount({ served: true, held: true });
    await parkAndHydrate(send, INPUT);
    expect(landingLiveImageRootHashes().has(HASH)).toBe(true);
    expect(imageRootHeld()).toBe(true);

    const [sent] = take(send);
    expect(imageRootHeld()).toBe(true);
    settle(send, sent, true);

    expect(send.result.current.parked).toEqual([]);
    expect(imageRootHeld()).toBe(false);
    expect(landingLiveImageRootHashes().has(HASH)).toBe(false);
    expect(draftOf(CHAT.chatId)).toBeUndefined();
  });

  it("puts a message the session did not accept back in the composer with its annotations and toasts", async () => {
    const { send } = mount({ served: true, held: true });
    await parkAndHydrate(send, INPUT);
    const [sent] = take(send);

    settle(send, sent, false);

    expect(send.result.current.parked).toEqual([]);
    expect(draftOf(CHAT.chatId)?.content).toEqual(INPUT.content);
    expect(draftOf(CHAT.chatId)?.browserAnnotations).toEqual([ANNOTATION]);
    expect(await screen.findByText(SEND_FAILED)).toBeTruthy();
    expect(imageRootHeld()).toBe(false);
  });

  it("leaves a newer draft alone and quotes the message in a retained toast", async () => {
    const { send } = mount({ served: true, held: true });
    await parkAndHydrate(send, INPUT);
    const newer = textDoc("a newer message");
    act(() => {
      useComposerDraftStore.getState().setSnapshot(CHAT, newer, null);
    });
    const [sent] = take(send);

    settle(send, sent, false);

    expect(send.result.current.parked).toEqual([]);
    expect(draftOf(CHAT.chatId)?.content).toEqual(newer);
    expect(draftOf(CHAT.chatId)?.browserAnnotations).toEqual([]);
    expect(
      await screen.findByText(/It was not put back in the composer/),
    ).toBeTruthy();
    expect(screen.getByText(/fix the login bug/)).toBeTruthy();
    expect(screen.queryByText(SEND_FAILED)).toBeNull();
    expect(
      toast
        .getToasts()
        .flatMap((shown) => ("duration" in shown ? [shown.duration] : [])),
    ).toContain(Number.POSITIVE_INFINITY);
    expect(imageRootHeld()).toBe(false);
  });

  it("puts the first of two failed messages back and quotes the second", async () => {
    const { send } = mount({ served: true, held: true });
    await parkAndHydrate(send, INPUT, SECOND_INPUT);
    const [first] = take(send);
    expect(send.result.current.take()).toEqual([]);

    settle(send, first, false);
    const [second] = take(send);
    expect(second.input).toEqual(SECOND_INPUT);
    settle(send, second, false);

    expect(send.result.current.parked).toEqual([]);
    expect(draftOf(CHAT.chatId)?.content).toEqual(INPUT.content);
    expect(
      await screen.findByText(/It was not put back in the composer/),
    ).toBeTruthy();
    expect(screen.getByText(/then update the tests/)).toBeTruthy();
  });

  it.each(["CHAT_EVICTED_UNREACHABLE", "CHAT_EVICTED_HEAD_MOVED"] as const)(
    "puts the text back and toasts once on %s, and keeps parking after the pool stops serving",
    async (code) => {
      const { send } = mount({ served: true, held: true });
      park(send, INPUT);
      await vi.waitFor(() => expect(hydrates).toHaveLength(1));

      act(() => {
        answer(0, (d) => d.reject(refusal(code)));
      });

      expect(await screen.findAllByText(SEND_FAILED)).toHaveLength(1);
      expect(draftOf(CHAT.chatId)?.content).toEqual(INPUT.content);
      expect(send.result.current.parked).toEqual([]);
      expect(imageRootHeld()).toBe(false);

      send.rerender({ served: false, held: false });
      expect(send.result.current.parks).toBe(true);

      park(send, SECOND_INPUT);
      await vi.waitFor(() => expect(hydrates).toHaveLength(2));
      act(() => {
        answer(1, (d) => d.resolve({ outcome: "hydrated" }));
      });
      await vi.waitFor(() => expect(send.result.current.ready).toBe(true));
      const [sent] = take(send);
      expect(send.result.current.parks).toBe(true);
      settle(send, sent, true);
      expect(send.result.current.parks).toBe(false);
    },
  );

  it("puts the text back with the mutation's toast on any other failure, and does not ask first", async () => {
    const { send } = mount({ served: false, held: false });
    park(send, INPUT);
    await vi.waitFor(() => expect(hydrates).toHaveLength(1));

    act(() => {
      answer(0, (d) => d.reject(refusal("RPC_ERROR")));
    });

    expect(await screen.findByText(SEND_FAILED)).toBeTruthy();
    expect(draftOf(CHAT.chatId)?.content).toEqual(INPUT.content);
    expect(send.result.current.parks).toBe(false);
  });

  it("refreshes a known-absent manifest after host upgrade and lets a retry hydrate", async () => {
    recordNegotiatedHostMethods(CHAT.hostId, []);
    statusMethods.push([], ["epic.hydrateChat"]);
    const { send, page } = mount({ served: false, held: false });

    await vi.waitFor(() =>
      expect(page.paramsOf("host.status")).toHaveLength(1),
    );
    expect(hostIdsOf(page, "host.status")).toEqual([CHAT.hostId]);

    park(send, INPUT);
    expect(
      await screen.findByText(
        "This needs a newer Traycer host. Update the host to continue.",
      ),
    ).toBeTruthy();
    expect(send.result.current.parked).toHaveLength(0);
    expect(hydrates).toHaveLength(0);
    expect(draftOf(CHAT.chatId)?.content).toEqual(INPUT.content);
    expect(draftOf(CHAT.chatId)?.browserAnnotations).toEqual([ANNOTATION]);
    expect(imageRootHeld()).toBe(false);

    act(() => useComposerDraftStore.getState().clearDraft(CHAT));
    directoryState.version = "host-version-2";
    send.rerender({ served: false, held: false });
    await vi.waitFor(() =>
      expect(page.paramsOf("host.status")).toHaveLength(2),
    );
    expect(hostIdsOf(page, "host.status")).toEqual([CHAT.hostId, CHAT.hostId]);

    park(send, INPUT);
    await vi.waitFor(() => expect(hydrates).toHaveLength(1));
    expect(send.result.current.parked).toHaveLength(1);
    act(() => {
      answer(0, (deferred) => deferred.resolve({ outcome: "hydrated" }));
    });
    await vi.waitFor(() => expect(send.result.current.ready).toBe(true));
    const [retried] = take(send);
    expect(retried.input).toEqual(INPUT);
    settle(send, retried, true);

    expect(send.result.current.parked).toEqual([]);
    expect(imageRootHeld()).toBe(false);
    expect(draftOf(CHAT.chatId)?.content).toEqual({
      type: "doc",
      content: [{ type: "paragraph" }],
    });
    expect(draftOf(CHAT.chatId)?.browserAnnotations).toEqual([]);
  });

  it("puts every parked message back, the first in the composer, when the page goes away", async () => {
    const { send } = mount({ served: true, held: true });
    park(send, INPUT, SECOND_INPUT);
    await vi.waitFor(() => expect(hydrates).toHaveLength(1));

    act(() => {
      window.dispatchEvent(new Event("pagehide"));
    });

    expect(send.result.current.parked).toEqual([]);
    expect(draftOf(CHAT.chatId)?.content).toEqual(INPUT.content);
    expect(
      await screen.findByText(/It was not put back in the composer/),
    ).toBeTruthy();
    expect(screen.getByText(/then update the tests/)).toBeTruthy();
    expect(imageRootHeld()).toBe(false);
  });

  it("hands the draft back, toasts and releases the hold when the tile closes with a message parked", async () => {
    const { send, hold } = mount({ served: true, held: true });
    await parkAndHydrate(send, INPUT);
    expect(hold.result.current).toBe(true);

    send.unmount();

    expect(draftOf(CHAT.chatId)?.content).toEqual(INPUT.content);
    expect(await screen.findByText(SEND_FAILED)).toBeTruthy();
    expect(imageRootHeld()).toBe(false);
    expect(hold.result.current).toBe(false);
  });

  it("restores a taken send when the tile closes before rebind consent settles", async () => {
    const { send, hold } = mount({ served: true, held: true });
    await parkAndHydrate(send, INPUT);
    const taken = take(send);
    const settleLate = send.result.current.settle;

    send.unmount();

    expect(draftOf(CHAT.chatId)?.content).toEqual(INPUT.content);
    expect(await screen.findByText(SEND_FAILED)).toBeTruthy();
    expect(imageRootHeld()).toBe(false);
    expect(hold.result.current).toBe(false);

    act(() => settleLate(taken[0], true));

    expect(draftOf(CHAT.chatId)?.content).toEqual(INPUT.content);
    expect(imageRootHeld()).toBe(false);
  });

  it("releases the hold once the witness no longer reads the chat at rest", async () => {
    const { send, hold } = mount({ served: true, held: true });
    await parkAndHydrate(send, INPUT);
    expect(hold.result.current).toBe(true);

    send.rerender({ served: false, held: false });

    expect(hold.result.current).toBe(false);
  });

  it("asks first after the host refuses a message on its ack", () => {
    const { send } = mount({ served: false, held: false });
    expect(send.result.current.parks).toBe(false);

    act(() => send.result.current.refuse());

    expect(send.result.current.parks).toBe(true);
  });

  it("hands the parked send back at once when reopening the refused host session throws after hydration", async () => {
    let attempts = 0;
    const handle = getChatSessionRegistry().acquire(
      {
        epicId: CHAT.epicId,
        chatId: CHAT.chatId,
        hostId: CHAT.hostId,
        scopeKey: "scope",
      },
      (epicId, chatId) =>
        createChatSessionStore({
          environment: CHAT_STORE_TEST_ENVIRONMENT,
          hostId: CHAT.hostId,
          servingHostId: CHAT.hostId,
          epicId,
          chatId,
          userId: SENDER.userId,
          streamClientFactory: () => {
            attempts += 1;
            if (attempts > 1) throw new Error("no transport");
            return {
              sendAction: () => undefined,
              close: () => undefined,
              sameTurnSteeringProtocolSupported: () => true,
              draftBlobBridgeSupported: () => true,
              requestTranscriptRange: () => undefined,
              requestResnapshot: () => undefined,
              heldRecordsLine: () => null,
            };
          },
          streamFlushCoordinator: IMMEDIATE_STREAM_FLUSH_COORDINATOR,
          onAuthError: null,
          onProviderAuthError: null,
          wakeTransport: null,
        }),
    );
    handle.store.setState((state) => ({
      connectionStatus: "open",
      fatalClose: null,
      access: { role: "viewer", ownerUserId: "other-user", canAct: false },
      accessVerdict: { kind: "refused", code: "not-owner" },
      accessVerdictEpoch: state.connectionEpoch,
    }));
    expect(
      accessRefusesSend(connectionChatAccessVerdict(handle.store.getState())),
    ).toBe(true);

    const { send, hold } = mount({ served: true, held: false });
    park(send, INPUT);
    await vi.waitFor(() => expect(hydrates).toHaveLength(1));
    expect(send.result.current.parked).toHaveLength(1);

    act(() => {
      answer(0, (d) => d.resolve({ outcome: "hydrated" }));
    });
    await vi.waitFor(() => expect(send.result.current.parked).toEqual([]));

    expect(attempts).toBe(2);
    expect(send.result.current.ready).toBe(false);
    expect(hold.result.current).toBe(false);
    expect(draftOf(CHAT.chatId)?.content).toEqual(INPUT.content);
    expect(draftOf(CHAT.chatId)?.browserAnnotations).toEqual([ANNOTATION]);
    expect(imageRootHeld()).toBe(false);
    expect(await screen.findByText(EVICTED_SEND_FAILED_MESSAGE)).toBeTruthy();
    expect(
      toast.getToasts().map((shown) => ("type" in shown ? shown.type : null)),
    ).toContain("warning");
  });

  describe("when its computer changes owner while the message waits", () => {
    const TEAM_A = { id: "team-a", name: "Team A" };
    const TEAM_B = { id: "team-b", name: "Team B" };

    const LINE = "This computer has a new owner, so your message wasn't sent.";
    const notSent = () =>
      Object.values(useUnsentMessageStore.getState().messages);
    const moves = () =>
      act(() => {
        installHostDirectoryRows([sandboxHostEntry(CHAT.hostId, TEAM_B)]);
      });
    const TYPED_SINCE = textDoc("typed since");
    const QUEUE_EDIT = queueEditStagingKey(
      CHAT.hostId,
      CHAT.epicId,
      CHAT.chatId,
      { queueItemId: "queued", sessionId: "other-pane" },
    );

    beforeEach(() => {
      useUnsentMessageStore.setState(useUnsentMessageStore.getInitialState());
    });
    afterEach(() => {
      useUnsentMessageStore.setState(useUnsentMessageStore.getInitialState());
    });

    it.each([
      { box: "is free", change: () => undefined },
      {
        box: "holds newer text",
        change: () =>
          useComposerDraftStore
            .getState()
            .setSnapshot(epic1Chat(CHAT.chatId), TYPED_SINCE, null),
      },
      {
        box: "has a queued message open",
        change: () => openQueueEditStaging(QUEUE_EDIT),
      },
      {
        box: "has to wait for its account",
        change: () => useAuthStore.setState({ status: "unverified" }),
      },
    ])(
      "stays in the chat as not sent, once, when its box $box",
      async ({ change }) => {
        const { status } = useAuthStore.getState();
        onTestFinished(() => {
          closeQueueEditStaging(QUEUE_EDIT);
          useAuthStore.setState({ status });
        });
        const { send } = mount({ served: true, held: true });
        installHostDirectoryRows([sandboxHostEntry(CHAT.hostId, TEAM_A)]);
        await parkAndHydrate(send, INPUT);
        act(change);
        const box = draftOf(CHAT.chatId)?.content;
        moves();

        expect(take(send)).toEqual([]);
        expect(send.result.current.parked).toEqual([]);
        send.unmount();
        act(() => useAuthStore.setState({ status }));
        expect(notSent()).toMatchObject([
          {
            settings: PICKED_SETTINGS,
            restoreContent: INPUT.content,
            browserAnnotations: [ANNOTATION],
            reason: LINE,
            // This window has no computer of its own, as on a phone.
            sentFromHostId: null,
          },
        ]);
        expect(draftOf(CHAT.chatId)?.content).toEqual(box);
        // The row says why itself.
        expect(
          toast
            .getToasts()
            .filter((shown) => "title" in shown && shown.title === LINE),
        ).toEqual([]);
      },
    );

    it("goes back to its box, as before, when the chat closes under the same owner", async () => {
      const { send } = mount({ served: true, held: true });
      installHostDirectoryRows([sandboxHostEntry(CHAT.hostId, TEAM_A)]);
      await parkAndHydrate(send, INPUT);
      send.unmount();
      expect(draftOf(CHAT.chatId)?.content).toEqual(INPUT.content);
      expect(notSent()).toEqual([]);
    });

    describe("with other settings picked since", () => {
      async function movedAfterPick(
        send: SendRender,
        ...inputs: readonly ChatComposerSubmitInput[]
      ): Promise<void> {
        installHostDirectoryRows([sandboxHostEntry(CHAT.hostId, TEAM_A)]);
        await parkAndHydrate(send, ...inputs);
        act(() => {
          useKeptPicksStore.getState().keep(
            { ...CHAT, userId: SENDER.userId },
            {
              agent: null,
              permissionMode:
                PICKED_SETTINGS.permissionMode === "auto"
                  ? "full_access"
                  : "auto",
            },
            null,
            null,
          );
          installHostDirectoryRows([sandboxHostEntry(CHAT.hostId, TEAM_B)]);
        });
      }

      afterEach(() => useKeptPicksStore.setState({ byChat: {} }));

      it("stays in the chat as not sent, with its own", async () => {
        const { send } = mount({ served: true, held: true });
        await movedAfterPick(send, INPUT);

        expect(take(send)).toEqual([]);
        expect(send.result.current.parked).toEqual([]);
        expect(notSent()).toMatchObject([
          {
            settings: PICKED_SETTINGS,
            restoreContent: INPUT.content,
            browserAnnotations: [ANNOTATION],
          },
        ]);
        expect(draftOf(CHAT.chatId)?.content).not.toEqual(INPUT.content);
      });

      describe("and folders staged at the press", () => {
        const KEY: WorktreeStagingKey = {
          surface: "owner",
          hostId: CHAT.hostId,
          epicId: CHAT.epicId,
          ownerKind: "chat",
          ownerId: CHAT.chatId,
        };
        const folders = (workspacePath: string): WorktreeIntent => ({
          entries: [
            {
              kind: "local",
              workspacePath,
              repoIdentifier: null,
              isPrimary: true,
            },
          ],
        });
        const { setIntent, resetForTests } =
          useWorktreeIntentStagingStore.getState();
        afterEach(resetForTests);

        it.each([
          { picked: "nothing", newer: null },
          { picked: "other folders", newer: folders("/newer") },
        ])(
          "keeps them, with $picked picked for the next message",
          async ({ newer }) => {
            setIntent(KEY, folders("/repo"));
            const { send } = mount({ served: true, held: true });
            await movedAfterPick(send, INPUT);
            if (newer !== null) act(() => setIntent(KEY, newer));

            expect(take(send)).toEqual([]);
            expect(notSent()).toMatchObject([
              { worktreeIntent: folders("/repo") },
            ]);
            expect(readStagedWorktreeIntent(KEY)).toEqual(newer);
          },
        );

        it("keeps with each message the folders it was sent with", async () => {
          installHostDirectoryRows([sandboxHostEntry(CHAT.hostId, TEAM_A)]);
          setIntent(KEY, folders("/first"));
          const { send } = mount({ served: true, held: true });
          await parkAndHydrate(send, INPUT);
          act(() => setIntent(KEY, folders("/second")));
          park(send, SECOND_INPUT);
          act(() => {
            installHostDirectoryRows([sandboxHostEntry(CHAT.hostId, TEAM_B)]);
          });

          expect(take(send)).toEqual([]);
          expect(send.result.current.parked).toEqual([]);
          expect(notSent()).toMatchObject([
            {
              restoreContent: INPUT.content,
              worktreeIntent: folders("/first"),
            },
            {
              restoreContent: SECOND_INPUT.content,
              worktreeIntent: folders("/second"),
            },
          ]);
          expect(readStagedWorktreeIntent(KEY)).toBeNull();
        });

        it("gives them to the first message waiting, not to each", async () => {
          setIntent(KEY, folders("/repo"));
          const { send } = mount({ served: true, held: true });
          await movedAfterPick(send, INPUT, SECOND_INPUT);

          expect(take(send)).toEqual([]);
          expect(notSent().map((message) => message.worktreeIntent)).toEqual([
            folders("/repo"),
            null,
          ]);
        });
      });

      function refuseUnsentWrites() {
        const local = localStorage.setItem.bind(localStorage);
        const full = vi
          .spyOn(Storage.prototype, "setItem")
          .mockImplementation((key, value) => {
            if (key.startsWith(persistKey(STORE_KEYS.unsentMessages)))
              throw new DOMException("full", "QuotaExceededError");
            local(key, value);
          });
        onTestFinished(() => full.mockRestore());
        return full;
      }

      it.each([
        { end: "the chat closes", typed: false },
        { end: "the chat closes", typed: true },
        { end: "the chat can't be opened", typed: false },
        { end: "the chat can't be opened", typed: true },
      ])(
        "shows here as not sent, with its own, when $end and it can't be saved (newer text: $typed)",
        async ({ end, typed }) => {
          const full = refuseUnsentWrites();
          const { send } = mount({ served: true, held: true });
          if (end === "the chat closes") await movedAfterPick(send, INPUT);
          else {
            installHostDirectoryRows([sandboxHostEntry(CHAT.hostId, TEAM_A)]);
            park(send, INPUT);
            await vi.waitFor(() => expect(hydrates).toHaveLength(1));
            moves();
          }
          if (typed)
            act(() =>
              useComposerDraftStore
                .getState()
                .setSnapshot(epic1Chat(CHAT.chatId), TYPED_SINCE, null),
            );
          const box = draftOf(CHAT.chatId)?.content;
          if (end === "the chat closes") send.unmount();
          else act(() => answer(0, (d) => d.reject(refusal("RPC_ERROR"))));

          await vi.waitFor(() =>
            expect(notSent()).toMatchObject([
              {
                settings: PICKED_SETTINGS,
                restoreContent: INPUT.content,
                browserAnnotations: [ANNOTATION],
                reason: LINE,
              },
            ]),
          );
          expect(draftOf(CHAT.chatId)?.content).toEqual(box);
          full.mockRestore();
        },
      );

      it("shows here as not sent when one ahead of it goes back for its files and it can't be saved", async () => {
        const full = refuseUnsentWrites();
        const { send } = mount({ served: true, held: true });
        installHostDirectoryRows([sandboxHostEntryWithoutOwner(CHAT.hostId)]);
        await parkAndHydrate(send, INPUT);
        const [ahead] = take(send);
        installHostDirectoryRows([sandboxHostEntry(CHAT.hostId, TEAM_A)]);
        park(send, SECOND_INPUT);
        moves();
        act(() =>
          send.result.current.returnForFiles(ahead, { kind: "failed" }),
        );

        expect(draftOf(CHAT.chatId)?.content).toEqual(INPUT.content);
        expect(send.result.current.parked).toEqual([]);
        expect(notSent()).toMatchObject([
          { restoreContent: SECOND_INPUT.content, reason: LINE },
        ]);
        full.mockRestore();
      });

      it("keeps waiting, unsent, while that cannot be saved", async () => {
        const full = refuseUnsentWrites();
        const { send } = mount({ served: true, held: true });
        await movedAfterPick(send, INPUT);

        expect(take(send)).toEqual([]);
        expect(send.result.current.parked).toHaveLength(1);
        expect(notSent()).toEqual([]);
        full.mockRestore();
      });
    });

    it("hands it over when the owner is the same", async () => {
      const { send } = mount({ served: true, held: true });
      installHostDirectoryRows([sandboxHostEntry(CHAT.hostId, TEAM_A)]);
      await parkAndHydrate(send, INPUT);
      installHostDirectoryRows([sandboxHostEntry(CHAT.hostId, TEAM_A)]);

      expect(take(send).map((entry) => entry.input)).toEqual([INPUT]);
    });
  });
});
