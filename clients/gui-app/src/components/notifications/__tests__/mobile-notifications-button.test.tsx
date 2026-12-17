import "../../../../__tests__/test-browser-apis";

import type { NotificationBellState } from "@/stores/notifications/merged-notifications";

const testState: { bellState: NotificationBellState; unread: number } = {
  bellState: { kind: "clear" },
  unread: 0,
};

vi.mock("@/stores/notifications/merged-notifications", async () => {
  // `notificationBellAccessibleLabel` is a pure helper on the real module -
  // keep it, so the label assertions exercise the shipped copy.
  const actual = await vi.importActual<
    typeof import("@/stores/notifications/merged-notifications")
  >("@/stores/notifications/merged-notifications");
  return {
    notificationBellAccessibleLabel: actual.notificationBellAccessibleLabel,
    useMergedNotificationUnreadCount: () => testState.unread,
    useNotificationBellState: () => testState.bellState,
    useNotificationCenterHostState: () => ({ isPartial: false }),
  };
});

vi.mock("@/lib/analytics", () => ({
  AnalyticsEvent: { NotificationCenterOpened: "NotificationCenterOpened" },
  // `identify` and `reset` are what the auth store calls on signing in and out.
  Analytics: {
    getInstance: () => ({
      track: () => undefined,
      identify: () => true,
      reset: () => undefined,
    }),
  },
  analyticsCountBucket: () => "none",
}));

import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MobileNotificationsButton } from "@/components/notifications/mobile-notifications-button";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useNotificationsPopoverStore } from "@/stores/notifications/notifications-popover-store";
import {
  resetSkillBell,
  seedSkillBell,
  signInAsSkillBellUser,
  SKILL_BELL_USER_ID,
} from "./skill-bell-fixtures";

describe("MobileNotificationsButton", () => {
  beforeEach(() => {
    testState.bellState = { kind: "clear" };
    testState.unread = 0;
    useNotificationsPopoverStore.setState({ open: false });
  });
  afterEach(() => {
    cleanup();
    useNotificationsPopoverStore.setState({ open: false });
  });

  it("opens the shared notifications surface", async () => {
    render(<MobileNotificationsButton />);
    fireEvent.click(await screen.findByTestId("mobile-notifications-button"));

    expect(useNotificationsPopoverStore.getState().open).toBe(true);
  });

  it("badges the attention count", async () => {
    testState.bellState = { kind: "attention", count: 3 };
    render(<MobileNotificationsButton />);

    expect(
      (await screen.findByTestId("mobile-notifications-attention-badge"))
        .textContent,
    ).toBe("3");
  });

  it("shows the desktop bell's quiet dot for unread activity without attention", async () => {
    testState.bellState = { kind: "quietDot" };
    testState.unread = 26;
    render(<MobileNotificationsButton />);

    expect(
      await screen.findByTestId("mobile-notifications-quiet-dot"),
    ).not.toBeNull();
    expect(
      screen.queryByTestId("mobile-notifications-unread-badge"),
    ).toBeNull();
  });

  // `99+` is not a number: parsing it back would print `99` and rolling it
  // would roll the `+`. The primitive's own test id is what tells the two
  // paths apart - it is absent on the capped badge and present under it.
  it("rolls a numeric count and prints 99+ as plain text", async () => {
    testState.bellState = { kind: "attention", count: 7 };
    render(<MobileNotificationsButton />);

    const badge = await screen.findByTestId(
      "mobile-notifications-attention-badge",
    );
    expect(badge.textContent).toBe("7");
    expect(
      screen.getByTestId("mobile-notifications-attention-count").textContent,
    ).toBe("7");
    // The count is inside an already-hidden badge; the button's own label is
    // the whole accessible story.
    expect(badge.getAttribute("aria-hidden")).toBe("true");
    cleanup();

    testState.bellState = { kind: "attention", count: 250 };
    render(<MobileNotificationsButton />);

    const cappedBadge = await screen.findByTestId(
      "mobile-notifications-attention-badge",
    );
    expect(cappedBadge.textContent).toBe("99+");
    expect(
      screen.queryByTestId("mobile-notifications-attention-count"),
    ).toBeNull();
    expect(cappedBadge.getAttribute("aria-hidden")).toBe("true");
  });

  it("carries the shared accessible label", async () => {
    testState.bellState = { kind: "attention", count: 1 };
    render(<MobileNotificationsButton />);

    expect(
      (await screen.findByTestId("mobile-notifications-button")).getAttribute(
        "aria-label",
      ),
    ).toBe("Notifications, 1 notification needs attention");
  });

  describe("over skill decisions and changed-without-approval notices", () => {
    beforeEach(() => {
      signInAsSkillBellUser();
    });
    afterEach(() => {
      resetSkillBell();
      useAuthStore.getState().setSignedOut();
    });

    it.each([
      {
        mix: "decisions only",
        decisions: 1,
        notices: 0,
        attention: 0,
        label: "Notifications, 1 needs you",
        badge: "1",
      },
      {
        mix: "notices only",
        decisions: 0,
        notices: 2,
        attention: 0,
        label: "Notifications, 2 changed without approval",
        badge: "2",
      },
      {
        mix: "both",
        decisions: 4,
        notices: 2,
        attention: 0,
        label: "Notifications, 4 need you, 2 changed without approval",
        badge: "6",
      },
      {
        mix: "decisions, notices and failures",
        decisions: 2,
        notices: 1,
        attention: 5,
        label:
          "Notifications, 2 need you, 1 changed without approval, 5 need attention",
        badge: "3",
      },
      {
        mix: "none",
        decisions: 0,
        notices: 0,
        attention: 0,
        label: "Notifications",
        badge: null,
      },
    ])(
      "$mix: says $label and badges the sum",
      async ({ decisions, notices, attention, label, badge }) => {
        seedSkillBell(SKILL_BELL_USER_ID, { decisions, notices });
        testState.bellState =
          attention === 0
            ? { kind: "clear" }
            : { kind: "attention", count: attention };
        render(<MobileNotificationsButton />);

        const button = await screen.findByRole("button", { name: label });
        const needsYouBadge = within(button).queryByTestId(
          "mobile-notifications-needs-you-badge",
        );
        expect(needsYouBadge?.textContent ?? null).toBe(badge);
      },
    );
  });
});
