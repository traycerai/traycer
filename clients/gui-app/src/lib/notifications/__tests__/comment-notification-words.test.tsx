import { act, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { toast } from "sonner";
import type {
  NotificationForegroundDisplay,
  NotificationShowOutcome,
} from "@traycer-clients/shared/platform/runner-host";
import {
  commentEntry,
  withoutTitles,
} from "@/components/notifications/__tests__/collaboration-feed-fixture";
import {
  mountToastApp,
  poolTitle,
  type ToastApp,
} from "@/lib/notifications/__tests__/comment-toast-test-support";
import {
  buildNotificationActivationEnvelope,
  type NotificationActivationEnvelopeV1,
} from "@/lib/notifications/notification-activation-envelope";
import {
  displayCloudSnapshotArrivals,
  displayForwardedForegroundNotification,
  displayNotificationRows,
  resetNotificationFeedDisplayReceiptsForTests,
  type NotificationDisplayTarget,
} from "@/lib/notifications/notification-display";
import { useAuthStore } from "@/stores/auth/auth-store";
import { rowFromCloudFeedRow } from "@/stores/notifications/merged-notifications";

const NAME = "Winter menu";
/** The person the auth service signs in. */
const PROFILE = {
  userId: "user-1",
  userName: "Test User",
  email: "test@example.com",
};
const VIEWER_CONTEXT = { userId: "user-1", username: "Test User" };
/** How long a name may be shown. */
const SHOWN_MS = 60_000;
const SYSTEM_BODY = "Alice replied in a comment thread on a task";

function replyEntry(id: string, updatedAt: number) {
  return withoutTitles(
    commentEntry({
      id,
      updatedAt,
      epicId: "epic-1",
      artifactId: "artifact-1",
      threadId: `thread-${id}`,
    }),
  );
}

const showNotification = vi.fn<NotificationDisplayTarget["showNotification"]>(
  () => Promise.resolve<NotificationShowOutcome>("presented"),
);
const target: NotificationDisplayTarget = {
  showNotification,
  playChime: vi.fn(),
  onToastClick: vi.fn(),
  notifies: () => true,
};
const relayTarget = {
  playChime: target.playChime,
  onToastClick: vi.fn<(payload: unknown) => void>(),
  notifies: target.notifies,
};
const NAMED_TOAST = `${NAME} Alice replied to a comment`;
const NAMELESS_TOAST = "Collaboration Alice replied to a comment";

async function elapse(ms: number): Promise<void> {
  await act(() => vi.advanceTimersByTimeAsync(ms));
}

/** A comment's pop-up that stays open, showing the artifact's name. */
async function openNamedToast(): Promise<void> {
  await act(() =>
    displayCloudSnapshotArrivals([replyEntry("comment-1", 1)], target),
  );
  await elapse(1_000);
  const toastButton = screen.getByRole("button", { name: NAMED_TOAST });
  // A pop-up under the pointer does not close by itself.
  fireEvent.mouseEnter(toastButton);
}

function relayed(
  envelope: NotificationActivationEnvelopeV1,
): NotificationForegroundDisplay {
  return {
    title: "Collaboration",
    body: SYSTEM_BODY,
    payload: envelope,
    replaceKey: "relay:comment",
    deliveryKey: null,
    feedSource: "cloud",
    foregroundAppLocal: null,
  };
}

const ENVELOPE_INPUT = {
  route: { kind: "epic", epicId: "epic-1" },
  feed: { source: "cloud", id: "comment-relayed" },
  chimeEventType: "done",
  originHostId: null,
  sender: null,
} as const;

let app: ToastApp;

beforeEach(async () => {
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  resetNotificationFeedDisplayReceiptsForTests();
  showNotification.mockClear();
  poolTitle.mockReset();
  poolTitle.mockReturnValue(NAME);
  app = await mountToastApp();
});

afterEach(async () => {
  toast.dismiss();
  app.dispose();
  // The queries' timers run out on this clock.
  await vi.advanceTimersByTimeAsync(SHOWN_MS);
  useAuthStore.getState().setSignedOut();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("a comment's pop-up before the host runtime is there", () => {
  it("says Collaboration and takes the name once the runtime has started", async () => {
    // Sign-in is known before the runtime is published; a change of account
    // would take the pop-ups down.
    useAuthStore.getState().setSignedIn(PROFILE, VIEWER_CONTEXT, []);
    vi.useFakeTimers();
    await act(() =>
      displayCloudSnapshotArrivals([replyEntry("comment-1", 1)], target),
    );
    await elapse(1_000);
    const toastButton = screen.getByRole("button", { name: NAMELESS_TOAST });
    // A pop-up under the pointer does not close by itself.
    fireEvent.mouseEnter(toastButton);

    await app.startRuntime();
    await elapse(1_000);

    expect(screen.getByRole("button", { name: NAMED_TOAST })).toBeDefined();
  });
});

describe("a comment's pop-up and system notification", () => {
  beforeEach(async () => {
    // The runtime starts on the real clock.
    await app.startRuntime();
    vi.useFakeTimers();
  });

  it("names the artifact in the app's pop-up and never in the system notification", async () => {
    await act(() =>
      displayCloudSnapshotArrivals([replyEntry("comment-1", 1)], target),
    );

    await elapse(1_000);
    expect(
      screen.getByRole("button", {
        name: `${NAME} Alice replied to a comment`,
      }),
    ).toBeDefined();

    // A second reply, once the name is already held.
    await act(() =>
      displayCloudSnapshotArrivals([replyEntry("comment-2", 2)], target),
    );

    expect(showNotification.mock.calls).toHaveLength(2);
    for (const [request] of showNotification.mock.calls) {
      expect(request.title).toBe("Collaboration");
      expect(request.body).toBe(SYSTEM_BODY);
    }
    expect(JSON.stringify(showNotification.mock.calls)).not.toContain(NAME);
  });

  it("reads a relayed comment as the list does", async () => {
    const { comment } = rowFromCloudFeedRow(replyEntry("comment-relayed", 1));

    act(() => {
      displayForwardedForegroundNotification(
        relayed(
          buildNotificationActivationEnvelope({ ...ENVELOPE_INPUT, comment }),
        ),
        relayTarget,
      );
    });

    await elapse(1_000);
    expect(
      screen.getByRole("button", {
        name: `${NAME} Alice replied to a comment`,
      }),
    ).toBeDefined();
  });

  it("keeps the relayed words when the envelope names no comment", async () => {
    act(() => {
      displayForwardedForegroundNotification(
        relayed(buildNotificationActivationEnvelope(ENVELOPE_INPUT)),
        relayTarget,
      );
    });

    await elapse(1_000);
    expect(
      screen.getByRole("button", {
        name: `Collaboration ${SYSTEM_BODY}`,
      }),
    ).toBeDefined();
    expect(app.titleCalls()).toEqual([]);
  });

  it("sums up a batch of two and asks for no name", async () => {
    act(() => {
      displayNotificationRows(
        [
          rowFromCloudFeedRow(replyEntry("comment-1", 1)),
          rowFromCloudFeedRow(replyEntry("comment-2", 2)),
        ],
        target,
        null,
      );
    });

    await elapse(1_000);
    expect(
      screen.getByRole("button", {
        name: "Traycer 2 new notifications",
      }),
    ).toBeDefined();
    expect(app.titleCalls()).toEqual([]);
  });

  it("loses the name when its minute ends without another successful read", async () => {
    await openNamedToast();
    poolTitle.mockImplementation(() =>
      Promise.reject(new Error("no connection")),
    );

    await elapse(SHOWN_MS);

    expect(screen.queryByRole("button", { name: NAMED_TOAST })).toBeNull();
    expect(screen.getByRole("button", { name: NAMELESS_TOAST })).toBeDefined();
  });

  it("loses the name at once when the session is no longer verified", async () => {
    await openNamedToast();

    act(() => {
      useAuthStore.getState().setUnverifiedSession(PROFILE, VIEWER_CONTEXT);
    });

    expect(screen.queryByRole("button", { name: NAMED_TOAST })).toBeNull();
    expect(screen.getByRole("button", { name: NAMELESS_TOAST })).toBeDefined();
  });
});
