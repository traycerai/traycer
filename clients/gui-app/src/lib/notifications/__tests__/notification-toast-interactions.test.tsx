import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { toast } from "sonner";
import { Toaster } from "@/components/ui/sonner";
import {
  displayNotificationRows,
  type NotificationDisplayTarget,
} from "@/lib/notifications/notification-display";
import type { MergedNotificationRow } from "@/stores/notifications/merged-notifications";
import type { NotificationShowOutcome } from "@traycer-clients/shared/platform/runner-host";

vi.mock("next-themes", () => ({
  useTheme: () => ({ theme: "dark" }),
}));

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
  globalEntry: null,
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
});
