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
  environmentNamed,
  environmentOf,
  knownEmptyFeed,
  mountBell,
  recentActivitySection,
  seenUpTo,
} from "./skill-bell-surface";
import { TEAM_OWNER, skillOn, withWaiting } from "./skill-list-world";
import {
  ENVIRONMENT_ID,
  PERSONAL_ENVIRONMENT_ID,
  SIGNED_IN_USER,
  SkillStoreShell,
  WHOLE_ENVIRONMENT,
  activityChange,
  activitySkill,
  byPerson,
  findNotice,
  unmountSkillsPage,
} from "./skill-store-test-support";
import {
  LINE_DOTS,
  holdSeenWrites,
  lineOf,
} from "./skill-activity-bell-test-support";
import { openRow, readRow, rowsOf } from "./skill-activity-test-support";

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

function postedSeen(shell: SkillStoreShell, environmentId: string): boolean {
  return shell
    .callsTo("seen")
    .some((call) => environmentOf(call) === environmentId);
}

/**
 * One answer for every read until this environment's seen moment moves, and
 * none after it for the bell. The tab keeps the rows, now seen.
 */
function showChanges(
  shell: SkillStoreShell,
  readAt: number,
  byEnvironment: ReadonlyMap<string, readonly unknown[]>,
): void {
  shell.activityAnswer = (environmentId, since) => {
    const skills = byEnvironment.get(environmentId) ?? [];
    const seen = postedSeen(shell, environmentId);
    if (since.kind === "seen" && seen) {
      return { readAt, seenUpTo: readAt, skills: [] };
    }
    return { readAt, seenUpTo: seen ? readAt : null, skills };
  };
}

function historyTable(): HTMLElement {
  const table = document.querySelector('[role="table"][aria-label="History"]');
  if (!(table instanceof HTMLElement)) throw new Error("History has no rows");
  return table;
}

/** One line in each of two environments, each counting a change of its own. */
function shellWithLinesInBothEnvironments(): {
  readonly shell: SkillStoreShell;
  readonly at: (minutes: number) => number;
} {
  const shell = new SkillStoreShell();
  const { readAt, at } = clock();
  showChanges(
    shell,
    readAt,
    new Map([
      [
        PERSONAL_ENVIRONMENT_ID,
        [
          activitySkill({
            skillId: "notes",
            changes: [activityChange({ at: at(3) })],
          }),
        ],
      ],
      [
        ENVIRONMENT_ID,
        [
          activitySkill({
            skillId: "checks",
            changes: [activityChange({ at: at(2) })],
          }),
        ],
      ],
    ]),
  );
  return { shell, at };
}

function mountLinesInBothEnvironments(): {
  readonly shell: SkillStoreShell;
  readonly at: (minutes: number) => number;
} {
  const lines = shellWithLinesInBothEnvironments();
  mountBell(lines.shell, [PERSONAL, TRAYCERAI]);
  return lines;
}

