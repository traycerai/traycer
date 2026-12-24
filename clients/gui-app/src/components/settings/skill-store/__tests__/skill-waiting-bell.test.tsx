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
import {
  __resetHostNotificationsStoreForTests,
  useHostNotificationsStore,
} from "@/stores/notifications/host-notifications-store";
import { useSkillChangeLinesStore } from "@/stores/notifications/skill-change-lines-store";
import { DEFAULT_NOTIFICATION_NOTIFY } from "@/lib/notifications/notification-notify";
import { useSettingsStore } from "@/stores/settings/settings-store";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import { useSettingsOpenIntentStore } from "@/stores/tabs/settings-open-intent-store";
import {
  ENVIRONMENT_ROW,
  ENVIRONMENT_TICK,
  PERSONAL,
  REQUEST_ROW,
  REQUEST_TICK,
  TRAYCERAI,
  mountBell,
  mountWaitingWorld,
  readAgain,
  recentActivitySection,
  rowAround,
  seenUpTo,
  skillWithChange,
  waitingRowIn,
  waitingRows,
  waitingWorld,
  type WaitingWorld,
} from "./skill-bell-surface";
import {
  EVERYWHERE,
  PERSONAL_OWNER,
  TEAM_OWNER,
  skillOn,
  withWaiting,
} from "./skill-list-world";
import {
  byAgent,
  ENVIRONMENT_ID,
  PERSONAL_ENVIRONMENT_ID,
  SkillStoreShell,
  WHOLE_ENVIRONMENT,
  minutesAgo,
  unmountSkillsPage,
  waitingChange,
  openNeedsApproval,
  findListRow,
} from "./skill-store-test-support";
import {
  LINE_DOTS,
  holdSeenWrites,
  lineOf,
} from "./skill-activity-bell-test-support";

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

/**
 * Two skills waiting for the person's decision in the team, one with two
 * versions, and one in Personal asked between them. The bell lists the
 * requests newest first: gamma (Linter), Personal's journal, then alpha's
 * two versions (Scribe).
 */
function mountWaitingInTeamAndPersonal(): void {
  const shell = new SkillStoreShell();
  shell.skillsIn.set(ENVIRONMENT_ID, [
    {
      ...skillOn(TEAM_OWNER, "alpha", [WHOLE_ENVIRONMENT]),
      waiting: [
        waitingChange({ version: "alpha-w1", at: minutesAgo(30) }),
        waitingChange({ version: "alpha-w2", at: minutesAgo(25) }),
      ],
    },
    {
      ...skillOn(TEAM_OWNER, "gamma", [WHOLE_ENVIRONMENT]),
      waiting: [
        waitingChange({
          version: "gamma-w",
          at: minutesAgo(10),
          // A worker of Linter's, shown as Linter.
          by: byAgent({ botName: "Linter" }),
        }),
      ],
    },
  ]);
  shell.skillsIn.set(PERSONAL_ENVIRONMENT_ID, [
    withWaiting(
      skillOn(PERSONAL_OWNER, "journal", [WHOLE_ENVIRONMENT]),
      "journal-w",
      20,
    ),
  ]);
  mountBell(shell, [PERSONAL, TRAYCERAI]);
}

/** What the Skills entry in Settings counts as waiting. */
function settingsWaitingCount(): string | null {
  return (
    screen.queryByTestId("settings-skills-waiting-count")?.textContent ?? null
  );
}

