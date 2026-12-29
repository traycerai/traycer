import "../../../../../__tests__/test-browser-apis";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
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
  bySource,
  deletedSkill,
  historyVersion,
  logEntry,
  unmountSkillsPage,
  type Author,
  type LogLine,
} from "./skill-store-test-support";
import { holdSeenWrites } from "./skill-log-bell-test-support";
import {
  deletion,
  openRow,
  rowsOf,
  textEdit,
  type Happened,
  addNewerPresses,
} from "./history-test-support";
import {
  HEAD,
  change,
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

function historyTable(): HTMLElement {
  const table = document.querySelector('[role="table"][aria-label="History"]');
  if (!(table instanceof HTMLElement)) throw new Error("History has no rows");
  return table;
}

function mountLinesInBothEnvironments(): {
  readonly shell: SkillStoreShell;
  readonly at: (minutes: number) => number;
} {
  const lines = shellWithLinesInBothEnvironments();
  mountBell(lines.shell, [PERSONAL, TRAYCERAI]);
  return lines;
}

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
