import { RestoredChatComposerOwner } from "@/components/chat/composer/restored-chat-composer";
import type { BoundRestoredChatDraft } from "@/lib/composer/restored-chat-draft";
import { TestRouterProvider } from "@/__tests__/with-test-router";
import { noteChatCreatedHere } from "@/lib/bots-in-tasks/created-here";
import { expect, onTestFinished } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { isValidElement, type ReactNode } from "react";
import { toast } from "sonner";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { settleProcessHostRpcTierPlan } from "@traycer-clients/shared/host-client/host-rpc-routing";
import { poolEntry } from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { FakeStreamClient } from "@traycer-clients/shared/host-transport/__testing__/fake-stream-client";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import type { ChatStreamCallbacks } from "@traycer-clients/shared/host-transport/chat-stream-client";
import type { CloudChatSummary } from "@traycer/protocol/host/epic/cloud-chat";
import type { ChatSubscribeServerFrame } from "@traycer/protocol/host/agent/gui/subscribe";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type {
  ChatRunSettings,
  ChatSubscribeClientFrame,
} from "@traycer/protocol/host/agent/gui/subscribe";
import type { ChatServing } from "@traycer/protocol/host/chat-serving/index";
import type { HydrateChatResponse } from "@traycer/protocol/host/epic/chat-hydration";
import type { ChatRecordSummaryV17 } from "@traycer/protocol/host/epic/chat-records";
import type { EnvironmentListResponseV11 } from "@traycer/protocol/host/environment/contracts";
import type { ManagedCommand } from "@traycer/protocol/host/managed-command/unary-schemas";
import type { WorktreeFolderIntent } from "@traycer/protocol/host/worktree-schemas";
import {
  hostRpcRegistry,
  type HostRpcRegistry,
} from "@traycer/protocol/host/index";
import { ChatTile } from "@/components/epic-canvas/renderers/chat-tile";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { chatDraftKey } from "@/lib/drafts/chat-draft-address";
import { TabHostProvider } from "@/components/epic-canvas/tab-host-provider";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  installLegendListTestClock,
  installLegendListViewportMetrics,
  settleLegendList,
} from "@/components/chat/__tests__/legend-list-test-environment";
import { setHostHeldImageHashes } from "@/lib/composer/host-held-image-hashes";
import { heldComposerContents } from "@/lib/composer/composer-content-image-roots";
import { blobHashesFromContent } from "@/lib/drafts/draft-write-codec";
import {
  subscribeSentChatMessages,
  type SentChatMessage,
} from "@/components/share-on-x/sent-messages";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { resetFocusedComposerControlsForTests } from "@/lib/commands/composer-controls-registry";
import { PoolArmClient } from "@/hooks/environment/__tests__/arm-pool-test-support";
import { publishEnvironmentArmScope } from "@/hooks/environment/use-environment-arms";
import {
  __getChatSessionRegistryForTests,
  __setChatStreamClientFactoryForTests,
} from "@/lib/registries/chat-session-registry";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import { connectionChatAccessVerdict } from "@/stores/chats/chat-session-store";
import { ChatServingWitnessContext } from "@/lib/chats/chat-serving-witness";
import { PoolChatServingWitness } from "@/lib/chats/pool-chat-serving-witness";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { ListedChat } from "./chat-tile-evicted-send-listed";
import { PaneVisibleHost } from "./chat-tile-evicted-send-pane-visibility";
import { resetEvictedTilePaneVisible } from "./chat-tile-evicted-send-pane-visibility-state";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  mountTestSelectionAuthority,
  type SelectionAuthorityFixture,
} from "@/lib/host/test-support/selection-authority-fixture";
import { useComposerDraftStore } from "@/stores/composer/composer-draft-store";
import { useComposerHarnessMemoryStore } from "@/stores/composer/composer-harness-memory-store";
import { useComposerRunSettingsStore } from "@/stores/composer/composer-run-settings-store";
import { useListedSandboxStatesStore } from "@/stores/sandboxes/listed-sandbox-states-store";
import { useSettingsStore } from "@/stores/settings/settings-store";
import { composerDraftIsEmpty } from "@/hooks/chats/use-initial-chat-handoff-driver";
import { useWokenSandboxStore } from "@/stores/sandboxes/woken-sandbox-store";
import { useWorktreeIntentStagingStore } from "@/stores/worktree/worktree-intent-staging-store";
import { setCourierDetailedView } from "@/stores/courier/courier-detailed-view-store";
import { TestEpicSessionWrapper } from "./test-epic-session";
import {
  createEpicSessionTestHarness,
  type EpicHarnessSeed,
} from "./test-epic-session-harness";
import { listedChatRecord } from "@/stores/epics/open-epic/test-support/lane-session-fixture";

import {
  HOST_ID,
  SAVED_CREATOR_USER_ID,
  TEAM_ENVIRONMENT_OWNER_ID,
  cloudChatListTestState,
  environmentListTestState,
  originSignInTestState,
  hostDirectoryTestState,
  hydrateBoundary,
  layoutPhaseProbe,
  type RunningSandbox,
} from "./chat-tile-evicted-send-mock-state";

export const EPIC_ID = "epic-evicted-send";
export const CHAT_ARTIFACT = {
  id: "chat-1",
  instanceId: "inst-chat-1",
  type: "chat" as const,
  name: "Chat 1",
  hostId: HOST_ID,
};
const VIEW_TAB_ID = "tab-evicted-send";
const RESTORED_DRAFT: BoundRestoredChatDraft = {
  tile: {
    epicId: EPIC_ID,
    chatId: CHAT_ARTIFACT.id,
    viewTabId: VIEW_TAB_ID,
    tileInstanceId: CHAT_ARTIFACT.instanceId,
  },
  hostId: HOST_ID,
  canRetain: () => true,
  mayConfirm: () => true,
  mayEdit: () => true,
  mayKeep: () => true,
};
export const CHAT_ADDRESS = { epicId: EPIC_ID, chatId: CHAT_ARTIFACT.id };
export interface ChatSourceFixture {
  readonly ownerUserId: string;
  readonly starterUserId: string | null;
}

