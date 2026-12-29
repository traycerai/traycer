import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { toast } from "sonner";
import { NOTIFICATION_BATCH_REPLACE_KEY } from "@traycer-clients/shared/notifications/feed-delivery";
import { Toaster } from "@/components/ui/sonner";
import { buildNotificationActivationEnvelope } from "@/lib/notifications/notification-activation-envelope";
import {
  displayForwardedForegroundNotification,
  displayNotificationRows,
  resetNotificationFeedDisplayReceiptsForTests,
  type NotificationDisplayTarget,
} from "@/lib/notifications/notification-display";
import type { NotificationPayload } from "@/lib/notifications/payload";
import type { MergedNotificationRow } from "@/stores/notifications/merged-notifications";
import type {
  NotificationForegroundDisplay,
  NotificationShowOutcome,
} from "@traycer-clients/shared/platform/runner-host";

const NOTIFICATION: MergedNotificationRow = {
  feedId: "host:n-1",
  source: "host",
  sourceId: "n-1",
  originHostId: null,
  createdAt: 10,
  readAt: null,
  title: "Checkout notifications",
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

describe("notification toast interactions", () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(1_000);
    // The in-app toast only renders in a focused window; jsdom reports
    // unfocused by default.
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    resetNotificationFeedDisplayReceiptsForTests();
  });

  afterEach(() => {
    toast.dismiss();
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("activates when the rendered toast surface is clicked", async () => {
    const onToastClick = vi.fn<NotificationDisplayTarget["onToastClick"]>();
    render(<Toaster />);

    act(() => {
      displayNotificationRows(
        [NOTIFICATION],
        {
          showNotification: vi.fn(() =>
            Promise.resolve<NotificationShowOutcome>("presented"),
          ),
          playChime: vi.fn(),
          onToastClick,
          notifies: () => true,
        },
        null,
      );
    });

    const title = await screen.findByText("Checkout notifications");
    const toastSurface = title.closest("[data-sonner-toast]");

    expect(toastSurface).not.toBeNull();
    if (toastSurface === null) return;

    fireEvent.click(toastSurface);

    expect(onToastClick).toHaveBeenCalledOnce();
    expect(onToastClick).toHaveBeenCalledWith(NOTIFICATION);
  });

  it("does not activate when the close control is clicked", async () => {
    const onToastClick = vi.fn<NotificationDisplayTarget["onToastClick"]>();
    render(<Toaster />);

    act(() => {
      displayNotificationRows(
        [NOTIFICATION],
        {
          showNotification: vi.fn(() =>
            Promise.resolve<NotificationShowOutcome>("presented"),
          ),
          playChime: vi.fn(),
          onToastClick,
          notifies: () => true,
        },
        null,
      );
    });

    const closeToastButton = await screen.findByRole("button", {
      name: "Close toast",
    });
    fireEvent.click(closeToastButton);

    expect(onToastClick).not.toHaveBeenCalled();
  });

  const TOLD_ROUTE: NotificationPayload = {
    kind: "chat",
    epicId: "epic-1",
    chatId: "bot-1",
    messageId: "answer-1",
    told: {},
  };
  const CONNECTORS_ROUTE: NotificationPayload = {
    kind: "connectors",
    environmentId: "env-1",
    catalogueId: "sentry",
  };

  function rowWithPayload(
    sourceId: string,
    title: string,
    payload: NotificationPayload,
  ): MergedNotificationRow {
    return {
      ...NOTIFICATION,
      feedId: `cloud:${sourceId}`,
      source: "cloud",
      sourceId,
      title,
      body: "Sentry",
      payload,
    };
  }

  function relayedDisplay(
    id: string,
    title: string,
    route: NotificationPayload,
    replaceKey: string | null,
  ): NotificationForegroundDisplay {
    return {
      title,
      body: "Sentry",
      payload: buildNotificationActivationEnvelope({
        route,
        feed: { source: "cloud", id },
        chimeEventType: "done",
        originHostId: null,
        sender: null,
      }),
      replaceKey,
      deliveryKey: null,
      feedSource: "cloud",
      foregroundAppLocal: null,
    };
  }

  it.each([
    {
      label: "Open",
      title: "Incident triage found a cause",
      route: TOLD_ROUTE,
    },
    {
      label: "Connect",
      title: "A Sentry admin approved Acme",
      route: CONNECTORS_ROUTE,
    },
  ])(
    "draws $label on an in-window toast and opens the same destination as the words, once",
    async ({ label, title, route }) => {
      const row = rowWithPayload("row-1", title, route);
      const fromButton = vi.fn<NotificationDisplayTarget["onToastClick"]>();
      render(<Toaster />);

      act(() => {
        displayNotificationRows(
          [row],
          {
            showNotification: () =>
              Promise.resolve<NotificationShowOutcome>("presented"),
            playChime: vi.fn(),
            onToastClick: fromButton,
            notifies: () => true,
          },
          null,
        );
      });

      fireEvent.click(await screen.findByRole("button", { name: label }));
      expect(fromButton).toHaveBeenCalledExactlyOnceWith(row);

      const fromWords = vi.fn<NotificationDisplayTarget["onToastClick"]>();
      act(() => {
        toast.dismiss();
      });
      cleanup();
      render(<Toaster />);
      act(() => {
        displayNotificationRows(
          [row],
          {
            showNotification: () =>
              Promise.resolve<NotificationShowOutcome>("presented"),
            playChime: vi.fn(),
            onToastClick: fromWords,
            notifies: () => true,
          },
          null,
        );
      });

      const words = (await screen.findByText(title)).closest(
        "[data-notification-toast-action]",
      );
      if (!(words instanceof HTMLElement)) throw new Error("missing words");
      fireEvent.click(words);
      expect(fromWords.mock.calls).toEqual(fromButton.mock.calls);
    },
  );

  it.each([
    {
      label: "Open",
      title: "Incident triage found a cause",
      route: TOLD_ROUTE,
    },
    {
      label: "Connect",
      title: "A Sentry admin approved Acme",
      route: CONNECTORS_ROUTE,
    },
  ])(
    "draws $label on a relayed toast and opens the same destination as the words, once",
    async ({ label, title, route }) => {
      const display = relayedDisplay("relay-1", title, route, "relay:1");
      const fromButton = vi.fn<(payload: unknown) => void>();
      render(<Toaster />);

      act(() => {
        displayForwardedForegroundNotification(display, {
          playChime: vi.fn(),
          onToastClick: fromButton,
          notifies: () => true,
        });
      });

      fireEvent.click(await screen.findByRole("button", { name: label }));
      expect(fromButton).toHaveBeenCalledExactlyOnceWith(display.payload);

      const fromWords = vi.fn<(payload: unknown) => void>();
      act(() => {
        toast.dismiss();
      });
      cleanup();
      render(<Toaster />);
      act(() => {
        displayForwardedForegroundNotification(display, {
          playChime: vi.fn(),
          onToastClick: fromWords,
          notifies: () => true,
        });
      });

      const words = (await screen.findByText(title)).closest(
        "[data-notification-toast-action]",
      );
      if (!(words instanceof HTMLElement)) throw new Error("missing words");
      fireEvent.click(words);
      expect(fromWords.mock.calls).toEqual(fromButton.mock.calls);
    },
  );

  const OTHER_ROUTES: ReadonlyArray<{
    readonly name: string;
    readonly route: NotificationPayload;
  }> = [
    {
      name: "plain chat",
      route: { kind: "chat", epicId: "epic-1", chatId: "chat-1" },
    },
    {
      name: "approval",
      route: {
        kind: "approval",
        epicId: "epic-1",
        chatId: "chat-1",
        approvalId: "ap-1",
        sessionId: undefined,
        artifactId: undefined,
      },
    },
    {
      name: "browser session",
      route: {
        kind: "browserSession",
        epicId: "epic-1",
        sessionId: "s-1",
        tabId: "t-1",
        requestingChatId: undefined,
      },
    },
    { name: "epic", route: { kind: "epic", epicId: "epic-1" } },
    {
      name: "sandbox setup",
      route: {
        kind: "sandboxSetup",
        environmentId: "env-1",
        anchor: "sandbox-setup-build-linux",
      },
    },
    {
      name: "review queue",
      route: { kind: "a2aReviewQueue", environmentId: "env-1" },
    },
    {
      name: "task move",
      route: {
        kind: "taskMoveRequest",
        moveId: "move-1",
        epicId: "epic-1",
      },
    },
    {
      name: "host surface",
      route: {
        kind: "hostSurface",
        surface: "worktreeSettings",
        focus: undefined,
      },
    },
  ];

  it.each(OTHER_ROUTES)(
    "draws no action button on a $name toast, in-window or relayed",
    async ({ name, route }) => {
      render(<Toaster />);
      const inWindowTitle = `Window ${name}`;
      const relayedTitle = `Relayed ${name}`;

      act(() => {
        displayNotificationRows(
          [rowWithPayload(`w-${name}`, inWindowTitle, route)],
          {
            showNotification: () =>
              Promise.resolve<NotificationShowOutcome>("presented"),
            playChime: vi.fn(),
            onToastClick: vi.fn(),
            notifies: () => true,
          },
          null,
        );
        displayForwardedForegroundNotification(
          relayedDisplay(`r-${name}`, relayedTitle, route, `relay:${name}`),
          {
            playChime: vi.fn(),
            onToastClick: vi.fn(),
            notifies: () => true,
          },
        );
      });

      await screen.findByText(inWindowTitle);
      await screen.findByText(relayedTitle);
      expect(screen.queryByRole("button", { name: "Open" })).toBeNull();
      expect(screen.queryByRole("button", { name: "Connect" })).toBeNull();
    },
  );

  it("draws no action button on a batch, in-window or relayed", async () => {
    render(<Toaster />);
    act(() => {
      displayNotificationRows(
        [
          rowWithPayload("b-1", "First answer", TOLD_ROUTE),
          rowWithPayload("b-2", "Second approval", CONNECTORS_ROUTE),
        ],
        {
          showNotification: () =>
            Promise.resolve<NotificationShowOutcome>("presented"),
          playChime: vi.fn(),
          onToastClick: vi.fn(),
          notifies: () => true,
        },
        null,
      );
    });

    await screen.findByText("2 new notifications");
    expect(screen.queryByRole("button", { name: "Open" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Connect" })).toBeNull();

    act(() => {
      displayForwardedForegroundNotification(
        relayedDisplay(
          "batch-relay",
          "Relayed batch",
          CONNECTORS_ROUTE,
          NOTIFICATION_BATCH_REPLACE_KEY,
        ),
        {
          playChime: vi.fn(),
          onToastClick: vi.fn(),
          notifies: () => true,
        },
      );
    });

    await screen.findByText("Relayed batch");
    expect(screen.queryByRole("button", { name: "Open" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Connect" })).toBeNull();
  });

  it("keeps two approvals of different services side by side instead of replacing the first", async () => {
    render(<Toaster />);
    const target: NotificationDisplayTarget = {
      showNotification: () =>
        Promise.resolve<NotificationShowOutcome>("presented"),
      playChime: vi.fn(),
      onToastClick: vi.fn(),
      notifies: () => true,
    };

    act(() => {
      displayNotificationRows(
        [
          rowWithPayload("approved-sentry", "A Sentry admin approved Acme", {
            kind: "connectors",
            environmentId: "env-1",
            catalogueId: "sentry",
          }),
        ],
        target,
        null,
      );
      displayNotificationRows(
        [
          rowWithPayload("approved-linear", "A Linear admin approved Acme", {
            kind: "connectors",
            environmentId: "env-1",
            catalogueId: "linear",
          }),
        ],
        target,
        null,
      );
    });

    await screen.findByText("A Sentry admin approved Acme");
    await screen.findByText("A Linear admin approved Acme");
    expect(screen.getAllByRole("button", { name: "Connect" })).toHaveLength(2);
  });
});
