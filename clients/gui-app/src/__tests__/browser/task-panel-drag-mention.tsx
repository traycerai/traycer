import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useDroppable } from "@dnd-kit/core";
import { QueryClient } from "@tanstack/react-query";
import { recordNegotiatedHostManifest } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type { JsonContent } from "@traycer/protocol/common/registry";
import * as Y from "yjs";
import type { SnapshotMetaEpic } from "@traycer/protocol/host/epic/snapshot-meta";
import { ComposerAttachmentDropZone } from "@/components/chat/composer/composer-attachment-drop-zone";
import {
  ComposerPromptEditor,
  type ComposerPromptEditorHandle,
} from "@/components/chat/composer/composer-prompt-editor";
import { createComposerPickerStore } from "@/components/chat/composer/picker/composer-picker-store";
import { useEpicDndStore } from "@/components/epic-canvas/dnd/dnd-store";
import { RootDndProvider } from "@/components/epic-canvas/dnd/root-dnd-provider";
import { SnapshotLoadingProvider } from "@/components/epic-canvas/snapshots/snapshot-loading-context";
import { HEADER_TAB_SLOT_DND_TYPE } from "@/components/layout/tabs/header-tab-dnd";
import {
  closeBotSettings,
  useBotSettingsDialogStore,
} from "@/components/task-bots/bot-settings-dialog-store";
import type {
  TaskBotSummary,
  TaskChatRow,
} from "@/components/task-bots/task-panel/task-bots-model";
import { TaskPanelBotsTab } from "@/components/task-bots/task-panel/task-panel-bots-tab";
import {
  EpicSessionContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import type { ChatProjection } from "@/stores/epics/open-epic/types";
import {
  setWorkingAgentsOpen,
  useWorkingAgentsOpen,
} from "@/stores/task-bots/working-agents-open-store";
import { FixtureProviders } from "./chat-tree-fixture-providers";
import {
  createFixtureMessengerFactory,
  createFixtureRunnerHost,
  mountFixturePage,
  openFixtureSession,
} from "./chat-tree-fixture-session";
import "@/lib/theme-applier";
import "@/index.css";

/**
 * A TASK PANEL ROW DRAGGED TO A MESSAGE BOX, in real Chrome with real mouse
 * and keyboard input.
 *
 * The real `TaskPanelBotsTab` (an idle bot with one thread under it, and a
 * working bot) and two real message boxes (`ComposerAttachmentDropZone` over
 * `ComposerPromptEditor`), all under the real `RootDndProvider` and its drag
 * overlay. The first message box is in the panel's view tab, the second in
 * another tab. A drop target of the canvas header's kind stands for the
 * header, which a panel row must never land on. The mention resolves against
 * the task's own session, seeded with the same chats.
 *
 * `window.__panelDragProbe` reads the message boxes and the stores a press
 * lands in, archives the thread (its row leaves the panel, as archiving moves
 * it), and `reset` puts everything back.
 */

interface PanelDragProbe {
  readonly ready: true;
  /** The chat ids mentioned in a message box, in order. */
  readonly mentions: (box: MessageBoxId) => ReadonlyArray<string>;
  /** Whether a drag is in flight in the root provider. */
  readonly dragging: () => boolean;
  readonly openedChatIds: () => ReadonlyArray<string>;
  readonly settingsOpenFor: () => string | null;
  readonly agentsOpenFor: (chatId: string) => boolean;
  readonly clickedControls: () => ReadonlyArray<string>;
  readonly archiveThread: () => void;
  readonly reset: () => void;
}

type MessageBoxId = "here" | "other-tab";

declare global {
  interface Window {
    __panelDragProbe?: PanelDragProbe;
  }
}

const EPIC_ID = "panel-drag-epic";
const HOST_ID = "panel-drag-host";
const OWNER_ID = "panel-drag-owner";
const VIEW_TAB_ID = "panel-drag-tab";
const OTHER_TAB_ID = "panel-drag-other-tab";
const BOT_ID = "panel-drag-bot";
const WORKING_BOT_ID = "panel-drag-working";
const THREAD_ID = "panel-drag-thread";
const NOW = Date.now();
useAuthStore.setState({
  profile: {
    userId: OWNER_ID,
    userName: "Person",
    email: "person@example.com",
  },
});

function taskChat(
  id: string,
  title: string,
  threadOf: string | null,
): TaskChatRow {
  return {
    id,
    title,
    parentId: null,
    threadOf,
    chatKind: threadOf === null ? "bot" : "thread",
    appearance: undefined,
    createdAt: NOW - 60_000,
    updatedAt: NOW - 60_000,
    archivedAt: null,
    ownedByViewer: true,
    hostId: HOST_ID,
    userId: OWNER_ID,
    starterUserId: OWNER_ID,
    pendingMove: false,
  };
}

const BOT = taskChat(BOT_ID, "Release helper", null);
const WORKING_BOT = taskChat(WORKING_BOT_ID, "Build runner", null);
const THREAD = taskChat(THREAD_ID, "Fix the login page", BOT_ID);

function seededBots(threadArchived: boolean): ReadonlyArray<TaskBotSummary> {
  return [
    {
      chat: BOT,
      state: { kind: "idle" },
      threads: threadArchived
        ? []
        : [{ chat: THREAD, botId: BOT_ID, working: false, needsYou: false }],
      archivedThreadIds: threadArchived ? [THREAD_ID] : [],
    },
    {
      chat: WORKING_BOT,
      state: { kind: "working", agents: 3 },
      threads: [],
      archivedThreadIds: [],
    },
  ];
}

function projection(
  chat: TaskChatRow,
  archivedAt: number | null,
): ChatProjection {
  return {
    id: chat.id,
    title: chat.title,
    parentId: null,
    ...(chat.threadOf === null ? {} : { threadOf: chat.threadOf }),
    ...(chat.chatKind === null ? {} : { chatKind: chat.chatKind }),
    createdAt: chat.createdAt,
    updatedAt: chat.updatedAt,
    userId: chat.userId,
    ownedByViewer: true,
    hostId: chat.hostId,
    pendingMove: false,
    isTitleEditedByUser: false,
    docResident: false,
    settings: null,
    archivedAt,
  };
}

const clickedControls: string[] = [];
document.addEventListener(
  "click",
  (event) => {
    if (!(event.target instanceof Element)) return;
    const control = event.target.closest("button");
    if (control === null) return;
    clickedControls.push(
      control.getAttribute("aria-label") ?? control.textContent,
    );
  },
  { capture: true },
);

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
});
const runnerHost = createFixtureRunnerHost();
const messengerFactory = createFixtureMessengerFactory({
  requestIdPrefix: "task-panel-drag-mention",
  extra: {
    "host.status": () => ({
      ready: true,
      hostVersion: "2.0.0",
      protocolVersion: { major: 1, minor: 2 },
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
    }),
  },
});