export const TEAM_CREATOR_CHAT_SOURCE: ChatSourceFixture = {
  ownerUserId: TEAM_ENVIRONMENT_OWNER_ID,
  starterUserId: SAVED_CREATOR_USER_ID,
};

export const TEAM_ENVIRONMENT_LIST_RESPONSE = {
  environments: [
    {
      environmentId: TEAM_ENVIRONMENT_OWNER_ID,
      ownerKind: "organization",
      ownerId: "team-1",
      roomId: "room-team-1",
      label: "Team",
      effectiveRole: "owner",
      kind: "team",
      hostCount: 1,
      providerHandle: "team",
    },
  ],
} satisfies EnvironmentListResponseV11;

export type ChatAccessFixture =
  | {
      readonly role: "owner";
      readonly ownerUserId: string;
      readonly canAct: true;
    }
  | {
      readonly role: "viewer";
      readonly ownerUserId: string;
      readonly canAct: false;
    };

export const ADMITTED_SAVED_CREATOR_ACCESS: ChatAccessFixture = {
  role: "owner",
  ownerUserId: TEAM_ENVIRONMENT_OWNER_ID,
  canAct: true,
};
export const POOL_VIEWER_ACCESS: ChatAccessFixture = {
  role: "viewer",
  ownerUserId: TEAM_ENVIRONMENT_OWNER_ID,
  canAct: false,
};
export const HOST_VIEWER_ACCESS: ChatAccessFixture = {
  role: "viewer",
  ownerUserId: TEAM_ENVIRONMENT_OWNER_ID,
  canAct: false,
};
export const HASH = "a".repeat(64);
export const FIRST_TEXT = "fix the login bug";
export const SECOND_TEXT = "then update the tests";
const SETTINGS: ChatRunSettings = {
  ultracode: false,
  harnessId: "claude",
  model: "claude-sonnet",
  permissionMode: "supervised",
  reasoningEffort: "medium",
  serviceTier: null,
  agentMode: "regular",
  profileId: null,
};

/** The settings every opened stream's chat has. Reset for every test. */
export const hostChatSettings: { current: ChatRunSettings } = {
  current: SETTINGS,
};

export function draftOf(text: string): JsonContent {
  return {
    type: "doc",
    content: [
      { type: "paragraph", content: [{ type: "text", text }] },
      {
        type: "paragraph",
        content: [
          {
            type: "imageAttachment",
            attrs: {
              id: "image-1",
              fileName: "screenshot.png",
              b64content: null,
              hash: HASH,
              mimeType: "image/png",
              size: 68,
              byHashEligible: true,
            },
          },
        ],
      },
    ],
  };
}

export function textOnlyDraftOf(text: string): JsonContent {
  return {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text }] }],
  };
}

export function expectRetainedDraftToast(content: string): void {
  const retained = toast
    .getToasts()
    .find(
      (entry) =>
        "title" in entry &&
        "duration" in entry &&
        entry.duration === Number.POSITIVE_INFINITY,
    );
  const title: unknown =
    retained !== undefined && "title" in retained ? retained.title : null;
  if (!isValidElement<{ children: unknown }>(title)) {
    throw new Error("expected retained draft notice content");
  }
  expect(title.props.children).toContain(content);
}

const epicHarness = createEpicSessionTestHarness(EPIC_ID);

const SEED: EpicHarnessSeed = {
  title: "Epic Evicted Send",
  artifactRecords: [],
  chats: [
    listedChatRecord({
      chatId: CHAT_ARTIFACT.id,
      title: CHAT_ARTIFACT.name,
      parentChatId: null,
      ownerUserId: SAVED_CREATOR_USER_ID,
      originHostId: HOST_ID,
      docResident: true,
    }),
  ],
};

type SendFrame = Extract<ChatSubscribeClientFrame, { readonly kind: "send" }>;

interface ChatStream {
  readonly callbacks: ChatStreamCallbacks;
  readonly sent: ChatSubscribeClientFrame[];
}

export const streams: ChatStream[] = [];

export type SnapshotMessage = Extract<
  ChatSubscribeServerFrame,
  { readonly kind: "snapshot" }
>["snapshot"]["chat"]["messages"][number];

/**
 * Messages a test adds to the transcript every opened stream's snapshot
 * carries, after the fixture's earlier message. Reset for every test.
 */
export const snapshotMessages: SnapshotMessage[] = [];

function installChatStreams(): void {
  __setChatStreamClientFactoryForTests((_epicId, _chatId, callbacks) => {
    const sent: ChatSubscribeClientFrame[] = [];
    streams.push({ callbacks, sent });
    return {
      sendAction: (frame) => {
        sent.push(frame);
      },
      sameTurnSteeringProtocolSupported: () => true,
      accessPublicationProtocolSupported: () => true,
      autoPermissionModeProtocolSupported: () => true,
      draftBlobBridgeSupported: () => true,
      requestTranscriptRange: () => undefined,
      requestResnapshot: () => undefined,
      heldRecordsLine: () => null,
      close: () => undefined,
    };
  });
}

export function sendFramesOf(stream: ChatStream): SendFrame[] {
  return stream.sent.filter(
    (frame): frame is SendFrame => frame.kind === "send",
  );
}

