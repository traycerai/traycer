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
  answerLog,
  clock,
  environmentNamed,
  knownEmptyFeed,
  mountBell,
  recentActivitySection,
  seenUpTo,
} from "./skill-bell-surface";
import { TEAM_OWNER, skillOn } from "./skill-list-world";
import {
  ENVIRONMENT_ID,
  PERSONAL_ENVIRONMENT_ID,
  SIGNED_IN_USER,
  SkillStoreShell,
  byBot,
  bySource,
  deletedSkill,
  findListRow,
  findNotice,
  historyVersion,
  keepSkillReads,
  logEntry,
  unmountSkillsPage,
  type Author,
  type LogEntry,
  type LogLine,
} from "./skill-store-test-support";
import {
  LINE_DOTS,
  holdSeenWrites,
  lineOf,
} from "./skill-log-bell-test-support";
import {
  deletion,
  openRow,
  rowsOf,
  skillLine,
  textEdit,
  type Happened,
  addNewerPresses,
} from "./history-test-support";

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

const HEAD = byBot("Integration head");

/** One press by a bot, about one skill. */
function change(
  name: string,
  at: number,
  by: Author,
  happened: Happened,
): LogEntry {
  return logEntry({ at, by, lines: [skillLine(name, happened)] });
}

function edit(name: string, at: number): LogEntry {
  return change(name, at, HEAD, textEdit("before", "after"));
}

