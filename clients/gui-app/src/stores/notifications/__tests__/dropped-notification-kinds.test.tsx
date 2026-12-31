import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, renderHook } from "@testing-library/react";
import type { NotificationShowOutcome } from "@traycer-clients/shared/platform/runner-host";
import type { HostNotificationsCloudFeedRowV117 } from "@traycer/protocol/host/notifications/contracts";
import { HOST_OPERATION_BOT_REPLY } from "@traycer/protocol/host/notifications/payloads";
import {
  displayCloudSnapshotArrivals,
  resetNotificationFeedDisplayReceiptsForTests,
} from "@/lib/notifications/notification-display";
import {
  __resetHostNotificationsStoreForTests,
  useHostNotificationsStore,
  type HostNotificationFeedEntry,
} from "@/stores/notifications/host-notifications-store";
import { __resetAppLocalNotificationsStoreForTests } from "@/stores/notifications/app-local-notifications-store";
import {
  captureCloudBulkClearScope,
  useCloudNotificationsStore,
} from "@/stores/notifications/cloud-notifications-store";
import {
  useMergedNotificationRows,
  useMergedNotificationUnreadCount,
  useNotificationBellState,
} from "@/stores/notifications/merged-notifications";

vi.mock("@/lib/notifications/notification-feed-mode", async (importActual) => {
  const actual =
    await importActual<
      typeof import("@/lib/notifications/notification-feed-mode")
    >();
  return {
    ...actual,
    useNotificationFeedMode: () => "cloud",
    useNotificationFeedModeSettling: () => false,
  };
});
vi.mock("@/hooks/host/use-addressable-host-id", () => ({
  useAddressableHostId: () => "host-1",
}));
vi.mock("@/hooks/notifications/use-notification-host", () => ({
  useNotificationResolveHostId: () => "host-1",
  useNotificationResolveHost: () => ({ hostId: "host-1", client: null }),
}));

const AGENT_ID = "agent-failure";
const SANDBOX_NOTICE_PAYLOAD = {
  kind: "sandbox_notice",
  sandboxId: "sbx-1",
  sandboxName: "build box",
  notice: { kind: "resting_destroyed" },
} as const;
const APPLY_FAILED_PAYLOAD = {
  kind: "environment_apply_failed",
  environmentId: "env-1",
  hostId: "host-1",
  hostName: "dev-box",
  itemKey: "settings",
  reason: "settings_not_applied",
} as const;

const PRESENTATION = { epicTitle: "Epic", chatTitle: "Chat" } as const;

function cloudRow(
  entry: HostNotificationsCloudFeedRowV117["entry"],
): HostNotificationsCloudFeedRowV117 {
  return {
    entryId: entry.id,
    originHostId: "host-cloud",
    coalesceKey: `${entry.kind}:${entry.id}`,
    entry,
    presentation: PRESENTATION,
  };
}

function agentFailureEntry(id: string): HostNotificationFeedEntry {
  return {
    id,
    updatedAt: 10,
    readAt: null,
    kind: "agent.stopped",
    sourceRef: id,
    severity: "failure",
    outcome: "errored",
    epicId: "epic-1",
    chatId: "chat-1",
    payload: {
      kind: "chat",
      epicId: "epic-1",
      chatId: "chat-1",
      outcome: "errored",
    },
  };
}

function sandboxNoticeEntry(id: string): HostNotificationFeedEntry {
  return {
    id,
    updatedAt: 10,
    readAt: null,
    kind: "sandbox.notice",
    sourceRef: id,
    severity: "needs_action",
    outcome: "completed",
    epicId: null,
    chatId: null,
    payload: SANDBOX_NOTICE_PAYLOAD,
  };
}

function applyFailedEntry(id: string): HostNotificationFeedEntry {
  return {
    id,
    updatedAt: 10,
    readAt: null,
    kind: "environment.apply.failed",
    sourceRef: id,
    severity: "failure",
    outcome: "errored",
    epicId: null,
    chatId: null,
    payload: APPLY_FAILED_PAYLOAD,
  };
}

function secretGrantEntry(id: string): HostNotificationFeedEntry {
  return {
    id,
    updatedAt: 10,
    readAt: null,
    kind: "secret.grant.requested",
    sourceRef: id,
    severity: "needs_action",
    outcome: null,
    resolvedAt: null,
    epicId: "epic-1",
    chatId: "chat-1",
    payload: {
      kind: "secret_grant_request",
      requestId: id,
      hostId: "host-1",
      secretName: "DB_PASSWORD",
      destination: "db.example.com",
      port: 3306,
      protocol: "mysql",
      reason: "Run the migration",
      sandboxName: "build-box",
      epicId: "epic-1",
      chatId: "chat-1",
    },
  };
}

