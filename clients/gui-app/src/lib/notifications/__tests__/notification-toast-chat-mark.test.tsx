import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { toast } from "sonner";
import type { NotificationForegroundDisplay } from "@traycer-clients/shared/platform/runner-host";
import {
  chatProjection,
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { Toaster } from "@/components/ui/sonner";
import { NOTIFICATION_BATCH_REPLACE_KEY } from "@traycer-clients/shared/notifications/feed-delivery";
import { buildNotificationActivationEnvelope } from "@/lib/notifications/notification-activation-envelope";
import {
  displayForwardedForegroundNotification,
  displayHostChannelEmission,
  displayNotificationRows,
  resetNotificationFeedDisplayReceiptsForTests,
  type NotificationDisplayTarget,
} from "@/lib/notifications/notification-display";
import type { HostNotificationChatSender } from "@traycer/protocol/host/notifications/payloads";
import type { MergedNotificationRow } from "@/stores/notifications/merged-notifications";
import type { NotificationShowOutcome } from "@traycer-clients/shared/platform/runner-host";

const EPIC_ID = "epic-toast-marks";

function buildRow(
  feedId: string,
  chatId: string,
  title: string,
): MergedNotificationRow {
  return {
    feedId: `host:${feedId}`,
    source: "host",
    sourceId: feedId,
    originHostId: null,
    createdAt: 10,
    readAt: null,
    title,
    body: "Agent • Done",
    payload: { kind: "chat", epicId: EPIC_ID, chatId },
    hostKind: "agent.stopped",
    appLocalKind: null,
    severity: "done",
    outcome: "completed",
    resolvedAt: null,
    sourceRef: null,
    category: "task",
  };
}

const target: NotificationDisplayTarget = {
  showNotification: () => Promise.resolve<NotificationShowOutcome>("presented"),
  playChime: vi.fn(),
  onToastClick: vi.fn(),
  notifies: () => true,
};

const relayTarget = {
  playChime: target.playChime,
  onToastClick: () => undefined,
  notifies: target.notifies,
};

const BOT_SENDER: HostNotificationChatSender = {
  chatKind: "bot",
  hostId: "host-a",
  bot: { chatId: "docs-bot", title: "Docs bot", appearance: null },
};

function forwarded(
  chatId: string,
  sender: HostNotificationChatSender | null,
): NotificationForegroundDisplay {
  return {
    title: "Relayed bot",
    body: "Agent • Done",
    payload: buildNotificationActivationEnvelope({
      route: { kind: "chat", epicId: EPIC_ID, chatId },
      feed: { source: "cloud", id: "entry-1" },
      chimeEventType: "done",
      originHostId: "origin-host-1",
      sender,
    }),
    replaceKey: `relay:${chatId}`,
    deliveryKey: null,
    feedSource: "cloud",
    foregroundAppLocal: null,
  };
}

/** A relayed display of a browser request raised by chat "bot". */
function forwardedBrowserRequest(
  sender: HostNotificationChatSender | null,
): NotificationForegroundDisplay {
  return {
    ...forwarded("bot", null),
    payload: buildNotificationActivationEnvelope({
      route: {
        kind: "browserSession",
        epicId: EPIC_ID,
        sessionId: "session-1",
        tabId: "tab-1",
        requestingChatId: "bot",
      },
      feed: { source: "cloud", id: "entry-browser" },
      chimeEventType: "needs_action",
      originHostId: "origin-host-1",
      sender,
    }),
  };
}

function openTask(): void {
  warmEpic(EPIC_ID, [
    chatProjection("bot", { chatKind: "bot" }),
    chatProjection("worker", { chatKind: "agent" }),
  ]);
}

/** The toast's icon, which must exist. */
async function requiredToastIcon(title: string): Promise<Element> {
  const icon = await toastIcon(title);
  if (icon === null) throw new Error(`toast "${title}" has no icon`);
  return icon;
}

async function toastIcon(title: string): Promise<Element | null> {
  const surface = (await screen.findByText(title)).closest(
    "[data-sonner-toast]",
  );
  return surface?.querySelector("[data-icon]") ?? null;
}

describe("toast chat mark", () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    resetNotificationFeedDisplayReceiptsForTests();
    render(<Toaster />);
  });

  afterEach(() => {
    toast.dismiss();
    cleanup();
    coolAllEpics();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  describe("a feed emission", () => {
    it("shows an open bot's mascot as the toast's icon", async () => {
      openTask();
      act(() => {
        displayNotificationRows(
          [buildRow("n-1", "bot", "Bot done")],
          target,
          null,
        );
      });

      const icon = await requiredToastIcon("Bot done");
      expect(
        icon.querySelector('[data-testid="bot-mascot-bot"]'),
      ).not.toBeNull();
      expect(
        icon.querySelector('[data-testid="notification-mark-dot"]'),
      ).toBeNull();
    });

    it("shows an open agent's worker mark", async () => {
      openTask();
      act(() => {
        displayNotificationRows(
          [buildRow("n-2", "worker", "Worker done")],
          target,
          null,
        );
      });

      const icon = await requiredToastIcon("Worker done");
      expect(icon.querySelector('[data-testid="worker-mark"]')).not.toBeNull();
    });

    it("has no icon when the chat's task is not open", async () => {
      act(() => {
        displayNotificationRows(
          [buildRow("n-3", "bot", "Closed task")],
          target,
          null,
        );
      });

      expect(await toastIcon("Closed task")).toBeNull();
    });

    it("shows the sender's mascot for a chat whose task is not open", async () => {
      act(() => {
        displayNotificationRows(
          [
            {
              ...buildRow("n-6", "bot", "Sender bot done"),
              chatSender: BOT_SENDER,
            },
          ],
          target,
          null,
        );
      });

      const icon = await requiredToastIcon("Sender bot done");
      expect(
        icon.querySelector('[data-testid="bot-mascot-docs-bot"]'),
      ).not.toBeNull();
    });

    it("has no icon for a batch of two", async () => {
      openTask();
      act(() => {
        displayNotificationRows(
          [
            buildRow("n-4", "bot", "First"),
            buildRow("n-5", "worker", "Second"),
          ],
          target,
          null,
        );
      });

      expect(await toastIcon("2 new notifications")).toBeNull();
    });
  });

  describe("a relayed display", () => {
    it("shows an open bot's mascot as the toast's icon", async () => {
      openTask();
      act(() => {
        displayForwardedForegroundNotification(
          forwarded("bot", null),
          relayTarget,
        );
      });

      const icon = await requiredToastIcon("Relayed bot");
      expect(
        icon.querySelector('[data-testid="bot-mascot-bot"]'),
      ).not.toBeNull();
    });

    it("shows the sender's mascot for a browser request, from the chat that asked", async () => {
      act(() => {
        displayForwardedForegroundNotification(
          forwardedBrowserRequest(BOT_SENDER),
          relayTarget,
        );
      });

      const icon = await requiredToastIcon("Relayed bot");
      expect(
        icon.querySelector('[data-testid="bot-mascot-docs-bot"]'),
      ).not.toBeNull();
    });

    it("has no icon for a browser request that carries no sender, even where an open task holds a same-id chat", async () => {
      openTask();
      act(() => {
        displayForwardedForegroundNotification(
          forwardedBrowserRequest(null),
          relayTarget,
        );
      });

      expect(await toastIcon("Relayed bot")).toBeNull();
    });

    it("draws the sender's own look from an occurrence a host emission produced", async () => {
      const shown: NotificationForegroundDisplay[] = [];
      const recording: NotificationDisplayTarget = {
        ...target,
        showNotification: (request) => {
          shown.push({
            title: request.title,
            body: request.body,
            payload: request.payload,
            replaceKey: request.replaceKey,
            deliveryKey: request.deliveryKey,
            feedSource: request.feedSource,
            foregroundAppLocal: request.foregroundAppLocal,
            feedOccurrences: request.feedOccurrences,
          });
          return Promise.resolve<NotificationShowOutcome>("presented");
        },
      };
      await displayHostChannelEmission(
        [
          {
            id: "n-emitted",
            updatedAt: 10,
            readAt: null,
            kind: "agent.stopped",
            sourceRef: "n-emitted",
            severity: "done",
            outcome: "completed",
            epicId: EPIC_ID,
            chatId: "bot",
            payload: {
              kind: "chat",
              epicId: EPIC_ID,
              chatId: "bot",
              agentName: "Docs bot",
              taskTitle: "Emitted task",
              outcome: "completed",
              sender: {
                chatKind: "bot",
                hostId: "host-a",
                bot: {
                  chatId: "docs-bot",
                  title: "Docs bot",
                  appearance: { mark: null, color: "#2563eb" },
                },
              },
            },
          },
        ],
        recording,
        "origin-host-1",
      );
      expect(shown).toHaveLength(1);
      expect(shown[0].feedOccurrences).toHaveLength(1);
      // The emitting window's own toast goes; the relay reaches another
      // window, whose receipts are its own.
      toast.dismiss();
      await waitFor(() =>
        expect(screen.queryByText(shown[0].title)).toBeNull(),
      );
      resetNotificationFeedDisplayReceiptsForTests();

      act(() => {
        displayForwardedForegroundNotification(shown[0], relayTarget);
      });

      const icon = await requiredToastIcon(shown[0].title);
      const custom = icon.querySelector('[data-testid="bot-mascot-docs-bot"]');
      expect(custom).not.toBeNull();

      toast.dismiss();
      act(() => {
        displayForwardedForegroundNotification(
          { ...forwarded("bot", BOT_SENDER), title: "Relayed default look" },
          relayTarget,
        );
      });
      const plain = (
        await requiredToastIcon("Relayed default look")
      ).querySelector('[data-testid="bot-mascot-docs-bot"]');
      expect(custom?.outerHTML).not.toBe(plain?.outerHTML);
    });

    it("has no icon for a relay that names no occurrences and carries the batch key", async () => {
      openTask();
      act(() => {
        displayForwardedForegroundNotification(
          {
            ...forwarded("bot", null),
            replaceKey: NOTIFICATION_BATCH_REPLACE_KEY,
          },
          relayTarget,
        );
      });

      expect(await toastIcon("Relayed bot")).toBeNull();
    });

    it("shows the envelope's sender mascot for a chat whose task is not open", async () => {
      act(() => {
        displayForwardedForegroundNotification(
          forwarded("bot", BOT_SENDER),
          relayTarget,
        );
      });

      const icon = await requiredToastIcon("Relayed bot");
      expect(
        icon.querySelector('[data-testid="bot-mascot-docs-bot"]'),
      ).not.toBeNull();
    });

    it("has no icon when the chat's task is not open", async () => {
      act(() => {
        displayForwardedForegroundNotification(
          forwarded("bot", null),
          relayTarget,
        );
      });

      expect(await toastIcon("Relayed bot")).toBeNull();
    });
  });

  describe("a bot's told answer and an approved connection", () => {
    it("draws the bot's mascot on a told answer, in-window and relayed", async () => {
      act(() => {
        displayNotificationRows(
          [
            {
              ...buildRow("told-1", "bot", "Incident triage found a cause"),
              hostKind: "bot.told",
              payload: {
                kind: "chat",
                epicId: EPIC_ID,
                chatId: "bot",
                messageId: "answer-1",
                told: {},
              },
              chatSender: BOT_SENDER,
            },
          ],
          target,
          null,
        );
        displayForwardedForegroundNotification(
          {
            ...forwarded("bot", BOT_SENDER),
            title: "Relayed told answer",
            replaceKey: "relay:told",
            payload: buildNotificationActivationEnvelope({
              route: {
                kind: "chat",
                epicId: EPIC_ID,
                chatId: "bot",
                messageId: "answer-1",
                told: {},
              },
              feed: { source: "cloud", id: "told-relay" },
              chimeEventType: "done",
              originHostId: "origin-host-1",
              sender: BOT_SENDER,
            }),
          },
          relayTarget,
        );
      });

      for (const title of [
        "Incident triage found a cause",
        "Relayed told answer",
      ]) {
        const icon = await requiredToastIcon(title);
        expect(
          icon.querySelector('[data-testid="bot-mascot-docs-bot"]'),
        ).not.toBeNull();
      }
    });

    it("draws Sentry's mark on an approved Sentry connection, in-window and relayed", async () => {
      const route = {
        kind: "connectors" as const,
        environmentId: "env-1",
        catalogueId: "sentry",
      };
      act(() => {
        displayNotificationRows(
          [
            {
              ...buildRow("approved-1", "bot", "A Sentry admin approved Acme"),
              hostKind: "connector.approved",
              payload: route,
            },
          ],
          target,
          null,
        );
        displayForwardedForegroundNotification(
          {
            title: "Relayed Sentry approval",
            body: "Sentry",
            payload: buildNotificationActivationEnvelope({
              route,
              feed: { source: "cloud", id: "approved-relay" },
              chimeEventType: "done",
              originHostId: null,
              sender: null,
            }),
            replaceKey: "relay:approved-sentry",
            deliveryKey: null,
            feedSource: "cloud",
            foregroundAppLocal: null,
          },
          relayTarget,
        );
      });

      for (const title of [
        "A Sentry admin approved Acme",
        "Relayed Sentry approval",
      ]) {
        const icon = await requiredToastIcon(title);
        const images = [...icon.querySelectorAll("img")];
        expect(images.length).toBeGreaterThan(0);
        expect(
          images.every((img) => img.getAttribute("src")?.includes("sentry")),
        ).toBe(true);
      }
    });
  });
});