/** Each environment's changes, newest first, until the person has seen them. */
function showChanges(
  shell: SkillStoreShell,
  readAt: number,
  byEnvironment: ReadonlyMap<string, readonly LogEntry[]>,
): void {
  answerLog(
    shell,
    readAt,
    (environmentId) => byEnvironment.get(environmentId) ?? [],
    new Map(),
  );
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
      [PERSONAL_ENVIRONMENT_ID, [edit("notes", at(3))]],
      [ENVIRONMENT_ID, [edit("checks", at(2))]],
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
    new Map([[ENVIRONMENT_ID, [edit("migrations", at(2))]]]),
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

/** What a line says, by the environment it is in. */
function lineTexts(): string[] {
  return screen.getAllByTestId("skill-change-line").map((line) =>
    within(line)
      .getAllByRole("button")
      .filter(
        (button) => button.dataset.testid !== "skill-change-line-mark-read",
      )
      .map((button) => button.textContent)
      .join(" "),
  );
}

const created: Happened = {
  kind: "created",
  version: "v1",
  on: true,
  mode: { mode: "self_evolving" },
  from: null,
};

const moved: Happened = {
  kind: "changed",
  before: "v1",
  version: "v2",
  what: "places",
  places: [],
  restored: false,
};

const TRAYCER_OFF: LogLine = {
  about: "traycer_skill",
  name: "traycer-notes",
  on: false,
};

describe("the bell's Changed without approval line", () => {
  it("tells of the change it knows where the log holds entries of kinds this build does not know", async () => {
    const { shell } = shellWithOneLine();
    addNewerPresses(shell);
    knownEmptyFeed();
    mountBell(shell, [PERSONAL, TRAYCERAI]);

    expect(
      await screen.findByRole("button", {
        name: "Integration head edited migrations",
      }),
    ).toBeTruthy();
  });

  it("lists a line and gives the bell no dot while Info is switched off", async () => {
    const { shell } = shellWithLinesInBothEnvironments();
    knownEmptyFeed();
    mountBell(shell, [PERSONAL, TRAYCERAI]);

    expect(
      await screen.findByRole("button", {
        name: "Integration head edited checks",
      }),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Notifications" })).toBeTruthy();
    expect(screen.queryByTestId("mobile-notifications-quiet-dot")).toBeNull();
  });

  it("names one skill, gives the bell its quiet dot and no number while Info is on, and opens that skill at the change; the line is gone, also after a reload", async () => {
    useSettingsStore.setState({
      notificationNotify: { ...DEFAULT_NOTIFICATION_NOTIFY, info: true },
    });
    const { shell, at } = shellWithOneLine();
    shell.skills = [
      skillOn(TEAM_OWNER, "migrations", [{ kind: "environment" }]),
    ];
    // The change the line tells of is not the newest of its History.
    shell.histories.set("migrations", [
      historyVersion({ version: "before", reason: "First draft" }),
      historyVersion({ version: "after", reason: "The change told of" }),
      historyVersion({ version: "later", reason: "A later save" }),
    ]);
    for (const version of ["before", "after", "later"])
      shell.addVersion(version, { "SKILL.md": `# ${version}\n` }, {});
    knownEmptyFeed();
    mountBell(shell, [PERSONAL, TRAYCERAI]);
    const user = userEvent.setup();

    const line = await screen.findByRole("button", {
      name: "Integration head edited migrations",
    });
    expect(
      within(recentActivitySection()).getAllByRole("button", {
        name: "Integration head edited migrations",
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

    const skill = await screen.findByRole("dialog", { name: "migrations" });
    expect(
      within(skill).getByRole("tab", { name: "History", selected: true }),
    ).toBeTruthy();
    expect(
      (
        await within(skill).findByRole("button", {
          name: /The change told of/,
        })
      ).getAttribute("aria-pressed"),
    ).toBe("true");
    await waitFor(() => {
      expect(seenUpTo(shell, ENVIRONMENT_ID)).toEqual([at(2)]);
      // Behind the open skill, so asked for also where it is hidden.
      expect(
        screen.queryByText("Integration head edited migrations"),
      ).toBeNull();
    });
    // With nothing else in the feed, the panel says the person is caught up.
    expect(
      within(await screen.findByTestId("notifications-empty")).getByText(
        "You're all caught up",
      ),
    ).toBeTruthy();

    // As after a reload: the app starts again on the same store.
    unmountSkillsPage();
    useSkillChangeLinesStore.setState({ userId: null, lines: [] });
    useSettingsOpenIntentStore.setState({ intent: null, lastId: 0 });
    const reads = shell.callsTo("log").length;
    const harness = mountBell(shell, [PERSONAL, TRAYCERAI]);
    await waitFor(() => {
      expect(shell.callsTo("log").length).toBeGreaterThan(reads);
      expect(harness.queryClient.isFetching()).toBe(0);
    });
    expect(screen.queryByTestId("skill-change-line")).toBeNull();
    expect(seenUpTo(shell, ENVIRONMENT_ID)).toEqual([at(2)]);
  });

  it.each([
    { on: false, words: "Integration head turned off migrations" },
    { on: true, words: "Integration head turned on migrations" },
  ])(
    "opens the skill from a line saying it was turned $on, and reads the line with one write",
    async ({ on, words }) => {
      const shell = new SkillStoreShell();
      const { readAt, at } = clock();
      showChanges(
        shell,
        readAt,
        new Map([
          [
            ENVIRONMENT_ID,
            [change("migrations", at(2), HEAD, { kind: "turned", on })],
          ],
        ]),
      );
      shell.skills = [
        skillOn(TEAM_OWNER, "migrations", [{ kind: "environment" }]),
      ];
      mountBell(shell, [PERSONAL, TRAYCERAI]);
      const user = userEvent.setup();

      await user.click(await screen.findByRole("button", { name: words }));

      const skill = await screen.findByRole("dialog", { name: "migrations" });
      expect(
        within(skill).getByRole("tab", { name: "Skill", selected: true }),
      ).toBeTruthy();
      await waitFor(() => {
        expect(seenUpTo(shell, ENVIRONMENT_ID)).toEqual([at(2)]);
        expect(screen.queryByText(words)).toBeNull();
      });
    },
  );

  it("opens a deleted skill with its History", async () => {
    const shell = new SkillStoreShell();
    const { readAt, at } = clock();
    showChanges(
      shell,
      readAt,
      new Map([
        [
          ENVIRONMENT_ID,
          [
            change(
              "migrations",
              at(2),
              HEAD,
              deletion("v1", { state: "done" }),
            ),
          ],
        ],
      ]),
    );
    shell.deleted = [deletedSkill({ skillId: "migrations" })];
    shell.histories.set("migrations", [
      historyVersion({ version: "v1", reason: "First draft" }),
      historyVersion({ version: "v1-gone", reason: "Not needed", gone: true }),
    ]);
    shell.addVersion("v1", { "SKILL.md": "# v1\n" }, {});
    shell.addVersion("v1-gone", {}, { gone: true });
    mountBell(shell, [PERSONAL, TRAYCERAI]);
    const user = userEvent.setup();

    await user.click(
      await screen.findByRole("button", {
        name: "Integration head deleted migrations",
      }),
    );

    const skill = await screen.findByRole("dialog", { name: "migrations" });
    expect(
      within(skill).getByRole("tab", { name: "History", selected: true }),
    ).toBeTruthy();
    expect(
      (
        await within(skill).findByRole("button", { name: /Not needed/ })
      ).getAttribute("aria-pressed"),
    ).toBe("true");
    await waitFor(() => {
      expect(seenUpTo(shell, ENVIRONMENT_ID)).toEqual([at(2)]);
    });
  });

  it.each<{
    readonly what: string;
    readonly lines: readonly (readonly [string, Happened])[];
    readonly words: string;
  }>([
    {
      what: "a skill that reaches nobody here any more",
      lines: [["migrations", moved]],
      words: "Integration head changed who gets migrations",
    },
    {
      what: "several skills",
      lines: [
        ["migrations", { kind: "turned", on: false }],
        ["checks", { kind: "turned", on: false }],
      ],
      words: "2 skills turned off in traycerai",
    },
  ])("opens History from a line about $what", async ({ lines, words }) => {
    const shell = new SkillStoreShell();
    const { readAt, at } = clock();
    showChanges(
      shell,
      readAt,
      new Map([
        [
          ENVIRONMENT_ID,
          lines.map(([name, happened], index) =>
            change(name, at(2 + index), HEAD, happened),
          ),
        ],
      ]),
    );
    mountBell(shell, [PERSONAL, TRAYCERAI]);
    const user = userEvent.setup();

    await user.click(await screen.findByRole("button", { name: words }));

    expect(
      await screen.findByRole("tab", { name: /^History/, selected: true }),
    ).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
    await waitFor(() => {
      expect(screen.queryByRole("button", { name: words })).toBeNull();
      expect(rowsOf(historyTable())).toHaveLength(lines.length);
    });
  });

  it("says how many skills, as edited where each was, and counts neither edits nor what is no skill", async () => {
    useSettingsStore.setState({
      notificationNotify: { ...DEFAULT_NOTIFICATION_NOTIFY, info: true },
    });
    const shell = new SkillStoreShell();
    const { readAt, at } = clock();
    const places = environmentNamed("env-places", "Places", false);
    const quiet = environmentNamed("env-quiet", "Quiet", false);
    const line = (minutes: number, only: LogLine) =>
      logEntry({ at: at(minutes), by: HEAD, lines: [only] });
    showChanges(
      shell,
      readAt,
      new Map([
        [
          ENVIRONMENT_ID,
          [
            line(1, TRAYCER_OFF),
            edit("migrations", at(2)),
            line(3, {
              about: "setting",
              change: { setting: "agents_change_skills", on: false },
            }),
            edit("checks", at(4)),
            line(5, {
              about: "pull_request",
              skillId: null,
              name: "new-runbook",
              did: "raised",
              repository: "acme/skills",
              number: 9,
              url: "https://github.com/acme/skills/pull/9",
            }),
            edit("migrations", at(10)),
          ],
        ],
        [
          PERSONAL_ENVIRONMENT_ID,
          [edit("notes", at(2)), change("draft", at(3), HEAD, created)],
        ],
        [
          places.environmentId,
          [
            change("deploys", at(2), HEAD, moved),
            change("triage", at(3), HEAD, moved),
          ],
        ],
        [quiet.environmentId, [line(1, TRAYCER_OFF)]],
      ]),
    );
    knownEmptyFeed();
    mountBell(shell, [PERSONAL, TRAYCERAI, places, quiet]);

    await waitFor(() =>
      expect(screen.getAllByTestId("skill-change-line")).toHaveLength(3),
    );
    expect(lineTexts().toSorted()).toEqual([
      "2 skills changed in Personal",
      "2 skills changed in Places",
      "2 skills edited in traycerai",
    ]);
    expect(
      screen.getByRole("button", { name: "Notifications, unread activity" }),
    ).toBeTruthy();
  });

  it("names one skill and what was done to it last", async () => {
    const shell = new SkillStoreShell();
    const { readAt, at } = clock();
    const cases: readonly (readonly [
      string,
      Author,
      readonly Happened[],
      string,
    ])[] = [
      ["a", HEAD, [created], "Integration head created a"],
      [
        "b",
        HEAD,
        [{ ...created, from: "acme/skills" }],
        "Integration head added b",
      ],
      [
        "c",
        bySource("acme/skills"),
        [{ kind: "updated", before: "v1", version: "v2", pullRequest: null }],
        "acme/skills updated c",
      ],
      // Deleted after it was edited: the deletion tells of it.
      [
        "d",
        HEAD,
        [deletion("v1", { state: "done" }), textEdit("v0", "v1")],
        "Integration head deleted d",
      ],
      [
        "e",
        HEAD,
        [{ kind: "restored", before: "v1", version: "v2" }],
        "Integration head restored e",
      ],
      [
        "f",
        HEAD,
        [{ kind: "turned", on: false }],
        "Integration head turned off f",
      ],
      [
        "g",
        HEAD,
        [{ kind: "turned", on: true }],
        "Integration head turned on g",
      ],
      ["h", HEAD, [moved], "Integration head changed who gets h"],
      [
        "i",
        HEAD,
        [{ ...moved, what: "both", places: [{ kind: "environment" }] }],
        "Integration head edited i",
      ],
    ];
    const environmentOfCase = (name: string): string => `env-line-${name}`;
    const environments = cases.map(([name]) =>
      environmentNamed(environmentOfCase(name), name, false),
    );
    showChanges(
      shell,
      readAt,
      new Map(
        cases.map(([name, by, done]) => [
          environmentOfCase(name),
          done.map((happened, index) =>
            change(name, at(2 + index), by, happened),
          ),
        ]),
      ),
    );
    knownEmptyFeed();
    mountBell(shell, [PERSONAL, TRAYCERAI, ...environments]);

    await waitFor(() =>
      expect(screen.getAllByTestId("skill-change-line")).toHaveLength(
        cases.length,
      ),
    );
    expect(lineTexts().toSorted()).toEqual(
      cases.map(([, , , text]) => text).toSorted(),
    );
  });

  it("reads a line with its tick up to its newest change, keeps the focus the tick held on the row while it reads, and hands it to the heading once it is read", async () => {
    const shell = new SkillStoreShell();
    const { readAt, at } = clock();
    showChanges(
      shell,
      readAt,
      new Map([
        [ENVIRONMENT_ID, [edit("checks", at(2)), edit("migrations", at(7))]],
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

  it("reads History again when its line is pressed while History is open, and closes the skill open over it", async () => {
    const shell = new SkillStoreShell();
    const { readAt, at } = clock();
    const off = { kind: "turned", on: false } as const;
    const changes = [
      change("migrations", at(2), HEAD, off),
      change("runbook", at(3), HEAD, off),
    ];
    showChanges(shell, readAt, new Map([[ENVIRONMENT_ID, changes]]));
    shell.skills = ["migrations", "runbook", "checks", "drafts"].map((name) =>
      skillOn(TEAM_OWNER, name, [{ kind: "environment" }]),
    );
    const harness = mountBell(shell, [PERSONAL, TRAYCERAI]);
    const user = userEvent.setup({ pointerEventsCheck: 0 });

    await user.click(
      await screen.findByRole("button", {
        name: "2 skills turned off in traycerai",
      }),
    );
    await screen.findByRole("tab", { name: /^History/, selected: true });
    await screen.findByRole("button", { name: /^migrations/ });
    // Changes after that read, which the reader's next round finds.
    changes.unshift(
      change("checks", readAt + 60_000, HEAD, created),
      change("drafts", readAt + 50_000, HEAD, created),
    );
    await act(async () => {
      await harness.queryClient.invalidateQueries({
        queryKey: skillStoreQueryKeys.reviewRounds(SIGNED_IN_USER),
      });
    });
    const line = await screen.findByRole("button", {
      name: "2 skills created in traycerai",
    });
    expect(historyTable().textContent).not.toContain("checks");

    const skill = await openRow(user, rowsOf(historyTable())[0]);
    expect(skill).toBe(screen.getByRole("dialog", { name: "migrations" }));
    await user.click(
      screen.getByRole("button", {
        name: "2 skills created in traycerai",
        hidden: true,
      }),
    );
    expect(line).toBeTruthy();
    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: "migrations" })).toBeNull();
      expect(historyTable().textContent).toContain("checks");
    });
  });
});

describe("a line in the bell whose change can't be opened", () => {
  it.each<{
    readonly why: string;
    readonly words: string;
    readonly happened: Happened;
    /** Whether the skill is still listed, its History without the change. */
    readonly listed: boolean;
  }>([
    {
      why: "an admin declined the edit, so the skill's History has no entry for it",
      words: "Integration head edited migrations",
      happened: textEdit("before", "after"),
      listed: true,
    },
    {
      why: "the skill is in neither the list nor Deleted",
      words: "Integration head edited migrations",
      happened: textEdit("before", "after"),
      listed: false,
    },
    {
      why: "a turned off skill is gone",
      words: "Integration head turned off migrations",
      happened: { kind: "turned", on: false },
      listed: false,
    },
  ])(
    "opens the page's History with nothing filtered, no window and no notice, where $why",
    async ({ words, happened, listed }) => {
      const shell = new SkillStoreShell();
      const { readAt, at } = clock();
      showChanges(
        shell,
        readAt,
        new Map([
          [ENVIRONMENT_ID, [change("migrations", at(2), HEAD, happened)]],
        ]),
      );
      if (listed) {
        shell.skills = [
          skillOn(TEAM_OWNER, "migrations", [{ kind: "environment" }]),
        ];
        shell.histories.set("migrations", [
          historyVersion({ version: "before", reason: "First draft" }),
        ]);
        shell.addVersion("before", { "SKILL.md": "# before\n" }, {});
      }
      // So that the visit to History below leaves the line in the bell.
      shell.hold("seen");
      mountBell(shell, [PERSONAL, TRAYCERAI]);
      const user = userEvent.setup();
      const line = await screen.findByRole("button", { name: words });
      await user.click(await screen.findByRole("tab", { name: /^History/ }));
      await user.type(
        await screen.findByRole("searchbox", { name: "Search history" }),
        "nothing like it",
      );
      await user.click(screen.getByRole("tab", { name: /^Shared/ }));

      await user.click(line);

      expect(
        await screen.findByRole("tab", { name: /^History/, selected: true }),
      ).toBeTruthy();
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      expect(
        screen.getByRole<HTMLInputElement>("searchbox", {
          name: "Search history",
        }).value,
      ).toBe("");
      expect(document.querySelector("[data-sonner-toast]")).toBeNull();
    },
  );

  it("stays on the skill's History where an older server can't name which change an accepted entry took", async () => {
    const shell = new SkillStoreShell();
    const { readAt, at } = clock();
    showChanges(
      shell,
      readAt,
      new Map([[ENVIRONMENT_ID, [edit("migrations", at(2))]]]),
    );
    shell.skills = [
      skillOn(TEAM_OWNER, "migrations", [{ kind: "environment" }]),
    ];
    shell.histories.set("migrations", [
      historyVersion({ version: "before", reason: "First draft" }),
      // Accepted, with nothing that says which request it was.
      historyVersion({
        version: "taken",
        reason: "Accepted",
        settled: { took: "request", by: HEAD, reason: "Tightened the steps." },
      }),
    ]);
    for (const version of ["before", "taken"])
      shell.addVersion(version, { "SKILL.md": `# ${version}\n` }, {});
    mountBell(shell, [PERSONAL, TRAYCERAI]);
    const user = userEvent.setup();

    await user.click(
      await screen.findByRole("button", {
        name: "Integration head edited migrations",
      }),
    );

    const skill = await screen.findByRole("dialog", { name: "migrations" });
    expect(
      await within(skill).findByRole("button", {
        name: /Tightened the steps/,
      }),
    ).toBeTruthy();
    expect(
      within(skill).getByRole("tab", { name: "History", selected: true }),
    ).toBeTruthy();
  });

  it("shows no other change while the skill's History is being read, and where that read fails says so with Retry in a window that stays", async () => {
    const shell = new SkillStoreShell();
    const { readAt, at } = clock();
    showChanges(
      shell,
      readAt,
      new Map([[ENVIRONMENT_ID, [edit("migrations", at(2))]]]),
    );
    shell.skills = [
      skillOn(TEAM_OWNER, "migrations", [{ kind: "environment" }]),
    ];
    const first = historyVersion({ version: "before", reason: "First draft" });
    shell.histories.set("migrations", [first]);
    for (const version of ["before", "after"])
      shell.addVersion(version, { "SKILL.md": `# ${version}\n` }, {});
    const harness = mountBell(shell, [PERSONAL, TRAYCERAI]);
    keepSkillReads(harness);
    const user = userEvent.setup();
    const line = await screen.findByRole("button", {
      name: "Integration head edited migrations",
    });
    // The skill's History was read before the change the line tells of.
    await user.click(await findListRow("migrations"));
    const before = await screen.findByRole("dialog", { name: "migrations" });
    await user.click(within(before).getByRole("tab", { name: "History" }));
    await within(before).findByRole("button", { name: /First draft/ });
    await user.click(
      within(before).getAllByRole("button", { name: "Close" })[0],
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    shell.histories.set("migrations", [
      first,
      historyVersion({ version: "after", reason: "The change told of" }),
    ]);
    const release = shell.hold("history");

    await user.click(line);

    const skill = await screen.findByRole("dialog", { name: "migrations" });
    expect(
      within(skill).queryByRole("button", { name: /First draft/ }),
    ).toBeNull();
    expect(within(skill).queryByTestId("diff-patch")).toBeNull();

    shell.failing.set("history", { kind: "no_response" });
    release();

    const retry = await within(skill).findByRole("button", { name: "Retry" });
    expect(skill.isConnected).toBe(true);
    shell.failing.delete("history");
    await user.click(retry);
    expect(
      (
        await within(skill).findByRole("button", { name: /The change told of/ })
      ).getAttribute("aria-pressed"),
    ).toBe("true");
  });
});
