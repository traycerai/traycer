import "../../../../../__tests__/test-browser-apis";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type MockInstance,
} from "vitest";
import { skillStoreQueryKeys } from "@/lib/query-keys";
import { __resetHostNotificationsStoreForTests } from "@/stores/notifications/host-notifications-store";
import { useSkillChangeLinesStore } from "@/stores/notifications/skill-change-lines-store";
import { DEFAULT_NOTIFICATION_NOTIFY } from "@/lib/notifications/notification-notify";
import { useSettingsStore } from "@/stores/settings/settings-store";
import { useSettingsOpenIntentStore } from "@/stores/tabs/settings-open-intent-store";
import {
  PERSONAL,
  TRAYCERAI,
  clock,
  mountBell,
  seenUpTo,
} from "./skill-bell-surface";
import {
  ENVIRONMENT_ID,
  PERSONAL_ENVIRONMENT_ID,
  SIGNED_IN_USER,
  SkillStoreShell,
  findNotice,
  unmountSkillsPage,
} from "./skill-store-test-support";
import {
  LINE_DOTS,
  holdSeenWrites,
  lineOf,
} from "./skill-log-bell-test-support";
import {
  edit,
  showChanges,
  shellWithLinesInBothEnvironments,
  shellWithOneLine,
} from "./skill-log-bell-test-support";

// A skill opened on its History draws a change.
vi.mock("@/components/diff/diff-content-primitive", async () => {
  const { DiffStandIn, DiffFrameStandIn } = await import("./diff-stand-in");
  return {
    DiffContentFrame: DiffFrameStandIn,
    DiffContentPrimitive: DiffStandIn,
  };
});

let hasFocus: MockInstance<typeof document.hasFocus> | null = null;

beforeEach(() => {
  hasFocus = vi.spyOn(document, "hasFocus").mockReturnValue(true);
});

afterEach(() => {
  unmountSkillsPage();
  hasFocus?.mockRestore();
  hasFocus = null;
  __resetHostNotificationsStoreForTests();
  useSkillChangeLinesStore.setState({ userId: null, lines: [] });
  useSettingsOpenIntentStore.setState({ intent: null, lastId: 0 });
  useSettingsStore.setState({
    notificationNotify: DEFAULT_NOTIFICATION_NOTIFY,
  });
});

