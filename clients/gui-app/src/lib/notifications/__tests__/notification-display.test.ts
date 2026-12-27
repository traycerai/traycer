import { assistantTaskIdFor } from "@traycer/protocol/host/epic/assistant-task";
import {
  PLAIN_LOOK,
  signInFor,
} from "@/components/task-bots/__tests__/chat-mark-fixture";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { isValidElement, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  HostNotificationEntry,
  HostNotificationsCloudFeedRow,
  HostNotificationsCloudFeedRowV112,
} from "@traycer/protocol/host/notifications/contracts";
import {
  dismissResolvedRequestNotificationToasts,
  displayAppLocalNotification,
  displayCloudSnapshotArrivals,
  displayForwardedForegroundNotification,
  displayHostChannelEmission,
  displayNotificationRows,
  notificationReplaceKey,
  resetNotificationRequestToastTracking,
  resetNotificationFeedDisplayReceiptsForTests,
  type NotificationDisplayTarget,
} from "@/lib/notifications/notification-display";
import type {
  NotificationForegroundDisplay,
  NotificationShowOutcome,
} from "@traycer-clients/shared/platform/runner-host";
import {
  projectNotificationFeedDisplay,
  type NotificationFeedOccurrence,
} from "@traycer-clients/shared/notifications/feed-delivery";
import { buildNotificationActivationEnvelope } from "@/lib/notifications/notification-activation-envelope";
import type { NotificationShowRequest } from "@/hooks/notifications/use-notifications";
import type { MergedNotificationRow } from "@/stores/notifications/merged-notifications";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useCloudNotificationsStore } from "@/stores/notifications/cloud-notifications-store";
import {
  __resetHostNotificationsStoreForTests,
  useHostNotificationsStore,
} from "@/stores/notifications/host-notifications-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { makeOpenableNodeRef } from "@/stores/epics/canvas/types";
import {
  chatProjection,
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import type { AppLocalNotificationEntry } from "@/stores/notifications/app-local-notifications-store";

interface CapturedToast {
  readonly title: ReactNode;
  readonly options: {
    readonly description: string | undefined;
    readonly id: string;
    readonly onDismiss: (() => void) | undefined;
    readonly onAutoClose: (() => void) | undefined;
  };
}

const toastCalls = vi.hoisted((): CapturedToast[] => []);
const toastDismissCalls = vi.hoisted(
  (): Array<string | number | undefined> => [],
);

vi.mock("sonner", () => ({
  toast: Object.assign(
    (title: ReactNode, options: CapturedToast["options"]): string => {
      toastCalls.push({ title, options });
      return options.id;
    },
    {
      dismiss: (id: string | number | undefined): void => {
        toastDismissCalls.push(id);
      },
    },
  ),
}));

function row(title: string): MergedNotificationRow {
  return {
    feedId: "host:n-1",
    source: "host",
    sourceId: "n-1",
    originHostId: null,
    createdAt: 10,
    readAt: null,
    title,
    body: "New chat • Done",
    payload: { kind: "chat", epicId: "epic-1", chatId: "chat-1" },
    hostKind: "agent.stopped",
    appLocalKind: null,
    severity: "done",
    outcome: "completed",
    resolvedAt: null,
    sourceRef: null,
    category: "task",
  };
}

describe("notification display", () => {
  beforeEach(() => {
    toastCalls.length = 0;
    toastDismissCalls.length = 0;
    resetNotificationFeedDisplayReceiptsForTests();
    // The in-app toast only renders in a focused window; jsdom reports
    // unfocused by default.
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    cleanup();
  });

  it("shows exactly one toast and one chime for one display emission", () => {
    const showNotification = vi.fn(() =>
      Promise.resolve<NotificationShowOutcome>("presented"),
    );
    const playChime = vi.fn();

    displayNotificationRows(
      [row("Checkout notifications")],
      {
        showNotification,
        playChime,
        onToastClick: vi.fn(),
        notifies: () => true,
      },
      "origin-host-1",
    );

    expect(showNotification).toHaveBeenCalledOnce();
    expect(showNotification).toHaveBeenCalledWith({
      title: "Checkout notifications",
      body: "New chat • Done",
      payload: buildNotificationActivationEnvelope({
        route: {
          kind: "chat",
          epicId: "epic-1",
          chatId: "chat-1",
        },
        feed: { source: "host", id: "n-1" },
        chimeEventType: "done",
        originHostId: "origin-host-1",
        sender: null,
      }),
      replaceKey: 'host:chat:["epic-1","chat-1"]',
      deliveryKey: JSON.stringify([JSON.stringify(["host:n-1", 10, null])]),
      feedSource: "host",
      foregroundAppLocal: null,
      senderMark: null,
    });
    expect(toastCalls).toHaveLength(1);
    expect(toastCalls[0]?.options.id).toBe('host:chat:["epic-1","chat-1"]');
    expect(toastCalls[0]?.options.description).toBeUndefined();
    expect(playChime).toHaveBeenCalledOnce();
  });

  it("carries the app-local origin host through native display", async () => {
    const showNotification = vi.fn(() =>
      Promise.resolve<NotificationShowOutcome>("presented"),
    );
    const entry: AppLocalNotificationEntry = {
      id: "stream.transport.error:host-b:chat-1:lost",
      originHostId: "host-b",
      updatedAt: 10,
      readAt: null,
      kind: "stream.transport.error",
      sourceRef: "chat-1",
      payload: { kind: "chat", epicId: "epic-1", chatId: "chat-1" },
      message: "Agent stream closed unexpectedly",
      detail: "Connection lost",
      displayedUpdatedAt: null,
    };

    await displayAppLocalNotification(
      entry,
      {
        showNotification,
        playChime: vi.fn(),
        onToastClick: vi.fn(),
        notifies: () => true,
      },
      { deliveryKey: "delivery-1", userId: "user-1", inboxOnly: false },
    );

    expect(showNotification).toHaveBeenCalledWith(
      expect.objectContaining({
        payload: buildNotificationActivationEnvelope({
          route: { kind: "chat", epicId: "epic-1", chatId: "chat-1" },
          feed: { source: "app-local", id: entry.id },
          chimeEventType: "failure",
          originHostId: "host-b",
          sender: null,
        }),
      }),
    );
  });

  describe("an app-local notification's picture", () => {
    afterEach(() => {
      coolAllEpics();
    });

    const appearance = { mark: null, color: "#2563eb" };

    function streamFailure(chatId: string | null): AppLocalNotificationEntry {
      return {
        id: `stream.transport.error:host-b:${chatId ?? "none"}:lost`,
        originHostId: "host-b",
        updatedAt: 10,
        readAt: null,
        kind: "stream.transport.error",
        sourceRef: chatId ?? "none",
        payload:
          chatId === null ? null : { kind: "chat", epicId: "epic-1", chatId },
        message: "Agent stream closed unexpectedly",
        detail: "Connection lost",
        displayedUpdatedAt: null,
      };
    }

    async function shown(entry: AppLocalNotificationEntry) {
      const showNotification = vi.fn((_input: NotificationShowRequest) =>
        Promise.resolve<NotificationShowOutcome>("presented"),
      );
      await displayAppLocalNotification(
        entry,
        {
          showNotification,
          playChime: vi.fn(),
          onToastClick: vi.fn(),
          notifies: () => true,
        },
        { deliveryKey: "delivery-1", userId: "user-1", inboxOnly: false },
      );
      expect(showNotification).toHaveBeenCalledOnce();
      return showNotification.mock.calls[0][0];
    }

    it.each([
      [
        "bot",
        { chatKind: "bot" as const, appearance },
        { kind: "bot", botChatId: "chat-1", appearance },
      ],
      [
        "thread",
        { chatKind: "thread" as const, parentId: "bot" },
        { kind: "thread" },
      ],
      ["worker", { chatKind: "agent" as const }, { kind: "agent" }],
    ])(
      "sends an open task's %s mark with the request",
      async (_name, overrides, senderMark) => {
        warmEpic("epic-1", [
          chatProjection("bot", { chatKind: "bot" }),
          chatProjection("chat-1", overrides),
        ]);

        const request = await shown(streamFailure("chat-1"));

        expect(request.senderMark).toEqual(senderMark);
        expect(request).toMatchObject({
          title: "Agent stream closed unexpectedly",
          deliveryKey: "delivery-1",
          feedSource: "app-local",
          foregroundAppLocal: {
            userId: "user-1",
            entry: { id: streamFailure("chat-1").id, updatedAt: 10 },
            inboxOnly: false,
          },
        });
      },
    );

    it("sends the assistant task's bot plain, in ink", async () => {
      signInFor("user-1");
      const epicId = assistantTaskIdFor("user-1");
      warmEpic(epicId, [chatProjection("chat-1", { chatKind: "bot" })]);
      const payload = { kind: "chat" as const, epicId, chatId: "chat-1" };

      const request = await shown({ ...streamFailure("chat-1"), payload });

      expect(request.senderMark).toMatchObject({ appearance: PLAIN_LOOK });
    });

    it("sends no mark for an entry about no chat", async () => {
      warmEpic("epic-1", [chatProjection("chat-1", { chatKind: "bot" })]);

      const request = await shown(streamFailure(null));

      expect(request.senderMark).toBeNull();
    });

    it("sends no mark for a chat whose task is not open", async () => {
      const request = await shown(streamFailure("chat-1"));

      expect(request.senderMark).toBeNull();
    });
  });

  describe("an app-local row the caller marks inbox-only", () => {
    const entry: AppLocalNotificationEntry = {
      id: "host.error:muted",
      updatedAt: 10,
      readAt: null,
      kind: "host.error",
      sourceRef: "muted",
      payload: null,
      message: "Host error",
      detail: "Details",
      displayedUpdatedAt: null,
    };

    it("sends the request marked inbox-only, with no toast and no chime even when undeliverable", async () => {
      const showNotification = vi.fn((_input: NotificationShowRequest) =>
        Promise.resolve<NotificationShowOutcome>("undeliverable"),
      );
      const playChime = vi.fn();

      await displayAppLocalNotification(
        entry,
        {
          showNotification,
          playChime,
          onToastClick: vi.fn(),
          // The caller's decision stands whatever the device would say now.
          notifies: () => true,
        },
        { deliveryKey: "delivery-1", userId: "user-1", inboxOnly: true },
      );

      expect(showNotification).toHaveBeenCalledOnce();
      expect(
        showNotification.mock.calls[0][0].foregroundAppLocal,
      ).toMatchObject({ userId: "user-1", inboxOnly: true });
      expect(toastCalls).toHaveLength(0);
      expect(playChime).not.toHaveBeenCalled();
    });

    it("lets the shell's failure propagate so the receipt stays pending", async () => {
      const showNotification = vi.fn(() => Promise.reject(new Error("ipc")));

      await expect(
        displayAppLocalNotification(
          entry,
          {
            showNotification,
            playChime: vi.fn(),
            onToastClick: vi.fn(),
            notifies: () => true,
          },
          { deliveryKey: "delivery-1", userId: "user-1", inboxOnly: true },
        ),
      ).rejects.toThrow("ipc");
      expect(toastCalls).toHaveLength(0);
    });

    it("sends inboxOnly false, with a toast, when the caller does not mark it", async () => {
      const showNotification = vi.fn((_input: NotificationShowRequest) =>
        Promise.resolve<NotificationShowOutcome>("presented"),
      );

      await displayAppLocalNotification(
        entry,
        {
          showNotification,
          playChime: vi.fn(),
          onToastClick: vi.fn(),
          notifies: () => true,
        },
        { deliveryKey: "delivery-1", userId: "user-1", inboxOnly: false },
      );

      expect(
        showNotification.mock.calls[0][0].foregroundAppLocal,
      ).toMatchObject({ inboxOnly: false });
      expect(toastCalls).toHaveLength(1);
    });
  });

  it("derives replacement keys from notification entities", () => {
    const chatRow = row("Question waiting");
    const epicRow: MergedNotificationRow = {
      ...chatRow,
      sourceId: "epic-entry",
      payload: { kind: "epic", epicId: "epic-2" },
    };
    const interviewRow: MergedNotificationRow = {
      ...chatRow,
      sourceId: "interview-entry",
      payload: {
        kind: "interview",
        epicId: "epic-3",
        chatId: "chat-3",
        interviewBlockId: "interview-1",
      },
    };
    const idFallbackRow: MergedNotificationRow = {
      ...chatRow,
      sourceId: "unparseable-entry",
      payload: null,
    };
    const appLocalRow: MergedNotificationRow = {
      ...chatRow,
      source: "app-local",
      sourceId: "stream.transport.error:chat-1:lost",
    };

    expect(notificationReplaceKey(chatRow)).toBe(
      'host:chat:["epic-1","chat-1"]',
    );
    expect(notificationReplaceKey(epicRow)).toBe("host:epic:epic-2");
    expect(notificationReplaceKey(interviewRow)).toBe(
      'host:chat:["epic-3","chat-3"]',
    );
    expect(notificationReplaceKey(idFallbackRow)).toBe(
      "host:id:unparseable-entry",
    );
    expect(notificationReplaceKey(appLocalRow)).toBe(
      "stream.transport.error:chat-1:lost",
    );
  });

  it("separates a same-millisecond prompt supersede by source ref", () => {
    // An approval reopened inside one Date.now() tick keeps its semantic id
    // and updatedAt and only changes sourceRef. A delivery key without the
    // source ref would collide with the prompt it superseded, and the dedup
    // would suppress the new approval's notification entirely.
    const showNotification = vi.fn(
      (_input: { readonly deliveryKey: string | null }) =>
        Promise.resolve<NotificationShowOutcome>("presented"),
    );
    const prompt: MergedNotificationRow = {
      ...row("Approval needed"),
      sourceId: "approval.requested:chat-1",
      feedId: "host:approval.requested:chat-1",
      sourceRef: "approval-1",
    };
    const reopened: MergedNotificationRow = {
      ...prompt,
      sourceRef: "approval-2",
    };

    displayNotificationRows(
      [prompt],
      {
        showNotification,
        playChime: vi.fn(),
        onToastClick: vi.fn(),
        notifies: () => true,
      },
      null,
    );
    displayNotificationRows(
      [reopened],
      {
        showNotification,
        playChime: vi.fn(),
        onToastClick: vi.fn(),
        notifies: () => true,
      },
      null,
    );

    const keys = showNotification.mock.calls.map((call) => call[0].deliveryKey);
    expect(keys[0]).not.toBe(keys[1]);
    expect(toastCalls).toHaveLength(2);
  });

  it("reuses a chat key across prompt and completion entries", () => {
    const prompt: MergedNotificationRow = {
      ...row("Approval needed"),
      sourceId: "approval-1",
      payload: {
        kind: "approval",
        epicId: "epic-1",
        chatId: "chat-1",
        approvalId: "approval-1",
        sessionId: undefined,
        artifactId: undefined,
      },
    };
    const completion = row("Agent finished");

    expect(notificationReplaceKey(prompt)).toBe(
      notificationReplaceKey(completion),
    );
  });

  it("uses one key for batched notifications", () => {
    const showNotification = vi.fn(() =>
      Promise.resolve<NotificationShowOutcome>("presented"),
    );
    const playChime = vi.fn();
    const onToastClick = vi.fn();
    const first = row("One");

    displayNotificationRows(
      [first, { ...row("Two"), feedId: "host:n-2", sourceId: "n-2" }],
      {
        showNotification,
        playChime,
        onToastClick,
        notifies: () => true,
      },
      "origin-host-1",
    );

    expect(showNotification).toHaveBeenCalledWith({
      title: "Traycer",
      body: "2 new notifications",
      payload: buildNotificationActivationEnvelope({
        route: {
          kind: "chat",
          epicId: "epic-1",
          chatId: "chat-1",
        },
        feed: { source: "host", id: "n-1" },
        chimeEventType: "done",
        originHostId: "origin-host-1",
        sender: null,
      }),
      replaceKey: "notification-batch",
      deliveryKey: JSON.stringify([
        JSON.stringify(["host:n-1", 10, null]),
        JSON.stringify(["host:n-2", 10, null]),
      ]),
      feedSource: "host",
      foregroundAppLocal: null,
      senderMark: null,
    });

    renderActionableToast();
    fireEvent.click(
      screen.getByRole("button", { name: "Traycer 2 new notifications" }),
    );

    expect(onToastClick).toHaveBeenCalledWith(first);
  });

  it("still plays the chime when native notification setup throws", () => {
    const showNotification = vi.fn(() => {
      throw new Error("native notification unavailable");
    });
    const playChime = vi.fn();

    expect(() => {
      displayNotificationRows(
        [row("Checkout notifications")],
        {
          showNotification,
          playChime,
          onToastClick: vi.fn(),
          notifies: () => true,
        },
        null,
      );
    }).not.toThrow();

    expect(playChime).toHaveBeenCalledOnce();
  });

  it("activates the notification represented by the toast when clicked", () => {
    const onToastClick = vi.fn();
    const notification = row("Checkout notifications");

    displayNotificationRows(
      [notification],
      {
        showNotification: vi.fn(() =>
          Promise.resolve<NotificationShowOutcome>("presented"),
        ),
        playChime: vi.fn(),
        onToastClick,
        notifies: () => true,
      },
      "origin-host-1",
    );

    renderActionableToast();
    fireEvent.click(
      screen.getByRole("button", {
        name: "Checkout notifications New chat • Done",
      }),
    );

    expect(onToastClick).toHaveBeenCalledWith(notification);
  });

  it("does not make notifications without a destination clickable", () => {
    const showNotification = vi.fn(() =>
      Promise.resolve<NotificationShowOutcome>("presented"),
    );
    displayNotificationRows(
      [{ ...row("Agent finished"), payload: null }],
      {
        showNotification,
        playChime: vi.fn(),
        onToastClick: vi.fn(),
        notifies: () => true,
      },
      "origin-host-1",
    );

    expect(toastCalls).toHaveLength(1);
    expect(toastCalls[0]?.title).toBe("Agent finished");
    expect(toastCalls[0]?.options.description).toBe("New chat • Done");
    // Payload-less rows still show native, but with a null activation payload.
    expect(showNotification).toHaveBeenCalledWith({
      title: "Agent finished",
      body: "New chat • Done",
      payload: null,
      replaceKey: "host:id:n-1",
      deliveryKey: JSON.stringify([JSON.stringify(["host:n-1", 10, null])]),
      feedSource: "host",
      foregroundAppLocal: null,
      senderMark: null,
    });
  });

  it("uses the standard toast renderer for actionable notifications", () => {
    displayNotificationRows(
      [row("Checkout notifications")],
      {
        showNotification: vi.fn(() =>
          Promise.resolve<NotificationShowOutcome>("presented"),
        ),
        playChime: vi.fn(),
        onToastClick: vi.fn(),
        notifies: () => true,
      },
      null,
    );

    expect(toastCalls).toHaveLength(1);
    expect(isValidElement(toastCalls[0]?.title)).toBe(true);
    expect(toastCalls[0]?.options.description).toBeUndefined();
  });

  it("plays one fallback chime when the shell reports undeliverable", async () => {
    // Platforms where Electron cannot present notifications, app blurred: the
    // main process shows nothing, relays nothing, and burns the delivery key.
    // The winning window - the only one to hear `undeliverable` - owns the
    // sole audible cue; its focus-gated chime was skipped because it is
    // blurred, so this is not a duplicate.
    vi.spyOn(document, "hasFocus").mockReturnValue(false);
    const playChime = vi.fn();

    displayNotificationRows(
      [row("Checkout notifications")],
      {
        showNotification: vi.fn(() =>
          Promise.resolve<NotificationShowOutcome>("undeliverable"),
        ),
        playChime,
        onToastClick: vi.fn(),
        notifies: () => true,
      },
      "origin-host-1",
    );

    await vi.waitFor(() => {
      expect(playChime).toHaveBeenCalledOnce();
    });
    // The toast still rendered - unseen but harmless, and never load-bearing.
    expect(toastCalls).toHaveLength(1);
  });

  it("stays silent in a blurred window when the shell presented elsewhere", async () => {
    vi.spyOn(document, "hasFocus").mockReturnValue(false);
    const playChime = vi.fn();
    const showNotification = vi.fn(() =>
      Promise.resolve<NotificationShowOutcome>("presented"),
    );

    displayNotificationRows(
      [row("Checkout notifications")],
      {
        showNotification,
        playChime,
        onToastClick: vi.fn(),
        notifies: () => true,
      },
      "origin-host-1",
    );

    await vi.waitFor(() => {
      expect(showNotification).toHaveBeenCalledOnce();
    });
    await Promise.resolve();
    expect(playChime).not.toHaveBeenCalled();
  });

  it("stays silent in a blurred window when another window won the delivery", async () => {
    vi.spyOn(document, "hasFocus").mockReturnValue(false);
    const playChime = vi.fn();
    const showNotification = vi.fn(() =>
      Promise.resolve<NotificationShowOutcome>("duplicate"),
    );

    displayNotificationRows(
      [row("Checkout notifications")],
      {
        showNotification,
        playChime,
        onToastClick: vi.fn(),
        notifies: () => true,
      },
      "origin-host-1",
    );

    await vi.waitFor(() => {
      expect(showNotification).toHaveBeenCalledOnce();
    });
    await Promise.resolve();
    expect(playChime).not.toHaveBeenCalled();
  });

  it("chimes once when focus is lost while an undeliverable outcome is pending", async () => {
    // Focused at render (chime played), blurred by the time the shell answers
    // `undeliverable`: the guard is the recorded render-time chime, not a
    // second focus read - a re-read would see "blurred" and double-chime.
    const hasFocus = vi.spyOn(document, "hasFocus");
    hasFocus.mockReturnValueOnce(true);
    hasFocus.mockReturnValue(false);
    const playChime = vi.fn();

    displayNotificationRows(
      [row("Checkout notifications")],
      {
        showNotification: vi.fn(() =>
          Promise.resolve<NotificationShowOutcome>("undeliverable"),
        ),
        playChime,
        onToastClick: vi.fn(),
        notifies: () => true,
      },
      "origin-host-1",
    );

    await vi.waitFor(() => {
      expect(playChime).toHaveBeenCalledOnce();
    });
    await Promise.resolve();
    expect(playChime).toHaveBeenCalledOnce();
  });

  it("chimes once when focus arrives while an undeliverable outcome is pending", async () => {
    // Blurred at render (no chime), focused by the time the shell answers
    // `undeliverable`: nothing has voiced this occurrence yet, so the
    // fallback must still play - a focus re-read would see "focused",
    // assume the render chimed, and leave the arrival silent.
    const hasFocus = vi.spyOn(document, "hasFocus");
    hasFocus.mockReturnValueOnce(false);
    hasFocus.mockReturnValue(true);
    const playChime = vi.fn();

    displayNotificationRows(
      [row("Checkout notifications")],
      {
        showNotification: vi.fn(() =>
          Promise.resolve<NotificationShowOutcome>("undeliverable"),
        ),
        playChime,
        onToastClick: vi.fn(),
        notifies: () => true,
      },
      "origin-host-1",
    );

    await vi.waitFor(() => {
      expect(playChime).toHaveBeenCalledOnce();
    });
    await Promise.resolve();
    expect(playChime).toHaveBeenCalledOnce();
  });

  it("does not double-chime when focus lands before an undeliverable outcome", async () => {
    // Focused at render time -> the focus-gated chime already played. If the
    // main process still answered `undeliverable` (it read focus moments
    // earlier), the fallback must not add a second voice.
    const playChime = vi.fn();

    displayNotificationRows(
      [row("Checkout notifications")],
      {
        showNotification: vi.fn(() =>
          Promise.resolve<NotificationShowOutcome>("undeliverable"),
        ),
        playChime,
        onToastClick: vi.fn(),
        notifies: () => true,
      },
      "origin-host-1",
    );

    await vi.waitFor(() => {
      expect(playChime).toHaveBeenCalledOnce();
    });
    await Promise.resolve();
    expect(playChime).toHaveBeenCalledOnce();
  });
});

function hostEntry(
  id: string,
  chatId: string | null,
  readAt: number | null,
): HostNotificationEntry {
  return {
    id,
    updatedAt: 10,
    readAt,
    kind: "agent.stopped",
    sourceRef: id,
    severity: "done",
    outcome: "completed",
    epicId: "epic-1",
    chatId,
    payload:
      chatId === null
        ? {
            kind: "epic",
            epicId: "epic-1",
            tuiAgentId: "tui-1",
            agentName: "Agent",
            taskTitle: "Task",
            outcome: "completed",
          }
        : {
            kind: "chat",
            epicId: "epic-1",
            chatId,
            agentName: "Agent",
            taskTitle: "Task",
            outcome: "completed",
          },
  };
}

function failureHostEntry(id: string, chatId: string): HostNotificationEntry {
  return {
    id,
    updatedAt: 10,
    readAt: null,
    kind: "agent.stalled",
    sourceRef: id,
    severity: "failure",
    outcome: "errored",
    epicId: "epic-1",
    chatId,
    payload: {
      epicId: "epic-1",
      chatId,
      chatTitle: "Chat",
      agentName: "Agent",
    },
  };
}

function cloudRow(
  id: string,
  chatId: string,
  originHostId: string,
  readAt: number | null,
): HostNotificationsCloudFeedRow {
  return {
    entryId: id,
    originHostId,
    coalesceKey: id,
    entry: hostEntry(id, chatId, readAt),
    presentation: { epicTitle: null, chatTitle: null },
  };
}

/** Mirrors the production canonical occurrence key: a schema tag, the
 * signed-in user id (`null` here - these tests run unauthenticated), origin
 * host, semantic/coalesceKey, updatedAt, sourceRef. */
function feedOccurrenceKey(
  originHostId: string | null,
  coalesceKey: string,
  updatedAt: number,
  sourceRef: string | null,
): string {
  return JSON.stringify([
    "feed-occurrence-v1",
    null,
    originHostId,
    coalesceKey,
    updatedAt,
    sourceRef,
  ]);
}

/** Mirrors the production aggregate delivery key: sorted occurrence keys. */
function aggregateDeliveryKey(keys: ReadonlyArray<string>): string {
  return JSON.stringify([...keys].sort());
}

const N1_KEY = feedOccurrenceKey("stream-host-1", "n-1", 10, "n-1");
const N2_KEY = feedOccurrenceKey("stream-host-1", "n-2", 10, "n-2");

const COMMENT_PAYLOAD = {
  epicId: "epic-1",
  artifactType: "spec",
  artifactId: "spec-1",
  threadId: "thread-1",
  actorName: "Sam",
} as const;

describe("host channel emission focus gate", () => {
  beforeEach(() => {
    toastCalls.length = 0;
    // Isolates the cross-plane dedup receipt set (a module singleton meant to
    // span one renderer's lifetime) between tests, which otherwise disagree
    // about whether an entry id reused across tests is "already delivered".
    resetNotificationFeedDisplayReceiptsForTests();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    useEpicCanvasStore.setState({
      tabsById: {},
      canvasByTabId: {},
      openTabOrder: [],
      activeTabId: null,
      mostRecentTabIdByEpicId: {},
    });
    cleanup();
  });

  function focusChatTile(chatId: string): void {
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    const tabId = useEpicCanvasStore.getState().openEpicTab("epic-1", "Epic 1");
    useEpicCanvasStore.getState().openTileInTab(
      tabId,
      makeOpenableNodeRef({
        id: chatId,
        instanceId: `${chatId}-instance`,
        type: "chat",
        name: "Chat",
        hostId: "stream-host-1",
      }),
    );
  }

  /** Accepts and echoes back everything it was asked to show, as an
   * `undeliverable` structured result - the one outcome that chimes
   * unconditionally, so `playChime` assertions are deterministic regardless
   * of this test file's focus state. (`presented` never chimes locally - the
   * native banner owns the sound - and is exercised on its own below.) */
  function displayTarget() {
    return {
      showNotification: vi.fn((input: NotificationShowRequest) =>
        Promise.resolve<NotificationShowOutcome>({
          kind: "feed",
          outcome: "undeliverable",
          display: projectNotificationFeedDisplay(input.feedOccurrences ?? []),
        }),
      ),
      playChime: vi.fn(),
      onToastClick: vi.fn(),
      notifies: () => true,
    };
  }

  it("interrupts once per burst even when a newer reply supersedes the held delivery", async () => {
    const target = displayTarget();
    const send = (updatedAt: number, burstAt: number) =>
      displayHostChannelEmission(
        [
          {
            ...hostEntry("n-1", "chat-1", null),
            updatedAt,
            payload: {
              kind: "chat",
              epicId: "epic-1",
              chatId: "chat-1",
              agentName: "Sam",
              taskTitle: "Checkout",
              outcome: "completed",
              personReply: { count: 2, preview: "Deployed", burstAt },
            },
          },
        ],
        target,
        "stream-host-1",
      );
    await send(12, 10);
    await send(15, 10);
    expect(target.showNotification).toHaveBeenCalledOnce();
    await send(5000, 5000);
    expect(target.showNotification).toHaveBeenCalledTimes(2);
  });

  it("suppresses rows addressed to the focused chat, including epic rollups", async () => {
    focusChatTile("chat-1");
    const target = displayTarget();

    await displayHostChannelEmission(
      [hostEntry("n-1", "chat-1", null), hostEntry("n-2", null, null)],
      target,
      "stream-host-1",
    );

    expect(target.showNotification).not.toHaveBeenCalled();
    expect(target.playChime).not.toHaveBeenCalled();
    expect(toastCalls).toHaveLength(0);
  });

  it("still displays rows for a sibling chat in the same epic", async () => {
    focusChatTile("chat-1");
    const target = displayTarget();

    await displayHostChannelEmission(
      [hostEntry("n-1", "chat-1", null), hostEntry("n-2", "chat-2", null)],
      target,
      "stream-host-1",
    );

    expect(target.showNotification).toHaveBeenCalledOnce();
    expect(target.playChime).toHaveBeenCalledOnce();
    expect(toastCalls).toHaveLength(1);
    const nativeCall = target.showNotification.mock.calls[0][0];
    expect(nativeCall).toMatchObject({
      payload: {
        kind: "notificationActivation",
        version: 1,
        feed: { source: "host", id: "n-2" },
        originHostId: "stream-host-1",
        route: {
          kind: "chat",
          epicId: "epic-1",
          chatId: "chat-2",
        },
      },
      replaceKey: 'host:chat:["epic-1","chat-2"]',
      // The aggregate key now reflects only this window's VISIBLE set (n-1
      // was filtered by focus), not the whole emission - per-row identity is
      // what main-process dedup consumes now, via `feedOccurrences`.
      deliveryKey: aggregateDeliveryKey([N2_KEY]),
      feedOccurrences: [
        expect.objectContaining({
          key: N2_KEY,
          feedSource: "host",
          replaceKey: 'host:chat:["epic-1","chat-2"]',
        }),
      ],
    });
    expect(nativeCall.feedOccurrences).toHaveLength(1);
    expect(typeof nativeCall.title).toBe("string");
    expect(typeof nativeCall.body).toBe("string");
  });

  it("still displays the same chat when it arrives from another host", async () => {
    focusChatTile("chat-1");
    const target = displayTarget();

    await displayHostChannelEmission(
      [hostEntry("host-b-chat", "chat-1", null)],
      target,
      "stream-host-2",
    );

    expect(target.showNotification).toHaveBeenCalledOnce();
    expect(target.playChime).toHaveBeenCalledOnce();
  });

  it("carries the sender's mark on a displayed occurrence, and none without a sender", async () => {
    const target = displayTarget();
    const base = hostEntry("mark-bot", "chat-1", null);
    if (base.kind !== "agent.stopped" || base.payload.kind !== "chat") {
      throw new Error("a chat id gives a chat row");
    }
    const fromBot: HostNotificationEntry = {
      ...base,
      payload: {
        ...base.payload,
        sender: {
          chatKind: "bot",
          hostId: "stream-host-1",
          bot: {
            chatId: "docs-bot",
            title: "Docs bot",
            appearance: { mark: null, color: "#2563eb" },
          },
        },
      },
    };

    await displayHostChannelEmission([fromBot], target, "stream-host-1");
    await displayHostChannelEmission(
      [hostEntry("mark-none", "chat-2", null)],
      target,
      "stream-host-1",
    );

    expect(target.showNotification).toHaveBeenCalledTimes(2);
    const [withMark, withoutMark] = target.showNotification.mock.calls.map(
      ([input]) => input.feedOccurrences,
    );
    expect(withMark).toEqual([
      expect.objectContaining({
        senderMark: {
          kind: "bot",
          botChatId: "docs-bot",
          appearance: { mark: null, color: "#2563eb" },
        },
      }),
    ]);
    expect(withoutMark).toEqual([
      expect.objectContaining({ senderMark: null }),
    ]);
  });

  it("keeps cloud focus suppression scoped to the row's origin host", async () => {
    focusChatTile("chat-1");
    const target = displayTarget();

    await displayCloudSnapshotArrivals(
      [cloudRow("cloud-host-b-chat", "chat-1", "stream-host-2", null)],
      target,
    );

    expect(target.showNotification).toHaveBeenCalledOnce();
    expect(target.playChime).toHaveBeenCalledOnce();
  });

  it.each([
    [
      "collab.invited",
      "needs_action",
      { kind: "collab_invited", epicId: "epic-1", actorName: "Sam" },
    ],
    [
      "collab.thread.created",
      "info",
      { kind: "collab_thread_created", ...COMMENT_PAYLOAD },
    ],
    [
      "collab.comment.added",
      "info",
      { kind: "collab_comment_added", ...COMMENT_PAYLOAD },
    ],
  ] as const)(
    "announces a %s arrival with the chime of its severity, only while that kind is on",
    async (kind, severity, payload) => {
      const arrival = (id: string): HostNotificationsCloudFeedRowV112 => ({
        entryId: id,
        originHostId: "00000000-0000-0000-0000-000000000000",
        coalesceKey: id,
        entry: {
          id,
          updatedAt: 10,
          readAt: null,
          kind,
          sourceRef: null,
          severity,
          outcome: "completed",
          epicId: "epic-1",
          chatId: null,
          payload,
        },
        presentation: { epicTitle: null, chatTitle: null },
      });
      const off = displayTarget();
      await displayCloudSnapshotArrivals([arrival(`${kind}-off`)], {
        ...off,
        notifies: (eventType) => eventType !== severity,
      });
      expect(off.showNotification).not.toHaveBeenCalled();
      expect(off.playChime).not.toHaveBeenCalled();

      const on = displayTarget();
      await displayCloudSnapshotArrivals([arrival(`${kind}-on`)], on);
      expect(on.showNotification).toHaveBeenCalledOnce();
      expect(on.playChime).toHaveBeenCalledExactlyOnceWith(severity);
    },
  );

  it("skips a cloud arrival that was already read at birth", async () => {
    // No tile is focused here, so the focus gate is disarmed and only the
    // read gate can suppress this row. The origin host marked it read when it
    // wrote it (fresh presence there, or a recovery row), and the local plane
    // never emits one - without this gate every other device toasts it.
    const target = displayTarget();

    await displayCloudSnapshotArrivals(
      [cloudRow("cloud-read-row", "chat-1", "stream-host-2", 20)],
      target,
    );

    expect(target.showNotification).not.toHaveBeenCalled();
    expect(target.playChime).not.toHaveBeenCalled();
    expect(toastCalls).toHaveLength(0);
  });

  it("displays only the unread arrivals of a mixed snapshot diff", async () => {
    const target = displayTarget();

    await displayCloudSnapshotArrivals(
      [
        cloudRow("cloud-read-row", "chat-1", "stream-host-2", 20),
        cloudRow("cloud-unread-row", "chat-2", "stream-host-2", null),
      ],
      target,
    );

    expect(target.showNotification).toHaveBeenCalledOnce();
    expect(target.showNotification.mock.calls[0][0]).toMatchObject({
      payload: {
        kind: "notificationActivation",
        feed: { source: "cloud", id: "cloud-unread-row" },
        originHostId: "stream-host-2",
        route: { kind: "chat", epicId: "epic-1", chatId: "chat-2" },
      },
    });
    expect(toastCalls).toHaveLength(1);
  });

  it("submits concurrent host and cloud copies of one occurrence once", async () => {
    let resolveShow: (outcome: NotificationShowOutcome) => void = () => {};
    const target = {
      ...displayTarget(),
      showNotification: vi.fn(
        () =>
          new Promise<NotificationShowOutcome>((resolve) => {
            resolveShow = resolve;
          }),
      ),
    };
    const host = {
      ...hostEntry("request.opened:shared", "chat-1", null),
      kind: "request.opened" as const,
      sourceRef: "req-shared",
      outcome: null,
      resolvedAt: null,
    };
    const cloud = {
      ...cloudRow("cloud-shared", "chat-1", "stream-host-1", null),
      coalesceKey: "request.opened:shared",
      entry: {
        ...host,
        id: "request.opened:shared",
      },
    };
    const hostPending = displayHostChannelEmission(
      [host],
      target,
      "stream-host-1",
    );
    const cloudPending = displayCloudSnapshotArrivals([cloud], target);

    expect(target.showNotification).toHaveBeenCalledOnce();
    resolveShow("presented");
    await Promise.all([hostPending, cloudPending]);
  });

  it("does not suppress a second cloud occurrence that shares the first coalesceKey", async () => {
    const first = {
      ...cloudRow("e1", "chat-1", "stream-host-1", null),
      coalesceKey: "request.opened:chat-1",
      entry: {
        ...hostEntry("request.opened:chat-1", "chat-1", null),
        kind: "request.opened" as const,
        sourceRef: "req-1",
        outcome: null,
        resolvedAt: null,
      },
    };
    const second = {
      ...cloudRow("e2", "chat-1", "stream-host-1", null),
      coalesceKey: "request.opened:chat-1",
      entry: {
        ...first.entry,
        sourceRef: "req-2",
      },
    };
    const firstTarget = displayTarget();
    await displayCloudSnapshotArrivals([first], firstTarget);
    dismissResolvedRequestNotificationToasts({
      requestIds: [],
      cloudEntryIds: ["e1"],
      hostNotificationIds: [],
    });
    const secondTarget = displayTarget();
    await displayCloudSnapshotArrivals([second], secondTarget);
    expect(secondTarget.showNotification).toHaveBeenCalledOnce();
  });

  it("skips resolved unread request.opened entries with no sourceRef in both feeds", async () => {
    const hostTarget = displayTarget();
    await displayHostChannelEmission(
      [
        {
          ...hostEntry("request.opened:null-ref", "chat-1", null),
          kind: "request.opened",
          sourceRef: null,
          outcome: null,
          resolvedAt: 10,
        },
      ],
      hostTarget,
      "stream-host-1",
    );
    const cloudTarget = displayTarget();
    await displayCloudSnapshotArrivals(
      [
        {
          ...cloudRow("null-ref-entry", "chat-1", "stream-host-1", null),
          coalesceKey: "request.opened:null-ref",
          entry: {
            ...hostEntry("request.opened:null-ref", "chat-1", null),
            kind: "request.opened",
            sourceRef: null,
            outcome: null,
            resolvedAt: 10,
          },
        },
      ],
      cloudTarget,
    );
    expect(hostTarget.showNotification).not.toHaveBeenCalled();
    expect(cloudTarget.showNotification).not.toHaveBeenCalled();
  });

  describe("when a kind's Notify switch is off", () => {
    function failureOff() {
      return {
        ...displayTarget(),
        notifies: (kind: string) => kind !== "failure",
      };
    }

    it("shows only the kinds that notify from a mixed host batch", async () => {
      const target = failureOff();

      await displayHostChannelEmission(
        [hostEntry("n-1", "chat-1", null), failureHostEntry("n-2", "chat-2")],
        target,
        "stream-host-1",
      );

      expect(target.showNotification).toHaveBeenCalledOnce();
      expect(target.showNotification.mock.calls[0][0].feedOccurrences).toEqual([
        expect.objectContaining({ key: N1_KEY }),
      ]);
      expect(target.playChime).toHaveBeenCalledExactlyOnceWith("done");
      expect(toastCalls).toHaveLength(1);
    });

    it("shows nothing for a host batch of only refused kinds", async () => {
      const target = failureOff();

      await displayHostChannelEmission(
        [failureHostEntry("n-2", "chat-2")],
        target,
        "stream-host-1",
      );

      expect(target.showNotification).not.toHaveBeenCalled();
      expect(target.playChime).not.toHaveBeenCalled();
      expect(toastCalls).toHaveLength(0);
    });

    it("does not replay a refused occurrence once its kind is turned on", async () => {
      const refusing = failureOff();
      await displayHostChannelEmission(
        [failureHostEntry("n-2", "chat-2")],
        refusing,
        "stream-host-1",
      );

      const notifying = displayTarget();
      await displayHostChannelEmission(
        [failureHostEntry("n-2", "chat-2"), hostEntry("n-1", "chat-1", null)],
        notifying,
        "stream-host-1",
      );

      expect(notifying.showNotification).toHaveBeenCalledOnce();
      expect(
        notifying.showNotification.mock.calls[0][0].feedOccurrences,
      ).toEqual([expect.objectContaining({ key: N1_KEY })]);
    });

    it("applies to cloud arrivals the same way, and never replays them", async () => {
      const refusing = failureOff();
      const failureRow = {
        ...cloudRow("cloud-failure-row", "chat-2", "stream-host-2", null),
        entry: failureHostEntry("cloud-failure-row", "chat-2"),
      };

      await displayCloudSnapshotArrivals(
        [
          cloudRow("cloud-done-row", "chat-1", "stream-host-2", null),
          failureRow,
        ],
        refusing,
      );

      expect(refusing.showNotification).toHaveBeenCalledOnce();
      expect(refusing.showNotification.mock.calls[0][0]).toMatchObject({
        payload: { feed: { source: "cloud", id: "cloud-done-row" } },
      });

      const notifying = displayTarget();
      await displayCloudSnapshotArrivals([failureRow], notifying);

      expect(notifying.showNotification).not.toHaveBeenCalled();
    });
  });

  it("still skips an unread cloud arrival for the focused entity", async () => {
    // The read gate is additive: focus suppression on this window's own
    // entity keeps working for rows the origin host left unread.
    focusChatTile("chat-1");
    const target = displayTarget();

    await displayCloudSnapshotArrivals(
      [cloudRow("cloud-focused-row", "chat-1", "stream-host-1", null)],
      target,
    );

    expect(target.showNotification).not.toHaveBeenCalled();
    expect(toastCalls).toHaveLength(0);
  });

  it("shares the sibling occurrence's key across a focused and a background window", async () => {
    // Per-row identity (`feedOccurrences`), not the aggregate `deliveryKey`,
    // is what lets a real main process dedupe the SAME occurrence delivered
    // by two windows: a focused window that drops its own chat's row and a
    // background window that keeps it must still agree on the shared
    // sibling row's key, even though their visible sets - and so their
    // aggregate batch identity - differ.
    const entries = [
      hostEntry("n-1", "chat-1", null),
      hostEntry("n-2", "chat-2", null),
    ];

    focusChatTile("chat-1");
    const focused = displayTarget();
    await displayHostChannelEmission(entries, focused, "stream-host-1");

    // Each simulated window is a SEPARATE renderer process in reality, each
    // with its own dedup receipt singleton. This test module holds only one,
    // so it must be reset between windows - otherwise the background
    // window's delivery would be wrongly suppressed as "already seen" by the
    // focused window's own receipt, which is not what either real window
    // would observe.
    resetNotificationFeedDisplayReceiptsForTests();
    vi.spyOn(document, "hasFocus").mockReturnValue(false);
    const background = displayTarget();
    await displayHostChannelEmission(entries, background, "stream-host-1");

    const focusedCall = focused.showNotification.mock.calls[0][0];
    const backgroundCall = background.showNotification.mock.calls[0][0];

    // Focused window filtered its own chat's row; only the sibling is visible.
    expect(focusedCall.feedOccurrences).toHaveLength(1);
    expect(backgroundCall.feedOccurrences).toHaveLength(2);
    expect(focusedCall.feedOccurrences?.[0]?.key).toBe(N2_KEY);
    expect(
      backgroundCall.feedOccurrences?.some((occ) => occ.key === N2_KEY),
    ).toBe(true);
    expect(
      backgroundCall.feedOccurrences?.some((occ) => occ.key === N1_KEY),
    ).toBe(true);

    // The aggregate batch identity is NOT forced equal across windows
    // anymore - it reflects each window's own visible set.
    expect(focusedCall.deliveryKey).toBe(aggregateDeliveryKey([N2_KEY]));
    expect(backgroundCall.deliveryKey).toBe(
      aggregateDeliveryKey([N1_KEY, N2_KEY]),
    );
    expect(focusedCall.deliveryKey).not.toBe(backgroundCall.deliveryKey);

    // Each simulated window still renders its own subset - the focused one
    // shows only the sibling row, the background one the full batch. Both
    // chime: the default mock's `undeliverable` outcome chimes
    // unconditionally (a shell-elected single winner per window), unlike the
    // local-fallback path, which is genuinely focus-gated (see the blurred
    // local-fallback test below).
    expect(toastCalls.map((call) => call.options.id)).toEqual([
      'host:chat:["epic-1","chat-2"]',
      "notification-batch",
    ]);
    expect(focused.playChime).toHaveBeenCalledOnce();
    expect(background.playChime).toHaveBeenCalledOnce();
  });

  it("renders a blurred window's local-fallback toast but withholds its chime", async () => {
    // Blur disarms the entity gate, so the row goes out even though this
    // window has chat-1 open. With BOTH shell attempts failing, this window
    // is the last resort - the toast still renders (an unseen toast is
    // harmless), but the local-fallback chime is gated on focus specifically:
    // several blurred windows failing the same way must not all sound at
    // once. Only the outcome-based `undeliverable` chime (a shell-elected
    // single winner) is unconditional - exercised elsewhere in this suite.
    focusChatTile("chat-1");
    vi.spyOn(document, "hasFocus").mockReturnValue(false);
    const target = {
      showNotification: vi.fn(() => Promise.reject(new Error("ipc failure"))),
      playChime: vi.fn(),
      onToastClick: vi.fn(),
      notifies: () => true,
    };

    await displayHostChannelEmission(
      [hostEntry("n-1", "chat-1", null)],
      target,
      "stream-host-1",
    );

    expect(target.showNotification).toHaveBeenCalledTimes(2);
    expect(toastCalls).toHaveLength(1);
    expect(target.playChime).not.toHaveBeenCalled();
  });
});

describe("forwarded foreground display gate", () => {
  beforeEach(() => {
    toastCalls.length = 0;
    resetNotificationFeedDisplayReceiptsForTests();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    // Both feed stores are module-level; without a reset the last test's
    // connection state leaks into every later test and any suite after this
    // file, making `ownFeedIsDelivering` order-dependent.
    useCloudNotificationsStore.setState({
      connectionState: "unavailable",
      hasSnapshot: false,
    });
    __resetHostNotificationsStoreForTests();
    useEpicCanvasStore.setState({
      tabsById: {},
      canvasByTabId: {},
      openTabOrder: [],
      activeTabId: null,
      mostRecentTabIdByEpicId: {},
    });
    cleanup();
  });

  function focusChatTile(chatId: string): void {
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    const tabId = useEpicCanvasStore.getState().openEpicTab("epic-1", "Epic 1");
    useEpicCanvasStore.getState().openTileInTab(
      tabId,
      makeOpenableNodeRef({
        id: chatId,
        instanceId: `${chatId}-instance`,
        type: "chat",
        name: "Chat",
        hostId: "origin-host-1",
      }),
    );
  }

  function connectedCloudFeed(): void {
    useCloudNotificationsStore.setState({
      connectionState: "connected",
      hasSnapshot: true,
    });
  }

  function disconnectedCloudFeed(): void {
    useCloudNotificationsStore.setState({
      connectionState: "reconnecting",
      hasSnapshot: false,
    });
  }

  function deliveringHostFeed(): void {
    useHostNotificationsStore.getState().setConnectionStatus("open");
    useHostNotificationsStore.setState({
      summary: { unreadCount: 0, attentionCount: 0 },
    });
  }

  function openHostFeedAwaitingSnapshot(): void {
    useHostNotificationsStore.getState().setConnectionStatus("open");
  }

  function forwardedDisplay(
    chatId: string | null,
    deliveryKey: string | null,
  ): NotificationForegroundDisplay {
    return {
      title: "Agent",
      body: "Agent • Stopped",
      payload: buildNotificationActivationEnvelope({
        route:
          chatId === null
            ? { kind: "epic", epicId: "epic-1" }
            : { kind: "chat", epicId: "epic-1", chatId },
        feed: { source: "cloud", id: "entry-1" },
        chimeEventType: "done",
        originHostId: "origin-host-1",
        sender: null,
      }),
      replaceKey: "host:chat:chat-1",
      deliveryKey,
      feedSource: "cloud",
      foregroundAppLocal: null,
    };
  }

  it("renders nothing and chimes nothing for a relayed kind the device refuses", () => {
    disconnectedCloudFeed();
    const playChime = vi.fn();
    const notifies = vi.fn((kind: string) => kind !== "done");

    displayForwardedForegroundNotification(forwardedDisplay("chat-1", null), {
      playChime,
      onToastClick: vi.fn(),
      notifies,
    });

    expect(notifies).toHaveBeenCalledWith("done");
    expect(toastCalls).toHaveLength(0);
    expect(playChime).not.toHaveBeenCalled();
  });

  it("claims a refused relayed occurrence so turning its kind on never replays it", () => {
    deliveringHostFeed();
    const occurrence = relayOccurrence({
      key: feedOccurrenceKey("origin-host-1", "n-1", 10, "n-1"),
      replaceKey: "host:chat:chat-1",
      originHostId: "origin-host-1",
      epicId: "epic-1",
      chatId: "chat-1",
      chimeEventType: "failure",
      userId: null,
    });
    const relay: NotificationForegroundDisplay = {
      title: "Traycer",
      body: "1 new notification",
      payload: null,
      replaceKey: "notification-batch",
      deliveryKey: null,
      feedSource: "host",
      foregroundAppLocal: null,
      feedOccurrences: [occurrence],
    };

    displayForwardedForegroundNotification(relay, {
      playChime: vi.fn(),
      onToastClick: vi.fn(),
      notifies: () => false,
    });
    expect(toastCalls).toHaveLength(0);

    const playChime = vi.fn();
    displayForwardedForegroundNotification(relay, {
      playChime,
      onToastClick: vi.fn(),
      notifies: () => true,
    });

    expect(toastCalls).toHaveLength(0);
    expect(playChime).not.toHaveBeenCalled();
  });

  it("ignores a relayed feed display while our own feed is delivering", () => {
    // Every window holds its own feed subscription, so the relayed row is
    // already arriving here directly - filtered by THIS window's focus and
    // with per-row content the sender's batch summary cannot reproduce.
    focusChatTile("chat-2");
    connectedCloudFeed();
    const playChime = vi.fn();

    displayForwardedForegroundNotification(forwardedDisplay("chat-1", null), {
      playChime,
      onToastClick: vi.fn(),
      notifies: () => true,
    });

    expect(toastCalls).toHaveLength(0);
    expect(playChime).not.toHaveBeenCalled();
  });

  it("ignores a relayed feed display whose payload degraded to null", () => {
    // `payloadFromHostEntry` degrades an unrecognized payload - a newer
    // host's shape, a cross-kind row - to null while the row's durable
    // epicId/chatId stay authoritative. Those relays carry no route to gate
    // on, so treating them as unattributable would hand exactly the rows the
    // gate cannot inspect straight past it. They are feed rows: this window
    // receives its own copy, gated on the durable columns.
    focusChatTile("chat-1");
    connectedCloudFeed();
    const playChime = vi.fn();

    displayForwardedForegroundNotification(
      {
        title: "Agent",
        body: "Agent • Stopped",
        payload: null,
        replaceKey: "host:id:n-9",
        deliveryKey: null,
        feedSource: "host",
        foregroundAppLocal: null,
      },
      { playChime, onToastClick: vi.fn(), notifies: () => true },
    );

    expect(toastCalls).toHaveLength(0);
    expect(playChime).not.toHaveBeenCalled();
  });

  it("renders a relayed feed display when our own feed is not delivering", () => {
    // A feed stream can go terminal without the window noticing. Then the
    // relay is the only copy of the row this window will ever see, so
    // dropping it as redundant would swallow it.
    focusChatTile("chat-2");
    disconnectedCloudFeed();
    const playChime = vi.fn();

    displayForwardedForegroundNotification(forwardedDisplay("chat-1", null), {
      playChime,
      onToastClick: vi.fn(),
      notifies: () => true,
    });

    expect(toastCalls).toHaveLength(1);
    expect(playChime).toHaveBeenCalledOnce();
  });

  function forwardedHostFeedDisplay(
    chatId: string,
  ): NotificationForegroundDisplay {
    return {
      ...forwardedDisplay(chatId, null),
      feedSource: "host",
      payload: buildNotificationActivationEnvelope({
        route: { kind: "chat", epicId: "epic-1", chatId },
        feed: { source: "host", id: "n-1" },
        chimeEventType: "done",
        originHostId: "origin-host-1",
        sender: null,
      }),
    };
  }

  it("renders a relay while the host stream is open awaiting its snapshot", () => {
    // Transport `open` is not usability: the stream reports open before the
    // first snapshot lands, and that snapshot is a silent baseline - it never
    // calls the channel emission. A relay dropped in that window would be the
    // only copy of the occurrence this renderer had.
    focusChatTile("chat-2");
    openHostFeedAwaitingSnapshot();
    const playChime = vi.fn();

    displayForwardedForegroundNotification(forwardedHostFeedDisplay("chat-1"), {
      playChime,
      onToastClick: vi.fn(),
      notifies: () => true,
    });

    expect(toastCalls).toHaveLength(1);
    expect(playChime).toHaveBeenCalledOnce();
  });

  it("ignores a host relay once the host snapshot has landed", () => {
    focusChatTile("chat-2");
    deliveringHostFeed();
    const playChime = vi.fn();

    displayForwardedForegroundNotification(forwardedHostFeedDisplay("chat-1"), {
      playChime,
      onToastClick: vi.fn(),
      notifies: () => true,
    });

    expect(toastCalls).toHaveLength(0);
    expect(playChime).not.toHaveBeenCalled();
  });

  it("renders a cloud relay when only the local feed is delivering", () => {
    // Windows can transiently disagree on feed mode. A cloud arrival relayed
    // from a cloud-mode window can name a remote host's occurrence, which the
    // v1 local feed will never emit - and once this window upgrades to cloud,
    // the occurrence lands inside its silent baseline snapshot. The local
    // feed therefore never covers a cloud-source relay.
    focusChatTile("chat-2");
    deliveringHostFeed();
    const playChime = vi.fn();

    displayForwardedForegroundNotification(forwardedDisplay("chat-1", null), {
      playChime,
      onToastClick: vi.fn(),
      notifies: () => true,
    });

    expect(toastCalls).toHaveLength(1);
    expect(playChime).toHaveBeenCalledOnce();
  });

  it("renders a payload-less cloud relay when only the local feed is delivering", () => {
    // A cloud row with an unrecognized payload ships a null activation
    // envelope, so provenance must ride the display's feedSource field: the
    // local feed cannot reproduce a remote host's occurrence, and without
    // the field this relay would be dropped as redundant - then land inside
    // this window's later silent baseline snapshot, permanently unheard.
    focusChatTile("chat-2");
    deliveringHostFeed();
    const playChime = vi.fn();

    displayForwardedForegroundNotification(
      {
        title: "Agent",
        body: "Agent • Stopped",
        payload: null,
        replaceKey: "host:id:remote-1",
        deliveryKey: null,
        feedSource: "cloud",
        foregroundAppLocal: null,
      },
      { playChime, onToastClick: vi.fn(), notifies: () => true },
    );

    expect(toastCalls).toHaveLength(1);
    expect(playChime).toHaveBeenCalledOnce();
  });

  it("still gates a fallback relay on the focused entity", () => {
    // The original repro, on the fallback path: even when the relay is our
    // only copy, it must not toast about the chat we are looking at.
    focusChatTile("chat-1");
    disconnectedCloudFeed();
    const playChime = vi.fn();

    displayForwardedForegroundNotification(forwardedDisplay("chat-1", null), {
      playChime,
      onToastClick: vi.fn(),
      notifies: () => true,
    });

    expect(toastCalls).toHaveLength(0);
    expect(playChime).not.toHaveBeenCalled();
  });

  it("gates a fallback epic-level relay while any tile of that epic is focused", () => {
    focusChatTile("chat-1");
    disconnectedCloudFeed();
    const playChime = vi.fn();

    displayForwardedForegroundNotification(forwardedDisplay(null, null), {
      playChime,
      onToastClick: vi.fn(),
      notifies: () => true,
    });

    expect(toastCalls).toHaveLength(0);
    expect(playChime).not.toHaveBeenCalled();
  });

  it("renders an app-local relay addressed to the focused entity", () => {
    // App-local rows (terminal closed/crashed, transport errors, routed host
    // errors) are never entity-suppressed on their own path, and the emission
    // controller records their display receipt BEFORE relaying - so dropping
    // one here loses it permanently. Only host-feed relays may be gated.
    focusChatTile("chat-1");
    const playChime = vi.fn();

    displayForwardedForegroundNotification(
      {
        title: "Terminal closed",
        body: 'Host "Mac" is unreachable.',
        payload: buildNotificationActivationEnvelope({
          route: { kind: "chat", epicId: "epic-1", chatId: "chat-1" },
          feed: { source: "app-local", id: "terminal.closed:t-1" },
          chimeEventType: "failure",
          originHostId: null,
          sender: null,
        }),
        replaceKey: "terminal.closed:t-1",
        deliveryKey: null,
        feedSource: "app-local",
        foregroundAppLocal: {
          userId: "user-1",
          entry: { id: "t-1" },
          inboxOnly: false,
        },
      },
      { playChime, onToastClick: vi.fn(), notifies: () => true },
    );

    expect(toastCalls).toHaveLength(1);
    expect(playChime).toHaveBeenCalledOnce();
  });

  it("treats a legacy relay as a feed row rather than rendering it blind", () => {
    // A legacy payload carries no feed identity. It is still not app-local -
    // only `foregroundAppLocal` and an app-local envelope say that - so it is
    // a feed row this window already receives itself.
    focusChatTile("chat-2");
    connectedCloudFeed();
    const playChime = vi.fn();

    displayForwardedForegroundNotification(
      {
        title: "Agent",
        body: "Agent • Stopped",
        payload: { kind: "chat", epicId: "epic-1", chatId: "chat-1" },
        replaceKey: "host:chat:chat-1",
        deliveryKey: null,
        feedSource: null,
        foregroundAppLocal: null,
      },
      { playChime, onToastClick: vi.fn(), notifies: () => true },
    );

    expect(toastCalls).toHaveLength(0);
    expect(playChime).not.toHaveBeenCalled();
  });

  // The cases below exercise the structured relay's `feedOccurrences`
  // metadata (production behavior landed after this suite was drafted; see
  // notes inline for the durable epicId/chatId/originHostId fields added to
  // each occurrence). A legacy relay (no `feedOccurrences`, covered above)
  // is unaffected and keeps the `ownFeedIsDelivering` gate.

  /** A manually-built occurrence for a structured relay fixture. The
   * durable `originHostId`/`epicId`/`chatId` are what let the focus gate
   * work even when the relay's own `payload` degrades to `null`; the
   * durable `chimeEventType` is what lets the chime pick the right sound
   * from the same payload-null relay, instead of falling back to `"done"`. */
  function relayOccurrence(options: {
    readonly key: string;
    readonly replaceKey: string;
    readonly originHostId: string;
    readonly epicId: string;
    readonly chatId: string;
    readonly chimeEventType: "needs_action" | "failure" | "done" | "info";
    readonly userId: string | null;
  }): NotificationFeedOccurrence {
    return {
      key: options.key,
      userId: options.userId,
      chimeEventType: options.chimeEventType,
      title: "Agent",
      body: "Agent • Stopped",
      payload: null,
      replaceKey: options.replaceKey,
      feedSource: "host",
      originHostId: options.originHostId,
      epicId: options.epicId,
      chatId: options.chatId,
      senderMark: null,
    };
  }

  it("records a structured relay's occurrence key so a later direct arrival for it doesn't duplicate", async () => {
    focusChatTile("chat-2");
    // The own host feed is CONNECTED/delivering - `ownFeedIsDelivering`
    // would drop a legacy relay outright. A structured relay bypasses that
    // gate and is deduped via the receipt below instead.
    deliveringHostFeed();
    const playChime = vi.fn();
    const key = feedOccurrenceKey("origin-host-1", "n-1", 10, "n-1");

    displayForwardedForegroundNotification(
      {
        ...forwardedHostFeedDisplay("chat-1"),
        feedOccurrences: [
          relayOccurrence({
            key,
            replaceKey: "host:chat:chat-1",
            originHostId: "origin-host-1",
            epicId: "epic-1",
            chatId: "chat-1",
            chimeEventType: "done",
            userId: null,
          }),
        ],
      },
      { playChime, onToastClick: vi.fn(), notifies: () => true },
    );
    expect(toastCalls).toHaveLength(1);

    // A later direct host-channel arrival naming the SAME occurrence (same
    // origin host, coalesceKey, updatedAt, sourceRef) must not duplicate:
    // the relay already claimed its receipt.
    const target = {
      showNotification: vi.fn(() =>
        Promise.resolve<NotificationShowOutcome>("presented"),
      ),
      playChime: vi.fn(),
      onToastClick: vi.fn(),
      notifies: () => true,
    };
    await displayHostChannelEmission(
      [hostEntry("n-1", "chat-1", null)],
      target,
      "origin-host-1",
    );

    expect(target.showNotification).not.toHaveBeenCalled();
  });

  it("filters a partial-metadata relay down to the occurrence not already displayed locally", async () => {
    focusChatTile("chat-4");
    deliveringHostFeed();
    const keyA = feedOccurrenceKey("origin-host-1", "n-1", 10, "n-1");

    // A was already displayed by this window's own host emission - claiming
    // its receipt - before the relay for the same batch arrives.
    const localTarget = {
      showNotification: vi.fn(() =>
        Promise.resolve<NotificationShowOutcome>("presented"),
      ),
      playChime: vi.fn(),
      onToastClick: vi.fn(),
      notifies: () => true,
    };
    await displayHostChannelEmission(
      [hostEntry("n-1", "chat-1", null)],
      localTarget,
      "origin-host-1",
    );
    expect(localTarget.showNotification).toHaveBeenCalledOnce();

    const playChime = vi.fn();
    displayForwardedForegroundNotification(
      {
        title: "Traycer",
        body: "2 new notifications",
        payload: null,
        replaceKey: "notification-batch",
        deliveryKey: null,
        feedSource: "host",
        foregroundAppLocal: null,
        feedOccurrences: [
          relayOccurrence({
            key: keyA,
            replaceKey: "host:chat:chat-1",
            originHostId: "origin-host-1",
            epicId: "epic-1",
            chatId: "chat-1",
            chimeEventType: "done",
            userId: null,
          }),
          relayOccurrence({
            key: feedOccurrenceKey("origin-host-1", "n-2", 10, "n-2"),
            replaceKey: "host:chat:chat-2",
            originHostId: "origin-host-1",
            epicId: "epic-1",
            chatId: "chat-2",
            chimeEventType: "done",
            userId: null,
          }),
        ],
      },
      { playChime, onToastClick: vi.fn(), notifies: () => true },
    );

    // One toast from the local A delivery, one more for the relay - but only
    // for the unseen B, never a redundant second A.
    expect(toastCalls).toHaveLength(2);
    expect(toastCalls.at(-1)?.options.id).toBe("host:chat:chat-2");
  });

  it("suppresses a focused, own-feed-connected relay whose payload is null but whose occurrence names the focused entity", () => {
    // Payload degraded to null (unrecognized/legacy shape) previously meant
    // the entity gate could not act on it at all. The durable
    // originHostId/epicId/chatId on the occurrence are what let it gate on
    // the focused entity anyway.
    focusChatTile("chat-1");
    deliveringHostFeed();
    const playChime = vi.fn();

    displayForwardedForegroundNotification(
      {
        title: "Agent",
        body: "Agent • Stopped",
        payload: null,
        replaceKey: "host:chat:chat-1",
        deliveryKey: null,
        feedSource: "host",
        foregroundAppLocal: null,
        feedOccurrences: [
          relayOccurrence({
            key: feedOccurrenceKey("origin-host-1", "n-1", 10, "n-1"),
            replaceKey: "host:chat:chat-1",
            originHostId: "origin-host-1",
            epicId: "epic-1",
            chatId: "chat-1",
            chimeEventType: "done",
            userId: null,
          }),
        ],
      },
      { playChime, onToastClick: vi.fn(), notifies: () => true },
    );

    expect(toastCalls).toHaveLength(0);
    expect(playChime).not.toHaveBeenCalled();
  });

  it("still displays a payload-null relay naming the same epic/chat from a remote origin host", () => {
    // Same epicId/chatId as the focused tile, but a DIFFERENT origin host -
    // this is a different machine's occurrence for what looks like the same
    // entity, and must not be suppressed.
    focusChatTile("chat-1");
    deliveringHostFeed();
    const playChime = vi.fn();

    displayForwardedForegroundNotification(
      {
        title: "Agent",
        body: "Agent • Stopped",
        payload: null,
        replaceKey: "host:chat:chat-1",
        deliveryKey: null,
        feedSource: "host",
        foregroundAppLocal: null,
        feedOccurrences: [
          relayOccurrence({
            key: feedOccurrenceKey("remote-host-9", "n-1", 10, "n-1"),
            replaceKey: "host:chat:chat-1",
            originHostId: "remote-host-9",
            epicId: "epic-1",
            chatId: "chat-1",
            chimeEventType: "done",
            userId: null,
          }),
        ],
      },
      { playChime, onToastClick: vi.fn(), notifies: () => true },
    );

    expect(toastCalls).toHaveLength(1);
    expect(playChime).toHaveBeenCalledOnce();
  });

  it("does not poison the dedup receipt when a relay was suppressed by focus", async () => {
    // Mirrors the host-side no-poison rule for the relay path: a relay
    // dropped by the focus gate must not claim its occurrence's receipt -
    // a later direct arrival for the SAME occurrence, seen once unfocused,
    // must still display.
    focusChatTile("chat-1");
    deliveringHostFeed();
    const key = feedOccurrenceKey("origin-host-1", "n-1", 10, "n-1");

    displayForwardedForegroundNotification(
      {
        title: "Agent",
        body: "Agent • Stopped",
        payload: null,
        replaceKey: "host:chat:chat-1",
        deliveryKey: null,
        feedSource: "host",
        foregroundAppLocal: null,
        feedOccurrences: [
          relayOccurrence({
            key,
            replaceKey: "host:chat:chat-1",
            originHostId: "origin-host-1",
            epicId: "epic-1",
            chatId: "chat-1",
            chimeEventType: "done",
            userId: null,
          }),
        ],
      },
      { playChime: vi.fn(), onToastClick: vi.fn(), notifies: () => true },
    );
    expect(toastCalls).toHaveLength(0);

    vi.spyOn(document, "hasFocus").mockReturnValue(false);
    const target = {
      showNotification: vi.fn(() =>
        Promise.resolve<NotificationShowOutcome>("presented"),
      ),
      playChime: vi.fn(),
      onToastClick: vi.fn(),
      notifies: () => true,
    };
    await displayHostChannelEmission(
      [hostEntry("n-1", "chat-1", null)],
      target,
      "origin-host-1",
    );

    expect(target.showNotification).toHaveBeenCalledOnce();
  });

  it("dedupes a structured relay interleaved with a pending direct call, even with the own feed connected", async () => {
    focusChatTile("chat-2");
    deliveringHostFeed();
    const key = feedOccurrenceKey("origin-host-1", "n-1", 10, "n-1");

    let resolveDirect: (outcome: NotificationShowOutcome) => void = () => {};
    const directOutcome = new Promise<NotificationShowOutcome>((resolve) => {
      resolveDirect = resolve;
    });
    const directTarget = {
      showNotification: vi.fn(() => directOutcome),
      playChime: vi.fn(),
      onToastClick: vi.fn(),
      notifies: () => true,
    };

    // Direct call kicked off but its native response is still pending.
    const directCall = displayHostChannelEmission(
      [hostEntry("n-1", "chat-1", null)],
      directTarget,
      "origin-host-1",
    );

    // A structured relay for the SAME occurrence arrives before the direct
    // call resolves - nothing has rendered yet, so it renders and claims
    // the receipt.
    const relayChime = vi.fn();
    displayForwardedForegroundNotification(
      {
        ...forwardedHostFeedDisplay("chat-1"),
        feedOccurrences: [
          relayOccurrence({
            key,
            replaceKey: "host:chat:chat-1",
            originHostId: "origin-host-1",
            epicId: "epic-1",
            chatId: "chat-1",
            chimeEventType: "done",
            userId: null,
          }),
        ],
      },
      { playChime: relayChime, onToastClick: vi.fn(), notifies: () => true },
    );
    expect(toastCalls).toHaveLength(1);

    // The main process eventually answers the direct request; it now knows
    // this occurrence was already delivered and reports a duplicate.
    resolveDirect("duplicate");
    await directCall;

    expect(toastCalls).toHaveLength(1);
    expect(directTarget.playChime).not.toHaveBeenCalled();
  });

  it.each([["failure" as const], ["needs_action" as const]])(
    "plays the occurrence's own %s chime on a payload-null structured relay, not a done fallback",
    (chimeEventType) => {
      focusChatTile("chat-2");
      deliveringHostFeed();
      const playChime = vi.fn();

      displayForwardedForegroundNotification(
        {
          title: "Agent",
          body: "Agent • Stopped",
          payload: null,
          replaceKey: "host:chat:chat-1",
          deliveryKey: null,
          feedSource: "host",
          foregroundAppLocal: null,
          feedOccurrences: [
            relayOccurrence({
              key: feedOccurrenceKey("origin-host-1", "n-1", 10, "n-1"),
              replaceKey: "host:chat:chat-1",
              originHostId: "origin-host-1",
              epicId: "epic-1",
              chatId: "chat-1",
              chimeEventType,
              userId: null,
            }),
          ],
        },
        { playChime, onToastClick: vi.fn(), notifies: () => true },
      );

      expect(toastCalls).toHaveLength(1);
      expect(playChime).toHaveBeenCalledWith(chimeEventType);
    },
  );

  it("plays the most severe chime in a structured relay batch", () => {
    focusChatTile("chat-3");
    deliveringHostFeed();
    const playChime = vi.fn();

    displayForwardedForegroundNotification(
      {
        title: "Traycer",
        body: "2 new notifications",
        payload: null,
        replaceKey: "notification-batch",
        deliveryKey: null,
        feedSource: "host",
        foregroundAppLocal: null,
        feedOccurrences: [
          relayOccurrence({
            key: feedOccurrenceKey("origin-host-1", "n-1", 10, "n-1"),
            replaceKey: "host:chat:chat-1",
            originHostId: "origin-host-1",
            epicId: "epic-1",
            chatId: "chat-1",
            chimeEventType: "done",
            userId: null,
          }),
          relayOccurrence({
            key: feedOccurrenceKey("origin-host-1", "n-2", 10, "n-2"),
            replaceKey: "host:chat:chat-2",
            originHostId: "origin-host-1",
            epicId: "epic-1",
            chatId: "chat-2",
            chimeEventType: "failure",
            userId: null,
          }),
        ],
      },
      { playChime, onToastClick: vi.fn(), notifies: () => true },
    );

    expect(toastCalls).toHaveLength(1);
    expect(playChime).toHaveBeenCalledExactlyOnceWith("failure");
  });

  it("suppresses a relay occurrence minted for a different account than the current one", () => {
    useAuthStore.setState({
      status: "signed-in",
      contextMetadata: { userId: "user-new", username: "user-new" },
    });
    focusChatTile("chat-2");
    deliveringHostFeed();
    const playChime = vi.fn();

    displayForwardedForegroundNotification(
      {
        title: "Agent",
        body: "Agent • Stopped",
        payload: null,
        replaceKey: "host:chat:chat-1",
        deliveryKey: null,
        feedSource: "host",
        foregroundAppLocal: null,
        feedOccurrences: [
          relayOccurrence({
            key: feedOccurrenceKey("origin-host-1", "n-1", 10, "n-1"),
            replaceKey: "host:chat:chat-1",
            originHostId: "origin-host-1",
            epicId: "epic-1",
            chatId: "chat-1",
            chimeEventType: "done",
            userId: "user-old",
          }),
        ],
      },
      { playChime, onToastClick: vi.fn(), notifies: () => true },
    );

    expect(toastCalls).toHaveLength(0);
    expect(playChime).not.toHaveBeenCalled();
    useAuthStore.setState({ status: "signed-out", contextMetadata: null });
  });

  it("still displays a relay occurrence for the same account when this session is merely unverified", () => {
    useAuthStore.setState({
      status: "unverified",
      contextMetadata: { userId: "user-1", username: "user-1" },
    });
    focusChatTile("chat-2");
    deliveringHostFeed();
    const playChime = vi.fn();

    displayForwardedForegroundNotification(
      {
        title: "Agent",
        body: "Agent • Stopped",
        payload: null,
        replaceKey: "host:chat:chat-1",
        deliveryKey: null,
        feedSource: "host",
        foregroundAppLocal: null,
        feedOccurrences: [
          relayOccurrence({
            key: feedOccurrenceKey("origin-host-1", "n-1", 10, "n-1"),
            replaceKey: "host:chat:chat-1",
            originHostId: "origin-host-1",
            epicId: "epic-1",
            chatId: "chat-1",
            chimeEventType: "done",
            userId: "user-1",
          }),
        ],
      },
      { playChime, onToastClick: vi.fn(), notifies: () => true },
    );

    expect(toastCalls).toHaveLength(1);
    expect(playChime).toHaveBeenCalledOnce();
    useAuthStore.setState({ status: "signed-out", contextMetadata: null });
  });
});

describe("dismissing resolved request.opened toasts", () => {
  let previousAuthState = useAuthStore.getState();

  beforeEach(() => {
    previousAuthState = useAuthStore.getState();
    toastCalls.length = 0;
    toastDismissCalls.length = 0;
    resetNotificationFeedDisplayReceiptsForTests();
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    cleanup();
    useAuthStore.setState(previousAuthState);
  });

  function requestRow(
    requestId: string,
    chatId: string,
  ): MergedNotificationRow {
    return {
      ...row("Question needs you"),
      feedId: `host:request.opened:${requestId}`,
      sourceId: `request.opened:${requestId}`,
      payload: { kind: "chat", epicId: "epic-1", chatId },
      hostKind: "request.opened",
      severity: "needs_action",
      outcome: null,
      sourceRef: requestId,
    };
  }

  function displayTarget(): NotificationDisplayTarget {
    return {
      showNotification: () =>
        Promise.resolve<NotificationShowOutcome>("presented"),
      playChime: vi.fn(),
      onToastClick: vi.fn(),
      notifies: () => true,
    };
  }

  it("dismisses an active request.opened toast once when its request resolves", () => {
    const request = requestRow("req-1", "chat-1");
    displayNotificationRows([request], displayTarget(), "origin-host-1");

    const replaceKey = notificationReplaceKey(request);
    expect(toastCalls[0]?.options.id).toBe(replaceKey);

    dismissResolvedRequestNotificationToasts({
      requestIds: ["req-1"],
      cloudEntryIds: [],
      hostNotificationIds: [],
    });
    dismissResolvedRequestNotificationToasts({
      requestIds: ["req-1"],
      cloudEntryIds: [],
      hostNotificationIds: [],
    });

    expect(toastDismissCalls).toEqual([replaceKey]);
  });

  it("does not dismiss a newer toast that replaced the same chat replaceKey", () => {
    const request = requestRow("req-1", "chat-1");
    const target = displayTarget();
    displayNotificationRows([request], target, "origin-host-1");
    displayNotificationRows([row("Agent finished")], target, "origin-host-1");

    dismissResolvedRequestNotificationToasts({
      requestIds: ["req-1"],
      cloudEntryIds: [],
      hostNotificationIds: [],
    });

    expect(toastDismissCalls).toEqual([]);
  });

  it("dismisses a relayed request.opened toast when its request resolves", () => {
    useAuthStore.setState({
      status: "signed-in",
      contextMetadata: { userId: "user-1", username: "user-1" },
    });
    const replaceKey = 'host:chat:["epic-1","chat-1"]';
    displayForwardedForegroundNotification(
      {
        title: "Question needs you",
        body: "Chat • Needs you",
        payload: null,
        replaceKey,
        deliveryKey: null,
        feedSource: "host",
        foregroundAppLocal: null,
        feedOccurrences: [
          {
            key: JSON.stringify([
              "feed-occurrence-v1",
              "user-1",
              "origin-host-1",
              "request.opened:req-relayed",
              10,
              "req-relayed",
            ]),
            userId: "user-1",
            chimeEventType: "needs_action",
            title: "Question needs you",
            body: "Chat • Needs you",
            payload: null,
            replaceKey,
            feedSource: "host",
            originHostId: "origin-host-1",
            epicId: "epic-1",
            chatId: "chat-1",
            senderMark: null,
          },
        ],
      },
      { playChime: vi.fn(), onToastClick: vi.fn(), notifies: () => true },
    );

    expect(toastCalls).toHaveLength(1);
    dismissResolvedRequestNotificationToasts({
      requestIds: ["req-relayed"],
      cloudEntryIds: [],
      hostNotificationIds: [],
    });

    expect(toastDismissCalls).toEqual([replaceKey]);
  });

  it("tracks a forwarded null-sourceRef request occurrence across cloud-only resolution", async () => {
    useAuthStore.setState({
      status: "signed-in",
      contextMetadata: { userId: "user-1", username: "user-1" },
    });
    const capturedDisplays: NotificationForegroundDisplay[] = [];
    const showNotification = vi.fn((input: NotificationForegroundDisplay) => {
      capturedDisplays.push(input);
      return Promise.resolve<NotificationShowOutcome>("presented");
    });
    const target: NotificationDisplayTarget = {
      showNotification,
      playChime: vi.fn(),
      onToastClick: vi.fn(),
      notifies: () => true,
    };
    await displayHostChannelEmission(
      [
        {
          id: "request.opened:host-wire-null",
          updatedAt: 10,
          readAt: null,
          kind: "request.opened",
          sourceRef: null,
          severity: "needs_action",
          outcome: null,
          resolvedAt: null,
          epicId: "epic-1",
          chatId: "chat-1",
          payload: {
            kind: "agent_request",
            epicId: "epic-1",
            chatId: "chat-1",
            chatTitle: "Chat",
            taskTitle: "Task",
            requestId: "req-relay-null",
            requestKind: "input",
          },
        },
      ],
      target,
      "origin-host-1",
    );
    const capturedDisplay = capturedDisplays[0];
    expect(typeof capturedDisplay.feedOccurrences?.[0]?.key).toBe("string");
    expect(capturedDisplay.feedOccurrences).toEqual([
      expect.objectContaining({
        feedSource: "host",
        originHostId: "origin-host-1",
      }),
    ]);
    const forwardedDisplay = capturedDisplay;
    const resolution = {
      requestIds: ["req-relay-null"],
      cloudEntryIds: ["cloud-entry-distinct"],
      hostNotificationIds: [],
    };

    resetNotificationFeedDisplayReceiptsForTests();
    toastCalls.length = 0;
    toastDismissCalls.length = 0;
    displayForwardedForegroundNotification(forwardedDisplay, {
      playChime: vi.fn(),
      onToastClick: vi.fn(),
      notifies: () => true,
    });
    expect(toastCalls).toHaveLength(1);
    const relayedReplaceKey = forwardedDisplay.replaceKey;
    dismissResolvedRequestNotificationToasts(resolution);
    expect(toastDismissCalls).toContain(relayedReplaceKey);

    resetNotificationFeedDisplayReceiptsForTests();
    toastCalls.length = 0;
    toastDismissCalls.length = 0;
    dismissResolvedRequestNotificationToasts(resolution);
    displayForwardedForegroundNotification(forwardedDisplay, {
      playChime: vi.fn(),
      onToastClick: vi.fn(),
      notifies: () => true,
    });
    expect(toastCalls).toHaveLength(0);
  });

  it("scopes host wire IDs by origin host", async () => {
    const hostA = {
      ...requestRow("req-a", "chat-a"),
      sourceId: "request.opened:shared",
    };
    const hostB = {
      ...requestRow("req-b", "chat-b"),
      sourceId: "request.opened:shared",
    };
    const target = displayTarget();
    displayNotificationRows([hostA], target, "host-a");
    displayNotificationRows([hostB], target, "host-b");
    const keyA = notificationReplaceKey(hostA);
    const keyB = notificationReplaceKey(hostB);
    dismissResolvedRequestNotificationToasts({
      requestIds: [],
      cloudEntryIds: [],
      hostNotificationIds: [
        { originHostId: "host-a", id: "request.opened:shared" },
      ],
    });
    expect(toastDismissCalls).toEqual([keyA]);

    const hostBShowNotification = vi.fn((): Promise<NotificationShowOutcome> =>
      Promise.resolve("presented"),
    );
    const hostBArrivalTarget = {
      ...displayTarget(),
      showNotification: hostBShowNotification,
    };
    const hostBNextEntry = {
      ...hostEntry("request.opened:shared", "chat-b-next", null),
      kind: "request.opened" as const,
      sourceRef: "req-b-next",
      outcome: null,
      resolvedAt: null,
      payload: {
        kind: "agent_request" as const,
        epicId: "epic-1",
        chatId: "chat-b-next",
        chatTitle: "Chat",
        taskTitle: "Task",
        requestId: "req-b-next",
        requestKind: "input" as const,
      },
    };
    await displayHostChannelEmission(
      [hostBNextEntry],
      hostBArrivalTarget,
      "host-b",
    );
    expect(hostBShowNotification).toHaveBeenCalledOnce();
    const keyBNext = notificationReplaceKey({
      ...requestRow("req-b-next", "chat-b-next"),
      sourceId: "request.opened:shared",
    });

    dismissResolvedRequestNotificationToasts({
      requestIds: [],
      cloudEntryIds: [],
      hostNotificationIds: [
        { originHostId: "host-b", id: "request.opened:shared" },
      ],
    });
    expect(toastDismissCalls).toEqual([keyA, keyB, keyBNext]);
  });

  it("remembers resolution while native display is pending and ignores a late relay", async () => {
    const showGate: {
      resolve: ((outcome: NotificationShowOutcome) => void) | null;
    } = { resolve: null };
    const target = {
      showNotification: vi.fn(
        () =>
          new Promise<NotificationShowOutcome>((resolve) => {
            showGate.resolve = resolve;
            showStartedResolve();
          }),
      ),
      playChime: vi.fn(),
      onToastClick: vi.fn(),
      notifies: () => true,
    };
    let showStartedResolve: () => void = () => {};
    const showStarted = new Promise<void>((resolve) => {
      showStartedResolve = resolve;
    });
    const request = {
      ...requestRow("secret-c", "chat-1"),
      sourceId: "request.opened:chat-secret-c:secret-c",
    };
    const pending = displayHostChannelEmission(
      [
        {
          ...hostEntry("request.opened:chat-secret-c:secret-c", "chat-1", null),
          kind: "request.opened",
          outcome: null,
          resolvedAt: null,
          sourceRef: "secret-c",
          payload: {
            kind: "agent_request",
            epicId: "epic-1",
            chatId: "chat-1",
            chatTitle: "Chat",
            taskTitle: "Task",
            requestId: "secret-c",
            requestKind: "input",
          },
        },
      ],
      target,
      "origin-host-1",
    );
    const replaceKey = notificationReplaceKey(request);
    await showStarted;
    expect(target.showNotification).toHaveBeenCalledOnce();
    expect(showGate.resolve).not.toBeNull();
    dismissResolvedRequestNotificationToasts({
      requestIds: ["secret-c"],
      cloudEntryIds: [],
      hostNotificationIds: [],
    });
    const newer = { ...row("Newer notification"), feedId: request.feedId };
    displayNotificationRows([newer], displayTarget(), "origin-host-1");
    showGate.resolve?.("presented");
    await pending;

    displayForwardedForegroundNotification(
      {
        title: "Question needs you",
        body: "Chat • Needs you",
        payload: null,
        replaceKey,
        deliveryKey: null,
        feedSource: "host",
        foregroundAppLocal: null,
        feedOccurrences: [
          {
            key: JSON.stringify([
              "feed-occurrence-v1",
              null,
              "origin-host-1",
              "request.opened:chat-secret-c:secret-c",
              10,
              "secret-c",
            ]),
            userId: null,
            chimeEventType: "needs_action",
            title: "Question needs you",
            body: "Chat • Needs you",
            payload: null,
            replaceKey,
            feedSource: "host",
            originHostId: "origin-host-1",
            epicId: "epic-1",
            chatId: "chat-1",
            senderMark: null,
          },
        ],
      },
      { playChime: vi.fn(), onToastClick: vi.fn(), notifies: () => true },
    );
    expect(toastCalls).toHaveLength(1);
    expect(toastCalls[0]?.options.id).toBe(replaceKey);
    expect(toastDismissCalls).toEqual([]);
  });

  it("dismisses a composite wire id by either its notification id or request id", () => {
    const composite = {
      ...requestRow("secret-c", "chat-1"),
      sourceId: "request.opened:chat-secret-c:secret-c",
    };
    const replaceKey = notificationReplaceKey(composite);
    displayNotificationRows([composite], displayTarget(), "origin-host-1");
    dismissResolvedRequestNotificationToasts({
      requestIds: [],
      cloudEntryIds: [],
      hostNotificationIds: [
        {
          originHostId: "origin-host-1",
          id: "request.opened:chat-secret-c:secret-c",
        },
      ],
    });
    expect(toastDismissCalls).toEqual([replaceKey]);

    resetNotificationRequestToastTracking();
    toastDismissCalls.length = 0;
    displayNotificationRows([composite], displayTarget(), "origin-host-1");
    dismissResolvedRequestNotificationToasts({
      requestIds: ["secret-c"],
      cloudEntryIds: [],
      hostNotificationIds: [],
    });
    expect(toastDismissCalls).toEqual([replaceKey]);
  });

  it("cleans up callbacks by toast token and resets active and resolved tracking", async () => {
    const first = requestRow("req-1", "chat-1");
    const second = requestRow("req-2", "chat-1");
    const replaceKey = notificationReplaceKey(first);
    displayNotificationRows([first], displayTarget(), "origin-host-1");
    const firstDismiss = toastCalls[0]?.options.onDismiss;
    displayNotificationRows([second], displayTarget(), "origin-host-1");
    firstDismiss?.();
    dismissResolvedRequestNotificationToasts({
      requestIds: ["req-2"],
      cloudEntryIds: [],
      hostNotificationIds: [],
    });
    expect(toastDismissCalls).toEqual([replaceKey]);

    const activeAutoClose = requestRow("req-active-auto", "chat-active-auto");
    displayNotificationRows(
      [activeAutoClose],
      displayTarget(),
      "origin-host-1",
    );
    const autoCloseReplaceKey = notificationReplaceKey(activeAutoClose);
    toastCalls.at(-1)?.options.onAutoClose?.();
    dismissResolvedRequestNotificationToasts({
      requestIds: ["req-active-auto"],
      cloudEntryIds: [],
      hostNotificationIds: [],
    });
    expect(toastDismissCalls).not.toContain(autoCloseReplaceKey);

    const activeDismiss = requestRow(
      "req-active-dismiss",
      "chat-active-dismiss",
    );
    displayNotificationRows([activeDismiss], displayTarget(), "origin-host-1");
    const dismissReplaceKey = notificationReplaceKey(activeDismiss);
    toastCalls.at(-1)?.options.onDismiss?.();
    dismissResolvedRequestNotificationToasts({
      requestIds: ["req-active-dismiss"],
      cloudEntryIds: [],
      hostNotificationIds: [],
    });
    expect(toastDismissCalls).not.toContain(dismissReplaceKey);

    displayNotificationRows([first], displayTarget(), "origin-host-1");
    dismissResolvedRequestNotificationToasts({
      requestIds: ["req-1"],
      cloudEntryIds: [],
      hostNotificationIds: [],
    });
    resetNotificationRequestToastTracking();
    toastDismissCalls.length = 0;
    const beforeReplay = toastCalls.length;
    await displayHostChannelEmission(
      [
        {
          id: "request.opened:req-1",
          updatedAt: 10,
          readAt: null,
          kind: "request.opened",
          sourceRef: "req-1",
          severity: "needs_action",
          outcome: null,
          resolvedAt: null,
          epicId: "epic-1",
          chatId: "chat-1",
          payload: {
            kind: "agent_request",
            epicId: "epic-1",
            chatId: "chat-1",
            chatTitle: "Chat",
            taskTitle: "Task",
            requestId: "req-1",
            requestKind: "input",
          },
        },
      ],
      displayTarget(),
      "origin-host-1",
    );
    expect(toastCalls).toHaveLength(beforeReplay + 1);
    expect(toastCalls.at(-1)?.options.onDismiss).toBeDefined();
    dismissResolvedRequestNotificationToasts({
      requestIds: ["req-1"],
      cloudEntryIds: [],
      hostNotificationIds: [],
    });
    expect(toastDismissCalls).toEqual([replaceKey]);
  });
});

function renderActionableToast(): void {
  const title = toastCalls.at(-1)?.title;
  if (!isValidElement(title)) {
    throw new Error("Expected an actionable standard toast.");
  }
  render(title);
}