export function openStream(
  stream: ChatStream,
  access: ChatAccessFixture,
  managedCommands: readonly ManagedCommand[] | undefined,
  ownerUserId: string,
): void {
  openStreamInTurn(stream, access, {
    managedCommands,
    ownerUserId,
    turn: "settled",
  });
}

type SnapshotFrame = Parameters<ChatStreamCallbacks["onSnapshot"]>[0];

/** `openStream` whose snapshot differs from the fixture's by `differs`. */
export function openStreamWith(
  stream: ChatStream,
  differs: Partial<SnapshotFrame["snapshot"]>,
  access: ChatAccessFixture,
  ownerUserId: string,
): void {
  const { callbacks } = stream;
  openStream(
    {
      ...stream,
      callbacks: {
        ...callbacks,
        onSnapshot: (frame) => {
          callbacks.onSnapshot({
            ...frame,
            snapshot: { ...frame.snapshot, ...differs },
          });
        },
      },
    },
    access,
    undefined,
    ownerUserId,
  );
}

/** `openStream` whose snapshot says a turn is streaming, or idle. */
export function openStreamInTurn(
  stream: ChatStream,
  access: ChatAccessFixture,
  options: {
    readonly managedCommands: readonly ManagedCommand[] | undefined;
    readonly ownerUserId: string;
    readonly turn: "streaming" | "settled";
  },
): void {
  const { managedCommands, ownerUserId, turn } = options;
  if (
    access.role === "owner" &&
    (access.ownerUserId !== ownerUserId ||
      useAuthStore.getState().profile?.userId !== SAVED_CREATOR_USER_ID)
  ) {
    throw new Error("expected live access for the saved creator");
  }
  act(() => {
    // A streaming turn opens after its snapshot, so the session is never
    // idle-and-open between the two, which a hidden tile would catch up on.
    if (turn === "settled") {
      stream.callbacks.onConnectionStatus("open", null, null, null);
    }
    stream.callbacks.onSnapshot({
      kind: "snapshot",
      hasBinaryPayload: false,
      epicId: EPIC_ID,
      chatId: CHAT_ARTIFACT.id,
      snapshot: {
        chat: {
          id: CHAT_ARTIFACT.id,
          parentId: null,
          userId: ownerUserId,
          hostId: HOST_ID,
          title: CHAT_ARTIFACT.name,
          createdAt: 0,
          updatedAt: 0,
          archivedAt: null,
          pinnedUserProviderHandle: null,
          isTitleEditedByUser: false,
          settings: hostChatSettings.current,
          activeSessionChain: null,
          claudePendingWakes: [],
          messages: [
            {
              role: "user",
              messageId: "message-earlier",
              sender: { type: "user", userId: "owner-1" },
              message: {
                kind: "user",
                content: {
                  type: "doc",
                  content: [
                    {
                      type: "paragraph",
                      content: [{ type: "text", text: "An earlier message" }],
                    },
                  ],
                },
                browserAnnotations: [],
              },
              timestamp: 1,
              sessionAnchor: null,
            },
            ...snapshotMessages,
          ],
          events: [],
        },
        access: {
          role: access.role,
          ownerUserId: access.ownerUserId,
          canAct: access.canAct,
        },
        chatRole: { kind: "bot" },
        accessVerdict: access.canAct
          ? { kind: "allowed" }
          : { kind: "refused", code: "not-owner" },
        publication: { kind: "published" },
        queue: { status: "idle", items: [] },
        runStatus: turn === "streaming" ? "running" : "idle",
        activeTurn: null,
        ...(turn === "streaming" ? { turnInProgress: true } : {}),
        pendingApprovals: [],
        pendingInterviews: [],
        pendingRequests: [],
        worktreeBinding: {
          entries: [
            {
              workspacePath: "/Users/test/project",
              mode: "local",
              repoIdentifier: null,
              worktreePath: null,
              branch: "main",
              isPrimary: true,
              isImported: false,
              setupState: "not_required",
              setupTerminalSessionId: null,
              setupExitCode: null,
              setupFailedAt: null,
              createdAt: 1,
              ownedSubmodules: [],
            },
          ],
        },
        missingWorktreePaths: [],
        pendingFileEditApprovals: [],
        accumulatedFileChanges: [],
        managedCommands: [...(managedCommands ?? [])],
        heldUpdates: [],
        portForwards: [],
      },
    });
    if (turn === "streaming") {
      stream.callbacks.onConnectionStatus("open", null, null, null);
    }
  });
}

/**
 * Arms one reconnect of the host's session for the layout phase of the first
 * commit that draws its snapshot as granting access: after that render and
 * before its passive effects, where nothing else can run.
 */
export function armReconnectBetweenGrantingRenderAndEffects(): void {
  layoutPhaseProbe.current = () => {
    const stream = streams.at(1);
    const handle = __getChatSessionRegistryForTests().peek(
      EPIC_ID,
      CHAT_ARTIFACT.id,
      HOST_ID,
    );
    if (stream === undefined || handle === null) return;
    const live = handle.store.getState();
    if (
      !live.snapshotLoaded ||
      live.connectionStatus !== "open" ||
      connectionChatAccessVerdict(live).kind !== "allowed"
    )
      return;
    layoutPhaseProbe.current = null;
    stream.callbacks.onConnectionStatus("reconnecting", null, null, null);
    stream.callbacks.onConnectionStatus("open", null, null, null);
  };
}

export function reconnectBetweenRenderAndEffectsHappened(): boolean {
  return layoutPhaseProbe.current === null;
}

