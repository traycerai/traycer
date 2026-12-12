import { type ReactNode } from "react";
import { QueryClient } from "@tanstack/react-query";
import * as Y from "yjs";
import type { SnapshotMetaEpic } from "@traycer/protocol/host/epic/snapshot-meta";
import type { HostNotificationEntry } from "@traycer/protocol/host/notifications/contracts";
import { NeedsYouItem } from "@/components/notifications/needs-you-item";
import { NotificationRow } from "@/components/notifications/notification-row";
import { Toaster } from "@/components/ui/sonner";
import {
  displayNotificationRows,
  type NotificationDisplayTarget,
} from "@/lib/notifications/notification-display";
import { handleHostIds } from "@/lib/registries/epic-session-registry";
import {
  hostFeedId,
  type MergedNotificationRow,
} from "@/stores/notifications/merged-notifications";
import { useHostNotificationsStore } from "@/stores/notifications/host-notifications-store";
import type { ChatProjection } from "@/stores/epics/open-epic/types";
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
 * THE CHAT MARK ON NOTIFICATIONS, in real Chrome.
 *
 * The real bell-list rows (`NotificationRow`, fed from the real host feed
 * store), a real Needs you item and a real toast, about four chats of one
 * task: a bot (approval requested, unread), a worker (failure), a thread
 * (done, read) and a chat of a task that is not open here. `?open=0` leaves the
 * task unopened, so every row draws what the app drew before the mark.
 * `window.__notificationMarksProbe.showToast()` raises the bot's toast.
 */

interface NotificationMarksProbe {
  readonly ready: true;
  readonly showToast: () => void;
}

declare global {
  interface Window {
    __notificationMarksProbe?: NotificationMarksProbe;
  }
}

const EPIC_ID = "notification-marks-epic";
const CLOSED_EPIC_ID = "notification-marks-closed-epic";
const HOST_ID = "notification-marks-host";
const OWNER_ID = "notification-marks-owner";
const NOW = Date.now();
const OPEN = new URLSearchParams(window.location.search).get("open") !== "0";

function chat(
  id: string,
  title: string,
  overrides: Partial<ChatProjection>,
): ChatProjection {
  return {
    id,
    title,
    parentId: null,
    createdAt: NOW - 60_000,
    updatedAt: NOW - 60_000,
    userId: OWNER_ID,
    ownedByViewer: true,
    hostId: HOST_ID,
    pendingMove: false,
    isTitleEditedByUser: false,
    docResident: false,
    archivedAt: null,
    settings: null,
    ...overrides,
  };
}

const CHATS: ReadonlyArray<ChatProjection> = [
  chat("bot", "Builder", { chatKind: "bot" }),
  chat("worker", "Worker", { chatKind: "agent" }),
  chat("thread", "Side thread", { chatKind: "thread", threadOf: "bot" }),
];

function encodeBase64(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes));
}

function makeMeta(): SnapshotMetaEpic {
  return {
    schemaVersion: "1.0",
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
    hostStateVectorBase64: encodeBase64(Y.encodeStateVector(new Y.Doc())),
  };
}

if (OPEN) {
  const session = openFixtureSession({
    epicId: EPIC_ID,
    userId: OWNER_ID,
    meta: makeMeta(),
    seedDoc: Y.encodeStateAsUpdate(new Y.Doc()),
  });
  handleHostIds.set(session, HOST_ID);
  session.store.setState({
    chats: {
      allIds: CHATS.map((entry) => entry.id),
      byId: Object.fromEntries(CHATS.map((entry) => [entry.id, entry])),
    },
  });
}

function entry(input: {
  readonly id: string;
  readonly epicId: string;
  readonly chatId: string;
  readonly severity: HostNotificationEntry["severity"];
  readonly readAt: number | null;
  readonly kind: HostNotificationEntry["kind"];
  readonly payload: HostNotificationEntry["payload"];
  readonly outcome: HostNotificationEntry["outcome"];
  readonly updatedAt: number;
}): HostNotificationEntry {
  return {
    id: input.id,
    updatedAt: input.updatedAt,
    readAt: input.readAt,
    kind: input.kind,
    sourceRef: input.id,
    severity: input.severity,
    outcome: input.outcome,
    resolvedAt: null,
    epicId: input.epicId,
    chatId: input.chatId,
    payload: input.payload,
  };
}

