import { useEffect, type ReactNode } from "react";
import { useDndMonitor } from "@dnd-kit/core";
import { useSettingsStore } from "@/stores/settings/settings-store";
import { SnapshotLoadingProvider } from "@/components/epic-canvas/snapshots/snapshot-loading-context";
import { SidebarProvider } from "@/components/ui/sidebar";
import { ColumnEdgeContext } from "@/components/layout/column-edge-context";
import { BotsDepthView } from "@/components/task-bots/bots-depth/bots-depth-view";
import { TaskPanel } from "@/components/task-bots/task-panel/task-panel";
import { TaskPanelDrawerContext } from "@/components/task-bots/task-panel/task-panel-drawer-context";
import {
  CHAT_ARCHIVE_VISIBILITY,
  type ChatArchiveVisibility,
} from "@/stores/epics/left-panel-store";
import {
  createNotificationIndicatorsStore,
  NotificationIndicatorsContext,
} from "@/components/notifications/notification-indicator-context";
import { recordNegotiatedHostManifest } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type { MockHandlerMap } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import type { HostRpcRegistry } from "@/lib/host";
import type {
  ArchivedChatGroup,
  ArchivedChatPageRow,
} from "@traycer/protocol/host/epic/archived-chat-pages";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import type { EarlyMetaEpic } from "@traycer/protocol/host/epic/snapshot-meta";
import { chatProjection } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { TabHostContext } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";
import { BrowserSessionsProvider } from "@/components/epic-canvas/renderers/browser-sessions-provider";
import { BrowserCatalogContext } from "@/components/epic-canvas/renderers/browser-catalog-context";
import {
  BrowserSessionsContext,
  type BrowserSessionsState,
} from "@/components/epic-canvas/renderers/browser-sessions-context";
import { PaneDropZone } from "@/components/epic-canvas/dnd/pane-drop-zone";
import { RootDndProvider } from "@/components/epic-canvas/dnd/root-dnd-provider";
import { EpicSidebarColumn } from "@/components/epic-canvas/sidebar/epic-sidebar-column";
import { useLeftPanelStore } from "@/stores/epics/left-panel-store";
import { chatRow } from "@/components/task-bots/chat-rows";
import { revealChatInTaskPanel } from "@/components/task-bots/task-panel/task-panel-reveal";
import { useAgentActivityStore } from "@/stores/agent-activity-store";
import { useHostNotificationsStore } from "@/stores/notifications/host-notifications-store";
import { useTabsStore } from "@/stores/tabs/store";
import {
  EpicSessionContext,
  EpicSessionHostClientContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { makeBotsDepthTileRef } from "@/stores/epics/canvas/tile-schema/bots-depth-tile";
import {
  collectPanes,
  type TileLayoutNode,
} from "@/stores/epics/canvas/tile-tree";
import { registerInitialChatHandoff } from "@/stores/epics/initial-chat-handoff-store";
import {
  chatRecordsSlice,
  projectTreeSlice,
} from "@/stores/epics/open-epic/projection-helpers";
import type {
  ArtifactProjection,
  ArtifactsSlice,
  ChatsSlice,
  HeldChatRecordRow,
} from "@/stores/epics/open-epic/types";
import { THREAD_FAMILY_RECORDS } from "@/stores/epics/open-epic/test-support/thread-family-records";
import { FixtureProviders } from "./chat-tree-fixture-providers";
import {
  createFixtureMessengerFactory,
  createFixtureRunnerHost,
  createFixtureSessionHostClient,
  mountFixturePage,
  openFixtureSession,
} from "./chat-tree-fixture-session";
import { useAuthStore } from "@/stores/auth/auth-store";
import "@/lib/theme-applier";
import "@/index.css";
import { createPageQueryClient } from "./page-query-client";
import { hostQueryKeys } from "@/lib/query-keys";
import {
  applyChatMigrationChange,
  EMPTY_CHAT_MIGRATION_SLICE,
} from "@/stores/epics/open-epic/runtime/chat-migration-slice";

/**
 * THE BOTS PANEL, in real Chrome: the real `EpicSidebarColumn` on its Bots
 * panel (`?drawer=1`: the real `TaskPanel` in the phone's drawer) over a task
 * of two bots. "Release helper" has workers three levels deep under it and
 * under a thread, one waiting on an approval; "Docs writer" has workers too,
 * one of them failed. Some workers are archived, and an archived bot holds
 * two. The panel draws the bots and the thread, and no worker. The
 * agent-activity store is seeded as a host's state frame leaves it.
 * `window.__botsPanelProbe` sets the task's archive view and which workers
 * have an unread failure.
 * `?archivedPath=1` makes the existing Release reviewer archived and leaves
 * its worker path idle so the probe can add and clear a real unread failure.
 * Add `liveParent=1` to leave only that path under its live bot, or
 * `promotion=1` with `many=101` to add a child under worker 00. The
 * `lastRootFocus=1` case keeps only the archived Triage helper path.
 *
 * `?pending=` picks what waits on the person: `none`; `all`, two unread
 * replies, a worker's failure and a bot's approval; or `hidden`, an unread
 * archived thread and 24 unread workers, none of which the unfiltered list
 * draws.
 *
 * `?depth=1` draws the task's bots in 3D (`BotsDepthView`) beside the column,
 * over the same task, as the body of the view's one pane, which takes a
 * dropped tile. `?inventory=loading` holds the bot list after the
 * task snapshot. `empty` and `failed` give it an empty answer or a failure.
 * Add `handoff=1` for a first Send whose bot has no chat record yet.
 */
interface BotsPanelProbe {
  readonly ready: true;
  /** The task's saved archive view: "unarchived", "all" or "archived". */
  readonly archive: (view: "unarchived" | "all" | "archived") => void;
  readonly releaseArchiveCounts: () => void;
  readonly rename: (chatId: string, title: string) => void;
  readonly setArchived: (chatId: string, archived: boolean) => void;
  readonly archivePageSize: (offset: number) => number | null;
  readonly failed: (chatIds: ReadonlyArray<string>) => void;
  /** The task's "Reveal in Sidebar" for a chat. */
  readonly reveal: (chatId: string) => void;
  /** The chats open as tiles on the task's canvas. */
  readonly openedChatIds: () => ReadonlyArray<string>;
  readonly dragStarts: () => number;
  readonly menuStarts: () => number;
  /**
   * The canvas's layout, by its tiles' names: a pane as `[a, b]`, a split as
   * `horizontal([a] [b])`.
   */
  readonly layout: () => string;
}

declare global {
  interface Window {
    __botsPanelProbe?: BotsPanelProbe;
  }
}

let dragStartCount = 0;
let menuStartCount = 0;

function DragStartProbe(): null {
  useDndMonitor({
    onDragStart: () => {
      dragStartCount += 1;
    },
  });
  return null;
}

const archiveMode = new URLSearchParams(window.location.search).get(
  "archiveWindows",
);
const archiveReview = archiveMode === "1";
const archiveFixture = archiveReview || archiveMode === "legacy";
const archiveNesting = new URLSearchParams(window.location.search).has(
  "archiveNesting",
);
const keepArchiveBots = new URLSearchParams(window.location.search).has(
  "keepArchiveBots",
);
const archiveThreadTail = new URLSearchParams(window.location.search).get(
  "archiveThreadTail",
);
const archivePageSizes = new Map<number, number>();
let delayedArchiveCounts: PromiseWithResolvers<void> | null = null;
const heldArchiveCounts =
  new URLSearchParams(window.location.search).get("holdArchiveCounts") === "1"
    ? Promise.withResolvers<void>()
    : null;
const theme = new URLSearchParams(window.location.search).get("theme");
useSettingsStore
  .getState()
  .setTheme(archiveFixture && theme === "light" ? "light" : "dark");
const EPIC_ID = "bots-panel-epic";
const HOST_ID = "bots-panel-host";
const VIEWER_ID = "bots-panel-viewer";
const NOW = Date.now();
const INVENTORY = new URLSearchParams(window.location.search).get("inventory");

const queryClient = createPageQueryClient();
const runnerHost = createFixtureRunnerHost();
// The host serves the legacy terminal list: its rows rename through
// `terminal.rename`.
recordNegotiatedHostManifest(HOST_ID, {
  ...(INVENTORY === null
    ? {}
    : { "epic.listChatRecords": { major: 1, minor: 8 } }),
  "epic.createChat": { major: 1, minor: 6 },
  "epic.listCloudChats": { major: 1, minor: 6 },
  "epic.setChatArchived": { major: 1, minor: 0 },
  ...(archiveReview
    ? { "epic.listArchivedChatRecords": { major: 1, minor: 0 } }
    : {}),
});

function archiveRows(group: ArchivedChatGroup): ArchivedChatPageRow[] {
  const kind = { bots: "bot", threads: "thread", workers: "worker" } as const;
  const known = SESSION.store.getState().chats.byId;
  return CHATS.flatMap((original): ArchivedChatPageRow[] => {
    const row = chatRow(known, original.id) ?? original;
    const archivedAt =
      row.archivedAt ??
      (group.kind === "workers"
        ? chatRow(known, group.parent.chatId)?.archivedAt
        : null);
    if (archivedAt === null || archivedAt === undefined) return [];
    if (group.kind === "bots" && row.chatKind !== "bot") return [];
    if (
      group.kind === "threads" &&
      (row.chatKind !== "thread" || row.threadOf !== group.parent.chatId)
    )
      return [];
    if (
      group.kind === "workers" &&
      (row.chatKind !== "agent" || row.parentId !== group.parent.chatId)
    )
      return [];
    return [
      {
        kind: kind[group.kind],
        chatId: row.id,
        title: row.title,
        ownerUserId: VIEWER_ID,
        originHostId: HOST_ID,
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
        archivedAt,
      },
    ];
  }).sort((left, right) => right.createdAt - left.createdAt);
}

const ARCHIVE_HANDLERS: MockHandlerMap<HostRpcRegistry> = archiveReview
  ? {
      "epic.listArchivedChatRecords": async (request) => {
        // Show the placeholders a person sees when the peer is slow.
        await new Promise<void>((resolve) => window.setTimeout(resolve, 480));
        if (request.kind === "counts") {
          await heldArchiveCounts?.promise;
          await delayedArchiveCounts?.promise;
          return {
            kind: "counts",
            counts: request.groups.map((group) => ({
              kind: "count",
              group,
              count: archiveRows(group).length,
            })),
          };
        }
        const rows = archiveRows(request.group);
        const offset =
          request.position.kind === "offset" ? request.position.offset : 0;
        const page = rows.slice(offset, offset + request.limit);
        archivePageSizes.set(offset, page.length);
        return {
          kind: "window",
          group: request.group,
          rows: page,
          next: offset + request.limit < rows.length ? "next" : null,
        };
      },
    }
  : {};

const TERMINAL_HANDLERS: MockHandlerMap<HostRpcRegistry> = {
  "epic.listCloudChats": () => ({ chats: [] }),
  "terminal.list": () => ({
    sessions: [
      {
        sessionId: "task-column-terminal",
        scope: { kind: "epic", epicId: EPIC_ID },
        sessionKind: "terminal",
        cwd: "/home/fixture/work",
        shellCommand: "/bin/zsh",
        shellArgs: [],
        cols: 80,
        rows: 24,
        status: "running",
        exitCode: null,
        createdAt: NOW - 90_000,
        title: "Integration test watcher running in the release worktree",
        currentCwd: "/home/fixture/work",
        lifecycleOwner: "manager",
      },
    ],
    homeCwd: "/home/fixture",
  }),
};

const PENDING = new URLSearchParams(window.location.search).get("pending");
const ARCHIVED_PATH =
  new URLSearchParams(window.location.search).get("archivedPath") === "1";
const LIVE_PARENT_ARROW =
  new URLSearchParams(window.location.search).get("liveParent") === "1";
const LAST_ROOT_FOCUS =
  new URLSearchParams(window.location.search).get("lastRootFocus") === "1";
const NEEDS_YOU_CHAT = "wp-anchor-check";
const MANY_WORKER_COUNT = Number(
  new URLSearchParams(window.location.search).get("many") ?? 0,
);
const PROMOTION =
  new URLSearchParams(window.location.search).get("promotion") === "1";
const LOCKED_WORKER = new URLSearchParams(window.location.search).get(
  "lockedworker",
);
const VIRTUAL_BOUNDARY =
  new URLSearchParams(window.location.search).get("boundary") === "1";
const THREAD_CROWD =
  new URLSearchParams(window.location.search).get("threadcrowd") === "1";
const SET_ASIDE_WORKER =
  new URLSearchParams(window.location.search).get("setaside") === "1";
/** Workers that join an unread archived thread, all unread. */
const HIDDEN_WORKERS = Array.from(
  { length: PENDING === "hidden" ? 24 : 0 },
  (_, index) => `wp-hidden-${String(index)}`,
);

/** The workers with an unread failure; the probe changes it. */
let failedChatIds: ReadonlySet<string> = new Set(
  !LAST_ROOT_FOCUS && (PENDING === null || PENDING === "all")
    ? ["wp-glossary"]
    : [],
);

/**
 * `?unread=1`: the bot "Docs writer", one of whose workers failed, and the
 * thread "Rollout timing question" each hold a message to the person they
 * have not read.
 */
const UNREAD_CHAT_IDS: ReadonlySet<string> = unreadChatIds();

function unreadChatIds(): ReadonlySet<string> {
  if (PENDING === "hidden") {
    return new Set(["wp-old-thread", ...HIDDEN_WORKERS]);
  }
  const unread = new URLSearchParams(window.location.search).get("unread");
  return PENDING === "all" || unread === "1"
    ? new Set(["wp-docs-bot", "wp-thread"])
    : new Set();
}

function indicatorAnswer() {
  const flags = (chatId: string) => ({
    pendingApproval:
      !ARCHIVED_PATH && !LAST_ROOT_FOCUS && chatId === NEEDS_YOU_CHAT,
    pendingInterview: false,
    pendingFork: false,
    unreadFailure: failedChatIds.has(chatId),
    unreadDone: UNREAD_CHAT_IDS.has(chatId),
    unreadCount: 1,
    unreadWorthReading: UNREAD_CHAT_IDS.has(chatId),
  });
  return {
    epics: {},
    chats: Object.fromEntries(
      [NEEDS_YOU_CHAT, ...failedChatIds, ...UNREAD_CHAT_IDS].map((chatId) => [
        chatId,
        flags(chatId),
      ]),
    ),
  };
}

const INDICATOR_HANDLERS: MockHandlerMap<HostRpcRegistry> = {
  "host.notifications.indicatorState": () => ({
    ...indicatorAnswer(),
    complete: true,
    copyDelta: null,
  }),
};

function indicatorState() {
  const answer = indicatorAnswer();
  return { ...answer, byOriginHostId: { [HOST_ID]: answer } };
}
const INDICATORS = createNotificationIndicatorsStore(indicatorState());

const SESSION_HOST_CLIENT = createFixtureSessionHostClient({
  queryClient,
  requestId: () => "task-column-session",
  bearerToken: "tok-1",
  handlers: {
    ...TERMINAL_HANDLERS,
    ...INDICATOR_HANDLERS,
    ...ARCHIVE_HANDLERS,
  },
});
const sessionHostId = SESSION_HOST_CLIENT.getActiveHostId();
if (archiveReview && sessionHostId !== null) {
  recordNegotiatedHostManifest(sessionHostId, {
    "epic.listArchivedChatRecords": { major: 1, minor: 0 },
  });
}

const messengerFactory = createFixtureMessengerFactory({
  requestIdPrefix: "task-column",
  extra: { ...TERMINAL_HANDLERS, ...INDICATOR_HANDLERS, ...ARCHIVE_HANDLERS },
});

function makeMeta(): EarlyMetaEpic {
  return {
    epicLight: {
      id: EPIC_ID,
      title: "Task",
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
  };
}

// A thread row is the person's once someone is signed in. The chats name no
// owner and no starter, so each counts as theirs through the viewer owning it.
useAuthStore.setState({
  status: "signed-in",
  contextMetadata: { userId: VIEWER_ID, username: VIEWER_ID },
  profile: {
    userId: VIEWER_ID,
    userName: "Person",
    email: "person@example.com",
  },
});

const SESSION = openFixtureSession({
  epicId: EPIC_ID,
  userId: null,
  context: makeMeta(),
});
handleHostIds.set(SESSION, HOST_ID);

function artifact(id: string, title: string, age: number): ArtifactProjection {
  return {
    id,
    kind: "spec",
    title,
    layout: "file",
    folderName: id,
    parentId: null,
    artifactRoomId: `${id}-room`,
    createdAt: NOW - age,
    updatedAt: NOW - age,
    status: null,
    createdManually: false,
  };
}

const ARTIFACTS = [
  artifact("task-column-plan", "Release plan", 3_600_000),
  artifact("task-column-notes", "Rollout notes", 7_200_000),
  // Nested under the plan, so the tree has a second level.
  {
    ...artifact("task-column-appendix", "Rollback appendix", 3_000_000),
    parentId: "task-column-plan",
  },
];

function runSettings(harnessId: "claude" | "codex"): ChatRunSettings {
  return {
    ultracode: false,
    harnessId,
    model: "fixture-model",
    permissionMode: "supervised",
    reasoningEffort: null,
    serviceTier: null,
    agentMode: "regular",
    profileId: null,
  };
}

/** A chat of the fixture task, `age` ms after the task began. */
function chat(input: {
  readonly id: string;
  readonly title: string;
  readonly kind: "bot" | "thread" | "agent";
  readonly parentId: string | null;
  readonly age: number;
  readonly archived?: boolean;
  readonly pendingMove?: boolean;
  /** The harness that runs the chat; none when absent. */
  readonly harness?: "claude" | "codex";
}) {
  return chatProjection(input.id, {
    archivedAt: input.archived === true ? NOW - input.age : null,
    title: input.title,
    hostId: HOST_ID,
    // No owner user: the fixture lists no computers, so an owned row would
    // draw the offline lock of a chat whose computer is away.
    userId: archiveFixture ? VIEWER_ID : null,
    pendingMove: input.pendingMove === true,
    chatKind: input.kind,
    threadOf:
      input.kind === "thread" ? (input.parentId ?? undefined) : undefined,
    settings: input.harness === undefined ? null : runSettings(input.harness),
    parentId: input.parentId,
    createdAt: NOW - 3_600_000 + input.age,
    updatedAt: NOW - input.age * 10,
  });
}

const BASE_CHATS = [
  chat({
    id: "wp-release-bot",
    title: "Release helper",
    kind: "bot",
    parentId: null,
    age: 1000,
  }),
  chat({
    id: "wp-reviewer",
    harness: "claude",
    title: "Release reviewer",
    kind: "agent",
    parentId: "wp-release-bot",
    age: 2000,
    archived: ARCHIVED_PATH,
    pendingMove: LOCKED_WORKER !== null,
  }),
  chat({
    id: "wp-changelog",
    harness: "codex",
    title: "Changelog checker",
    kind: "agent",
    parentId: "wp-reviewer",
    age: 3000,
  }),
  chat({
    id: "wp-links",
    harness: "claude",
    title: "Link validator for every page the release notes mention",
    kind: "agent",
    parentId: "wp-changelog",
    age: 4000,
  }),
  chat({
    id: NEEDS_YOU_CHAT,
    harness: "codex",
    title: "Anchor slug check",
    kind: "agent",
    parentId: "wp-links",
    age: 5000,
  }),
  chat({
    id: "wp-migration",
    title: "Migration planner",
    kind: "agent",
    parentId: "wp-release-bot",
    age: 6000,
    archived: LIVE_PARENT_ARROW,
  }),
  ...(ARCHIVED_PATH && !LIVE_PARENT_ARROW
    ? Array.from({ length: 8 }, (_, index) =>
        chat({
          id: `wp-anchor-filler-${String(index)}`,
          title: `Anchor filler ${String(index)}`,
          kind: "agent",
          parentId: "wp-release-bot",
          age: 5000 - index * 100,
        }),
      )
    : []),
  chat({
    id: "wp-deps",
    harness: "claude",
    title: "Dependency audit",
    kind: "agent",
    parentId: "wp-release-bot",
    age: 7000,
    archived: LIVE_PARENT_ARROW,
  }),
  chat({
    id: "wp-thread",
    title: "Rollout timing question",
    kind: "thread",
    parentId: "wp-release-bot",
    age: 8000,
  }),
  chat({
    id: "wp-rehearsal",
    harness: "codex",
    title: "Rollback rehearsal",
    kind: "agent",
    parentId: "wp-thread",
    age: 9000,
  }),
  ...(THREAD_CROWD
    ? Array.from({ length: 80 }, (_, index) =>
        chat({
          id: `wp-crowded-thread-${String(index).padStart(2, "0")}`,
          title: `Crowded thread ${String(index).padStart(2, "0")}`,
          kind: "thread",
          parentId: "wp-release-bot",
          age: 10_000 + index,
        }),
      )
    : []),
  chat({
    id: "wp-docs-bot",
    title: "Docs writer",
    kind: "bot",
    parentId: null,
    age: 500,
  }),
  chat({
    id: "wp-api-ref",
    harness: "claude",
    title: "API reference pass",
    kind: "agent",
    parentId: "wp-docs-bot",
    age: 1500,
  }),
  chat({
    id: "wp-api-examples",
    harness: "codex",
    title: "Example snippets",
    kind: "agent",
    parentId: "wp-api-ref",
    age: 1600,
  }),
  chat({
    id: "wp-api-lint",
    title: "Snippet linter",
    kind: "agent",
    parentId: "wp-api-examples",
    age: 1700,
  }),
  chat({
    id: "wp-screens",
    harness: "claude",
    title: "Screenshot refresh",
    kind: "agent",
    parentId: "wp-docs-bot",
    age: 2500,
  }),
  chat({
    id: "wp-glossary",
    harness: "codex",
    title: "Glossary tidy",
    kind: "agent",
    parentId: "wp-docs-bot",
    age: 3500,
  }),
  chat({
    id: "wp-old-notes",
    title: "Release notes first draft",
    kind: "agent",
    parentId: "wp-release-bot",
    age: 9500,
    archived: true,
  }),
  chat({
    id: "wp-old-glossary",
    title: "Old glossary import",
    kind: "agent",
    parentId: "wp-docs-bot",
    age: 4500,
    archived: true,
  }),
  chat({
    id: "wp-triage-bot",
    title: "Triage helper",
    kind: "bot",
    parentId: null,
    age: 200,
    archived: true,
  }),
  chat({
    id: "wp-triage-a",
    title: "Issue labeler",
    kind: "agent",
    parentId: "wp-triage-bot",
    age: 300,
    archived: true,
  }),
  chat({
    id: "wp-triage-b",
    title: "Duplicate finder",
    kind: "agent",
    parentId: "wp-triage-a",
    age: 400,
    archived: !LAST_ROOT_FOCUS,
  }),
  ...(PENDING === "hidden"
    ? [
        chat({
          id: "wp-old-thread",
          title: "Write tests for the exporter",
          kind: "thread",
          parentId: "wp-release-bot",
          age: 10,
          archived: true,
        }),
      ]
    : []),
  ...HIDDEN_WORKERS.map((id, index) =>
    chat({
      id,
      title: `Exporter check ${String(index + 1)}`,
      kind: "agent",
      parentId: "wp-release-bot",
      age: 20 + index,
    }),
  ),
];

const NESTED_CASE = (() => {
  const value = new URLSearchParams(window.location.search).get("nested");
  return value === "active" || value === "archived" || value === "deleted"
    ? value
    : null;
})();

const NESTED_FAMILY_ROWS: ReadonlyArray<HeldChatRecordRow> =
  NESTED_CASE === null
    ? []
    : THREAD_FAMILY_RECORDS.slice(0, 3)
        .filter((row) => NESTED_CASE !== "deleted" || row.chatId !== "X")
        .map((row) => {
          let title: string;
          let createdAt: number;
          switch (row.chatId) {
            case "B":
              title = "Nested family bot";
              createdAt = NOW - 30_000;
              break;
            case "X":
              title = "Origin thread X";
              createdAt = NOW - 20_000;
              break;
            default:
              title = "Nested thread Y";
              createdAt = NOW - 10_000;
          }
          return {
            ...row,
            title,
            ownerUserId: VIEWER_ID,
            originHostId: HOST_ID,
            createdAt,
            updatedAt: createdAt,
            archived: row.chatId === "X" && NESTED_CASE === "archived",
            archivedAt:
              row.chatId === "X" && NESTED_CASE === "archived"
                ? createdAt
                : null,
          };
        });

const nestedChats = chatRecordsSlice(NESTED_FAMILY_ROWS, VIEWER_ID, null);
const CHATS: ReadonlyArray<(typeof BASE_CHATS)[number]> =
  INVENTORY === null
    ? [
        ...(LAST_ROOT_FOCUS
          ? BASE_CHATS.filter((row) =>
              ["wp-triage-bot", "wp-triage-a", "wp-triage-b"].includes(row.id),
            )
          : BASE_CHATS),
        ...Object.values(nestedChats.byId),
        ...(archiveFixture
          ? [
              ...Array.from(
                { length: archiveThreadTail === null ? 320 : 73 },
                (_, index) =>
                  chat({
                    id: `archive-review-thread-${index}`,
                    title: `Release check ${String(index + 1).padStart(3, "0")}`,
                    kind: "thread",
                    parentId: "wp-release-bot",
                    age: 20_000 + index,
                    archived: archiveThreadTail !== "72" || index !== 72,
                  }),
              ),
              chat({
                id: "wp-old-release-check",
                title: "Previous release checklist",
                kind: "agent",
                parentId: "wp-release-bot",
                age: 18_000,
                archived: true,
              }),
              ...(archiveNesting
                ? [
                    ...Array.from({ length: 80 }, (_, index) =>
                      chat({
                        id: `archive-review-bot-${index}`,
                        title: `Older bot ${index + 1}`,
                        kind: "bot",
                        parentId: null,
                        age: index + 1,
                        archived: true,
                      }),
                    ),
                    ...(keepArchiveBots
                      ? Array.from({ length: 72 }, (_, index) =>
                          chat({
                            id: `archive-kept-worker-${index}`,
                            title: `Active work ${index + 1}`,
                            kind: "agent",
                            parentId: `archive-review-bot-${index}`,
                            age: index + 100,
                          }),
                        )
                      : []),
                    ...(keepArchiveBots
                      ? [
                          chat({
                            id: "archive-kept-thread",
                            title: "An earlier retained bot thread",
                            kind: "thread",
                            parentId: "archive-review-bot-71",
                            age: 100,
                            archived: true,
                          }),
                        ]
                      : []),
                    ...Array.from({ length: 120 }, (_, index) =>
                      chat({
                        id: `triage-archive-thread-${index}`,
                        title:
                          index === 119
                            ? "Triage check 120 with a long conversation title that wraps across several lines"
                            : `Triage check ${index + 1}`,
                        kind: "thread",
                        parentId: "wp-triage-bot",
                        age: 25_000 + index,
                        archived: true,
                      }),
                    ),
                    chat({
                      id: "triage-review-worker",
                      title: "Prior triage summary",
                      kind: "agent",
                      parentId: "triage-archive-thread-119",
                      age: 21_000,
                    }),
                  ]
                : [
                    chat({
                      id: "triage-archive-thread",
                      title: "Triage check",
                      kind: "thread",
                      parentId: "wp-triage-bot",
                      age: 25_000,
                      archived: true,
                    }),
                  ]),
            ]
          : []),
        ...(MANY_WORKER_COUNT > 0
          ? [
              chat({
                id: "wp-many-bot",
                title: "Many workers",
                kind: "bot",
                parentId: null,
                age: 20_000,
              }),
              ...Array.from({ length: MANY_WORKER_COUNT }, (_, index) =>
                chat({
                  id: `wp-many-worker-${String(index).padStart(2, "0")}`,
                  title: `Many worker ${String(index).padStart(2, "0")}`,
                  kind: "agent",
                  parentId: "wp-many-bot",
                  age: 30_000 + index,
                  pendingMove:
                    LOCKED_WORKER === "all" ||
                    (LOCKED_WORKER !== null && index === 50),
                }),
              ),
              ...(MANY_WORKER_COUNT === 101 && PROMOTION
                ? [
                    chat({
                      id: "wp-many-worker-00-child",
                      title: "Many worker zero child",
                      kind: "agent",
                      parentId: "wp-many-worker-00",
                      age: 40_000,
                    }),
                  ]
                : []),
              ...(MANY_WORKER_COUNT === 101 &&
              LOCKED_WORKER !== "first" &&
              LOCKED_WORKER !== "all"
                ? [
                    chat({
                      id: "wp-many-worker-child",
                      title: "Nested helper worker",
                      kind: "agent",
                      parentId: VIRTUAL_BOUNDARY
                        ? "wp-many-worker-51"
                        : "wp-many-worker-50",
                      age: 40_000,
                    }),
                  ]
                : []),
            ]
          : []),
      ]
    : [];
const CHATS_SLICE: ChatsSlice = {
  allIds: CHATS.map((chat) => chat.id),
  byId: Object.fromEntries(CHATS.map((chat) => [chat.id, chat])),
};
const ARTIFACTS_SLICE: ArtifactsSlice = {
  allIds: ARTIFACTS.map((entry) => entry.id),
  byId: Object.fromEntries(ARTIFACTS.map((entry) => [entry.id, entry])),
};
const TREE = projectTreeSlice(ARTIFACTS_SLICE, CHATS_SLICE);

const workingChatIds = LAST_ROOT_FOCUS
  ? []
  : ["wp-deps", "wp-api-ref", "wp-screens"];
if (!LAST_ROOT_FOCUS && !ARCHIVED_PATH) workingChatIds.push("wp-changelog");
const WORKING = new Set(
  keepArchiveBots
    ? [
        ...workingChatIds,
        ...CHATS.map((chat) => chat.id).filter((id) =>
          id.startsWith("archive-kept-worker-"),
        ),
      ]
    : workingChatIds,
);

useAgentActivityStore.setState((state) => {
  const next = new Map(state.byHost);
  next.set(HOST_ID, {
    servedBy: null,
    connectionStatus: "open",
    cloudSyncStatus: null,
    byEpic: new Map([[EPIC_ID, { working: WORKING, turn: WORKING }]]),
    stateFrameSeenThisEpoch: true,
    settled: true,
  });
  return { byHost: next };
});

SESSION.store.setState({
  chatRecordListAuthoritative:
    new URLSearchParams(window.location.search).get("pendingDiscovery") !==
      "1" &&
    (INVENTORY === null || INVENTORY === "empty"),
  chatRecordListFailed: INVENTORY === "failed",
  snapshotLoaded: true,
  tree: TREE,
  artifacts: ARTIFACTS_SLICE,
  chats: CHATS_SLICE,
});
const SET_ASIDE_CHAT_IDS = [
  ...(SET_ASIDE_WORKER ? ["wp-reviewer"] : []),
  // Rows with nothing to focus, between the first worker and the arrow.
  ...(VIRTUAL_BOUNDARY
    ? CHATS.map((row) => row.id).filter(
        (id) => /^wp-many-worker-\d+$/.test(id) && id !== "wp-many-worker-100",
      )
    : []),
];
if (SET_ASIDE_CHAT_IDS.length > 0) {
  const snapshot = applyChatMigrationChange(EMPTY_CHAT_MIGRATION_SLICE, {
    kind: "snapshot",
    generation: "bots-panel-migration",
  });
  SESSION.store.setState({
    chatMigration: applyChatMigrationChange(snapshot, {
      kind: "result",
      frame: {
        generation: "bots-panel-migration",
        seq: 1,
        runId: 1,
        quiet: false,
        outcome: "done",
        reason: null,
        kindlessAreUpdating: false,
        chatCreateReadiness: "ready",
        uncheckedChatIds: [],
        setAsideChatIds: SET_ASIDE_CHAT_IDS.map((chatId) => ({
          ownerUserId: VIEWER_ID,
          chatId,
        })),
        counts: {
          labelled: 1,
          unchecked: 0,
          setAside: SET_ASIDE_CHAT_IDS.length,
          waiting: 0,
        },
      },
    }),
  });
}

if (new URLSearchParams(window.location.search).has("handoff")) {
  registerInitialChatHandoff({
    hostId: HOST_ID,
    userId: VIEWER_ID,
    epicId: EPIC_ID,
    chatId: "opening-bot",
    content: {
      type: "doc",
      content: [
        { type: "paragraph", content: [{ type: "text", text: "Start" }] },
      ],
    },
    settings: runSettings("codex"),
    worktreeIntent: null,
    placement: null,
    opensNewTask: true,
    messageId: "opening-message",
    clientActionId: "opening-action",
    createdAt: NOW,
  });
}

if (PENDING === "all") {
  const approvalChat =
    new URLSearchParams(window.location.search).get("approval") ??
    "wp-release-bot";
  useHostNotificationsStore.getState().applySnapshot({
    attention: { entries: [], nextCursor: null },
    recent: {
      entries: [
        {
          id: "bots-panel-approval",
          updatedAt: NOW,
          readAt: null,
          kind: "approval.requested",
          sourceRef: "bots-panel-approval",
          severity: "needs_action",
          outcome: null,
          resolvedAt: null,
          epicId: EPIC_ID,
          chatId: approvalChat,
          payload: {
            kind: "approval",
            epicId: EPIC_ID,
            chatId: approvalChat,
            chatTitle: chatRow(CHATS_SLICE.byId, approvalChat)?.title ?? "",
            taskTitle: "Task",
            approvalId: "bots-panel-approval",
          },
        },
      ],
      nextCursor: null,
    },
    summary: { unreadCount: 1, attentionCount: 0 },
  });
}

// One open browser, so the Browsers panel has something to search: the header's
// search button waits for a row.
const BROWSER_SESSIONS: BrowserSessionsState = {
  hostId: HOST_ID,
  lifecycle: "live",
  inventoryReady: false,
  canMaterializeElectron: false,
  remoteDesktopAcceptance: null,
  remoteDesktopPlacementPending: false,
  reopenTabHere: null,
  openTabOnWindow: () => Promise.reject(new Error("not used")),
  prepareOpenTabOnWindow: () => {
    throw new Error("not used");
  },
  connectionGeneration: 0,
  items: [],
  viewports: {},
  setViewport: () => Promise.reject(new Error("not used")),
  reportViewport: () => undefined,
  errorMessage: null,
  retry: () => undefined,
  openTab: () => Promise.reject(new Error("not used")),
  prepareOpenTab: () => {
    throw new Error("not used");
  },
  closeTab: () => Promise.reject(new Error("not used")),
  attachTab: () => Promise.reject(new Error("not used")),
  moveTab: () => Promise.reject(new Error("not used")),
};

const BROWSER_CATALOG = {
  status: "ready" as const,
  scope: "cloud" as const,
  records: [
    {
      epicId: EPIC_ID,
      hostId: HOST_ID,
      sessionId: "task-column-browser-session",
      inventoryRevision: 1,
      lastActivityAt: 1,
      tabs: [
        {
          tabId: "task-column-docs",
          title: "Docs",
          url: "https://docs.example.com",
        },
      ],
    },
  ],
  refetch: () => undefined,
};

const VIEW_TAB_ID = useEpicCanvasStore.getState().openEpicTab(EPIC_ID, "Task");
// The header's chip and title read the task's tab from the strip's own store.
useTabsStore.getState().ensurePresent({ kind: "epic", id: VIEW_TAB_ID });

const DRAWER =
  new URLSearchParams(window.location.search).get("drawer") === "1";
const DEPTH = new URLSearchParams(window.location.search).get("depth") === "1";
if (DEPTH)
  useEpicCanvasStore
    .getState()
    .openTileInTab(VIEW_TAB_ID, makeBotsDepthTileRef(EPIC_ID));
useLeftPanelStore.getState().setActivePanelIdAndExpand(VIEW_TAB_ID, "bots");
if (!DRAWER) {
  const sidebar = useLeftPanelStore.getState();
  if (!sidebar.panelSectionCollapsedByPanelId.artifacts)
    sidebar.togglePanelSectionCollapsed("artifacts");
}

const ARCHIVE_VIEWS: Readonly<
  Record<"unarchived" | "all" | "archived", ChatArchiveVisibility>
> = {
  unarchived: CHAT_ARCHIVE_VISIBILITY.Unarchived,
  all: CHAT_ARCHIVE_VISIBILITY.All,
  archived: CHAT_ARCHIVE_VISIBILITY.Archived,
};

export function Column(): ReactNode {
  const pane = useEpicCanvasStore((state) => {
    const canvas = state.canvasByTabId[VIEW_TAB_ID];
    return canvas === undefined ? null : (collectPanes(canvas.root)[0] ?? null);
  });
  useEffect(() => {
    dragStartCount = 0;
    menuStartCount = 0;
    const menuObserver = new MutationObserver((records) => {
      for (const record of records) {
        for (const node of record.addedNodes) {
          if (!(node instanceof HTMLElement)) continue;
          if (
            node.matches('[role="menu"]') ||
            node.querySelector('[role="menu"]')
          ) {
            menuStartCount += 1;
          }
        }
      }
    });
    menuObserver.observe(document.body, { childList: true, subtree: true });
    window.__botsPanelProbe = {
      ready: true,
      archive: (view) => {
        useLeftPanelStore
          .getState()
          .setChatArchiveVisibility(EPIC_ID, ARCHIVE_VIEWS[view]);
      },
      releaseArchiveCounts: () => {
        heldArchiveCounts?.resolve();
        delayedArchiveCounts?.resolve();
        delayedArchiveCounts = null;
      },
      setArchived: (chatId, archived) => {
        const { chats } = SESSION.store.getState();
        const chat = chatRow(chats.byId, chatId);
        if (chat === null) return;
        if (!archived) delayedArchiveCounts = Promise.withResolvers<void>();
        SESSION.store.setState({
          chats: {
            ...chats,
            byId: {
              ...chats.byId,
              [chatId]: { ...chat, archivedAt: archived ? NOW : null },
            },
          },
        });
        void queryClient.refetchQueries({
          type: "active",
          predicate: ({ queryKey }) =>
            hostQueryKeys.matchesTaskMethodOnAnyHost(
              queryKey,
              "epic.listArchivedChatRecords",
              EPIC_ID,
            ),
        });
      },
      archivePageSize: (offset) => archivePageSizes.get(offset) ?? null,
      rename: (chatId, title) => {
        const { chats } = SESSION.store.getState();
        const chat = chatRow(chats.byId, chatId);
        if (chat === null) return;
        SESSION.store.setState({
          chats: {
            ...chats,
            byId: { ...chats.byId, [chatId]: { ...chat, title } },
          },
        });
      },
      failed: (chatIds) => {
        failedChatIds = new Set(chatIds);
        INDICATORS.setState(indicatorState(), true);
      },
      reveal: (chatId) => {
        const chat = chatRow(SESSION.store.getState().chats.byId, chatId);
        revealChatInTaskPanel(SESSION, VIEW_TAB_ID, {
          kind: "chat",
          id: chatId,
          hostId: chat?.hostId ?? SESSION.hostId,
          userId: chat?.userId ?? null,
          published: false,
        });
      },
      dragStarts: () => dragStartCount,
      menuStarts: () => menuStartCount,
      openedChatIds: () =>
        Object.values(
          useEpicCanvasStore.getState().canvasByTabId[VIEW_TAB_ID]
            ?.tilesByInstanceId ?? {},
        ).flatMap((tile) => (tile?.type === "chat" ? [tile.id] : [])),
      layout: () => {
        const canvas = useEpicCanvasStore.getState().canvasByTabId[VIEW_TAB_ID];
        if (canvas === undefined || canvas.root === null) return "";
        const described = (node: TileLayoutNode): string =>
          node.kind === "pane"
            ? `[${node.tabInstanceIds
                .map((id) => canvas.tilesByInstanceId[id]?.name ?? id)
                .join(", ")}]`
            : `${node.direction}(${node.children.map(described).join(" ")})`;
        return described(canvas.root);
      },
    };
    return () => {
      menuObserver.disconnect();
      window.__botsPanelProbe = undefined;
    };
  }, []);
  if (DRAWER) {
    return (
      <div className="flex h-safe-dvh w-full bg-canvas text-canvas-foreground">
        <RootDndProvider>
          <DragStartProbe />
          <div
            data-testid="task-panel-column"
            data-mobile-shell-touch-scope=""
            className="flex h-full w-[87%] flex-col overflow-hidden bg-background pb-safe-bottom"
          >
            <TaskPanelDrawerContext value={() => undefined}>
              <ColumnEdgeContext.Provider value={null}>
                <SidebarProvider
                  defaultOpen
                  className="h-full min-h-0 w-full flex-col"
                >
                  <SnapshotLoadingProvider
                    value={{ snapshotLoaded: true, snapshotFetchError: null }}
                  >
                    <TaskPanel epicId={EPIC_ID} tabId={VIEW_TAB_ID} />
                  </SnapshotLoadingProvider>
                </SidebarProvider>
              </ColumnEdgeContext.Provider>
            </TaskPanelDrawerContext>
          </div>
        </RootDndProvider>
      </div>
    );
  }
  return (
    <div className="flex h-safe-dvh w-full bg-canvas text-canvas-foreground">
      <RootDndProvider>
        <DragStartProbe />
        <EpicSidebarColumn epicId={EPIC_ID} tabId={VIEW_TAB_ID} side="left" />
        <main data-testid="bots-panel-main" className="relative min-w-0 flex-1">
          {DEPTH ? (
            <>
              <BotsDepthView epicId={EPIC_ID} viewTabId={VIEW_TAB_ID} />
              {pane === null ? null : (
                <PaneDropZone
                  paneId={pane.id}
                  viewTabId={VIEW_TAB_ID}
                  tabCount={pane.tabInstanceIds.length}
                />
              )}
            </>
          ) : null}
        </main>
      </RootDndProvider>
    </div>
  );
}

export function ColumnFixture(): ReactNode {
  return (
    <FixtureProviders
      queryClient={queryClient}
      runnerHost={runnerHost}
      messengerFactory={messengerFactory}
    >
      <EpicSessionContext value={SESSION}>
        <EpicSessionHostClientContext value={SESSION_HOST_CLIENT}>
          <EpicViewTabContext value={VIEW_TAB_ID}>
            <TabHostContext value={HOST_ID}>
              <BrowserSessionsProvider epicId={EPIC_ID}>
                <BrowserCatalogContext.Provider value={BROWSER_CATALOG}>
                  <BrowserSessionsContext.Provider value={BROWSER_SESSIONS}>
                    <NotificationIndicatorsContext value={INDICATORS}>
                      <Column />
                    </NotificationIndicatorsContext>
                  </BrowserSessionsContext.Provider>
                </BrowserCatalogContext.Provider>
              </BrowserSessionsProvider>
            </TabHostContext>
          </EpicViewTabContext>
        </EpicSessionHostClientContext>
      </EpicSessionContext>
    </FixtureProviders>
  );
}

mountFixturePage(() => <ColumnFixture />);