export function acceptMessage(stream: ChatStream, frame: SendFrame): void {
  act(() => {
    stream.callbacks.onMessageAccepted({
      kind: "messageAccepted",
      hasBinaryPayload: false,
      epicId: EPIC_ID,
      chatId: CHAT_ARTIFACT.id,
      message: {
        role: "user",
        messageId: frame.messageId,
        sender: frame.sender,
        message: {
          kind: "user",
          content: frame.content,
          browserAnnotations: frame.browserAnnotations,
        },
        timestamp: 5,
        sessionAnchor: null,
      },
    });
  });
}

interface Hydrate {
  readonly params: unknown;
  readonly resolve: (response: HydrateChatResponse) => void;
  readonly reject: (error: HostRpcError) => void;
}

export const hydrates: Hydrate[] = [];
const sentMessageUnsubscribers: Array<() => void> = [];

export function observeSentMessages(messages: SentChatMessage[]): void {
  sentMessageUnsubscribers.push(
    subscribeSentChatMessages((message) => messages.push(message)),
  );
}

function buildHydrateClient(
  queryClient: QueryClient,
): HostClient<HostRpcRegistry> {
  const messenger = new MockHostMessenger<HostRpcRegistry>({
    registry: hostRpcRegistry,
    requestId: () => `req-hydrate-${String(hydrates.length + 1)}`,
    handlers: {
      "epic.hydrateChat": (params) =>
        new Promise<HydrateChatResponse>((resolve, reject) => {
          hydrates.push({ params, resolve, reject });
        }),
    },
  });
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: createHostQueryInvalidator(queryClient),
    findHostById: (hostId) =>
      hostId === mockLocalHostEntry.hostId ? mockLocalHostEntry : null,
    messenger,
  });
  spine.setRequestContext(
    createRequestContextFixture({ origin: "renderer", bearerToken: "tok-1" }),
  );
  return spine.createRequester(mockLocalHostEntry);
}

function chatStarterRecord(
  ownerUserId: string,
  starterUserId: string | null,
): ChatRecordSummaryV17 {
  return {
    chatId: CHAT_ARTIFACT.id,
    ownerUserId,
    originHostId: HOST_ID,
    title: CHAT_ARTIFACT.name,
    isTitleEditedByUser: false,
    parentChatId: null,
    createdAt: 0,
    updatedAt: 0,
    archived: false,
    archivedAt: null,
    runSettingsSummary: null,
    revision: 1,
    visibility: "private",
    origin: "own",
    docResident: false,
    evicted: false,
    pendingMove: false,
    head: null,
    ...(starterUserId === null ? {} : { starterUserId }),
  };
}

export function cloudChatSummary(input: {
  readonly taskId: string;
  readonly chatId: string;
  readonly ownerUserId: string;
  readonly ownerHostId: string;
  readonly creatorUserId: string | null | undefined;
}): CloudChatSummary {
  const summary = {
    identity: {
      taskId: input.taskId,
      chatId: input.chatId,
      ownerUserId: input.ownerUserId,
    },
    ownerHostId: input.ownerHostId,
    createdAt: 1,
    visibility:
      input.ownerUserId === SAVED_CREATOR_USER_ID
        ? ("private" as const)
        : ("task" as const),
    title: CHAT_ARTIFACT.name,
    isTitleEditedByUser: false,
    parentChatId: null,
    isArchived: false,
    runSettingsSummary: null,
    metadataUpdatedAt: 1,
    headSha256: null,
    publishedAt: null,
    throughRecordSeq: null,
    isOwnedByViewer: input.ownerUserId === SAVED_CREATOR_USER_ID,
  } satisfies Omit<CloudChatSummary, "creatorUserId">;
  return input.creatorUserId === undefined
    ? summary
    : { ...summary, creatorUserId: input.creatorUserId };
}

const AT_REST: ChatServing = {
  ownerHostId: HOST_ID,
  state: "at-rest",
  catchingUp: null,
};

export interface Mounted {
  readonly witnessClient: FakeStreamClient;
  readonly witness: PoolChatServingWitness;
  readonly queryClient: QueryClient;
  /** Where the chat's host connects and is lost; it starts connected. */
  readonly authority: SelectionAuthorityFixture;
}

function mountListedTile(input: {
  readonly source: ChatSourceFixture;
  readonly tabHostId: string;
  readonly evicted: boolean;
  /** The tile's node already names the chat's owner. */
  readonly tagged: boolean;
  readonly frameTile: (tile: ReactNode) => ReactNode;
  /** The app's own computer, which serves it; `null` leaves the chat's host to. */
  readonly ownComputer: string | null;
}): Mounted {
  const { source, tabHostId, evicted, tagged, frameTile, ownComputer } = input;
  const authority = mountTestSelectionAuthority({
    hosts: [
      { hostId: HOST_ID, kind: "remote", teamOwned: false, route: "relay" },
      ...(ownComputer === null
        ? []
        : [
            {
              hostId: ownComputer,
              kind: "local" as const,
              teamOwned: false,
              route: "direct" as const,
            },
          ]),
    ],
    localHostId: ownComputer,
    readyComputers: ownComputer === null ? [HOST_ID] : [ownComputer, HOST_ID],
  });
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  hydrateBoundary.client = buildHydrateClient(queryClient);
  const witnessClient = new FakeStreamClient(true);
  const witness = new PoolChatServingWitness();
  witness.setStreamClient(witnessClient, null);
  render(
    <TestRouterProvider>
      <QueryClientProvider client={queryClient}>
        <RunnerHostProvider
          runnerHost={
            new MockRunnerHost({
              signInUrl: "https://example.com",
              authnBaseUrl: "https://auth.example.com",
              localHost: null,
              hosts: [],
              workspaceFolderPickerPaths: undefined,
              hasLocalHost: undefined,
              traycerCli: undefined,
            })
          }
        >
          <TooltipProvider>
            <ChatServingWitnessContext.Provider value={witness}>
              <TestEpicSessionWrapper epicId={EPIC_ID}>
                <ListedChat
                  evicted={evicted}
                  chatId={CHAT_ARTIFACT.id}
                  record={chatStarterRecord(
                    source.ownerUserId,
                    source.starterUserId,
                  )}
                >
                  <TabHostProvider hostId={tabHostId}>
                    <PaneVisibleHost>
                      {frameTile(
                        <ChatTile
                          node={{
                            ...CHAT_ARTIFACT,
                            hostId: tabHostId,
                            ...(tagged
                              ? { ownerUserId: source.ownerUserId }
                              : {}),
                          }}
                          viewTabId={VIEW_TAB_ID}
                          tileId="pane-evicted-send"
                          isActive
                        />,
                      )}
                    </PaneVisibleHost>
                  </TabHostProvider>
                </ListedChat>
              </TestEpicSessionWrapper>
            </ChatServingWitnessContext.Provider>
          </TooltipProvider>
        </RunnerHostProvider>
      </QueryClientProvider>
    </TestRouterProvider>,
  );
  return { witnessClient, witness, queryClient, authority };
}