const ENTRIES: ReadonlyArray<HostNotificationEntry> = [
  entry({
    id: "n-bot",
    epicId: EPIC_ID,
    chatId: "bot",
    severity: "needs_action",
    readAt: null,
    kind: "approval.requested",
    outcome: null,
    updatedAt: NOW - 1_000,
    payload: {
      kind: "approval",
      epicId: EPIC_ID,
      chatId: "bot",
      chatTitle: "Builder",
      taskTitle: "Checkout task",
      approvalId: "n-bot",
    },
  }),
  entry({
    id: "n-worker",
    epicId: EPIC_ID,
    chatId: "worker",
    severity: "failure",
    readAt: null,
    kind: "agent.stopped",
    outcome: "errored",
    updatedAt: NOW - 2_000,
    payload: {
      kind: "chat",
      epicId: EPIC_ID,
      chatId: "worker",
      agentName: "Worker",
      taskTitle: "Checkout task",
      outcome: "errored",
      code: "RATE_LIMIT",
    },
  }),
  entry({
    id: "n-thread",
    epicId: EPIC_ID,
    chatId: "thread",
    severity: "done",
    readAt: NOW,
    kind: "agent.stopped",
    outcome: "completed",
    updatedAt: NOW - 3_000,
    payload: {
      kind: "chat",
      epicId: EPIC_ID,
      chatId: "thread",
      agentName: "Side thread",
      taskTitle: "Checkout task",
      outcome: "completed",
    },
  }),
  entry({
    id: "n-unknown",
    epicId: CLOSED_EPIC_ID,
    chatId: "ghost",
    severity: "done",
    readAt: NOW,
    kind: "agent.stopped",
    outcome: "completed",
    updatedAt: NOW - 4_000,
    payload: {
      kind: "chat",
      epicId: CLOSED_EPIC_ID,
      chatId: "ghost",
      agentName: "Elsewhere",
      taskTitle: "Another task",
      outcome: "completed",
    },
  }),
];

useHostNotificationsStore.getState().applySnapshot({
  attention: {
    entries: ENTRIES.filter((e) => e.readAt === null),
    nextCursor: null,
  },
  recent: { entries: ENTRIES, nextCursor: null },
  summary: { unreadCount: 2, attentionCount: 2 },
});

const BOT_ROW: MergedNotificationRow = {
  feedId: hostFeedId("n-bot"),
  source: "host",
  sourceId: "n-bot",
  originHostId: null,
  createdAt: NOW - 1_000,
  readAt: null,
  title: "Builder needs approval",
  body: "Builder • Approval requested",
  payload: {
    kind: "approval",
    epicId: EPIC_ID,
    chatId: "bot",
    chatTitle: "Builder",
    taskTitle: "Checkout task",
    approvalId: "n-bot",
  },
  secrets: null,
  hostKind: "approval.requested",
  appLocalKind: null,
  globalEntry: null,
  severity: "needs_action",
  outcome: null,
  resolvedAt: null,
  sourceRef: "n-bot",
  category: "task",
};

const target: NotificationDisplayTarget = {
  showNotification: () => Promise.resolve("presented"),
  playChime: () => undefined,
  onToastClick: () => undefined,
  notifies: () => true,
};

// The toast renders only in a focused window; a headless page reports none.
document.hasFocus = () => true;

window.__notificationMarksProbe = {
  ready: true,
  showToast: () => {
    displayNotificationRows([BOT_ROW], target, null);
  },
};

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
});
const runnerHost = createFixtureRunnerHost();
const messengerFactory = createFixtureMessengerFactory({
  requestIdPrefix: "notification-chat-marks",
  extra: {},
});

function Page(): ReactNode {
  return (
    <FixtureProviders
      queryClient={queryClient}
      runnerHost={runnerHost}
      messengerFactory={messengerFactory}
    >
      <div className="w-full max-w-md bg-popover text-foreground">
        <ul data-testid="marks-list">
          {ENTRIES.map((e) => (
            <NotificationRow
              key={e.id}
              feedId={hostFeedId(e.id)}
              highlightRelocation={false}
              onActivate={() => undefined}
              onAcknowledge={() => undefined}
              virtual={undefined}
            />
          ))}
        </ul>
        <div data-testid="marks-needs-you" className="p-2">
          <NeedsYouItem
            item={{
              row: BOT_ROW,
              reason: "approval",
              ask: "Approval requested",
              taskTitle: "Checkout task",
              agentTitle: "Builder",
              createdAt: NOW - 1_000,
            }}
            onActivate={() => undefined}
          />
        </div>
      </div>
      <Toaster />
    </FixtureProviders>
  );
}

mountFixturePage(Page);
