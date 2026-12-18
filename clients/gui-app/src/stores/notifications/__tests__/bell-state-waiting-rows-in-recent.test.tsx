import { renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  SKILL_BELL_USER_ID,
  resetSkillBell,
  seedSkillBell,
  signInAsSkillBellUser,
} from "@/components/notifications/__tests__/skill-bell-fixtures";
import { DEFAULT_NOTIFICATION_NOTIFY } from "@/lib/notifications/notification-notify";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  __resetHostNotificationsStoreForTests,
  useHostNotificationsStore,
} from "@/stores/notifications/host-notifications-store";
import { useBellState } from "@/stores/notifications/needs-you-task-count-store";
import { useSettingsStore } from "@/stores/settings/settings-store";

// The switch is a constant of the store, so a file of its own holds it on.
vi.mock(
  "@/stores/notifications/skill-review-requests-store",
  async (importActual) => ({
    ...(await importActual<
      typeof import("@/stores/notifications/skill-review-requests-store")
    >()),
    WAITING_ROWS_IN_RECENT: true,
  }),
);

/** A feed whose state is known, with `attentionCount` failures needing attention. */
function knownFeed(attentionCount: number): void {
  useHostNotificationsStore.getState().applySnapshot({
    attention: { entries: [], nextCursor: null },
    recent: { entries: [], nextCursor: null },
    summary: { unreadCount: 0, attentionCount },
  });
}

describe("the bell's state while unread waiting rows arrive in Recent activity", () => {
  beforeEach(() => {
    signInAsSkillBellUser();
  });

  afterEach(() => {
    resetSkillBell();
    __resetHostNotificationsStoreForTests();
    useSettingsStore.setState({
      notificationNotify: DEFAULT_NOTIFICATION_NOTIFY,
    });
    useAuthStore.getState().setSignedOut();
  });

  it("gives unread waiting rows the quiet dot, in no red count", () => {
    seedSkillBell(SKILL_BELL_USER_ID, { decisions: 2, notices: 0 });
    knownFeed(0);

    const { result } = renderHook(() => useBellState());

    expect(result.current).toEqual({ kind: "quietDot" });
  });

  it("counts a failure alone in red, whatever waits beside it", () => {
    seedSkillBell(SKILL_BELL_USER_ID, { decisions: 2, notices: 1 });
    knownFeed(1);

    const { result } = renderHook(() => useBellState());

    expect(result.current).toEqual({ kind: "attention", count: 1 });
  });

  it("gives waiting rows no quiet dot while Needs action is switched off, and lines still give it", () => {
    useSettingsStore.setState({
      notificationNotify: {
        ...DEFAULT_NOTIFICATION_NOTIFY,
        needs_action: false,
      },
    });
    knownFeed(0);

    seedSkillBell(SKILL_BELL_USER_ID, { decisions: 2, notices: 0 });
    const rowsOnly = renderHook(() => useBellState());
    expect(rowsOnly.result.current).toEqual({ kind: "clear" });
    rowsOnly.unmount();

    seedSkillBell(SKILL_BELL_USER_ID, { decisions: 2, notices: 1 });
    const withLine = renderHook(() => useBellState());
    expect(withLine.result.current).toEqual({ kind: "quietDot" });
  });
});