function unframed(tile: ReactNode): ReactNode {
  return tile;
}

/**
 * `mountTaggedOnThePool` in a window started again, whose message box holds
 * the draft of this chat on this computer until the chat takes it. jsdom
 * measures that window's dock as tall as the pane, so the transcript draws no
 * rows. Answers the message box; the chat's copy has not come yet.
 */
export async function mountRestoredOnThePool(
  source: ChatSourceFixture,
): Promise<HTMLElement> {
  mountListedTile({
    source,
    tabHostId: HOST_ID,
    evicted: true,
    tagged: true,
    frameTile: (tile) => (
      <RestoredChatComposerOwner
        binding={RESTORED_DRAFT}
        showPending
        liveRouteMatches
        livePresented
        maySettle
        liveReadOnly={false}
        composing={false}
      >
        {tile}
      </RestoredChatComposerOwner>
    ),
    ownComputer: null,
  });
  const box = await screen.findByTestId("composer-editor");
  await waitFor(() => expect(streams).toHaveLength(1));
  return box;
}

export function mountOnThePool(
  access: ChatAccessFixture,
  source: ChatSourceFixture,
): Promise<Mounted> {
  return mountOnThePoolBoundTo(HOST_ID, access, source);
}

/** `mountOnThePool` with a server that never says where the chat is served. */
export async function mountOnThePoolUnanswered(
  access: ChatAccessFixture,
  source: ChatSourceFixture,
): Promise<Mounted> {
  const mounted = mountListedTile({
    source,
    tabHostId: HOST_ID,
    evicted: true,
    tagged: false,
    frameTile: unframed,
    ownComputer: null,
  });
  await openFirstStream(access, source);
  return mounted;
}

/** The chat open on its own host, whose list says that it has the records. */
export async function mountOnItsHost(
  access: ChatAccessFixture,
  source: ChatSourceFixture,
): Promise<Mounted> {
  const mounted = mountListedTile({
    source,
    tabHostId: HOST_ID,
    evicted: false,
    tagged: false,
    frameTile: unframed,
    ownComputer: null,
  });
  await openFirstStream(access, source);
  expect(sessionPeers()).toEqual([HOST_ID]);
  return mounted;
}

/** The chat asked for on its own host, which has not answered yet. */
export async function mountAskingItsHost(
  source: ChatSourceFixture,
  ownComputer: string | null,
): Promise<Mounted> {
  const mounted = mountListedTile({
    source,
    tabHostId: HOST_ID,
    evicted: false,
    tagged: true,
    frameTile: unframed,
    ownComputer,
  });
  await waitFor(() => {
    expect(streams).toHaveLength(1);
  });
  expect(sessionPeers()).toEqual([HOST_ID]);
  return mounted;
}

/** The host cannot open the chat now; the session goes on asking it. */
export function refuseForNow(stream: ChatStream, code: string): void {
  act(() => {
    stream.callbacks.onConnectionStatus(
      "reconnecting",
      null,
      {
        code,
        reason: `${code}: test host refusal`,
        incompatibleMethods: null,
        upgradeGuidance: null,
        retryable: true,
      },
      null,
    );
  });
}

/** The task's list says that the chat's host has dropped it, or no longer. */
export async function listSaysDropped(dropped: boolean): Promise<void> {
  const task = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (task === null) throw new Error("expected the open task");
  act(() => {
    task.store
      .getState()
      .applyChatRecordEvictions([
        { chatId: CHAT_ARTIFACT.id, evicted: dropped },
      ]);
  });
  await settleLegendList();
  expect(task.store.getState().evictedChatIds.has(CHAT_ARTIFACT.id)).toBe(
    dropped,
  );
}

async function openFirstStream(
  access: ChatAccessFixture,
  source: ChatSourceFixture,
): Promise<void> {
  await answerFirstStream(access, source);
  await waitFor(() => {
    expect(screen.getByText("An earlier message")).not.toBeNull();
  });
}

async function answerFirstStream(
  access: ChatAccessFixture,
  source: ChatSourceFixture,
): Promise<void> {
  await waitFor(() => {
    expect(streams).toHaveLength(1);
  });
  openStream(
    streams[0],
    { ...access, ownerUserId: source.ownerUserId },
    undefined,
    source.ownerUserId,
  );
}

