import type { Chat } from "@traycer/protocol/persistence/epic/schemas";
import { getChatSessionRegistry } from "@/lib/registries/chat-session-registry";
import { cloudChatQueryKeys } from "@/lib/query-keys/cloud-chat-query-keys";
import { hostQueryKeys } from "@/lib/query-keys";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";
import { DRAFT_MESSAGE } from "./deleted-thread-probe";
import {
  parseTileRef,
  serializeTileRef,
} from "@/stores/epics/canvas/tile-schema";
import { useEffect, useMemo, type ReactNode } from "react";
import { TabGroupView } from "@/components/epic-canvas/canvas/tab-group-view";
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";
import { accumulateEvent } from "@traycer/protocol/host/agent/gui/agent-runtime-accumulator";
import type { ChatRequest } from "@traycer/protocol/host/agent/gui/subscribe";
import {
  choiceField,
  inputRequest,
  questionInput,
  stampOf,
} from "@/stores/chats/__tests__/request-test-support";
import {
  selectInterviewDraft,
  useInterviewDraftStore,
} from "@/stores/composer/interview-draft-store";
import { useRequestDraftStore } from "@/stores/composer/request-drafts";
import {
  selectComposerDraft,
  useComposerDraftStore,
} from "@/stores/composer/composer-draft-store";
import { makePublishedChatTileRef } from "@/stores/epics/canvas/tile-schema/published-chat-tile";
import { collectPanes } from "@/stores/epics/canvas/tile-tree";
import { recordNegotiatedHostMethods } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { EpicSessionHostClientContext } from "@/lib/registries/epic-session-registry";
import { HeldChatDeletions } from "@/hooks/chats/use-held-chat-deletions";
import { listenForOwnChatDeletions } from "@/hooks/chats/deleted-chat-tile-observer";
import { useEpicDeleteChat } from "@/hooks/epic/use-epic-chat-mutations";
import { createRoot } from "react-dom/client";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterContextProvider,
} from "@tanstack/react-router";
import type { ChatStreamCallbacks } from "@traycer-clients/shared/host-transport/chat-stream-client";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import { createRendererContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { MobileEpicTileView } from "@/components/epic-canvas/mobile/mobile-epic-tile-view";
import { selectMobileTile } from "@/components/epic-canvas/mobile/mobile-tile-selection";
import { SnapshotLoadingProvider } from "@/components/epic-canvas/snapshots/snapshot-loading-context";
import { renderHostedChatSurfaceBody } from "@/components/epic-canvas/surface-host/hosted-chat-surface-body";
import { StableTileSurfaceHost } from "@/components/epic-canvas/surface-host/stable-tile-surface-host";
import { TabHostProvider } from "@/components/epic-canvas/tab-host-provider";
import { useHostBinding } from "@/lib/host";
import {
  EpicSessionContext,
  getOpenEpicRegistry,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import {
  setMobileApp,
  setMobileAppPlatform,
  setPhoneLayoutOnly,
} from "@/lib/mobile-app";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useSettingsStore } from "@/stores/settings/settings-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import type { EpicCanvasTileRef } from "@/stores/epics/canvas/types";
import { useSideTabStripStore } from "@/stores/layout/side-tab-strip-store";
import { useTabsStore } from "@/stores/tabs/store";
import { openStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";
import { silentLaneFactories } from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import type {
  ArtifactProjection,
  ChatProjection,
} from "@/stores/epics/open-epic/types";
import { __setChatStreamClientFactoryForTests } from "@/lib/registries/chat-session-registry";
import { FixtureProviders } from "./chat-tree-fixture-providers";
import {
  createFixtureMessengerFactory,
  fixtureTreeSlice,
} from "./chat-tree-fixture-session";
import { QUESTION } from "./chat-interview-fixture";
import { setCourierDetailedView } from "@/stores/courier/courier-detailed-view-store";
import { bubbleReply } from "./courier-bubble-reply";
import { ThemeProvider } from "@/providers/theme-provider";
import "@/lib/theme-applier";
import "@/index.css";
import "../../../../mobile/src/web/index.native.css";
import { createPageQueryClient } from "./page-query-client";

const EPIC_ID = "thread-path-phone-epic";
const HOST_ID = "thread-path-phone-host";
const OWNER_ID = "thread-path-phone-owner";
const TAB_ID = "thread-path-phone-tab";
const BOT_ID = "phone-bot";
const A_ID = "ancestor-a";
const X_ID = "ancestor-x";
const DOCS_BOT_ID = "docs-bot";
const SPEC_ID = "release-plan";
const T_ID = "thread-t";
const INSTANCE_IDS = [
  "bot-instance",
  "a-instance",
  "x-instance",
  "t-instance",
] as const;

/**
 * A THREAD STARTED INSIDE A THREAD, in the real phone tile.
 *
 * By default the bot "Phone bot", "Ancestor A" started from it, "Ancestor X"
 * started from A, and "Nested thread T" started from X, in front; the bot's
 * and A's tabs are open behind it. `?snapshotOwner=other` has T's session say
 * T is someone else's. `?path=N` makes T a thread at level N of the bot
 * "Release helper" instead, each thread above it started from the one before,
 * with the mockups' titles, or long ones under `?long=1`; `?archived=1`
 * archives the second thread from the top. `?picks=1` adds a second bot,
 * "Docs bot", and a spec, "Release plan", neither open in a tab. `?theme=dark`
 * draws it dark and `?dir=rtl` right to left.
 */
const PARAMS = new URLSearchParams(window.location.search);
const DESKTOP = PARAMS.has("deletions");
const AWAY = DESKTOP && PARAMS.has("away");
const PATH_PARAM = PARAMS.get("path");
const PATH_LEVEL =
  PATH_PARAM === null ? null : Math.max(2, Math.floor(Number(PATH_PARAM)));
const LONG_TITLES = PARAMS.get("long") === "1";
const ARCHIVED = PARAMS.get("archived") === "1";
if (PARAMS.get("theme") === "dark") {
  useSettingsStore.getState().setTheme("dark");
}
if (PARAMS.get("dir") === "rtl") document.documentElement.dir = "rtl";

/** When the chats were started and T was answered: a fixed afternoon. */
const STARTED_AT = Date.parse("2026-12-20T12:30:00Z");

const queryClient = createPageQueryClient();

const session = openStoreForTest({
  epicId: EPIC_ID,
  userId: OWNER_ID,
  factories: silentLaneFactories(),
  writeCommand: null,
});
handleHostIds.set(session, HOST_ID);
getOpenEpicRegistry().acquire(EPIC_ID, () => session);

function chat(
  id: string,
  title: string,
  overrides: Partial<ChatProjection>,
): ChatProjection {
  return {
    id,
    title,
    parentId: null,
    createdAt: STARTED_AT,
    updatedAt: STARTED_AT,
    userId: OWNER_ID,
    ownedByViewer: true,
    hostId: HOST_ID,
    isTitleEditedByUser: false,
    docResident: false,
    pendingMove: false,
    archivedAt: null,
    settings: null,
    ...overrides,
  };
}

const PATH_TITLES = [
  "When can the billing rollout start?",
  "Rollback steps for the payment worker",
  "Who signs off the rollback before Tuesday's release window?",
  "Draft the note to the on-call team about pausing the payment queue",
  "Check the payment queue drained before the rollback",
];
const LONG_PATH_TITLES = [
  "When can the billing rollout start, given the invoices index still has to finish building first?",
  "Rollback steps for the payment worker, including replaying the paused jobs and checking for double charges",
  "Who signs off the rollback before Tuesday's release window, and who stands in if they are away?",
  "Draft the note to the on-call team about pausing the payment queue during Tuesday's release window",
  "Check the payment queue drained before the rollback starts and nothing was charged twice",
];

/** The title of the thread at `level` of `?path`, 1 being the bot's own. */
function pathTitle(level: number): string {
  const titles = LONG_TITLES ? LONG_PATH_TITLES : PATH_TITLES;
  return titles[(level - 1) % titles.length];
}

/** The id of the thread at `level` of `?path`: A's at 1. */
function pathId(level: number): string {
  return level === 1 ? A_ID : `level-${String(level)}`;
}

/** The threads above T under `?path`, from the bot's own down. */
function pathAbove(level: number): ReadonlyArray<ChatProjection> {
  return Array.from({ length: level - 1 }, (_unused, index) =>
    chat(pathId(index + 1), pathTitle(index + 1), {
      parentId: BOT_ID,
      chatKind: "thread",
      threadOf: BOT_ID,
      firstMessageAt: 100,
      originThreadId: index === 0 ? null : pathId(index),
      archivedAt: ARCHIVED && index === 1 ? 200 : null,
    }),
  );
}

const T_TITLE = PATH_LEVEL === null ? "Nested thread T" : pathTitle(PATH_LEVEL);
const BOT_TITLE = PATH_LEVEL === null ? "Phone bot" : "Release helper";
const A_TITLE = PATH_LEVEL === null ? "Ancestor A" : pathTitle(1);

const DEFAULT_ROWS = [
  chat(BOT_ID, "Phone bot", { chatKind: "bot" }),
  chat(A_ID, "Ancestor A", {
    parentId: BOT_ID,
    chatKind: "thread",
    threadOf: BOT_ID,
    firstMessageAt: 100,
  }),
  chat(X_ID, "Ancestor X", {
    parentId: BOT_ID,
    chatKind: "thread",
    threadOf: BOT_ID,
    firstMessageAt: 100,
    originThreadId: A_ID,
  }),
  chat(T_ID, "Nested thread T", {
    parentId: BOT_ID,
    chatKind: "thread",
    threadOf: BOT_ID,
    firstMessageAt: 100,
    originThreadId: X_ID,
  }),
];

function pathRows(level: number): ReadonlyArray<ChatProjection> {
  const above = pathAbove(level);
  return [
    chat(BOT_ID, BOT_TITLE, { chatKind: "bot" }),
    ...above,
    chat(T_ID, T_TITLE, {
      parentId: BOT_ID,
      chatKind: "thread",
      threadOf: BOT_ID,
      firstMessageAt: 100,
      originThreadId: above[above.length - 1].id,
    }),
  ];
}

const PICKS = PARAMS.get("picks") === "1";
const ordinary = PARAMS.get("restore") === "ordinary";
const restoring = DESKTOP && PARAMS.has("restore");
const saved = restoring ? sessionStorage.getItem("thread-tab") : null;
const CHAT_ROWS = [
  ...(PATH_LEVEL === null ? DEFAULT_ROWS : pathRows(PATH_LEVEL)),
  ...(PICKS ? [chat(DOCS_BOT_ID, "Docs bot", { chatKind: "bot" })] : []),
].filter((row) => !saved || row.id !== T_ID);
const SPEC: ArtifactProjection = {
  id: SPEC_ID,
  kind: "spec",
  title: "Release plan",
  folderName: "release-plan",
  parentId: null,
  artifactRoomId: null,
  createdAt: STARTED_AT,
  updatedAt: STARTED_AT,
  status: null,
  createdManually: true,
};
session.store.setState({
  ...(AWAY ? { permissionRole: "editor" as const } : {}),
  chats: {
    allIds: CHAT_ROWS.map((row) => row.id),
    byId: Object.fromEntries(CHAT_ROWS.map((row) => [row.id, row])),
  },
  artifacts: PICKS
    ? { allIds: [SPEC_ID], byId: { [SPEC_ID]: SPEC } }
    : { allIds: [], byId: {} },
  ...(PICKS
    ? {
        tree: fixtureTreeSlice([
          {
            id: SPEC_ID,
            parentId: null,
            title: SPEC.title,
            type: SPEC.kind,
            createdAt: STARTED_AT,
            updatedAt: STARTED_AT,
          },
        ]),
      }
    : {}),
  // The task's chat list has answered, so the header can name a path.
  chatRecordListAuthoritative: true,
  ...(DESKTOP ? { snapshotLoaded: true } : {}),
});

function tile(id: string, instanceId: string, name: string): EpicCanvasTileRef {
  return {
    id,
    instanceId,
    type: "chat",
    name,
    hostId: HOST_ID,
    ...(DESKTOP ? { ownerUserId: OWNER_ID } : {}),
  };
}

const SPLIT = new URLSearchParams(window.location.search).get("split") === "1";
const SEED_X = PARAMS.get("seedX") === "1";
const copy = makePublishedChatTileRef({
  taskId: EPIC_ID,
  chatId: T_ID,
  ownerUserId: OWNER_ID,
  ownerHostId: HOST_ID,
  hostId: HOST_ID,
  name: T_TITLE,
});
function restoredThread() {
  if (saved) {
    const ref = parseTileRef(JSON.parse(saved));
    if (!ref) throw new Error("Missing saved thread");
    return ref;
  }
  const ref = ordinary
    ? tile(T_ID, INSTANCE_IDS[3], T_TITLE)
    : { ...copy, instanceId: INSTANCE_IDS[3] };
  sessionStorage.setItem("thread-tab", JSON.stringify(serializeTileRef(ref)));
  return ref;
}
const TILES = [
  tile(BOT_ID, INSTANCE_IDS[0], BOT_TITLE),
  ...(SPLIT
    ? []
    : [
        tile(A_ID, INSTANCE_IDS[1], A_TITLE),
        ...(SEED_X ? [tile(X_ID, INSTANCE_IDS[2], "Ancestor X")] : []),
      ]),
  restoring ? restoredThread() : tile(T_ID, INSTANCE_IDS[3], T_TITLE),
  ...(SPLIT && DESKTOP ? [copy] : []),
];
const TILE_INSTANCE_IDS = TILES.map((ref) => ref.instanceId);
const tabRef = { kind: "epic" as const, id: TAB_ID };
useTabsStore.setState({
  items: [{ kind: "tab", id: "thread-path-phone-item", ref: tabRef }],
  activeItemId: "thread-path-phone-item",
  stripOrder: [tabRef],
});
useEpicCanvasStore.setState({
  tabsById: { [TAB_ID]: { tabId: TAB_ID, epicId: EPIC_ID, name: "Task" } },
  openTabOrder: [TAB_ID],
  activeTabId: TAB_ID,
  canvasByTabId: {
    [TAB_ID]: {
      root: SPLIT
        ? {
            kind: "group",
            id: "thread-path-phone-split",
            direction: "horizontal",
            children: [
              {
                kind: "pane",
                id: "thread-path-phone-primary",
                tabInstanceIds: DESKTOP
                  ? [INSTANCE_IDS[0], copy.instanceId]
                  : [INSTANCE_IDS[0]],
                activeTabId: INSTANCE_IDS[0],
                previewTabId: null,
                activationHistory: [INSTANCE_IDS[0]],
              },
              {
                kind: "pane",
                id: "thread-path-phone-secondary",
                tabInstanceIds: [INSTANCE_IDS[3]],
                activeTabId: INSTANCE_IDS[3],
                previewTabId: null,
                activationHistory: [INSTANCE_IDS[3]],
              },
            ],
          }
        : {
            kind: "pane",
            id: "thread-path-phone-pane",
            tabInstanceIds: TILE_INSTANCE_IDS,
            activeTabId: INSTANCE_IDS[3],
            previewTabId: null,
            activationHistory: TILE_INSTANCE_IDS,
          },
      activePaneId: SPLIT
        ? "thread-path-phone-primary"
        : "thread-path-phone-pane",
      tilesByInstanceId: Object.fromEntries(
        TILES.map((ref) => [ref.instanceId, ref]),
      ),
      sizesByGroupId: {},
    },
  },
  mobileSecondaryTileByTabId: SPLIT
    ? {
        [TAB_ID]: { instanceId: INSTANCE_IDS[3], transient: false },
      }
    : {},
});
if (!DESKTOP) {
  setMobileApp(true);
  setMobileAppPlatform("ios");
  setPhoneLayoutOnly(true);
}
useSideTabStripStore.getState().setCollapsed(true);
useAuthStore.setState({
  status: "signed-in",
  profile: {
    userId: OWNER_ID,
    userName: OWNER_ID,
    email: `${OWNER_ID}@test.dev`,
  },
  contextMetadata: { userId: OWNER_ID, username: OWNER_ID },
});

const draftAddress = { epicId: EPIC_ID, chatId: T_ID };
const requestId = "release-check";
if (DESKTOP && PARAMS.has("request")) setCourierDetailedView(EPIC_ID, true);
function pendingRequest(chatId: string): ChatRequest | null {
  if (!DESKTOP || chatId !== T_ID) return null;
  switch (PARAMS.get("request")) {
    case "answer":
      return inputRequest(
        requestId,
        questionInput("Release check", [
          choiceField("release", { label: "Who signs off?", pick: null }),
        ]),
        {},
      );
    case "secret":
      return {
        id: requestId,
        blockId: "block-release-check",
        kind: "secret",
        responders: "owner",
        settlement: null,
        payload: { name: "FIXTURE_ONLY" },
      };
    default:
      return null;
  }
}

function withRequest(
  message: Chat["messages"][number],
  request: ChatRequest | null,
) {
  if (request && message.role === "assistant") {
    const timestamp = message.timestamp;
    const blocks = accumulateEvent(message.blocks, {
      type: "tool_call.started",
      blockId: request.blockId,
      timestamp,
      toolName:
        request.kind === "input"
          ? "mcp__traycer_a2a__traycer_request_input"
          : "mcp__traycer_a2a__traycer_request_secret",
      input: {},
      agentMessageSend: null,
    });
    return {
      ...message,
      blocks: accumulateEvent(blocks, {
        type: "request.stamped",
        blockType: "tool_call",
        blockId: request.blockId,
        timestamp,
        request:
          request.kind === "input"
            ? stampOf(requestId, request.payload, null)
            : {
                ...stampOf(requestId, null, null),
                secret: {
                  name: "FIXTURE_ONLY",
                  reason: "Test the field lifetime",
                },
              },
      }),
    };
  }
  return message;
}

function sendSnapshot(callbacks: ChatStreamCallbacks, chatId: string): void {
  const otherOwner =
    new URLSearchParams(window.location.search).get("snapshotOwner") ===
    "other";
  const reply = otherOwner
    ? "Reply from other-owner."
    : "One reply in the thread.";
  const message = bubbleReply(
    "thread-path-phone-reply",
    chatId === BOT_ID ? "The release checklist is ready." : reply,
    STARTED_AT + 60_000,
  );
  const interview =
    DESKTOP && chatId === T_ID && PARAMS.get("request") === "interview";
  const request = pendingRequest(chatId);
  callbacks.onConnectionStatus("open", null, null, null);
  callbacks.onSnapshot({
    kind: "snapshot",
    hasBinaryPayload: false,
    epicId: EPIC_ID,
    chatId,
    snapshot: {
      pendingRequests: request ? [request] : [],
      chat: {
        id: chatId,
        parentId: chatId === BOT_ID ? null : BOT_ID,
        userId: otherOwner ? "other-owner" : OWNER_ID,
        hostId: HOST_ID,
        title: chatId === BOT_ID ? BOT_TITLE : T_TITLE,
        createdAt: STARTED_AT,
        updatedAt: STARTED_AT + 60_000,
        isTitleEditedByUser: false,
        settings: {
          ultracode: false,
          harnessId: "claude",
          model: "claude-sonnet-4-5",
          permissionMode: "supervised",
          reasoningEffort: null,
          serviceTier: null,
          agentMode: "regular",
          profileId: null,
        },
        activeSessionChain: null,
        claudePendingWakes: [],
        messages: interview
          ? [message, QUESTION]
          : [withRequest(message, request)],
        events: [],
        archivedAt: null,
        pinnedUserProviderHandle: null,
      },
      access: otherOwner
        ? { role: "viewer", ownerUserId: "other-owner", canAct: false }
        : { role: "owner", ownerUserId: OWNER_ID, canAct: true },
      chatRole: chatId === BOT_ID ? { kind: "bot" } : { kind: "thread" },
      accessVerdict: { kind: "allowed" },
      publication:
        ordinary && chatId === T_ID
          ? { kind: "owed", reason: "not-stored", disposition: "retryable" }
          : { kind: "published" },
      history: { value: { version: 1, state: "new" }, revision: 1 },
      queue: { status: "idle", items: [] },
      runStatus: "idle",
      turnInProgress: false,
      sendWouldQueue: false,
      activeTurn: null,
      pendingApprovals: [],
      pendingInterviews: interview
        ? [{ blockId: "question-1", requestedAt: 3 }]
        : [],
      worktreeBinding: { entries: [] },
      missingWorktreePaths: [],
      pendingFileEditApprovals: [],
      accumulatedFileChanges: [],
      managedCommands: [],
      heldUpdates: [],
      portForwards: [],
    },
  });
  if (request) seatOpenRequest(chatId, request);
}

// Model the negotiated request support alongside the live pending request.
function seatOpenRequest(chatId: string, request: ChatRequest) {
  const handle = getChatSessionRegistry().peek(EPIC_ID, chatId, HOST_ID);
  if (!handle) throw new Error("No fixture request session");
  handle.store.setState({
    requestsProtocolSupported: true,
    pendingRequests: [request],
  });
}

__setChatStreamClientFactoryForTests((_epicId, chatId, callbacks) => {
  if (
    (chatId === T_ID && !(ordinary && saved)) ||
    (DESKTOP && chatId === BOT_ID)
  )
    setTimeout(() => sendSnapshot(callbacks, chatId), 0);
  return {
    sendAction: () => undefined,
    sameTurnSteeringProtocolSupported: () => true,
    queuedWorktreeIntentProtocolSupported: () => true,
    accessPublicationProtocolSupported: () => true,
    historyFactProtocolSupported: () => true,
    requestsProtocolSupported: () => true,
    draftBlobBridgeSupported: () => false,
    requestTranscriptRange: () => undefined,
    requestResnapshot: () => undefined,
    heldRecordsLine: () => null,
    close: () => undefined,
  };
});

declare global {
  interface Window {
    __threadPathPhoneProbe?: {
      readonly ready: true;
      readonly frontTileId: () => string | null;
      readonly frontInstanceId: () => string | null;
      readonly tileCount: (chatId: string) => number;
      readonly setActiveTileTab: (instanceId: string) => void;
    };
  }
}

window.__threadPathPhoneProbe = {
  ready: true,
  frontTileId: () => {
    const canvas = useEpicCanvasStore.getState().canvasByTabId[TAB_ID];
    return canvas === undefined
      ? null
      : (selectMobileTile(canvas)?.ref.id ?? null);
  },
  frontInstanceId: () => {
    const canvas = useEpicCanvasStore.getState().canvasByTabId[TAB_ID];
    return canvas === undefined
      ? null
      : (selectMobileTile(canvas)?.ref.instanceId ?? null);
  },
  tileCount: (chatId) => {
    const canvas = useEpicCanvasStore.getState().canvasByTabId[TAB_ID];
    return canvas === undefined
      ? 0
      : Object.values(canvas.tilesByInstanceId).filter(
          (ref) => ref?.type === "chat" && ref.id === chatId,
        ).length;
  },
  setActiveTileTab: (instanceId) => {
    useEpicCanvasStore
      .getState()
      .setActiveTileTab(TAB_ID, "thread-path-phone-pane", instanceId);
  },
};

const localHost = {
  hostId: HOST_ID,
  websocketUrl: "ws://127.0.0.1:8765/rpc",
  version: "0.0.0-fixture",
  pid: 1,
  systemHostName: "fixture",
  displayName: "This computer",
  availability: "available" as const,
};
const ownerAnswer = Promise.withResolvers<void>();
const cloudAnswer = Promise.withResolvers<{
  deletedChats: { chatId: string; ownerUserId: string }[];
}>();
if (DESKTOP)
  recordNegotiatedHostMethods(HOST_ID, [
    "epic.chatPublicationState",
    "epic.readDeletedChats",
    "epic.resolveCloudChatHead",
    "epic.readCloudChatPart",
    "epic.chatReplicaRead",
    "epic.listCloudChatPayloads",
    "epic.listCloudChats",
    "epic.deleteChat",
  ]);
const publication = {
  identity: { taskId: EPIC_ID, chatId: T_ID, ownerUserId: OWNER_ID },
  ownerHostId: HOST_ID,
  createdAt: STARTED_AT,
  visibility: "task" as const,
  title: T_TITLE,
  isTitleEditedByUser: false,
  parentChatId: BOT_ID,
  isArchived: false,
  runSettingsSummary: null,
  metadataUpdatedAt: STARTED_AT,
  headSha256: null,
  publishedAt: null,
  throughRecordSeq: null,
  isOwnedByViewer: true,
};
if (saved && !ordinary) {
  // Reproduce a previously read, unpublished copy before the independent
  // readDeletedChats call finishes. Neither answer proves a deletion.
  queryClient.setQueryData(
    cloudChatQueryKeys.read(HOST_ID, OWNER_ID, publication.identity, ""),
    { chat: publication, outcome: { kind: "unpublished" } },
  );
  const method = "epic.chatReplicaRead";
  queryClient.setQueryData(
    [
      ...hostQueryKeys.method<HostRpcRegistry, typeof method>(HOST_ID, method, {
        epicId: EPIC_ID,
        chatId: T_ID,
      }),
      OWNER_ID,
    ],
    { outcome: { status: "absent" } },
  );
}
const fixtureMessengerFactory = createFixtureMessengerFactory({
  requestIdPrefix: "thread-path-phone",
  extra: {
    "epic.chatPublicationState": async ({ epicId, chatId }) => {
      if (!ordinary || !saved || epicId !== EPIC_ID || chatId !== T_ID)
        throw new Error("Unexpected owner check");
      await ownerAnswer.promise;
      return {
        published: false,
        publishedThroughTs: null,
        boundaryCovered: null,
        definitive: "chat-deleted" as const,
      };
    },
    "epic.readDeletedChats": () =>
      ordinary ? { deletedChats: [] } : cloudAnswer.promise,
    "epic.listCloudChats": () => ({ chats: [] }),
    "epic.chatReplicaRead": () => ({ outcome: { status: "absent" as const } }),
    "epic.listCloudChatPayloads": () => ({
      outcome: { status: "ok" as const, refs: [] },
    }),
    "epic.resolveCloudChatHead": () => ({
      chat: publication,
      outcome: { status: "unpublished" as const },
    }),
    "epic.deleteChat": () => ({
      deleted: true,
      publicationChatId: T_ID,
      outcome: "applied" as const,
    }),
    "epic.readThreadStarts": () => ({ threads: [] }),
  },
});
class ThreadRunner extends MockRunnerHost {
  override readonly poolBaseUrl = AWAY
    ? "wss://pool.test.invalid/v1/session"
    : "";
}
const runner = new ThreadRunner({
  signInUrl: "http://127.0.0.1:8765/sign-in",
  authnBaseUrl: "http://127.0.0.1:8765",
  localHost,
  // Losing the live host does not remove this computer from the fleet.
  ...(AWAY ? { lastKnownLocalHostId: HOST_ID } : {}),
  hosts: [],
  workspaceFolderPickerPaths: undefined,
  hasLocalHost: true,
  traycerCli: undefined,
});

function RequestContext(props: { readonly children: ReactNode }): ReactNode {
  const binding = useHostBinding();
  useEffect(() => {
    binding?.hostClient.setRequestContext(
      createRendererContextFixture({
        bearerToken: "fixture",
        identity: {
          userId: OWNER_ID,
          username: OWNER_ID,
          providerHandle: null,
        },
      }),
    );
  }, [binding]);
  const requester = useMemo(
    () => binding?.hostClient.createRequesterForHostId(HOST_ID) ?? null,
    [binding],
  );
  return DESKTOP ? (
    <EpicSessionHostClientContext value={requester}>
      {props.children}
    </EpicSessionHostClientContext>
  ) : (
    props.children
  );
}

export function ThreadPathPhoneFixture(): ReactNode {
  return (
    <FixtureProviders
      queryClient={queryClient}
      runnerHost={runner}
      messengerFactory={fixtureMessengerFactory}
    >
      <ThemeProvider>
        <RequestContext>
          <EpicSessionContext value={session}>
            <div className="h-safe-dvh w-full bg-canvas text-foreground">
              <TabHostProvider hostId={HOST_ID}>
                {/* The task panel's artifact tree waits on it. */}
                <SnapshotLoadingProvider
                  value={{ snapshotLoaded: true, snapshotFetchError: null }}
                >
                  {DESKTOP ? (
                    <EpicViewTabContext value={TAB_ID}>
                      <DesktopPanes />
                    </EpicViewTabContext>
                  ) : (
                    <MobileEpicTileView epicId={EPIC_ID} tabId={TAB_ID} />
                  )}
                </SnapshotLoadingProvider>
                <StableTileSurfaceHost
                  renderRecordBody={renderHostedChatSurfaceBody}
                />
              </TabHostProvider>
            </div>
          </EpicSessionContext>
        </RequestContext>
      </ThemeProvider>
    </FixtureProviders>
  );
}

const history = createMemoryHistory({ initialEntries: ["/"] });
const router = createRouter({
  routeTree: createRootRoute({ component: () => null }),
  history,
});
const container = document.querySelector("#root");
if (container === null) throw new Error("fixture root missing");
createRoot(container).render(
  <RouterContextProvider router={router}>
    <ThreadPathPhoneFixture />
  </RouterContextProvider>,
);

// The desktop variant shares the real thread sessions and a mock computer.
// Delay the cloud answer until the restored layout has painted.
function DesktopPanes() {
  const root = useEpicCanvasStore((s) => s.canvasByTabId[TAB_ID]?.root);
  const { mutateAsync } = useEpicDeleteChat();
  useEffect(() => {
    const stop = listenForOwnChatDeletions();
    window.deletedThread = {
      disconnect: () => runner.setLocalHost(null),
      count: () =>
        Object.values(
          useEpicCanvasStore.getState().canvasByTabId[TAB_ID]
            ?.tilesByInstanceId ?? {},
        ).filter((t) => t?.id === T_ID || t?.id === copy.id).length,
      hasDraft: (kind) => {
        if (kind === "interview")
          return (
            selectInterviewDraft(
              useInterviewDraftStore.getState().draftsByAddress,
              draftAddress,
              "question-1",
            )?.answers[0]?.otherText === "Tuesday"
          );
        if (kind === "answer") {
          const { drafts } = useRequestDraftStore.getState();
          return (
            Object.hasOwn(drafts, requestId) &&
            Object.values(drafts[requestId].fields).some(
              (field) => field.text === "Tuesday",
            )
          );
        }
        const draft = selectComposerDraft(
          useComposerDraftStore.getState().drafts,
          draftAddress,
        );
        return JSON.stringify(draft?.content ?? null).includes(
          kind === "message" ? DRAFT_MESSAGE : "imageAttachment",
        );
      },
      deleteHere: async () => {
        await mutateAsync({ epicId: EPIC_ID, chatId: T_ID, hostId: HOST_ID });
      },
      remove: (reason) => {
        if (reason === "offline") runner.setLocalHost(null);
        else
          session.store.getState().applyChatRecordDeltas([
            {
              kind: "remove",
              epicId: EPIC_ID,
              ownerUserId: OWNER_ID,
              originHostId: HOST_ID,
              ownerEpoch: 1,
              chatId: T_ID,
              reason,
            },
          ]);
        session.store.setState((s) => ({
          chats: {
            allIds: s.chats.allIds.filter((id) => id !== T_ID),
            byId: Object.fromEntries(
              Object.entries(s.chats.byId).filter(([id]) => id !== T_ID),
            ),
          },
        }));
      },
      confirmRestore: () => {
        if (ordinary) return ownerAnswer.resolve();
        cloudAnswer.resolve({
          deletedChats: [{ chatId: T_ID, ownerUserId: OWNER_ID }],
        });
      },
    };
    return () => {
      stop();
      delete window.deletedThread;
    };
  }, [mutateAsync]);
  return (
    <div className="task-ground-scope canvas-token-scope relative flex h-full w-full">
      <HeldChatDeletions epicId={EPIC_ID} />
      {root
        ? collectPanes(root).map((pane) => (
            <div
              key={pane.id}
              className="relative flex min-w-0 flex-1 flex-col"
            >
              <TabGroupView epicId={EPIC_ID} tabId={TAB_ID} pane={pane} />
            </div>
          ))
        : null}
    </div>
  );
}