describe("while a changed-without-approval line's read is on its way", () => {
  it("shows dots on its tick, which is disabled and ignores a further press, until the read lands", async () => {
    const { shell, at } = shellWithOneLine();
    const writes = holdSeenWrites(shell);
    const landing = writes.holdNext(ENVIRONMENT_ID);
    mountBell(shell, [PERSONAL, TRAYCERAI]);
    const user = userEvent.setup();
    const tick = await screen.findByTestId("skill-change-line-mark-read");

    await user.click(tick);

    expect(within(tick).getByTestId(LINE_DOTS)).toBeTruthy();
    expect(tick.getAttribute("aria-busy")).toBe("true");
    expect(tick.hasAttribute("disabled")).toBe(true);
    expect(screen.getByRole("button", { name: "Mark as read" })).toBe(tick);
    await user.click(tick);

    landing.land();
    await waitFor(() =>
      expect(screen.queryByTestId("skill-change-line")).toBeNull(),
    );
    expect(writes.sent).toEqual([ENVIRONMENT_ID]);
    expect(seenUpTo(shell, ENVIRONMENT_ID)).toEqual([at(2)]);
  });

  it("takes the dots away when the read fails, says so, keeps the focus on the row, and lets the tick read the line again", async () => {
    const { shell } = shellWithOneLine();
    const writes = holdSeenWrites(shell);
    const failing = writes.holdNext(ENVIRONMENT_ID);
    mountBell(shell, [PERSONAL, TRAYCERAI]);
    const user = userEvent.setup();
    const tick = await screen.findByTestId("skill-change-line-mark-read");
    await user.click(tick);
    expect(within(tick).getByTestId(LINE_DOTS)).toBeTruthy();

    failing.fail();

    await findNotice("Couldn't mark these changes as read.");
    await waitFor(() =>
      expect(within(tick).queryByTestId(LINE_DOTS)).toBeNull(),
    );
    expect(tick.getAttribute("aria-busy")).toBe("false");
    expect(tick.hasAttribute("disabled")).toBe(false);
    expect(document.activeElement).toBe(
      screen.getByTestId("skill-change-line"),
    );
    await user.click(tick);
    await waitFor(() =>
      expect(screen.queryByTestId("skill-change-line")).toBeNull(),
    );
    expect(writes.sent).toEqual([ENVIRONMENT_ID, ENVIRONMENT_ID]);
  });

  it("shows dots on the line whose tick was pressed only, and ends each line's with its own write", async () => {
    const { shell } = shellWithLinesInBothEnvironments();
    const writes = holdSeenWrites(shell);
    const personal = writes.holdNext(PERSONAL_ENVIRONMENT_ID);
    const team = writes.holdNext(ENVIRONMENT_ID);
    mountBell(shell, [PERSONAL, TRAYCERAI]);
    const user = userEvent.setup();
    await screen.findAllByTestId("skill-change-line");

    await user.click(
      within(lineOf("notes")).getByTestId("skill-change-line-mark-read"),
    );
    expect(within(lineOf("notes")).queryByTestId(LINE_DOTS)).not.toBeNull();
    expect(within(lineOf("checks")).queryByTestId(LINE_DOTS)).toBeNull();
    await user.click(
      within(lineOf("checks")).getByTestId("skill-change-line-mark-read"),
    );

    // The first read lands while the latest is still on its way.
    personal.land();
    await waitFor(() =>
      expect(
        screen.queryByRole("button", {
          name: "Integration head edited notes",
        }),
      ).toBeNull(),
    );
    expect(within(lineOf("checks")).queryByTestId(LINE_DOTS)).not.toBeNull();
    team.land();
    await waitFor(() =>
      expect(screen.queryByTestId("skill-change-line")).toBeNull(),
    );
  });

  it.each([
    {
      header: "Mark all as read",
      pending: "notifications-mark-all-read",
      idle: "notifications-clear-all",
      press: async (user: UserEvent): Promise<void> => {
        await user.click(screen.getByTestId("notifications-mark-all-read"));
      },
    },
    {
      header: "Clear notifications",
      pending: "notifications-clear-all",
      idle: "notifications-mark-all-read",
      press: async (user: UserEvent): Promise<void> => {
        await user.click(screen.getByTestId("notifications-clear-all"));
        await user.click(await screen.findByTestId("confirm-action"));
      },
    },
  ])(
    "shows $header as pending, and not the other header action, until every line's read has landed",
    async ({ pending, idle, press }) => {
      const { shell } = shellWithLinesInBothEnvironments();
      const writes = holdSeenWrites(shell);
      const personal = writes.holdNext(PERSONAL_ENVIRONMENT_ID);
      const team = writes.holdNext(ENVIRONMENT_ID);
      mountBell(shell, [PERSONAL, TRAYCERAI]);
      const user = userEvent.setup();
      await screen.findAllByTestId("skill-change-line");

      await press(user);

      const button = screen.getByTestId(pending);
      expect(button.hasAttribute("disabled")).toBe(true);
      expect(button.getAttribute("aria-busy")).toBe("true");
      expect(within(button).getByTestId(`${pending}-spinner`)).toBeTruthy();
      expect(screen.getByTestId(idle).getAttribute("aria-busy")).toBe("false");
      expect(screen.queryByTestId(`${idle}-spinner`)).toBeNull();
      // One line's read landing is not every line's.
      personal.land();
      await waitFor(() =>
        expect(
          screen.queryByRole("button", {
            name: "Integration head edited notes",
          }),
        ).toBeNull(),
      );
      expect(button.getAttribute("aria-busy")).toBe("true");
      team.land();
      await waitFor(() =>
        expect(button.getAttribute("aria-busy")).toBe("false"),
      );
      expect(within(button).queryByTestId(`${pending}-spinner`)).toBeNull();
    },
  );

  it("still shows a line's tick and Mark all as pending after the center is closed and opened again, and clears both when their reads land", async () => {
    const { shell } = shellWithLinesInBothEnvironments();
    const writes = holdSeenWrites(shell);
    const personal = writes.holdNext(PERSONAL_ENVIRONMENT_ID);
    const team = writes.holdNext(ENVIRONMENT_ID);
    mountBell(shell, [PERSONAL, TRAYCERAI]);
    const user = userEvent.setup();
    await screen.findAllByTestId("skill-change-line");
    await user.click(
      within(lineOf("notes")).getByTestId("skill-change-line-mark-read"),
    );
    await user.click(screen.getByTestId("notifications-mark-all-read"));

    await user.click(screen.getByTestId("toggle-center"));
    expect(screen.queryByTestId("skill-change-line")).toBeNull();
    await user.click(screen.getByTestId("toggle-center"));

    await screen.findAllByTestId("skill-change-line");
    expect(within(lineOf("notes")).queryByTestId(LINE_DOTS)).not.toBeNull();
    expect(
      within(screen.getByTestId("notifications-mark-all-read")).queryByTestId(
        "notifications-mark-all-read-spinner",
      ),
    ).not.toBeNull();
    personal.land();
    team.land();
    await waitFor(() =>
      expect(screen.queryByTestId("skill-change-line")).toBeNull(),
    );
    await waitFor(() =>
      expect(
        screen
          .getByTestId("notifications-mark-all-read")
          .getAttribute("aria-busy"),
      ).toBe("false"),
    );
  });

  it("shows each header action as pending only for its own reads, when a second line arrives while the first is being read", async () => {
    const shell = new SkillStoreShell();
    const { readAt, at } = clock();
    const changes = new Map([[ENVIRONMENT_ID, [edit("checks", at(2))]]]);
    showChanges(shell, readAt, changes);
    const writes = holdSeenWrites(shell);
    const teamRead = writes.holdNext(ENVIRONMENT_ID);
    const personalRead = writes.holdNext(PERSONAL_ENVIRONMENT_ID);
    const harness = mountBell(shell, [PERSONAL, TRAYCERAI]);
    const user = userEvent.setup();
    await screen.findByTestId("skill-change-line");
    await user.click(screen.getByTestId("notifications-mark-all-read"));
    // Personal's change arrives while the team's line is being read: the
    // reader's next round, which a write on a skill also starts at once.
    changes.set(PERSONAL_ENVIRONMENT_ID, [edit("notes", at(3))]);
    await act(async () => {
      await harness.queryClient.invalidateQueries({
        queryKey: skillStoreQueryKeys.reviewRounds(SIGNED_IN_USER),
      });
    });
    await screen.findByRole("button", {
      name: "Integration head edited notes",
    });

    await user.click(screen.getByTestId("notifications-clear-all"));
    await user.click(await screen.findByTestId("confirm-action"));

    const markAll = screen.getByTestId("notifications-mark-all-read");
    const clear = screen.getByTestId("notifications-clear-all");
    expect(markAll.getAttribute("aria-busy")).toBe("true");
    expect(clear.getAttribute("aria-busy")).toBe("true");
    // Clear's read lands first, and Mark all's has not.
    personalRead.land();
    await waitFor(() => expect(clear.getAttribute("aria-busy")).toBe("false"));
    expect(markAll.getAttribute("aria-busy")).toBe("true");
    teamRead.land();
    await waitFor(() =>
      expect(markAll.getAttribute("aria-busy")).toBe("false"),
    );
    expect(writes.sent).toEqual([ENVIRONMENT_ID, PERSONAL_ENVIRONMENT_ID]);
  });

  it("disables Mark all as read and Clear while every line is already being read and no notification waits", async () => {
    const { shell } = shellWithLinesInBothEnvironments();
    const writes = holdSeenWrites(shell);
    const personal = writes.holdNext(PERSONAL_ENVIRONMENT_ID);
    const team = writes.holdNext(ENVIRONMENT_ID);
    mountBell(shell, [PERSONAL, TRAYCERAI]);
    const user = userEvent.setup();
    await screen.findAllByTestId("skill-change-line");
    await user.click(
      within(lineOf("notes")).getByTestId("skill-change-line-mark-read"),
    );
    await user.click(
      within(lineOf("checks")).getByTestId("skill-change-line-mark-read"),
    );

    for (const action of [
      "notifications-mark-all-read",
      "notifications-clear-all",
    ]) {
      const button = screen.getByTestId(action);
      expect(button.hasAttribute("disabled")).toBe(true);
      expect(button.getAttribute("aria-busy")).toBe("false");
    }
    personal.land();
    team.land();
    await waitFor(() =>
      expect(screen.queryByTestId("skill-change-line")).toBeNull(),
    );
  });
});