/** Who serves each chat session the app holds, in the order they were opened. */
export function sessionPeers(): Array<string | undefined> {
  return __getChatSessionRegistryForTests()
    .listHandles()
    .map((handle) => handle.servingHostId);
}

/** The server's word on where the chat is served. */
export function serverSays(mounted: Mounted, serving: ChatServing): void {
  act(() => {
    mounted.witnessClient.sessions[0]?.emit(
      { kind: "serving", hasBinaryPayload: false, serving },
      null,
    );
  });
}

/** The tile's bound host is `tabHostId`: its node and its tab both carry it. */
export async function mountOnThePoolBoundTo(
  tabHostId: string,
  access: ChatAccessFixture,
  source: ChatSourceFixture,
): Promise<Mounted> {
  return mountOnTheCopy(
    mountListedTile({
      source,
      tabHostId,
      evicted: true,
      tagged: false,
      frameTile: unframed,
      ownComputer: null,
    }),
    { tabHostId, access, source },
  );
}

/**
 * `mountOnThePool` with the owner already on the tile's node, as the app keeps
 * it once the tile has opened the copy. The task's list can then be replaced
 * without the tile forgetting whose copy it reads.
 */
export function mountTaggedOnThePool(
  access: ChatAccessFixture,
  source: ChatSourceFixture,
): Promise<Mounted> {
  return mountOnTheCopy(
    mountListedTile({
      source,
      tabHostId: HOST_ID,
      evicted: true,
      tagged: true,
      frameTile: unframed,
      ownComputer: null,
    }),
    { tabHostId: HOST_ID, access, source },
  );
}

async function mountOnTheCopy(
  mounted: Mounted,
  input: {
    readonly tabHostId: string;
    readonly access: ChatAccessFixture;
    readonly source: ChatSourceFixture;
  },
): Promise<Mounted> {
  const { tabHostId, access, source } = input;
  // A tile bound to Traycer cloud has no computer to watch: it reads the chat
  // from the cloud without the serving witness.
  if (tabHostId !== POOL_HOST_ID) {
    await waitFor(() => {
      expect(mounted.witnessClient.sessions).toHaveLength(1);
    });
    serverSays(mounted, AT_REST);
  }
  await openFirstStream(access, source);
  return mounted;
}

export function putInComposer(text: string): void {
  act(() => {
    useComposerDraftStore
      .getState()
      .replaceDraft(CHAT_ADDRESS, draftOf(text), null);
  });
}

export function stageRebind(): void {
  const entry: WorktreeFolderIntent = {
    kind: "import",
    workspacePath: "/Users/test/project",
    repoIdentifier: null,
    isPrimary: true,
    worktreePath: "/worktrees/consent-test",
  };
  useWorktreeIntentStagingStore.getState().stageIntent(
    {
      surface: "owner",
      hostId: HOST_ID,
      epicId: EPIC_ID,
      ownerKind: "chat",
      ownerId: CHAT_ARTIFACT.id,
    },
    { entries: [entry] },
  );
}

export function runningShell(): ManagedCommand {
  return {
    id: "shell-consent-test",
    monitoring: false,
    description: "watch",
    command: "npm run dev",
    cwd: "/Users/test/project/apps",
    cadence: null,
    status: { state: "running", pid: 42, startedAtMs: 1 },
    chatId: CHAT_ARTIFACT.id,
    relaunchOnHostRestart: false,
    createdAtMs: 1,
    updatedAtMs: 1,
  };
}

export function clickSend(): void {
  const button = screen.getByRole("button", { name: "Send" });
  if (!(button instanceof HTMLButtonElement)) {
    throw new Error("expected the send button");
  }
  expect(button.disabled).toBe(false);
  fireEvent.click(button);
}

/** The chat's host closes the session it opened after the hydrate, for good. */
export function closeForGood(code: "CHAT_OPEN_FAILED" | "FORBIDDEN"): void {
  closeStreamForGood(streams[1], code);
}

export function closeStreamForGood(
  stream: ChatStream,
  code: "CHAT_OPEN_FAILED" | "FORBIDDEN",
): void {
  act(() => {
    stream.callbacks.onConnectionStatus(
      "closed",
      {
        kind: "fatalError",
        details: {
          code,
          reason: "host refused to open this chat",
          incompatibleMethods: null,
          upgradeGuidance: null,
          retryable: false,
        },
        signInVerdict: null,
      },
      null,
      null,
    );
  });
}

export async function answerHydrate(index: number): Promise<void> {
  await waitFor(() => {
    expect(hydrates.length).toBeGreaterThan(index);
  });
  act(() => {
    hydrates[index]?.resolve({ outcome: "hydrated" });
  });
}

export async function failHydrate(index: number): Promise<void> {
  await waitFor(() => {
    expect(hydrates.length).toBeGreaterThan(index);
  });
  act(() => {
    hydrates[index]?.reject(
      new HostRpcError({
        code: "CHAT_EVICTED_UNREACHABLE",
        message: "The host could not reach the chat's cloud copy.",
        requestId: `req-hydrate-${String(index + 1)}`,
        method: "epic.hydrateChat",
        fatalDetails: null,
      }),
    );
  });
}

/** Retained-draft notices on screen: a message the composer could not take back. */
export function retainedToasts() {
  return toast
    .getToasts()
    .filter(
      (entry) =>
        "duration" in entry && entry.duration === Number.POSITIVE_INFINITY,
    );
}

/**
 * The marks of messages the host has not accepted yet: a transcript row whose
 * header reads "<sender> - Sending" (its hidden announcement is not counted),
 * and, in a bot's conversation, the thin bar over a bubble drawn fainter
 * because the host does not have its message.
 */
