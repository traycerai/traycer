import {
  Profiler,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
/* oxlint-disable react/only-export-components -- Browser fixture keeps its components with the probe that drives them. */
import { useDroppable } from "@dnd-kit/core";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { EarlyMetaEpic } from "@traycer/protocol/host/epic/snapshot-meta";
import type { CloudChatSummaryV13 } from "@traycer/protocol/host/epic/cloud-chat-kind";
import type { OrganizationView } from "@traycer/protocol/host/organization/contracts";
import type {
  TaskBotState,
  TaskBotSummary,
  TaskChatRow,
} from "@/components/task-bots/task-panel/task-bots-model";
import { ComposerAttachmentDropZone } from "@/components/chat/composer/composer-attachment-drop-zone";
import {
  ComposerPromptEditor,
  type ComposerPromptEditorHandle,
} from "@/components/chat/composer/composer-prompt-editor";
import { useEpicDndStore } from "@/components/epic-canvas/dnd/dnd-store";
import { RootDndProvider } from "@/components/epic-canvas/dnd/root-dnd-provider";
import { SnapshotLoadingProvider } from "@/components/epic-canvas/snapshots/snapshot-loading-context";
import { HEADER_TAB_SLOT_DND_TYPE } from "@/components/layout/tabs/header-tab-dnd";
import { BotsRailFilter } from "@/components/task-bots/task-panel/task-panel-bots-filter";
import { TaskPanelBotsTab } from "@/components/task-bots/task-panel/task-panel-bots-tab";
import { teammateTaskBots } from "@/components/task-bots/task-panel/teammate-task-chats";
import { TeammateTaskBotsContext } from "@/components/task-bots/task-panel/use-teammate-task-bots";
import {
  createBotOrderEdits,
  type BotOrderSave,
  BotOrderEditsContext,
} from "@/hooks/organization/organization-bot-order-edits";
import {
  OrganizationContext,
  type OrganizationContextValue,
} from "@/hooks/organization/organization-context";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { recordNegotiatedHostManifest } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { recordNegotiatedStreamMethodVersions } from "@traycer-clients/shared/host-transport/negotiated-stream-version-registry";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import {
  keepDroppedBotsOrdering,
  storedBotsOrdering,
  useLeftPanelStore,
} from "@/stores/epics/left-panel-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";
import { useTaskPanelStore } from "@/stores/task-bots/task-panel-store";
import {
  EpicSessionContext,
  EpicSessionHostClientContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import {
  createFixtureSessionHostClient,
  createFixtureMessengerFactory,
  createFixtureRunnerHost,
  mountFixturePage,
  openFixtureSession,
} from "./chat-tree-fixture-session";
import { FixtureProviders } from "./chat-tree-fixture-providers";
import { createComposerPickerStore as makePickerStore } from "@/components/chat/composer/picker/composer-picker-store";
import type { ChatProjection } from "@/stores/epics/open-epic/types";
import "@/lib/theme-applier";
import "@/index.css";
import { createPageQueryClient } from "./page-query-client";

const EPIC_ID = "bot-reorder-task";
const HOST_ID = mockLocalHostEntry.hostId;
const OWNER_ID = "bot-reorder-viewer";
let viewTabId = "bot-reorder-view-tab";
const BOT_A = "bot-reorder-a";
const BOT_B = "bot-reorder-b";
const BOT_C = "bot-reorder-c";
const THREAD_ID = "bot-reorder-thread";
const THREAD_CHILD_ID = "bot-reorder-thread-child";
const THREAD_GRANDCHILD_ID = "bot-reorder-thread-grandchild";
const TEAM_BOT = "bot-reorder-team";
const TEAM_NAME = "Teammate builder";
const BOT_A_NAME = "Alpha builder";
const BOT_B_NAME = "Bravo builder";
const BOT_C_NAME = "Charlie builder";
const EMPTY: JsonContent = { type: "doc", content: [{ type: "paragraph" }] };

useAuthStore.setState({
  profile: {
    userId: OWNER_ID,
    userName: "Person",
    email: "person@example.com",
  },
});

interface SaveRecord {
  readonly taskId: string;
  readonly version: string;
  readonly entries: ReadonlyArray<string>;
}

interface TaskPanelBotReorderProbe {
  readonly ready: true;
  readonly moves: () => readonly unknown[];
  readonly saves: () => ReadonlyArray<SaveRecord>;
  readonly pushServedOrder: (
    entries: ReadonlyArray<string>,
    version: string,
  ) => void;
  readonly setPending: (
    status: OrganizationView["pending"][number]["status"] | null,
  ) => void;
  readonly setPendingMove: (chatId: string, pendingMove: boolean) => void;
  readonly setOutcome: (outcome: "saved" | "hold") => void;
  readonly finish: () => void;
  readonly setTwoLists: (visible: boolean) => void;
  readonly setShowWorkers: (show: boolean) => void;
  readonly setVirtualWorkers: (count: number) => void;
  readonly setEditsContext: (enabled: boolean) => void;
  readonly bumpUnrelated: () => void;
  readonly startRenderMeasure: () => void;
  readonly sampleRenderCount: () => void;
  readonly renderSamples: () => ReadonlyArray<ReadonlyArray<number>>;
  readonly mentions: () => ReadonlyArray<string>;
  readonly reset: () => void;
}

declare global {
  interface Window {
    __taskPanelBotReorderProbe?: TaskPanelBotReorderProbe;
  }
}

const NOW = 1_700_000_000_000;
useEpicCanvasStore.getState().openEpicTab(EPIC_ID, "Bots order test");

function taskChat(
  id: string,
  title: string,
  createdAt: number,
  threadOf: string | null,
): TaskChatRow {
  return {
    id,
    title,
    parentId: threadOf,
    parentKind: threadOf === null ? "none" : "chat",
    threadOf,
    chatKind: threadOf === null ? "bot" : "thread",
    appearance: undefined,
    createdAt,
    updatedAt: createdAt,
    archivedAt: null,
    ownedByViewer: true,
    hostId: HOST_ID,
    userId: OWNER_ID,
    starterUserId: OWNER_ID,
    pendingMove: false,
  };
}

const OWN_BOTS: ReadonlyArray<TaskBotSummary> = [
  {
    chat: taskChat(BOT_A, BOT_A_NAME, NOW - 60_000, null),
    state: restState(),
    threads: [
      {
        chat: taskChat(THREAD_ID, "Alpha thread", NOW - 50_000, BOT_A),
        botId: BOT_A,
        activity: "idle",
        workerActivity: "idle",
        needsYou: null,
        failed: false,
        workerFailedHostIds: [],
        failedHostIds: [],
      },
      {
        chat: {
          ...taskChat(
            THREAD_CHILD_ID,
            "Alpha child thread",
            NOW - 49_000,
            BOT_A,
          ),
          originThreadId: THREAD_ID,
        },
        botId: BOT_A,
        activity: "idle",
        workerActivity: "idle",
        needsYou: null,
        failed: false,
        workerFailedHostIds: [],
        failedHostIds: [],
      },
      {
        chat: {
          ...taskChat(
            THREAD_GRANDCHILD_ID,
            "Alpha grandchild thread",
            NOW - 48_000,
            BOT_A,
          ),
          originThreadId: THREAD_CHILD_ID,
        },
        botId: BOT_A,
        activity: "idle",
        workerActivity: "idle",
        needsYou: null,
        failed: false,
        workerFailedHostIds: [],
        failedHostIds: [],
      },
    ],
    failedHostIds: [],
    archivedThreads: [],
  },
  {
    chat: taskChat(BOT_B, BOT_B_NAME, NOW - 40_000, null),
    state: restState(),
    threads: [],
    failedHostIds: [],
    archivedThreads: [],
  },
  {
    chat: taskChat(BOT_C, BOT_C_NAME, NOW - 30_000, null),
    state: restState(),
    threads: [],
    failedHostIds: [],
    archivedThreads: [],
  },
];

function restState(): TaskBotState {
  return {
    activity: "idle",
    needsYou: null,
    failed: false,
    ownFailed: false,
    activeWorkers: 0,
  };
}

function projection(chat: TaskChatRow): ChatProjection {
  return {
    id: chat.id,
    title: chat.title,
    parentId: chat.parentId,
    originThreadId: chat.originThreadId,
    ...(chat.threadOf === null ? {} : { threadOf: chat.threadOf }),
    ...(chat.chatKind === null ? {} : { chatKind: chat.chatKind }),
    createdAt: chat.createdAt,
    updatedAt: chat.updatedAt,
    userId: chat.userId,
    ownedByViewer: true,
    hostId: chat.hostId,
    pendingMove: chat.pendingMove,
    isTitleEditedByUser: false,
    docResident: false,
    settings: null,
    archivedAt: null,
  };
}

const TEAMMATE_ROW: CloudChatSummaryV13 = {
  identity: { taskId: EPIC_ID, chatId: TEAM_BOT, ownerUserId: "teammate-user" },
  ownerHostId: HOST_ID,
  createdAt: NOW - 20_000,
  visibility: "task",
  title: TEAM_NAME,
  isTitleEditedByUser: false,
  parentChatId: null,
  isArchived: false,
  runSettingsSummary: null,
  metadataUpdatedAt: NOW - 10_000,
  headSha256: null,
  publishedAt: null,
  throughRecordSeq: null,
  isOwnedByViewer: false,
  chatKind: "bot",
};
const TEAMMATES = teammateTaskBots([TEAMMATE_ROW], new Set());

const SESSION = openFixtureSession({
  epicId: EPIC_ID,
  userId: OWNER_ID,
  context: makeMeta(),
});
handleHostIds.set(SESSION, HOST_ID);
const CHATS = [
  ...OWN_BOTS.flatMap((bot) => [
    bot.chat,
    ...bot.threads.map((thread) => thread.chat),
  ]),
].map(projection);
const VIRTUAL_WORKERS = Array.from({ length: 101 }, (_unused, index) => {
  const workerNumber = 100 - index;
  return {
    ...taskChat(
      `bot-reorder-worker-${String(workerNumber).padStart(3, "0")}`,
      `Worker ${workerNumber}`,
      NOW - (index + 1) * 1_000,
      BOT_B,
    ),
    threadOf: null,
    chatKind: "agent" as const,
  };
}).map(projection);

function makeMeta(): EarlyMetaEpic {
  return {
    epicLight: {
      id: EPIC_ID,
      title: "Bots order test",
      initialUserPrompt: "",
      ticketCount: 0,
      specCount: 0,
      storyCount: 0,
      reviewCount: 0,
      status: "open",
      createdAt: NOW,
      updatedAt: NOW,
      createdBy: OWNER_ID,
      version: "1",
    },
    permissionRole: "editor",
    repos: [],
    workspaces: [],
    repoMapping: [],
    workspaceFolders: [],
    unresolvedRepos: [],
  };
}

const queryClient = createPageQueryClient();
let measuringListRenders = false;
const listRenderCounts = new Map<string, number>();
const listRenderSamples: number[][] = [];

function recordListRender(listId: string): void {
  if (!measuringListRenders) return;
  listRenderCounts.set(listId, (listRenderCounts.get(listId) ?? 0) + 1);
}
const runnerHost = createFixtureRunnerHost();
const messengerFactory = createFixtureMessengerFactory({
  requestIdPrefix: "task-panel-bot-reorder",
  extra: {},
});
const moves: unknown[] = [];
const organizationClient = createFixtureSessionHostClient({
  queryClient,
  requestId: () => "task-panel-bot-reorder-org",
  bearerToken: "bot-reorder-fixture-token",
  handlers: {
    "epic.reparentChat": (request) => {
      moves.push(request);
      return { updated: true };
    },
  },
});
recordNegotiatedHostManifest(HOST_ID, {
  "epic.reparentChat": { major: 1, minor: 1 },
  "organization.read": { major: 1, minor: 2 },
  "organization.refresh": { major: 1, minor: 2 },
  "organization.command": { major: 1, minor: 1 },
});
recordNegotiatedStreamMethodVersions(
  HOST_ID,
  new Map([["organization.subscribe", { major: 1, minor: 2 }]]),
);

const initialUnserved =
  new URLSearchParams(window.location.search).get("served") === "0";
const edits = createBotOrderEdits();
const listeners = new Set<() => void>();
let currentView = makeView(
  initialUnserved
    ? undefined
    : [{ taskId: EPIC_ID, version: "1", entries: [] }],
  [],
  false,
);
edits.shown([EPIC_ID]);
// A kept drop chooses Custom for this task, including one made from Custom.
edits.onDropKept((save) => {
  keepDroppedBotsOrdering(save.taskId, save.orderingAtDrop);
});
let outcome: "saved" | "hold" = "saved";
let heldSave: BotOrderSave | null = null;
let nextCommand = 0;
const savedOrders: SaveRecord[] = [];
const editorHandles: { here: ComposerPromptEditorHandle | null } = {
  here: null,
};
let replacePanel: (() => void) | null = null;

function makeView(
  botOrders: OrganizationView["botOrders"],
  pending: OrganizationView["pending"],
  authenticationRequired: boolean,
): OrganizationView {
  return {
    catalog: [],
    groups: { version: "0", groups: [], memberships: [] },
    appearances: [],
    taskLabels: {},
    ready: true,
    authenticationRequired,
    pending,
    failures: [],
    ...(botOrders === undefined ? {} : { botOrders }),
  };
}

function publishView(next: OrganizationView): void {
  currentView = next;
  for (const listener of [...listeners]) listener();
}

const organizationValue: OrganizationContextValue = {
  client: organizationClient,
  supported: true,
  hostSupport: true,
  userId: OWNER_ID,
  createsTeamLabels: true,
  readView: () => currentView,
  subscribeView: (listener) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
  register: () => () => undefined,
  openDialog: () => undefined,
  command: () => Promise.resolve(),
  refresh: () => Promise.resolve(),
};

function finishSave(save: BotOrderSave): void {
  const current = currentView;
  const version = String(Number(save.version) + 1);
  const next: OrganizationView = {
    ...current,
    botOrders: [{ taskId: save.taskId, version, entries: [...save.entries] }],
  };
  publishView(next);
  edits.kept(save);
  edits.release(save);
  heldSave = null;
}

const botOrderEdits = {
  edits,
  save: (
    taskId: string,
    shown: {
      readonly version: string;
      readonly entries: ReadonlyArray<string>;
    },
    entries: ReadonlyArray<string>,
    sorted: boolean,
  ) => {
    const save: BotOrderSave = {
      taskId,
      version: shown.version,
      entries: [...entries],
      shownBefore: [...shown.entries],
      sorted,
      orderingAtDrop: storedBotsOrdering(useLeftPanelStore.getState(), taskId),
      commandId: `fixture-command-${String(++nextCommand)}`,
    };
    if (!edits.begin(save)) return null;
    savedOrders.push({ taskId, version: shown.version, entries: [...entries] });
    if (outcome === "saved") finishSave(save);
    else heldSave = save;
    return save;
  },
};

const editorContent: JsonContent = {
  type: "doc",
  content: [{ type: "paragraph" }],
};
function mentions(): ReadonlyArray<string> {
  const ids: string[] = [];
  const visit = (node: JsonContent): void => {
    if (node.type === "mention" && typeof node.attrs?.chatId === "string")
      ids.push(node.attrs.chatId);
    for (const child of node.content ?? []) visit(child);
  };
  const json = editorHandles.here?.getJSON();
  if (json !== undefined) visit(json);
  return ids;
}

function setReorderPending(
  status: OrganizationView["pending"][number]["status"] | null,
): void {
  publishView({
    ...currentView,
    pending:
      status === null
        ? []
        : [
            {
              commandIds: ["fixture-pending"],
              scope: `botOrder:${EPIC_ID}`,
              status,
            },
          ],
  });
}

function buildProbe(
  setTwoLists: (visible: boolean) => void,
  setBots: (
    update: (
      current: ReadonlyArray<TaskBotSummary>,
    ) => ReadonlyArray<TaskBotSummary>,
  ) => void,
  setEditsContext: (enabled: boolean) => void,
  setUnrelated: (update: (current: number) => number) => void,
): TaskPanelBotReorderProbe {
  return {
    ready: true,
    moves: () => moves,
    saves: () =>
      savedOrders.map((save) => ({ ...save, entries: [...save.entries] })),
    pushServedOrder: (entries, version) =>
      publishView({
        ...currentView,
        botOrders: [{ taskId: EPIC_ID, version, entries: [...entries] }],
      }),
    setPending: setReorderPending,
    setPendingMove: (chatId, pendingMove) => {
      setBots((current) =>
        current.map((bot) =>
          bot.chat.id === chatId
            ? { ...bot, chat: { ...bot.chat, pendingMove } }
            : bot,
        ),
      );
      const chat = SESSION.store.getState().chats.byId[chatId];
      SESSION.store.setState((current) => ({
        chats: {
          ...current.chats,
          byId: {
            ...current.chats.byId,
            [chatId]: { ...chat, pendingMove },
          },
        },
      }));
    },
    setOutcome: (next) => {
      outcome = next;
    },
    finish: () => {
      if (heldSave !== null) finishSave(heldSave);
    },
    setTwoLists,
    setShowWorkers: (show) =>
      useTaskPanelStore.getState().setShowWorkers(viewTabId, show),
    setVirtualWorkers: (count) =>
      seedSession([...CHATS, ...VIRTUAL_WORKERS.slice(0, count)]),
    setEditsContext: (enabled) => {
      // Removing the provider remounts the sensors. Start both measurements
      // with fresh sensors even when the provider was already present.
      setEditsContext(enabled);
      replacePanel?.();
    },
    bumpUnrelated: () => setUnrelated((current) => current + 1),
    startRenderMeasure: () => {
      listRenderCounts.clear();
      listRenderSamples.length = 0;
      measuringListRenders = true;
    },
    sampleRenderCount: () => {
      listRenderSamples.push([
        listRenderCounts.get("list-1") ?? 0,
        listRenderCounts.get("list-2") ?? 0,
      ]);
    },
    renderSamples: () => listRenderSamples.map((sample) => [...sample]),
    mentions,
    reset: () => {
      document.documentElement.style.fontSize = "";
      useLeftPanelStore.getState().setBotsOrdering(EPIC_ID, null);
      outcome = "saved";
      heldSave = null;
      setTwoLists(false);
      setBots(() => OWN_BOTS);
      useTaskPanelStore.getState().setShowWorkers(viewTabId, false);
      viewTabId = crypto.randomUUID();
      seedSession(CHATS);
      setEditsContext(true);
      setUnrelated(() => 0);
      measuringListRenders = false;
      listRenderCounts.clear();
      listRenderSamples.length = 0;
      nextCommand = 0;
      savedOrders.length = 0;
      moves.length = 0;
      edits.reset();
      publishView(
        makeView(
          initialUnserved
            ? undefined
            : [{ taskId: EPIC_ID, version: "1", entries: [] }],
          [],
          false,
        ),
      );
      editorHandles.here?.setContent(editorContent, null);
      useEpicDndStore.getState().dragEnded();
      replacePanel?.();
    },
  };
}

function MessageBox(): ReactNode {
  const [pickerStore] = useState(() => makePickerStore());
  const editorRef = useRef<ComposerPromptEditorHandle | null>(null);
  return (
    <section aria-label="Task message" className="flex min-w-0 flex-col gap-1">
      <span className="text-ui-xs text-muted-foreground">Task message</span>
      <ComposerAttachmentDropZone
        viewTabId={viewTabId}
        hostId={HOST_ID}
        chatId={null}
        mentionRoots={[]}
        editorRef={editorRef}
      >
        <div
          data-testid="message-box-here-field"
          className="min-h-20 rounded-lg border border-border bg-background p-2"
        >
          <ComposerPromptEditor
            ref={(handle) => {
              editorRef.current = handle;
              editorHandles.here = handle;
            }}
            initialContent={EMPTY}
            initialSelection={null}
            pickerStore={pickerStore}
            placeholder="Message"
            editorClassName="min-h-16 w-full"
            isActive={false}
            disabled={false}
            slashProviderId="claude"
            hasPastedImageBytes={null}
            ingestPastedComposerImages={null}
            stabilizeImageAttachmentCaret={false}
            onDocumentChange={() => undefined}
            onSelectionChange={() => undefined}
            onSubmit={() => undefined}
            onPaste={() => undefined}
            onDragOver={() => undefined}
            onDrop={() => undefined}
            onKeyDown={undefined}
            onFocus={() => undefined}
            onBlur={() => undefined}
            onEditorReady={null}
          />
        </div>
      </ComposerAttachmentDropZone>
    </section>
  );
}

function CanvasHeaderTarget(): ReactNode {
  const { setNodeRef } = useDroppable({
    id: "bot-order-header",
    data: {
      kind: HEADER_TAB_SLOT_DND_TYPE,
      viewTabId: viewTabId,
      epicId: EPIC_ID,
    },
  });
  return (
    <div
      ref={setNodeRef}
      data-testid="canvas-header"
      className="h-10 rounded border border-dashed border-border"
    >
      Canvas
    </div>
  );
}

function FixtureApp(): ReactNode {
  const [epoch, setEpoch] = useState(0);
  const [twoLists, setTwoLists] = useState(false);
  const [bots, setBots] = useState<ReadonlyArray<TaskBotSummary>>(OWN_BOTS);
  const [editsContext, setEditsContext] = useState(true);
  const [unrelated, setUnrelated] = useState(0);
  useLayoutEffect(() => {
    replacePanel = () => setEpoch((current) => current + 1);
    return () => {
      replacePanel = null;
    };
  }, []);
  useEffect(() => {
    let frame = 0;
    const poll = (): void => {
      if (editorHandles.here?.isReady() === true) {
        window.__taskPanelBotReorderProbe = buildProbe(
          setTwoLists,
          setBots,
          setEditsContext,
          setUnrelated,
        );
        return;
      }
      frame = requestAnimationFrame(poll);
    };
    frame = requestAnimationFrame(poll);
    return () => {
      cancelAnimationFrame(frame);
      window.__taskPanelBotReorderProbe = undefined;
    };
  }, []);
  const panelOne = (
    <EpicViewTabContext.Provider value={viewTabId}>
      <TeammateTaskBotsContext value={TEAMMATES}>
        <Profiler id="list-1" onRender={() => recordListRender("list-1")}>
          <TaskPanelBotsTab
            epicId={EPIC_ID}
            tabId={viewTabId}
            sessionHostId={HOST_ID}
            bots={bots}
            frontBotId={null}
          />
        </Profiler>
      </TeammateTaskBotsContext>
    </EpicViewTabContext.Provider>
  );
  const panelTwo = (
    <EpicViewTabContext.Provider value={viewTabId}>
      <TeammateTaskBotsContext value={TEAMMATES}>
        <Profiler id="list-2" onRender={() => recordListRender("list-2")}>
          <TaskPanelBotsTab
            epicId={EPIC_ID}
            tabId={viewTabId}
            sessionHostId={HOST_ID}
            bots={bots}
            frontBotId={null}
          />
        </Profiler>
      </TeammateTaskBotsContext>
    </EpicViewTabContext.Provider>
  );
  const panel = (
    <RootDndProvider key={epoch}>
      <div className="fixed inset-0 flex gap-6 overflow-hidden bg-canvas p-4 text-canvas-foreground">
        <section
          aria-label="Bots area"
          className="h-full min-h-0 w-full max-w-96 shrink-0 overflow-y-auto"
        >
          {panelOne}
        </section>
        {twoLists ? (
          <section
            aria-label="Second Bots area"
            className="h-full min-h-0 w-full max-w-96 shrink-0 overflow-y-auto"
          >
            {panelTwo}
          </section>
        ) : null}
        <div className="flex w-full max-w-96 flex-col gap-4">
          <output data-testid="unrelated-count">{unrelated}</output>
          <div className="flex gap-1">
            <BotsRailFilter epicId={EPIC_ID} tabId={viewTabId} />
          </div>
          <CanvasHeaderTarget />
          <div
            data-testid="canvas-surface"
            className="min-h-48 flex-1 rounded border border-dashed border-border"
          />
          <MessageBox />
        </div>
      </div>
    </RootDndProvider>
  );
  const panelWithEdits = editsContext ? (
    <BotOrderEditsContext value={botOrderEdits}>{panel}</BotOrderEditsContext>
  ) : (
    panel
  );
  return (
    <FixtureProviders
      queryClient={queryClient}
      runnerHost={runnerHost}
      messengerFactory={messengerFactory}
    >
      <EpicSessionHostClientContext value={organizationClient}>
        <EpicSessionContext value={SESSION}>
          <SnapshotLoadingProvider
            value={{ snapshotLoaded: true, snapshotFetchError: null }}
          >
            <OrganizationContext value={organizationValue}>
              {panelWithEdits}
            </OrganizationContext>
          </SnapshotLoadingProvider>
        </EpicSessionContext>
      </EpicSessionHostClientContext>
    </FixtureProviders>
  );
}

function seedSession(chats: ReadonlyArray<ChatProjection>): void {
  SESSION.store.setState({
    chats: {
      allIds: chats.map((chat) => chat.id),
      byId: Object.fromEntries(chats.map((chat) => [chat.id, chat])),
    },
  });
}
seedSession(CHATS);

mountFixturePage(() => <FixtureApp />);