/** A sandbox push: an ordinary agent row kind, told apart by its entry key. */
const SANDBOX_PUSH_ID = "sandbox-resting:sbx-1:7d";

function applyHost(
  entries: ReadonlyArray<HostNotificationFeedEntry>,
  summary: { readonly unreadCount: number; readonly attentionCount: number },
): void {
  useHostNotificationsStore.getState().applySnapshot({
    attention: { entries, nextCursor: null },
    recent: { entries, nextCursor: null },
    summary,
  });
}

function readCenter() {
  return renderHook(() => ({
    sourceIds: useMergedNotificationRows().map((row) => row.sourceId),
    bell: useNotificationBellState(),
    unread: useMergedNotificationUnreadCount(),
  })).result.current;
}

describe("sandbox, environment-apply and secret-grant notices stay out of the notification center", () => {
  beforeEach(() => {
    __resetHostNotificationsStoreForTests();
    __resetAppLocalNotificationsStoreForTests();
    resetNotificationFeedDisplayReceiptsForTests();
    useCloudNotificationsStore.getState().reset();
    applyHost([], { unreadCount: 0, attentionCount: 0 });
  });

  afterEach(() => {
    cleanup();
    useCloudNotificationsStore.getState().reset();
  });

  // Each summary counts the dropped rows too, as the feed's own does: the
  // bell and the unread count must come out as the one agent row alone.
  const ONE_AGENT_FAILURE = {
    sourceIds: [AGENT_ID],
    bell: { kind: "attention", count: 1 },
    unread: 1,
  };

  it("drops them from a cloud snapshot", () => {
    useCloudNotificationsStore.getState().applySnapshot({
      rows: [
        cloudRow(agentFailureEntry(AGENT_ID)),
        cloudRow(sandboxNoticeEntry("sandbox-notice-row")),
        cloudRow(applyFailedEntry("apply-failed-row")),
        cloudRow(secretGrantEntry("secret-grant-row")),
      ],
      summary: { totalCount: 4, unreadCount: 4, attentionCount: 4 },
      version: 3,
    });

    expect(readCenter()).toEqual(ONE_AGENT_FAILURE);
  });

  it("drops them from a cloud replica seed", () => {
    useCloudNotificationsStore.getState().seedFromReplica({
      sourceGeneration: null,
      accountId: "user-a",
      rows: [
        cloudRow(agentFailureEntry(AGENT_ID)),
        cloudRow(sandboxNoticeEntry("sandbox-notice-row")),
        cloudRow(applyFailedEntry("apply-failed-row")),
      ],
      summary: { totalCount: 3, unreadCount: 3, attentionCount: 3 },
    });

    expect(readCenter()).toEqual(ONE_AGENT_FAILURE);
  });

  it("drops a cloud push keyed for a sandbox, whatever its row kind", () => {
    useCloudNotificationsStore.getState().applySnapshot({
      rows: [
        cloudRow(agentFailureEntry(AGENT_ID)),
        cloudRow(agentFailureEntry(SANDBOX_PUSH_ID)),
      ],
      summary: { totalCount: 2, unreadCount: 2, attentionCount: 2 },
      version: 3,
    });

    expect(readCenter()).toEqual(ONE_AGENT_FAILURE);
  });

  it("drops rows a host still holds", () => {
    useCloudNotificationsStore.getState().applySnapshot({
      rows: [],
      summary: { totalCount: 0, unreadCount: 0, attentionCount: 0 },
      version: 3,
    });
    applyHost(
      [
        agentFailureEntry(AGENT_ID),
        sandboxNoticeEntry("host-sandbox-notice"),
        applyFailedEntry("host-apply-failed"),
        secretGrantEntry("host-secret-grant"),
      ],
      { unreadCount: 4, attentionCount: 4 },
    );

    expect(readCenter()).toEqual(ONE_AGENT_FAILURE);
  });

  const botFinished: HostNotificationFeedEntry = {
    id: "bot-finished-1",
    updatedAt: 10,
    readAt: null,
    kind: "host.operation.finished",
    sourceRef: "bot-finished-1",
    severity: "done",
    outcome: "completed",
    epicId: "bot-1",
    chatId: null,
    payload: {
      kind: "bot_conversation",
      event: "bot.reply",
      operation: HOST_OPERATION_BOT_REPLY,
      title: "Tracy",
      message: "Reply in thread",
      botId: "bot-1",
      conversationId: "conv-1",
      threadId: "thread-1",
      messageId: "m-1",
      authorUserId: null,
      mention: false,
    },
  };

  it.each(["read", "clear"])(
    "keeps off-window notifications covered after bulk %s beside a bot reply",
    (action) => {
      const store = useCloudNotificationsStore.getState();
      const rows = [
        cloudRow(agentFailureEntry("a")),
        cloudRow(agentFailureEntry("b")),
        cloudRow(botFinished),
      ];
      const summary = { totalCount: 4, unreadCount: 4, attentionCount: 4 };
      store.applySnapshot({ rows, summary, version: 10 });
      const confirmation = {
        version: 12,
        accountId: null,
        overlayEpoch: store.overlayEpoch,
      };
      if (action === "read") {
        store.markAllReadLocally(100);
        store.confirmBulkReadOverlay({ ...confirmation, readAt: 100 });
      } else {
        const scope = captureCloudBulkClearScope(
          useCloudNotificationsStore.getState(),
        );
        store.confirmBulkClearOverlay({ ...confirmation, scope });
      }
      // A read arrival keeps the total above zero even after Clear all.
      const arrival = cloudRow({ ...agentFailureEntry("new"), readAt: 101 });
      store.applySnapshot({
        rows: [arrival, ...rows],
        summary: { ...summary, totalCount: 5 },
        version: 11,
      });
      expect(useCloudNotificationsStore.getState().summary).toEqual({
        totalCount: action === "read" ? 5 : 1,
        unreadCount: 0,
        attentionCount: 0,
      });
    },
  );

  it("shows and counts bot.told and connector.approved while dropping a bot's finished row", async () => {
    const botTold: HostNotificationFeedEntry = {
      id: "bot-told-1",
      updatedAt: 30,
      readAt: null,
      kind: "bot.told",
      sourceRef: "bot-told-1",
      severity: "done",
      outcome: "completed",
      epicId: "epic-1",
      chatId: "bot-1",
      payload: {
        kind: "bot_told",
        epicId: "epic-1",
        chatId: "bot-1",
        messageId: "answer-1",
        title: "Incident triage found a cause",
        message: "Carts reach summary without a total.",
        sender: { chatKind: "bot", mascot: "docs-bot" },
      },
    };
    const connectorApproved: HostNotificationFeedEntry = {
      id: "connector-approved-1",
      updatedAt: 20,
      readAt: null,
      kind: "connector.approved",
      sourceRef: "connector-approved-1",
      severity: "done",
      outcome: "completed",
      epicId: null,
      chatId: null,
      payload: {
        kind: "connector_approved",
        environmentId: "env-1",
        catalogueId: "sentry",
        title: "A Sentry admin approved Acme",
        message: "Sentry",
      },
    };
    const cloudRows = [
      cloudRow(botTold),
      {
        ...cloudRow(connectorApproved),
        presentation: { epicTitle: null, chatTitle: null },
      },
      cloudRow(botFinished),
    ];
    const shownTitles: string[] = [];

    await displayCloudSnapshotArrivals(cloudRows, {
      showNotification: (request) => {
        shownTitles.push(request.title);
        return Promise.resolve<NotificationShowOutcome>("presented");
      },
      playChime: vi.fn(),
      onToastClick: vi.fn(),
      notifies: () => true,
    });
    const snapshot = {
      rows: cloudRows,
      summary: { totalCount: 3, unreadCount: 3, attentionCount: 0 },
      version: 3,
    };
    const store = useCloudNotificationsStore.getState();
    store.applySnapshot(snapshot);

    expect(shownTitles).toEqual([
      "Incident triage found a cause",
      "A Sentry admin approved Acme",
    ]);
    expect(readCenter()).toMatchObject({
      bell: { kind: "quietDot" },
      unread: 2,
    });

    store.markReadLocally(botTold.id, 10);
    store.markReadLocally(connectorApproved.id, 11);
    store.applySnapshot(snapshot);
    expect(useCloudNotificationsStore.getState().summary).toEqual({
      totalCount: 3,
      unreadCount: 0,
      attentionCount: 0,
    });
  });
});
