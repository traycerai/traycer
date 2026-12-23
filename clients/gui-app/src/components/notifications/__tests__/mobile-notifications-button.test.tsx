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
import { DEFAULT_NOTIFICATION_NOTIFY } from "@/lib/notifications/notification-notify";
import { useSettingsStore } from "@/stores/settings/settings-store";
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

  describe("over waiting skill rows and changed-without-approval lines", () => {
    beforeEach(() => {
      useSettingsStore.setState({
        notificationNotify: { ...DEFAULT_NOTIFICATION_NOTIFY, info: true },
      });
      signInAsSkillBellUser();
    });
    afterEach(() => {
      useSettingsStore.setState({
        notificationNotify: DEFAULT_NOTIFICATION_NOTIFY,
      });
      resetSkillBell();
      useAuthStore.getState().setSignedOut();
    });

    it.each([
      {
        mix: "waiting rows only",
        decisions: 1,
        notices: 0,
        failures: 0,
        label: "Notifications, unread activity",
        red: null,
        quietDot: true,
      },
      {
        mix: "waiting rows and failures",
        decisions: 1,
        notices: 0,
        failures: 2,
        label: "Notifications, 2 notifications need attention",
        red: "2",
        quietDot: false,
      },
      {
        mix: "lines only",
        decisions: 0,
        notices: 2,
        failures: 0,
        label: "Notifications, unread activity",
        red: null,
        quietDot: true,
      },
      {
        mix: "waiting rows, lines and a failure",
        decisions: 1,
        notices: 2,
        failures: 1,
        label: "Notifications, 1 notification needs attention",
        red: "1",
        quietDot: false,
      },
      {
        mix: "none",
        decisions: 0,
        notices: 0,
        failures: 0,
        label: "Notifications",
        red: null,
        quietDot: false,
      },
    ])(
      "$mix: says $label, no amber, red $red and a quiet dot $quietDot",
      async ({ decisions, notices, failures, label, red, quietDot }) => {
        seedSkillBell(SKILL_BELL_USER_ID, { decisions, notices });
        testState.bellState =
          failures === 0
            ? { kind: "clear" }
            : { kind: "attention", count: failures };
        render(<MobileNotificationsButton />);

        const button = await screen.findByRole("button", { name: label });
        // The phone counts no tasks, and no line makes a number.
        expect(
          within(button).queryByTestId("mobile-notifications-needs-you-badge"),
        ).toBeNull();
        const redBadge = within(button).queryByTestId(
          "mobile-notifications-attention-badge",
        );
        expect(redBadge?.textContent ?? null).toBe(red);
        expect(
          within(button).queryByTestId("mobile-notifications-quiet-dot") !==
            null,
        ).toBe(quietDot);
      },
    );
  });
});