describe("the bell's row for several skills waiting in one environment", () => {
  afterEach(() => {
    __resetHostNotificationsStoreForTests();
  });

  it("draws the team's two skills as one row named for its newest request, beside Personal's own row, among Recent activity's", async () => {
    mountWaitingInTeamAndPersonal();

    const group = await screen.findByTestId("skill-review-environment-item");
    expect(
      within(group).getByText("2 skills waiting for approval"),
    ).toBeTruthy();
    expect(
      within(group).getByText("traycerai · latest from Linter"),
    ).toBeTruthy();
    // The newest change's age, not the older one's 30m, beside the body.
    expect(within(rowAround(group)).getByText("10m")).toBeTruthy();
    const rows = within(recentActivitySection()).getAllByTestId(
      /^skill-review(-environment)?-item$/,
    );
    expect(rows.map((row) => row.dataset.testid)).toEqual([
      "skill-review-environment-item",
      "skill-review-item",
    ]);
    expect(within(rows[1]).getByText("journal")).toBeTruthy();
    expect(screen.queryByTestId("needs-you-group")).toBeNull();
  });

  it("gives the bell its quiet dot and no number for the waiting rows", async () => {
    // A known summary: while the feed's state is unknown, skill rows leave it so.
    useHostNotificationsStore.getState().applySnapshot({
      attention: { entries: [], nextCursor: null },
      recent: { entries: [], nextCursor: null },
      summary: { unreadCount: 0, attentionCount: 0 },
    });
    // alpha waits twice, gamma and journal once: four changes, two rows.
    mountWaitingInTeamAndPersonal();

    const bell = await screen.findByRole("button", {
      name: "Notifications, unread activity",
    });
    expect(
      within(bell).getByTestId("mobile-notifications-quiet-dot"),
    ).toBeTruthy();
    expect(
      within(bell).queryByTestId("mobile-notifications-attention-badge"),
    ).toBeNull();
  });

  it("leaves the bell unknown while the feed's state is unknown, though skills wait", async () => {
    mountWaitingInTeamAndPersonal();

    await screen.findByTestId("skill-review-environment-item");
    const bell = screen.getByRole("button", {
      name: "Notifications, status unavailable",
    });
    expect(
      within(bell).queryByTestId("mobile-notifications-attention-badge"),
    ).toBeNull();
  });

  it("opens the team's Needs approval tab with no review open", async () => {
    mountWaitingInTeamAndPersonal();
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    // Away from Skills first, so the press has to bring the page back to it.
    await user.click(await screen.findByRole("tab", { name: /^Activity/ }));
    await screen.findByRole("tab", { name: /^Activity/, selected: true });

    const group = await screen.findByTestId("skill-review-environment-item");
    await user.click(group);

    expect(
      await screen.findByRole("tab", {
        name: /^Needs approval/,
        selected: true,
      }),
    ).toBeTruthy();
    expect(await openNeedsApproval()).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("brings the Settings pane back to its top on each press of the row, also with Needs approval already open", async () => {
    mountWaitingInTeamAndPersonal();
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    const pane = await screen.findByTestId("settings-pane");
    // jsdom's scrollTop holds no value, so give the pane one: a tab left
    // scrolled down the Skills tab.
    let offset = 400;
    Object.defineProperty(pane, "scrollTop", {
      configurable: true,
      get: () => offset,
      set: (value: number) => {
        offset = value;
      },
    });
    const group = await screen.findByTestId("skill-review-environment-item");

    await user.click(group);

    await waitFor(() => expect(pane.scrollTop).toBe(0));
    expect(
      screen.getByRole("tab", { name: /^Needs approval/, selected: true }),
    ).toBeTruthy();

    // Scrolled down again with Needs approval open: each press counts, not the first.
    pane.scrollTop = 250;
    await user.click(group);

    await waitFor(() => expect(pane.scrollTop).toBe(0));
  });

  it("closes a skill open over Skills when the row is pressed, and shows Needs approval", async () => {
    mountWaitingInTeamAndPersonal();
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    await user.click(await findListRow("gamma"));
    await screen.findByRole("dialog");

    const group = await screen.findByTestId("skill-review-environment-item");
    await user.click(group);

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(
      screen.getByRole("tab", { name: /^Needs approval/, selected: true }),
    ).toBeTruthy();
  });

  it("keeps two waiting versions of one skill as two rows, with no row for the environment", async () => {
    const shell = new SkillStoreShell();
    shell.skillsIn.set(ENVIRONMENT_ID, [
      {
        ...skillOn(TEAM_OWNER, "notes", [WHOLE_ENVIRONMENT]),
        waiting: [
          waitingChange({ version: "notes-w1", at: minutesAgo(10) }),
          waitingChange({ version: "notes-w2", at: minutesAgo(30) }),
        ],
      },
    ]);
    mountBell(shell, [PERSONAL, TRAYCERAI]);

    const rows = await screen.findAllByTestId("skill-review-item");
    expect(rows).toHaveLength(2);
    expect(screen.queryByTestId("skill-review-environment-item")).toBeNull();
    expect(
      within(recentActivitySection()).getAllByTestId("skill-review-item"),
    ).toEqual(rows);
  });

  it("keeps two team skills that only Personal has listed as two rows, and pressing one opens the change itself", async () => {
    const shell = new SkillStoreShell();
    // Personal lists a team's skill that applies everywhere before the team's
    // own list holds it, but only the team's Needs approval list shows it.
    shell.skillsIn.set(PERSONAL_ENVIRONMENT_ID, [
      withWaiting(skillOn(TEAM_OWNER, "alpha", [EVERYWHERE]), "alpha-w", 30),
      withWaiting(skillOn(TEAM_OWNER, "gamma", [EVERYWHERE]), "gamma-w", 10),
    ]);
    mountBell(shell, [PERSONAL, TRAYCERAI]);
    const user = userEvent.setup({ pointerEventsCheck: 0 });

    const rows = await screen.findAllByTestId("skill-review-item");
    expect(rows).toHaveLength(2);
    expect(screen.queryByTestId("skill-review-environment-item")).toBeNull();
    expect(
      within(recentActivitySection()).getAllByTestId("skill-review-item"),
    ).toEqual(rows);

    await user.click(screen.getByText("gamma"));

    expect(await screen.findByRole("dialog", { name: "gamma" })).toBeTruthy();
  });

  it("moves the page from Personal to the team's Needs approval list, with the team's skills in it", async () => {
    mountWaitingInTeamAndPersonal();
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    act(() => {
      useSettingsEnvironmentPickStore.getState().setPick({ kind: "personal" });
    });
    const personalList = await openNeedsApproval();
    expect(within(personalList).getByText("journal")).toBeTruthy();

    const group = await screen.findByTestId("skill-review-environment-item");
    await user.click(group);

    await waitFor(() => {
      const list = screen.getByRole("region", { name: "Needs approval" });
      expect(within(list).getByText("gamma")).toBeTruthy();
    });
    const teamList = screen.getByRole("region", { name: "Needs approval" });
    // alpha has two waiting versions folded into one competing row.
    expect(within(teamList).getAllByText("alpha")).toHaveLength(1);
    expect(within(teamList).getByText("2 changes")).toBeTruthy();
    expect(within(teamList).queryByText("journal")).toBeNull();
  });
});

describe("the bell's waiting rows, read by the person's seen moment", () => {
  afterEach(() => {
    __resetHostNotificationsStoreForTests();
  });

  it("draws a row unread when its request is after its environment's seen moment, and read when it is at or before it", async () => {
    const world = waitingWorld();
    // gamma, the team's newest request, is asked for at the moment itself, and
    // journal a minute after Personal's.
    world.openingSeen.set(ENVIRONMENT_ID, world.at(10));
    world.openingSeen.set(PERSONAL_ENVIRONMENT_ID, world.at(21));
    mountWaitingWorld(world);

    // Both are listed in Recent activity, told apart by the tick beside the unread one.
    const unread = await waitingRowIn("unread", REQUEST_ROW);
    expect(within(unread).getByText("journal")).toBeTruthy();
    const read = await waitingRowIn("read", ENVIRONMENT_ROW);
    expect(
      within(read).getByText("2 skills waiting for approval"),
    ).toBeTruthy();
    expect(waitingRows("unread", ENVIRONMENT_ROW)).toEqual([]);
    expect(screen.queryByText("Needs attention")).toBeNull();
    // The unread row gives the bell its dot, in no number.
    expect(
      screen.getByRole("button", { name: "Notifications, unread activity" }),
    ).toBeTruthy();
  });

  it("reads a request's row with its tick up to its time, leaves it in Recent activity as read and takes the quiet dot away, and leaves the Settings count alone", async () => {
    const world = waitingWorld();
    // The team's row is read already, so journal's is the one giving the dot.
    world.openingSeen.set(ENVIRONMENT_ID, world.at(10));
    mountWaitingWorld(world);
    act(() => {
      useSettingsEnvironmentPickStore.getState().setPick({ kind: "personal" });
    });
    const user = userEvent.setup();
    const row = await waitingRowIn("unread", REQUEST_ROW);
    expect(
      screen.getByRole("button", { name: "Notifications, unread activity" }),
    ).toBeTruthy();
    // Personal still has one request waiting even after its notification is read.
    expect(settingsWaitingCount()).toBe("1 waiting");

    await user.click(within(rowAround(row)).getByTestId(REQUEST_TICK));

    const read = await waitingRowIn("read", REQUEST_ROW);
    expect(within(read).getByText("journal")).toBeTruthy();
    expect(seenUpTo(world.shell, PERSONAL_ENVIRONMENT_ID)).toEqual([
      world.at(20),
    ]);
    expect(seenUpTo(world.shell, ENVIRONMENT_ID)).toEqual([]);
    expect(
      await screen.findByRole("button", { name: "Notifications" }),
    ).toBeTruthy();
    expect(settingsWaitingCount()).toBe("1 waiting");
  });

  it("reads an environment's row with its tick up to its newest request, and Recent activity's row still says how many skills wait", async () => {
    const world = waitingWorld();
    mountWaitingWorld(world);
    const user = userEvent.setup();
    const row = await waitingRowIn("unread", ENVIRONMENT_ROW);

    await user.click(within(rowAround(row)).getByTestId(ENVIRONMENT_TICK));

    const moved = await waitingRowIn("read", ENVIRONMENT_ROW);
    expect(
      within(moved).getByText("2 skills waiting for approval"),
    ).toBeTruthy();
    // gamma's request, not alpha's older one.
    expect(seenUpTo(world.shell, ENVIRONMENT_ID)).toEqual([world.at(10)]);
  });

  it("draws a row without a Review button: its one button is named by its title and described by its detail", async () => {
    mountWaitingWorld(waitingWorld());

    const team = await waitingRowIn("unread", ENVIRONMENT_ROW);
    const personal = await waitingRowIn("unread", REQUEST_ROW);

    // The Skills page beside the bell has buttons of its own, Review among them.
    const bell = within(recentActivitySection());
    expect(
      bell.getByRole("button", {
        name: "2 skills waiting for approval",
        description: "traycerai · latest from Linter",
      }),
    ).toBe(team);
    expect(bell.getByRole("button", { name: "journal" })).toBe(personal);
    expect(bell.queryByText("Review")).toBeNull();
  });

  it("reads an unread environment row when it is pressed, and opens the team's Needs approval list", async () => {
    const world = waitingWorld();
    mountWaitingWorld(world);
    const user = userEvent.setup({ pointerEventsCheck: 0 });

    await user.click(await waitingRowIn("unread", ENVIRONMENT_ROW));

    expect(
      await screen.findByRole("region", { name: "Needs approval" }),
    ).toBeTruthy();
    await waitFor(() =>
      expect(seenUpTo(world.shell, ENVIRONMENT_ID)).toEqual([world.at(10)]),
    );
  });

  it("reads an unread request's row when it is pressed, and opens its review", async () => {
    const world = waitingWorld();
    mountWaitingWorld(world);
    const user = userEvent.setup({ pointerEventsCheck: 0 });

    await user.click(await waitingRowIn("unread", REQUEST_ROW));

    expect(await screen.findByRole("dialog", { name: "journal" })).toBeTruthy();
    await waitFor(() =>
      expect(seenUpTo(world.shell, PERSONAL_ENVIRONMENT_ID)).toEqual([
        world.at(20),
      ]),
    );
  });

  it("opens a read row's review and sends no write", async () => {
    const world = waitingWorld();
    world.openingSeen.set(PERSONAL_ENVIRONMENT_ID, world.at(20));
    mountWaitingWorld(world);
    const user = userEvent.setup({ pointerEventsCheck: 0 });

    await user.click(await waitingRowIn("read", REQUEST_ROW));

    expect(await screen.findByRole("dialog", { name: "journal" })).toBeTruthy();
    expect(world.shell.callsTo("seen")).toEqual([]);
  });

  describe.each([
    {
      control: "Mark all read",
      press: async (user: UserEvent): Promise<void> => {
        await user.click(screen.getByTestId("notifications-mark-all-read"));
      },
      button: "notifications-mark-all-read",
    },
    {
      control: "Clear, confirmed",
      press: async (user: UserEvent): Promise<void> => {
        await user.click(screen.getByTestId("notifications-clear-all"));
        await user.click(await screen.findByTestId("confirm-action"));
      },
      button: "notifications-clear-all",
    },
  ])("$control", ({ press, button }) => {
    it("moves each environment's seen moment once, up to the newest line change or unread request there, and the waiting rows stay listed as read", async () => {
      const world = waitingWorld();
      // The team's newest change is a line's, after its requests; Personal's
      // is its request, after the line's change.
      world.counted.set(ENVIRONMENT_ID, [
        { skillId: "checks", at: world.at(2) },
      ]);
      world.counted.set(PERSONAL_ENVIRONMENT_ID, [
        { skillId: "notes", at: world.at(25) },
      ]);
      mountWaitingWorld(world);
      const user = userEvent.setup();
      await screen.findAllByTestId("skill-change-line");
      await waitingRowIn("unread", ENVIRONMENT_ROW);
      await waitingRowIn("unread", REQUEST_ROW);

      await press(user);

      await waitFor(() => {
        expect(seenUpTo(world.shell, ENVIRONMENT_ID)).toEqual([world.at(2)]);
        expect(seenUpTo(world.shell, PERSONAL_ENVIRONMENT_ID)).toEqual([
          world.at(20),
        ]);
      });
      const read = await waitingRowIn("read", ENVIRONMENT_ROW);
      expect(
        within(rowAround(read)).queryByTestId(ENVIRONMENT_TICK),
      ).toBeNull();
      await waitingRowIn("read", REQUEST_ROW);
      await waitFor(() =>
        expect(screen.queryByTestId("skill-change-line")).toBeNull(),
      );
      expect(world.shell.callsTo("seen")).toHaveLength(2);
    });

    it("stays enabled when only unread waiting rows are left, and reads them", async () => {
      const world = waitingWorld();
      mountWaitingWorld(world);
      const user = userEvent.setup();
      await waitingRowIn("unread", ENVIRONMENT_ROW);
      expect(screen.getByTestId(button).hasAttribute("disabled")).toBe(false);

      await press(user);

      await waitFor(() => {
        expect(seenUpTo(world.shell, ENVIRONMENT_ID)).toEqual([world.at(10)]);
        expect(seenUpTo(world.shell, PERSONAL_ENVIRONMENT_ID)).toEqual([
          world.at(20),
        ]);
      });
      await waitingRowIn("read", ENVIRONMENT_ROW);
      await waitingRowIn("read", REQUEST_ROW);
      expect(waitingRows("unread", REQUEST_ROW)).toEqual([]);
      // Rows read into Recent leave nothing for the control to read.
      await waitFor(() => {
        const control = screen.getByTestId(button);
        expect(control.hasAttribute("disabled")).toBe(true);
        expect(control.getAttribute("aria-busy")).toBe("false");
      });
    });
  });

  it("makes a row unread again when a newer request arrives after it was read, with its tick back", async () => {
    const world = waitingWorld();
    world.openingSeen.set(ENVIRONMENT_ID, world.at(10));
    const harness = mountWaitingWorld(world);
    await waitingRowIn("read", ENVIRONMENT_ROW);

    world.shell.skillsIn.set(ENVIRONMENT_ID, [
      ...(world.shell.skillsIn.get(ENVIRONMENT_ID) ?? []),
      skillWithChange(
        skillOn(TEAM_OWNER, "delta", [WHOLE_ENVIRONMENT]),
        waitingChange({ version: "delta-w", at: world.at(1) }),
      ),
    ]);
    await readAgain(harness);

    const unread = await waitingRowIn("unread", ENVIRONMENT_ROW);
    expect(
      within(unread).getByText("3 skills waiting for approval"),
    ).toBeTruthy();
    expect(
      within(rowAround(unread)).getByTestId(ENVIRONMENT_TICK),
    ).toBeTruthy();
    expect(waitingRows("read", ENVIRONMENT_ROW)).toEqual([]);
  });

  it("takes a row from the bell once nothing waits, whether it was read or not", async () => {
    const world = waitingWorld();
    world.openingSeen.set(ENVIRONMENT_ID, world.at(10));
    const harness = mountWaitingWorld(world);
    await waitingRowIn("read", ENVIRONMENT_ROW);
    await waitingRowIn("unread", REQUEST_ROW);

    // The decisions are made elsewhere: the lists no longer hold a waiting change.
    for (const environmentId of [ENVIRONMENT_ID, PERSONAL_ENVIRONMENT_ID]) {
      world.shell.skillsIn.set(
        environmentId,
        (world.shell.skillsIn.get(environmentId) ?? []).map((skill) => ({
          ...skill,
          waiting: [],
        })),
      );
    }
    await readAgain(harness);

    await waitFor(() => {
      expect(screen.queryByTestId(ENVIRONMENT_ROW)).toBeNull();
      expect(screen.queryByTestId(REQUEST_ROW)).toBeNull();
    });
    // With the unread row gone, the dot goes too.
    expect(screen.getByRole("button", { name: "Notifications" })).toBeTruthy();
  });

  it("disables a tick with dots while its read is on its way and keeps focus on the row, which stays in Recent activity as read, holding the focus, when it lands", async () => {
    const world = waitingWorld();
    const writes = holdSeenWrites(world.shell);
    const landing = writes.holdNext(PERSONAL_ENVIRONMENT_ID);
    mountWaitingWorld(world);
    const user = userEvent.setup();
    const body = await waitingRowIn("unread", REQUEST_ROW);
    const tick = within(rowAround(body)).getByTestId(REQUEST_TICK);
    tick.focus();

    await user.keyboard("{Enter}");

    await waitFor(() => expect(tick.hasAttribute("disabled")).toBe(true));
    expect(within(tick).getByTestId(`${REQUEST_TICK}-spinner`)).toBeTruthy();
    expect(tick.getAttribute("aria-busy")).toBe("true");
    expect(document.activeElement).toBe(rowAround(body));

    landing.land();

    const read = await waitingRowIn("read", REQUEST_ROW);
    // The row does not leave a section, so the focus stays where the tick handed it.
    expect(document.activeElement).toBe(rowAround(read));
  });

  it("reads a waiting row asked for before a line's newest change with that line's tick, and leaves one asked for after it unread", async () => {
    const world = waitingWorld();
    // Personal's line counts a change after journal's request; the team's
    // counts one before gamma's.
    world.counted.set(PERSONAL_ENVIRONMENT_ID, [
      { skillId: "notes", at: world.at(15) },
    ]);
    world.counted.set(ENVIRONMENT_ID, [
      { skillId: "checks", at: world.at(12) },
    ]);
    mountWaitingWorld(world);
    const user = userEvent.setup();
    await waitingRowIn("unread", REQUEST_ROW);
    await screen.findByRole("button", {
      name: "Integration head updated checks",
    });
    await screen.findByRole("button", {
      name: "Integration head updated notes",
    });

    await user.click(
      within(lineOf("notes")).getByTestId("skill-change-line-mark-read"),
    );

    await waitingRowIn("read", REQUEST_ROW);
    expect(seenUpTo(world.shell, PERSONAL_ENVIRONMENT_ID)).toEqual([
      world.at(15),
    ]);

    await user.click(
      within(lineOf("checks")).getByTestId("skill-change-line-mark-read"),
    );

    await waitFor(() =>
      expect(
        screen.queryByRole("button", {
          name: "Integration head updated checks",
        }),
      ).toBeNull(),
    );
    expect(seenUpTo(world.shell, ENVIRONMENT_ID)).toEqual([world.at(12)]);
    const stillUnread = await waitingRowIn("unread", ENVIRONMENT_ROW);
    expect(
      within(rowAround(stillUnread)).getByTestId(ENVIRONMENT_TICK),
    ).toBeTruthy();
  });

  describe("a read on its way in an environment with an older and a newer item", () => {
    /**
     * The team's line counts a change older than both its requests. Personal
     * has nothing waiting, so only the team's newer row can leave Mark all read
     * enabled.
     */
    function worldWithAnOlderLine(): WaitingWorld {
      const world = waitingWorld();
      world.counted.set(ENVIRONMENT_ID, [
        { skillId: "checks", at: world.at(40) },
      ]);
      world.shell.skillsIn.set(PERSONAL_ENVIRONMENT_ID, [
        skillOn(PERSONAL_OWNER, "journal", [WHOLE_ENVIRONMENT]),
      ]);
      return world;
    }

    it("leaves a newer row's tick idle while the older line's read is held, and Mark all read still reads the newer row", async () => {
      const world = worldWithAnOlderLine();
      const writes = holdSeenWrites(world.shell);
      const lineRead = writes.holdNext(ENVIRONMENT_ID);
      mountWaitingWorld(world);
      const user = userEvent.setup();
      await screen.findByTestId("skill-change-line");
      const row = await waitingRowIn("unread", ENVIRONMENT_ROW);
      const rowTick = within(rowAround(row)).getByTestId(ENVIRONMENT_TICK);

      await user.click(
        within(lineOf("checks")).getByTestId("skill-change-line-mark-read"),
      );

      await waitFor(() => expect(writes.sent).toEqual([ENVIRONMENT_ID]));
      expect(rowTick.hasAttribute("disabled")).toBe(false);
      expect(rowTick.getAttribute("aria-busy")).toBe("false");
      const markAll = screen.getByTestId("notifications-mark-all-read");
      expect(markAll.hasAttribute("disabled")).toBe(false);

      await user.click(markAll);

      await waitFor(() =>
        expect(seenUpTo(world.shell, ENVIRONMENT_ID)).toEqual([world.at(10)]),
      );
      lineRead.land();
      await waitFor(() =>
        expect(seenUpTo(world.shell, ENVIRONMENT_ID)).toEqual([
          world.at(10),
          world.at(40),
        ]),
      );
      await waitingRowIn("read", ENVIRONMENT_ROW);
    });

    it("shows the older line as on its way too while the newer row's read is held, as that read reaches it", async () => {
      const world = worldWithAnOlderLine();
      const writes = holdSeenWrites(world.shell);
      const rowRead = writes.holdNext(ENVIRONMENT_ID);
      mountWaitingWorld(world);
      const user = userEvent.setup();
      const line = await screen.findByTestId("skill-change-line");
      const row = await waitingRowIn("unread", ENVIRONMENT_ROW);

      await user.click(within(rowAround(row)).getByTestId(ENVIRONMENT_TICK));

      expect(await within(line).findByTestId(LINE_DOTS)).toBeTruthy();
      rowRead.land();
      await waitFor(() =>
        expect(screen.queryByTestId("skill-change-line")).toBeNull(),
      );
    });
  });
});