/** One line, in the team's environment, counting a change of its own. */
function shellWithOneLine(): {
  readonly shell: SkillStoreShell;
  readonly at: (minutes: number) => number;
} {
  const shell = new SkillStoreShell();
  const { readAt, at } = clock();
  showChanges(
    shell,
    readAt,
    new Map([
      [
        ENVIRONMENT_ID,
        [
          activitySkill({
            skillId: "migrations",
            changes: [activityChange({ at: at(2) })],
          }),
        ],
      ],
    ]),
  );
  return { shell, at };
}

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
          name: "Integration head updated notes",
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
            name: "Integration head updated notes",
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
    const changes = new Map<string, readonly unknown[]>([
      [
        ENVIRONMENT_ID,
        [
          activitySkill({
            skillId: "checks",
            changes: [activityChange({ at: at(2) })],
          }),
        ],
      ],
    ]);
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
    changes.set(PERSONAL_ENVIRONMENT_ID, [
      activitySkill({
        skillId: "notes",
        changes: [activityChange({ at: at(3) })],
      }),
    ]);
    await act(async () => {
      await harness.queryClient.invalidateQueries({
        queryKey: skillStoreQueryKeys.reviewRounds(SIGNED_IN_USER),
      });
    });
    await screen.findByRole("button", {
      name: "Integration head updated notes",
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

describe("the bell's Changed without approval line", () => {
  it("lists a line and gives the bell no dot while Info is switched off", async () => {
    const { shell } = shellWithLinesInBothEnvironments();
    knownEmptyFeed();
    mountBell(shell, [PERSONAL, TRAYCERAI]);

    expect(
      await screen.findByRole("button", {
        name: "Integration head updated checks",
      }),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Notifications" })).toBeTruthy();
    expect(screen.queryByTestId("mobile-notifications-quiet-dot")).toBeNull();
  });

  it("names one skill, gives the bell its quiet dot and no number while Info is on, opens History, and then the line is gone", async () => {
    useSettingsStore.setState({
      notificationNotify: { ...DEFAULT_NOTIFICATION_NOTIFY, info: true },
    });
    const shell = new SkillStoreShell();
    const { readAt, at } = clock();
    showChanges(
      shell,
      readAt,
      new Map([
        [
          ENVIRONMENT_ID,
          [
            activitySkill({
              skillId: "migrations",
              changes: [activityChange({ at: at(2) })],
            }),
          ],
        ],
      ]),
    );
    shell.skills = [skillOn(TEAM_OWNER, "migrations", [WHOLE_ENVIRONMENT])];
    knownEmptyFeed();
    mountBell(shell, [PERSONAL, TRAYCERAI]);
    const user = userEvent.setup();

    const line = await screen.findByRole("button", {
      name: "Integration head updated migrations",
    });
    expect(
      within(recentActivitySection()).getAllByRole("button", {
        name: "Integration head updated migrations",
      }),
    ).toEqual([line]);
    // An unread line is unread activity: the bell's quiet dot, in no number.
    const bell = screen.getByRole("button", {
      name: "Notifications, unread activity",
    });
    expect(
      within(bell).getByTestId("mobile-notifications-quiet-dot"),
    ).toBeTruthy();
    expect(
      within(bell).queryByTestId("mobile-notifications-attention-badge"),
    ).toBeNull();
    expect(
      within(bell).queryByTestId("mobile-notifications-needs-you-badge"),
    ).toBeNull();
    expect(document.querySelector("[data-sonner-toast]")).toBeNull();

    await user.click(line);

    expect(
      await screen.findByRole("tab", { name: /^History/, selected: true }),
    ).toBeTruthy();
    await waitFor(() => {
      expect(
        screen.queryByRole("button", {
          name: "Integration head updated migrations",
        }),
      ).toBeNull();
      expect(rowsOf(historyTable()).map(readRow)).toEqual([
        {
          name: "migrations",
          happened: "Edited",
          who: "Integration head",
          when: "2m",
        },
      ]);
    });
    expect(
      shell.callsTo("seen").some((call) => {
        return (
          environmentOf(call) === ENVIRONMENT_ID && call.body.upTo === readAt
        );
      }),
    ).toBe(true);
    // With nothing else in the feed, the panel says the person is caught up.
    expect(
      within(await screen.findByTestId("notifications-empty")).getByText(
        "You're all caught up",
      ),
    ).toBeTruthy();
    // Still on the page, and named without the dot.
    expect(screen.getByRole("button", { name: "Notifications" })).toBeTruthy();
  });

  it("draws two skills as one line, and leaves out a change that does not count", async () => {
    useSettingsStore.setState({
      notificationNotify: { ...DEFAULT_NOTIFICATION_NOTIFY, info: true },
    });
    const shell = new SkillStoreShell();
    const { readAt, at } = clock();
    showChanges(
      shell,
      readAt,
      new Map([
        [
          ENVIRONMENT_ID,
          [
            activitySkill({
              skillId: "migrations",
              changes: [
                activityChange({ at: at(2) }),
                activityChange({ at: at(10), by: byPerson("Scribe") }),
                activityChange({ at: at(20), by: byPerson("Scribe") }),
              ],
            }),
            activitySkill({
              skillId: "checks",
              changes: [
                activityChange({ at: at(4), kind: "created", before: null }),
              ],
            }),
            activitySkill({
              skillId: "handbook",
              changes: [
                activityChange({
                  at: at(6),
                  mine: true,
                  told: false,
                  by: byPerson("Dana"),
                }),
              ],
            }),
            activitySkill({
              skillId: "notes",
              changes: [activityChange({ at: at(8), told: false })],
            }),
          ],
        ],
      ]),
    );
    knownEmptyFeed();
    mountBell(shell, [PERSONAL, TRAYCERAI]);

    expect(
      await screen.findByRole("button", {
        name: "2 skills changed in traycerai",
      }),
    ).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: /updated migrations/ }),
    ).toBeNull();
    expect(screen.getAllByTestId("skill-change-line")).toHaveLength(1);
    expect(
      screen.getByRole("button", { name: "Notifications, unread activity" }),
    ).toBeTruthy();
  });

  it("reads a line with its tick up to its newest counted change, keeps the focus the tick held on the row while it reads, and hands it to the heading once it is read", async () => {
    const shell = new SkillStoreShell();
    const { readAt, at } = clock();
    showChanges(
      shell,
      readAt,
      new Map([
        [
          ENVIRONMENT_ID,
          [
            activitySkill({
              skillId: "migrations",
              changes: [activityChange({ at: at(7) })],
            }),
            activitySkill({
              skillId: "checks",
              changes: [activityChange({ at: at(2) })],
            }),
          ],
        ],
      ]),
    );
    const writes = holdSeenWrites(shell);
    const landing = writes.holdNext(ENVIRONMENT_ID);
    mountBell(shell, [PERSONAL, TRAYCERAI]);
    const user = userEvent.setup();
    const tick = await screen.findByTestId("skill-change-line-mark-read");
    tick.focus();

    await user.keyboard("{Enter}");

    // The tick is disabled while its read runs, so the row holds the focus.
    expect(document.activeElement).toBe(
      screen.getByTestId("skill-change-line"),
    );
    landing.land();
    await waitFor(() =>
      expect(screen.queryByTestId("skill-change-line")).toBeNull(),
    );
    // The newest change the line counts, not the moment it was read.
    expect(seenUpTo(shell, ENVIRONMENT_ID)).toEqual([at(2)]);
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole("heading", { name: "Notifications" }),
      ),
    );
  });

  it("reads every line with Mark all read, which acts with only lines unread", async () => {
    const { shell, at } = mountLinesInBothEnvironments();
    const user = userEvent.setup();
    await screen.findAllByTestId("skill-change-line");
    const markAll = screen.getByTestId("notifications-mark-all-read");
    expect(markAll.hasAttribute("disabled")).toBe(false);

    await user.click(markAll);

    await waitFor(() => {
      expect(seenUpTo(shell, PERSONAL_ENVIRONMENT_ID)).toEqual([at(3)]);
      expect(seenUpTo(shell, ENVIRONMENT_ID)).toEqual([at(2)]);
    });
  });

  it("reads every line with Clear once it is confirmed", async () => {
    const { shell, at } = mountLinesInBothEnvironments();
    const user = userEvent.setup();
    await screen.findAllByTestId("skill-change-line");

    await user.click(screen.getByTestId("notifications-clear-all"));
    await user.click(await screen.findByTestId("confirm-action"));

    await waitFor(() => {
      expect(seenUpTo(shell, PERSONAL_ENVIRONMENT_ID)).toEqual([at(3)]);
      expect(seenUpTo(shell, ENVIRONMENT_ID)).toEqual([at(2)]);
    });
  });

  it("names a creation, a removal, a restore, and where a skill applies, one line each", async () => {
    useSettingsStore.setState({
      notificationNotify: { ...DEFAULT_NOTIFICATION_NOTIFY, info: true },
    });
    const shell = new SkillStoreShell();
    const { readAt, at } = clock();
    const restored = environmentNamed("env-restored", "Restored", false);
    const places = environmentNamed("env-places", "Places", false);
    showChanges(
      shell,
      readAt,
      new Map([
        [
          PERSONAL_ENVIRONMENT_ID,
          [
            activitySkill({
              skillId: "notes",
              changes: [
                activityChange({ at: at(2), kind: "created", before: null }),
              ],
            }),
          ],
        ],
        [
          ENVIRONMENT_ID,
          [
            activitySkill({
              skillId: "migrations",
              now: null,
              changes: [
                activityChange({ at: at(3), kind: "removed", before: "lived" }),
              ],
            }),
          ],
        ],
        [
          restored.environmentId,
          [
            activitySkill({
              skillId: "checks",
              changes: [
                activityChange({
                  at: at(4),
                  kind: "restored",
                  before: "gone",
                }),
              ],
            }),
          ],
        ],
        [
          places.environmentId,
          [
            activitySkill({
              skillId: "deploys",
              changes: [
                activityChange({
                  at: at(5),
                  kind: "changed",
                  text: false,
                  places: true,
                }),
              ],
            }),
          ],
        ],
      ]),
    );
    knownEmptyFeed();
    mountBell(shell, [PERSONAL, TRAYCERAI, restored, places]);

    expect(
      await screen.findByRole("button", {
        name: "Integration head created notes",
      }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", {
        name: "Integration head removed migrations",
      }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", {
        name: "Integration head restored checks",
      }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", {
        name: "Integration head changed where deploys applies",
      }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Notifications, unread activity" }),
    ).toBeTruthy();
    expect(document.querySelector("[data-sonner-toast]")).toBeNull();
  });

  it("shows the waiting decision as an unread row among Recent activity's, with no Needs attention section and no changed-without-approval line", async () => {
    const shell = new SkillStoreShell();
    const { readAt, at } = clock();
    shell.skillsIn.set(ENVIRONMENT_ID, [
      withWaiting(
        skillOn(TEAM_OWNER, "pending", [WHOLE_ENVIRONMENT]),
        "pending-w",
        4,
      ),
    ]);
    showChanges(
      shell,
      readAt,
      new Map([
        [
          ENVIRONMENT_ID,
          [
            activitySkill({
              skillId: "migrations",
              changes: [activityChange({ at: at(5), told: false })],
            }),
          ],
        ],
      ]),
    );
    mountBell(shell, [PERSONAL, TRAYCERAI]);

    await screen.findByTestId("skill-review-item");
    // The waiting skill is also on the Skills page, so the name is read from the bell's section.
    expect(within(recentActivitySection()).getByText("pending")).toBeTruthy();
    expect(screen.queryByText("Needs attention")).toBeNull();
    expect(screen.queryByTestId("needs-you-group")).toBeNull();
    expect(screen.queryByTestId("skill-change-line")).toBeNull();
  });

  it("reads History again when its line is pressed while History is open, and closes the skill open over it", async () => {
    const shell = new SkillStoreShell();
    const { readAt, at } = clock();
    const migrations = activitySkill({
      skillId: "migrations",
      changes: [activityChange({ at: at(2) })],
    });
    const checks = activitySkill({
      skillId: "checks",
      changes: [activityChange({ at: at(1), kind: "created", before: null })],
    });
    // The open tab keeps its first answer until a press mounts it again.
    let revealChecks = false;
    shell.activityAnswer = (environmentId, since) => {
      if (environmentId !== ENVIRONMENT_ID) {
        return { readAt, seenUpTo: null, skills: [] };
      }
      const seen = postedSeen(shell, environmentId);
      if (since.kind === "seen") {
        return {
          readAt,
          seenUpTo: seen ? readAt : null,
          skills: seen ? [checks] : [migrations],
        };
      }
      return {
        readAt,
        seenUpTo: seen ? readAt : null,
        skills: revealChecks ? [checks] : [migrations],
      };
    };
    shell.skills = [
      skillOn(TEAM_OWNER, "migrations", [WHOLE_ENVIRONMENT]),
      skillOn(TEAM_OWNER, "checks", [WHOLE_ENVIRONMENT]),
    ];
    mountBell(shell, [PERSONAL, TRAYCERAI]);
    const user = userEvent.setup({ pointerEventsCheck: 0 });

    await user.click(
      await screen.findByRole("button", {
        name: "Integration head updated migrations",
      }),
    );
    await screen.findByRole("tab", { name: /^History/, selected: true });
    await screen.findByRole("button", { name: /^migrations/ });
    await screen.findByRole("button", {
      name: "Integration head created checks",
    });
    expect(historyTable().textContent).toContain("migrations");
    expect(historyTable().textContent).not.toContain("checks");

    const box = await openRow(user, rowsOf(historyTable())[0]);
    await user.click(within(box).getByRole("button", { name: "Open skill" }));
    expect(
      await screen.findByRole("dialog", { name: "migrations" }),
    ).toBeTruthy();

    revealChecks = true;
    await user.click(
      screen.getByRole("button", {
        name: "Integration head created checks",
        hidden: true,
      }),
    );
    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: "migrations" })).toBeNull();
      expect(historyTable().textContent).toContain("checks");
    });
  });
});