export function pendingRows(): HTMLElement[] {
  return [
    ...screen.queryAllByText(/ - Sending$/),
    ...screen
      .queryAllByTestId("courier-sending-bar")
      .filter(
        (bar) =>
          bar.parentElement?.querySelector(
            "[data-courier-stamp-body].opacity-55",
          ) !== null,
      ),
  ];
}

export function rowsWithText(text: string): HTMLElement[] {
  return screen.queryAllByText(text);
}

export function imageRootHeld(): boolean {
  return heldComposerContents().flatMap(blobHashesFromContent).includes(HASH);
}

export function textInContent(content: JsonContent): string {
  if (content.type === "text") return content.text ?? "";
  return content.content?.map(textInContent).join("") ?? "";
}

/** The pool's arm for the chats of the viewer's team, which has not answered. */
export function publishTeamChatArm(): PoolArmClient {
  const client = new PoolArmClient();
  publishEnvironmentArmScope(
    {
      poolHostId: poolEntry.hostId,
      client,
      viewerId: SAVED_CREATOR_USER_ID,
      environmentIds: [TEAM_ENVIRONMENT_OWNER_ID],
      environmentIdByTeamId: new Map([["team-1", TEAM_ENVIRONMENT_OWNER_ID]]),
      supported: new Set(["environment.chats.subscribe"]),
    },
    false,
  );
  return client;
}

export function settleEvictedSendHostTier(): void {
  settleProcessHostRpcTierPlan(poolEntry);
}

export function resetEvictedSendFixture(): void {
  // The person made the fixture bot in this window, so it is open, and a
  // conversation, before its host states a kind.
  noteChatCreatedHere(CHAT_ARTIFACT.id);
  installLegendListViewportMetrics();
  installLegendListTestClock();
  // The chat is a bot's, which draws as a conversation (the Courier skin).
  // That view's end-aligned list does not draw a row appended after mount
  // under jsdom's layout. These files are about the parked send's delivery,
  // so they read it in the Detailed view, which draws the same rows. The
  // conversation's hand-off of the parked row is read at the renderer by
  // `chat-tile-evicted-send-bubble.test.tsx`, and drawn in Chrome by
  // `browser-tests/chat-send-courier-pending.spec.ts`.
  setCourierDetailedView(CHAT_ARTIFACT.id, true);
  publishEnvironmentArmScope(null, false);
  window.localStorage.clear();
  useAuthStore.setState({
    status: "signed-in",
    profile: {
      userId: SAVED_CREATOR_USER_ID,
      userName: "Owner",
      email: "owner@example.com",
    },
    contextMetadata: { userId: SAVED_CREATOR_USER_ID, username: "Owner" },
  });
  environmentListTestState.data = TEAM_ENVIRONMENT_LIST_RESPONSE;
  originSignInTestState.userId = SAVED_CREATOR_USER_ID;
  originSignInTestState.generation = 0;
  originSignInTestState.listeners.clear();
  cloudChatListTestState.data = undefined;
  cloudChatListTestState.requestCount = 0;
  hostDirectoryTestState.teamSandboxForCurrentChat = false;
  hostDirectoryTestState.runningSandbox = null;
  hostDirectoryTestState.listAnswers = false;
  useListedSandboxStatesStore.setState({ byHostId: null });
  useComposerDraftStore.setState({ drafts: {} });
  useComposerRunSettingsStore.getState().resetForTests();
  useComposerHarnessMemoryStore.getState().resetForTests();
  useSettingsStore.setState({
    defaultSelection: {
      harnessId: "claude",
      modelSlug: "claude-sonnet",
      profileId: null,
    },
  });
  resetFocusedComposerControlsForTests();
  // The image's bytes are already on the chat's host, so its hash goes bare.
  setHostHeldImageHashes(CHAT_ARTIFACT.id, null, [HASH]);
  resetEvictedTilePaneVisible();
  layoutPhaseProbe.current = null;
  streams.length = 0;
  snapshotMessages.length = 0;
  hostChatSettings.current = SETTINGS;
  hydrates.length = 0;
  installChatStreams();
  epicHarness.install(SEED, "editor");
}

export function teardownEvictedSendFixture(): void {
  for (const unsubscribe of sentMessageUnsubscribers.splice(0)) unsubscribe();
  cleanup();
  publishEnvironmentArmScope(null, false);
  toast.dismiss();
  __setChatStreamClientFactoryForTests(null);
  __getChatSessionRegistryForTests().disposeAll();
  epicHarness.teardown();
  __getOpenEpicRegistryForTests().disposeAll();
  resetFocusedComposerControlsForTests();
  setHostHeldImageHashes(CHAT_ARTIFACT.id, null, []);
  hydrateBoundary.client = null;
}

export interface HostCase {
  readonly host: string;
  readonly sandbox: RunningSandbox | null;
  readonly source: ChatSourceFixture;
}

export const COMPUTER: HostCase = {
  host: "computer",
  sandbox: null,
  source: TEAM_CREATOR_CHAT_SOURCE,
};
export const PERSONAL_SANDBOX: HostCase = {
  host: "personal sandbox",
  sandbox: "personal",
  source: {
    ownerUserId: SAVED_CREATOR_USER_ID,
    starterUserId: SAVED_CREATOR_USER_ID,
  },
};
export const TEAM_SANDBOX: HostCase = {
  host: "team's sandbox",
  sandbox: "team",
  source: TEAM_CREATOR_CHAT_SOURCE,
};
export const SANDBOXES: readonly HostCase[] = [PERSONAL_SANDBOX, TEAM_SANDBOX];
export const HOSTS: readonly HostCase[] = [COMPUTER, ...SANDBOXES];