function encodeBase64(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes));
}

function makeMeta(): SnapshotMetaEpic {
  return {
    schemaVersion: "1.0",
    epicLight: {
      id: EPIC_ID,
      title: "Ship the release",
      initialUserPrompt: "",
      ticketCount: 0,
      specCount: 0,
      storyCount: 0,
      reviewCount: 0,
      status: "open",
      createdAt: 0,
      updatedAt: 0,
      createdBy: "u",
      version: "1",
    },
    permissionRole: "editor",
    repos: [],
    workspaces: [],
    repoMapping: [],
    workspaceFolders: [],
    unresolvedRepos: [],
    hostStateVectorBase64: encodeBase64(Y.encodeStateVector(new Y.Doc())),
  };
}

const SESSION = openFixtureSession({
  epicId: EPIC_ID,
  userId: OWNER_ID,
  meta: makeMeta(),
  seedDoc: Y.encodeStateAsUpdate(new Y.Doc()),
});
handleHostIds.set(SESSION, HOST_ID);

function seedChats(threadArchivedAt: number | null): void {
  const chats = [
    projection(BOT, null),
    projection(WORKING_BOT, null),
    projection(THREAD, threadArchivedAt),
  ];
  SESSION.store.setState({
    chats: {
      allIds: chats.map((chat) => chat.id),
      byId: Object.fromEntries(chats.map((chat) => [chat.id, chat])),
    },
  });
}
seedChats(null);

/** The bot's fresh-thread plus shows from `epic.createChat` 1.6 on. */
recordNegotiatedHostManifest(HOST_ID, {
  "epic.createChat": { major: 1, minor: 6 },
});
useEpicCanvasStore.getState().openEpicTab(EPIC_ID, "Task");
const seededCanvas = useEpicCanvasStore.getState();

function openedChatIds(): ReadonlyArray<string> {
  const ids: string[] = [];
  for (const canvas of Object.values(
    useEpicCanvasStore.getState().canvasByTabId,
  )) {
    if (canvas === undefined) continue;
    for (const ref of Object.values(canvas.tilesByInstanceId)) {
      if (ref !== undefined && ref.type === "chat") ids.push(ref.id);
    }
  }
  return ids;
}

const EMPTY: JsonContent = { type: "doc", content: [{ type: "paragraph" }] };

const editors: Record<MessageBoxId, ComposerPromptEditorHandle | null> = {
  here: null,
  "other-tab": null,
};

function mentions(box: MessageBoxId): ReadonlyArray<string> {
  const ids: string[] = [];
  const visit = (node: JsonContent): void => {
    if (node.type === "mention" && typeof node.attrs?.chatId === "string") {
      ids.push(node.attrs.chatId);
    }
    for (const child of node.content ?? []) visit(child);
  };
  const doc = editors[box]?.getJSON();
  if (doc !== undefined) visit(doc);
  return ids;
}

let agentsOpen: Readonly<Record<string, boolean>> = {};

/** Mirrors the working-agents-open store through its own hook. */
export function AgentsOpenMirror(props: {
  readonly chatId: string;
}): ReactNode {
  const open = useWorkingAgentsOpen(props.chatId);
  useEffect(() => {
    agentsOpen = { ...agentsOpen, [props.chatId]: open };
  }, [open, props.chatId]);
  return null;
}

let publishThreadArchived: (archived: boolean) => void = () => undefined;

function buildProbe(): PanelDragProbe {
  return {
    ready: true,
    mentions,
    dragging: () => useEpicDndStore.getState().activeSource !== null,
    openedChatIds,
    settingsOpenFor: () =>
      useBotSettingsDialogStore.getState().target?.botChatId ?? null,
    agentsOpenFor: (chatId) => agentsOpen[chatId] ?? false,
    clickedControls: () => [...clickedControls],
    archiveThread: () => {
      seedChats(NOW);
      publishThreadArchived(true);
    },
    reset: () => {
      seedChats(null);
      publishThreadArchived(false);
      useEpicCanvasStore.setState(seededCanvas, true);
      closeBotSettings();
      setWorkingAgentsOpen(WORKING_BOT_ID, false);
      clickedControls.length = 0;
      editors.here?.setContent(EMPTY, null);
      editors["other-tab"]?.setContent(EMPTY, null);
    },
  };
}

/** A message box in a view tab, on the task's host. */
function MessageBox(props: {
  readonly box: MessageBoxId;
  readonly viewTabId: string;
  readonly label: string;
}): ReactNode {
  const [pickerStore] = useState(() => createComposerPickerStore());
  const editorRef = useRef<ComposerPromptEditorHandle | null>(null);
  return (
    <section
      aria-label={props.label}
      data-testid={`message-box-${props.box}`}
      className="flex flex-col gap-1"
    >
      <span className="text-ui-xs text-muted-foreground">{props.label}</span>
      <ComposerAttachmentDropZone
        viewTabId={props.viewTabId}
        hostId={HOST_ID}
        chatId={null}
        editorRef={editorRef}
      >
        <div
          data-testid={`message-box-${props.box}-field`}
          className="min-h-20 rounded-lg border border-border bg-background p-2"
        >
          <ComposerPromptEditor
            ref={(handle) => {
              editorRef.current = handle;
              editors[props.box] = handle;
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

/** A drop target of the canvas header's kind, in the panel's view tab. */
function CanvasHeaderTarget(): ReactNode {
  const { setNodeRef, isOver } = useDroppable({
    id: "panel-drag-canvas-header",
    data: {
      kind: HEADER_TAB_SLOT_DND_TYPE,
      viewTabId: VIEW_TAB_ID,
      epicId: EPIC_ID,
    },
  });
  return (
    <div
      ref={setNodeRef}
      data-testid="canvas-header"
      data-over={isOver ? "true" : "false"}
      className="flex h-10 items-center rounded-lg border border-dashed border-border px-3 text-ui-xs text-muted-foreground"
    >
      Canvas header
    </div>
  );
}

export function PanelDragFixture(): ReactNode {
  const [threadArchived, setThreadArchived] = useState(false);
  useLayoutEffect(() => {
    publishThreadArchived = setThreadArchived;
    return () => {
      publishThreadArchived = () => undefined;
    };
  }, []);
  useEffect(() => {
    let frame = 0;
    const tick = (): void => {
      if (
        editors.here?.isReady() === true &&
        editors["other-tab"]?.isReady() === true
      ) {
        window.__panelDragProbe = buildProbe();
        return;
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(frame);
      window.__panelDragProbe = undefined;
    };
  }, []);
  const bots = seededBots(threadArchived);
  return (
    <FixtureProviders
      queryClient={queryClient}
      runnerHost={runnerHost}
      messengerFactory={messengerFactory}
    >
      <EpicSessionContext value={SESSION}>
        <SnapshotLoadingProvider
          value={{ snapshotLoaded: true, snapshotFetchError: null }}
        >
          <RootDndProvider>
            <div className="flex h-dvh gap-6 bg-canvas p-4 text-canvas-foreground">
              <div className="w-80 shrink-0">
                <TaskPanelBotsTab
                  epicId={EPIC_ID}
                  tabId={VIEW_TAB_ID}
                  sessionHostId={HOST_ID}
                  bots={bots}
                  frontBotId={null}
                />
              </div>
              <div className="flex w-96 flex-col gap-4">
                <CanvasHeaderTarget />
                <MessageBox
                  box="here"
                  viewTabId={VIEW_TAB_ID}
                  label="This tab's message box"
                />
                <MessageBox
                  box="other-tab"
                  viewTabId={OTHER_TAB_ID}
                  label="Another tab's message box"
                />
              </div>
            </div>
          </RootDndProvider>
          {bots.map((bot) => (
            <AgentsOpenMirror key={bot.chat.id} chatId={bot.chat.id} />
          ))}
        </SnapshotLoadingProvider>
      </EpicSessionContext>
    </FixtureProviders>
  );
}

mountFixturePage(() => <PanelDragFixture />);