export function runsOn({ sandbox }: HostCase): void {
  hostDirectoryTestState.runningSandbox = sandbox;
  hostDirectoryTestState.teamSandboxForCurrentChat = sandbox === "team";
}

/** The app's list of sandboxes has the one it saw waking. */
export function justWoke(): void {
  hostDirectoryTestState.teamSandboxForCurrentChat = true;
  useWokenSandboxStore.setState({
    byHostId: { [HOST_ID]: { awakeAt: Date.now(), reached: true } },
  });
  onTestFinished(() => {
    useWokenSandboxStore.setState({ byHostId: {} });
  });
}

export const HOST_ONLY_TEXT = "Only the host has this";
/** A message in the host's copy of the chat and not in the cloud's. */
export const HOST_ONLY_MESSAGE: SnapshotMessage = {
  role: "user",
  messageId: "message-host-only",
  sender: { type: "user", userId: SAVED_CREATOR_USER_ID },
  message: {
    kind: "user",
    content: textOnlyDraftOf(HOST_ONLY_TEXT),
    browserAnnotations: [],
  },
  timestamp: 2,
  sessionAnchor: null,
};

/**
 * A message held over the copy, and the host's session for it just opened:
 * the host has brought the chat's records back and has sent no snapshot.
 */
export async function holdUntilTheHostsSessionOpens(
  hostCase: HostCase,
  mount: typeof mountOnThePoolUnanswered,
): Promise<Mounted> {
  runsOn(hostCase);
  const mounted = await mount(POOL_VIEWER_ACCESS, hostCase.source);
  putInComposer(FIRST_TEXT);
  clickSend();
  await waitFor(() => {
    expect(pendingRows()).toHaveLength(1);
  });
  await answerHydrate(0);
  await waitFor(() => {
    expect(streams).toHaveLength(2);
  });
  return mounted;
}

const SEND_FAILED = "Couldn't send this message.";

/** The message is back in the draft, said once, and never went out. */
export async function expectHandedBack(): Promise<void> {
  await waitFor(() => {
    expect(pendingRows()).toHaveLength(0);
    expect(toast.getToasts().length).toBeGreaterThan(0);
  });
  await settleLegendList();
  expect(
    toast.getToasts().map((shown) => ("title" in shown ? shown.title : null)),
  ).toEqual([SEND_FAILED]);
  expect(
    useComposerDraftStore.getState().drafts[chatDraftKey(CHAT_ADDRESS)]
      ?.content,
  ).toEqual(draftOf(FIRST_TEXT));
  expect(streams.flatMap(sendFramesOf)).toEqual([]);
}

export function expectOpenBox(): void {
  expect(screen.getAllByTestId("composer-editor")).toHaveLength(1);
  expect(screen.getByRole("button", { name: "Send" })).not.toBeNull();
}

/** The host refuses the chat, and the cloud's copy of it is on screen. */
export async function mountRefused(
  source: ChatSourceFixture,
  ownComputer: string | null,
): Promise<void> {
  await mountAskingItsHost(source, ownComputer);
  refuseForNow(streams[0], "CHAT_OPEN_FAILED");
  await waitFor(() => expect(streams).toHaveLength(2));
  openStream(
    streams[1],
    { ...POOL_VIEWER_ACCESS, ownerUserId: source.ownerUserId },
    undefined,
    source.ownerUserId,
  );
  await settleLegendList();
  expect(screen.getByText("An earlier message")).not.toBeNull();
}

/** The person writes FIRST_TEXT and presses Send. */
export async function sendFirstText(): Promise<void> {
  putInComposer(FIRST_TEXT);
  await settleLegendList();
  clickSend();
}

/** One message waits for the host: not sent, not given back. */
export async function expectMessageHeld(): Promise<void> {
  await settleLegendList();
  expect(pendingRows()).toHaveLength(1);
  expect(composerDraftIsEmpty(CHAT_ADDRESS)).toBe(true);
  expect(toast.getToasts()).toHaveLength(0);
  expect(streams.flatMap(sendFramesOf)).toEqual([]);
}

/** The host refuses the chat, and drops its records after. */
async function refusedThenDropped(source: ChatSourceFixture): Promise<void> {
  await mountRefused(source, null);
  refuseForNow(streams[0], "CHAT_EVICTED_UNREACHABLE");
  await listSaysDropped(true);
  await sendFirstText();
}

/** The message waits for the host, which refuses the chat meanwhile. */
async function refusedWhileAsked(source: ChatSourceFixture): Promise<void> {
  await mountTaggedOnThePool(POOL_VIEWER_ACCESS, source);
  await sendFirstText();
  await listSaysDropped(false);
  await waitFor(() => expect(streams).toHaveLength(2));
  refuseForNow(streams[1], "CHAT_EVICTED_UNREACHABLE");
}

/** Every host, refusing the chat before the send and before the hydrate. */
export const REFUSALS_BEFORE_A_NEW_ATTEMPT = HOSTS.flatMap((hostCase) => [
  { ...hostCase, order: "before the send", refuse: refusedThenDropped },
  { ...hostCase, order: "before the hydrate", refuse: refusedWhileAsked },
]);

/** The host has the chat again, and the message waits for the new attempt. */
export async function holdForANewAttempt(
  hostCase: (typeof REFUSALS_BEFORE_A_NEW_ATTEMPT)[number],
): Promise<void> {
  runsOn(hostCase);
  await hostCase.refuse(hostCase.source);
  await answerHydrate(0);
  await waitFor(() => expect(streams).toHaveLength(3));
  await expectMessageHeld();
}
