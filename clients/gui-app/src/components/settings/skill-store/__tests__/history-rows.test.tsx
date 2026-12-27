import "../../../../../__tests__/test-browser-apis";
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  SkillStoreShell,
  byAgent,
  byBot,
  byBotChat,
  byPerson,
  bySource,
  byWorkerOf,
  diffLines,
  logEntry,
  mountSkillsPage,
  tooltipOf,
  unmountSkillsPage,
  type Author,
  type LogEntry,
  type LogLine,
} from "./skill-store-test-support";
import {
  clock,
  deletion,
  openHistory,
  openRow,
  openerOf,
  outlineOf,
  partsOf,
  readRow,
  rowsOf,
  skillLine,
  textEdit,
  type Happened,
  addNewerPresses,
} from "./history-test-support";

vi.mock("@/components/diff/diff-content-primitive", async () => {
  const { DiffStandIn, DiffFrameStandIn } = await import("./diff-stand-in");
  return {
    DiffContentFrame: DiffFrameStandIn,
    DiffContentPrimitive: DiffStandIn,
  };
});

const DAY = 24 * 60;
const ada = byPerson("Ada");
const scribe = byBotChat("chat-scribe", "Scribe", null);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(2026, 11, 20, 12));
});

afterEach(() => {
  unmountSkillsPage();
  vi.useRealTimers();
});

/** A time on the clock's day; hour -1 is 23:00 the day before. */
function today(hours: number, minutes: number): number {
  return new Date().setHours(hours, minutes, 0, 0);
}

async function openHistoryOf(log: readonly LogEntry[]): Promise<HTMLElement> {
  const shell = new SkillStoreShell();
  shell.log = log;
  mountSkillsPage(shell, "team", "admin");
  return openHistory(userEvent.setup());
}

/** One press by `by`, `minutes` ago, with one line. */
function press(minutes: number, by: Author, line: LogLine): LogEntry {
  return logEntry({ at: clock().at(minutes), by, lines: [line] });
}

/** Each row's name, what happened and who. */
function toldIn(table: HTMLElement): string[][] {
  return rowsOf(table)
    .map(readRow)
    .map(({ name, happened, who }) => [name, happened, who]);
}

const came = (name: string, from: string, on: boolean): LogLine =>
  skillLine(name, {
    kind: "created",
    version: "v1",
    on,
    mode: { mode: "supervised" },
    from,
  });

const kept = (name: string): LogLine =>
  skillLine(name, { kind: "kept", mode: "supervised" });

const updated = (name: string): LogLine =>
  skillLine(name, {
    kind: "updated",
    before: "v1",
    version: "v2",
    pullRequest: null,
  });

const stopped = (name: string): LogLine =>
  skillLine(name, deletion("v1", { state: "open", base: "b", version: "v1" }));

const turnedOff = (name: string): LogLine =>
  skillLine(name, { kind: "turned", on: false });

const accepted = (
  name: string,
  asked: "new" | "change" | "restore" | "update",
  askedBy: Author,
): LogLine =>
  skillLine(name, {
    kind: "accepted",
    ...(asked === "new" ? { asked } : { asked, before: "v1" }),
    askedBy,
    version: "v2",
  });

const declined = (
  name: string,
  asked: "change" | "update",
  askedBy: Author,
): LogLine =>
  skillLine(name, {
    kind: "declined",
    asked,
    askedBy,
    before: "v1",
    version: "v3",
  });

describe("History's rows", () => {
  it("gives each press one row, newest first under its day, counting skills and naming the repository where the press was about one", async () => {
    const shell = new SkillStoreShell();
    const { at } = clock();
    const by = (minutes: number, lines: LogEntry["lines"]) =>
      logEntry({ at: at(minutes), by: ada, lines });
    shell.log = [
      by(5, [turnedOff("deploy"), turnedOff("lint"), turnedOff("notes")]),
      // Two skills and three lines: one had two changes, and one was taken.
      by(10, [
        accepted("checks", "change", scribe),
        declined("checks", "change", byPerson("Maya Chen")),
        accepted("guide", "change", scribe),
      ]),
      by(15, [
        { about: "followed", repository: "acme/playbook" },
        came("ask-first", "acme/playbook", true),
        came("figma", "acme/playbook", false),
        came("release", "acme/playbook", true),
      ]),
      by(DAY, [
        { about: "unfollowed", repository: "acme/old", skills: "kept" },
        kept("triage"),
        kept("legal"),
      ]),
      by(DAY + 5, [
        came("copy-a", "sample/agent-skills", true),
        came("copy-b", "sample/agent-skills", true),
      ]),
      by(DAY + 10, [came("logo", "sample/agent-skills", true)]),
      logEntry({
        at: at(3 * DAY),
        by: bySource("acme/playbook"),
        lines: [updated("x"), updated("y"), updated("z")],
      }),
      by(3 * DAY + 5, [
        { about: "unfollowed", repository: "acme/gone", skills: "deleted" },
        stopped("p"),
        stopped("q"),
      ]),
      // Deleted long before the 30 days, and still to be undone.
      by(380 * DAY, [
        skillLine(
          "legacy",
          deletion("v1", { state: "open", base: "b", version: "v1" }),
        ),
      ]),
    ];
    mountSkillsPage(shell, "team", "admin");
    const tab = await screen.findByRole("tab", { name: /^History/ });
    const table = await openHistory(userEvent.setup());

    expect(outlineOf(table)).toEqual([
      "Today 3",
      "3 skills",
      "2 skills",
      "acme/playbook",
      "Yesterday 3",
      "acme/old",
      "sample/agent-skills",
      "logo",
      "Dec 17 2",
      "3 skills",
      "acme/gone",
      "Dec 5, 2025 1",
      "legacy",
    ]);
    expect(toldIn(table)).toEqual([
      ["3 skills", "Turned off", "Ada"],
      ["2 skills", "Approved", "Ada"],
      ["acme/playbook", "Followed, 3 skills, 1 off", "Ada"],
      ["acme/old", "Stopped following, kept 2 skills", "Ada"],
      ["sample/agent-skills", "2 skills imported as Supervised", "Ada"],
      ["logo", "Imported from GitHub", "Ada"],
      ["3 skills", "Updated from GitHub", "acme/playbook"],
      [
        "acme/gone",
        "Stopped following, deleted 2 skills · can be restored",
        "Ada",
      ],
      ["legacy", "Deleted · can be restored", "Ada"],
    ]);
    const mark = (name: string) =>
      partsOf(
        rowsOf(table).filter((row) => readRow(row).name === name)[0],
      )[0].querySelector(".lucide-git-branch");
    expect(mark("acme/playbook")).not.toBeNull();
    expect(mark("3 skills")).toBeNull();
    expect(
      within(table)
        .getAllByRole("columnheader")
        .map((head) => head.textContent),
    ).toEqual(["Skill", "What happened", "Who", "When"]);
    // A row has no Restore, nothing says "new", and History is read as a whole.
    expect(
      within(table).queryByRole("button", { name: /^Restore/ }),
    ).toBeNull();
    expect(tab.textContent).toBe("History");
    expect(
      screen.getByText("Shows 30 days. Deleted skills can still be restored."),
    ).toBeTruthy();
    expect(shell.callsTo("log").map((call) => call.body.view)).toContain(
      "history",
    );
  });

  it("says what every kind of press did, and every setting in Sources", async () => {
    const places = {
      kind: "changed",
      before: "v1",
      version: "v2",
      restored: false,
    } as const;
    const release = {
      kind: "factory",
      taskId: "t",
      name: "Release",
    } as const;
    const changes: readonly (readonly [string, Happened, string])[] = [
      [
        "made",
        {
          kind: "created",
          version: "v1",
          on: true,
          mode: { mode: "self_evolving" },
          from: null,
        },
        "Created",
      ],
      ["edited", textEdit("v1", "v2"), "Edited"],
      [
        "earlier",
        { ...places, what: "text", places: null, restored: true },
        "Restored an earlier version",
      ],
      [
        "moved",
        { ...places, what: "places", places: [release] },
        "Who gets it: Release",
      ],
      [
        "both",
        { ...places, what: "both", places: [{ kind: "environment" }] },
        "Edited · Who gets it: All of Acme",
      ],
      [
        "nobody",
        { ...places, what: "places", places: [] },
        "Who gets it: nobody here",
      ],
      [
        "synced",
        {
          kind: "updated",
          before: "v1",
          version: "v2",
          pullRequest: null,
        },
        "Updated from GitHub",
      ],
      ["off", { kind: "turned", on: false }, "Turned off"],
      ["on", { kind: "turned", on: true }, "Turned on"],
      [
        "mode",
        {
          kind: "mode",
          from: { mode: "supervised" },
          to: { mode: "self_evolving" },
        },
        "Mode: Self-evolving",
      ],
      [
        "proposing",
        {
          kind: "mode",
          from: { mode: "frozen" },
          to: { mode: "auto_update", agentsPropose: true },
        },
        "Mode: Auto-update, agents open PRs",
      ],
      [
        "open",
        deletion("v1", { state: "open", base: "b", version: "v1" }),
        "Deleted · can be restored",
      ],
      [
        "admins",
        deletion("v1", { state: "admins_only" }),
        "Deleted · can be restored",
      ],
      ["undone", deletion("v1", { state: "done" }), "Deleted"],
      ["theirs", deletion("v1", { state: "in_repository" }), "Deleted"],
      ["back", { kind: "restored", before: "v1", version: "v2" }, "Restored"],
      [
        "came-off",
        {
          kind: "created",
          version: "v1",
          on: false,
          mode: { mode: "supervised" },
          from: "acme/playbook",
        },
        "Added from GitHub, turned off",
      ],
    ];
    const pullRequest = (
      did: "raised" | "added_to" | "merged" | "closed" | "reopened",
    ): LogLine => ({
      about: "pull_request",
      skillId: null,
      name: `pr-${did}`,
      did,
      repository: "acme/playbook",
      number: 41,
      url: "https://github.com/acme/playbook/pull/41",
    });
    const changedSettings: readonly (readonly [
      Extract<LogLine, { readonly about: "setting" }>["change"],
      string,
    ])[] = [
      [
        { setting: "agents_change_skills", on: true },
        "Agents can add and edit skills",
      ],
      [
        { setting: "agents_change_skills", on: false },
        "Agents can't add or edit skills",
      ],
      [
        { setting: "new_skills", start: { as: "self_evolving" } },
        "New skills from agents start as Self-evolving",
      ],
      [
        { setting: "new_skills", start: { as: "supervised" } },
        "New skills from agents start as Supervised",
      ],
      [
        {
          setting: "new_skills",
          start: {
            as: "pull_request",
            repository: "acme/playbook",
            folder: null,
          },
        },
        "New skills from agents start as Pull request in acme/playbook",
      ],
      [
        {
          setting: "new_skills",
          start: {
            as: "pull_request",
            repository: "acme/playbook",
            folder: "team/skills",
          },
        },
        "Folder for new skills in acme/playbook: team/skills",
      ],
      [
        {
          setting: "new_skills",
          start: {
            as: "pull_request",
            repository: "acme/playbook",
            folder: "",
          },
        },
        "Folder for new skills in acme/playbook: the top of what is followed",
      ],
      [
        { setting: "later_traycer_skills", on: true },
        "New skills from Traycer are on from the start",
      ],
      [
        { setting: "later_traycer_skills", on: false },
        "New skills from Traycer stay off until you turn them on",
      ],
      [
        {
          setting: "later_repository_skills",
          repository: "acme/playbook",
          to: { set: "on", on: true },
        },
        "New skills from acme/playbook are on from the start",
      ],
      [
        {
          setting: "later_repository_skills",
          repository: "acme/playbook",
          to: { set: "on", on: false },
        },
        "New skills from acme/playbook stay off until you turn them on",
      ],
      [
        {
          setting: "later_repository_skills",
          repository: "acme/playbook",
          to: { set: "agents_propose", agentsPropose: false },
        },
        "New skills from acme/playbook start as Auto-update",
      ],
      [
        {
          setting: "later_repository_skills",
          repository: "acme/playbook",
          to: { set: "agents_propose", agentsPropose: true },
        },
        "New skills from acme/playbook start as Auto-update, agents open PRs",
      ],
      [
        {
          setting: "later_repository_skills",
          repository: "acme/playbook",
          to: {
            set: "applies_to",
            places: [
              { kind: "factory", taskId: "t1", name: "Support desk" },
              { kind: "bot", chatId: "c1", name: "Pixel" },
            ],
          },
        },
        "New skills from acme/playbook reach Support desk, Pixel",
      ],
      [
        {
          setting: "later_repository_skills",
          repository: "acme/playbook",
          to: { set: "applies_to", places: [{ kind: "environment" }] },
        },
        "New skills from acme/playbook reach All of Acme",
      ],
    ];
    const settings = changedSettings.map(
      ([change, words]): readonly [LogLine, string] => [
        { about: "setting", change },
        words,
      ],
    );
    const lines: readonly (readonly [LogLine, string, string])[] = [
      ...changes.map(
        ([name, happened, words]) =>
          [skillLine(name, happened), name, words] as const,
      ),
      [
        { about: "traycer_skill", name: "traycer-notes", on: false },
        "traycer-notes",
        "Turned off",
      ],
      ...(["raised", "added_to", "merged", "closed", "reopened"] as const).map(
        (did) =>
          [
            pullRequest(did),
            `pr-${did}`,
            `Pull request #41 ${{ raised: "opened", added_to: "edited", merged: "merged", closed: "closed", reopened: "reopened" }[did]}`,
          ] as const,
      ),
      ...settings.map(([line, words]) => [line, "Sources", words] as const),
      // A repository with no skills of its own.
      [
        { about: "followed", repository: "acme/empty" },
        "acme/empty",
        "Followed",
      ],
      [
        { about: "unfollowed", repository: "acme/left", skills: "kept" },
        "acme/left",
        "Stopped following",
      ],
    ];

    const table = await openHistoryOf(
      lines.map(([line, name], index) =>
        // What a repository adds by itself is its own press.
        press(
          index + 1,
          name === "came-off" ? bySource("acme/playbook") : ada,
          line,
        ),
      ),
    );

    await waitFor(() => expect(rowsOf(table)).toHaveLength(lines.length));
    expect(
      rowsOf(table)
        .map(readRow)
        .map(({ name, happened }) => [name, happened]),
    ).toEqual(lines.map(([, name, words]) => [name, words]));
  });

  it("says once what a press did to several skills, also where it did more to one", async () => {
    const toAutoUpdate: Happened = {
      kind: "mode",
      from: { mode: "frozen" },
      to: { mode: "auto_update", agentsPropose: false },
    };
    const table = await openHistoryOf([
      logEntry({
        at: clock().at(1),
        by: ada,
        lines: [
          skillLine("a", toAutoUpdate),
          skillLine("b", toAutoUpdate),
          updated("b"),
        ],
      }),
    ]);

    expect(toldIn(table)).toEqual([
      ["2 skills", "Mode: Auto-update · Updated from GitHub", "Ada"],
    ]);
  });

  it("names the admin who decided, also when their agent carried it, and says whose change it was unless it was the admin's own", async () => {
    // Ada's agent carries every decision.
    const carried = { ...byAgent({ name: "Reviewer" }), person: "Ada" };
    const decide = (minutes: number, ...lines: LogEntry["lines"]) =>
      logEntry({ at: clock().at(minutes), by: carried, lines });
    const table = await openHistoryOf([
      decide(1, accepted("a", "change", scribe)),
      decide(2, declined("b", "change", byPerson("Mo Member"))),
      decide(3, accepted("c", "new", byBot(null))),
      decide(4, accepted("d", "change", ada)),
      // Ada's own agent asked: that is not Ada's own change.
      decide(5, accepted("e", "change", { ...byAgent({}), person: "Ada" })),
      decide(6, accepted("f", "restore", scribe)),
      decide(7, accepted("g", "update", bySource("acme/playbook"))),
      decide(8, declined("h", "update", bySource("acme/playbook"))),
      decide(
        9,
        skillLine("i", {
          ...deletion("v1", { state: "done" }),
          askedBy: scribe,
        }),
      ),
      decide(10, accepted("j", "new", scribe), accepted("k", "change", ada)),
      decide(11, declined("l", "change", scribe), declined("m", "change", ada)),
      decide(
        12,
        skillLine("n", {
          kind: "declined",
          asked: "removal",
          askedBy: scribe,
          before: "v1",
        }),
      ),
    ]);

    expect(toldIn(table)).toEqual([
      ["a", "Change from Scribe approved", "Ada"],
      ["b", "Change from Mo Member declined", "Ada"],
      ["c", "New skill from a bot approved", "Ada"],
      ["d", "Change approved", "Ada"],
      ["e", "Change from Scribe approved", "Ada"],
      ["f", "Restore from Scribe approved", "Ada"],
      ["g", "Update from GitHub approved", "Ada"],
      ["h", "Update from GitHub declined", "Ada"],
      ["i", "Deletion approved", "Ada"],
      ["2 skills", "Approved", "Ada"],
      ["2 skills", "Declined", "Ada"],
      ["n", "Deletion from Scribe declined", "Ada"],
    ]);
  });

  it("draws who did it beside their name: a person, a bot, a worker by its own name in its bot's picture, the bot for its thread and for a worker the reader can't name, a task's sign where no bot is known, a hidden bot, a repository", async () => {
    const release = byBotChat("chat-release", "Release bot", null);
    const table = await openHistoryOf([
      press(1, byPerson("Dana"), skillLine("a", textEdit("v1", "v2"))),
      press(2, scribe, skillLine("b", textEdit("v1", "v2"))),
      press(
        3,
        byWorkerOf(release, { name: "Sorter" }),
        skillLine("c", textEdit("v1", "v2")),
      ),
      press(
        4,
        byWorkerOf(release, { kind: "agent", name: "Side thread" }),
        skillLine("d", textEdit("v1", "v2")),
      ),
      // One the reader can't open, then one from a server that sends no kind.
      press(
        5,
        byWorkerOf(release, { name: null }),
        skillLine("e", textEdit("v1", "v2")),
      ),
      press(
        6,
        byWorkerOf(release, { kind: undefined, name: "Older" }),
        skillLine("f", textEdit("v1", "v2")),
      ),
      press(
        7,
        byAgent({
          botChatId: null,
          botName: null,
          taskName: "Release 2.1",
          name: null,
        }),
        skillLine("g", textEdit("v1", "v2")),
      ),
      press(8, byBot(null), skillLine("h", textEdit("v1", "v2"))),
      press(9, bySource("acme/skills"), updated("i")),
    ]);

    const rows = rowsOf(table);
    expect(rows.map((row) => readRow(row).who)).toEqual([
      "Dana",
      "Scribe",
      "Sorter",
      "Release bot",
      "Release bot",
      "Release bot",
      "Release 2.1",
      "A bot",
      "acme/skills",
    ]);
    const marks = rows.map((row) => {
      const who = partsOf(row)[2];
      const bot = within(who).queryByTestId(/^bot-mascot-/);
      if (bot !== null) return bot.getAttribute("data-testid");
      return ["user", "bot", "layers", "git-branch"].find(
        (icon) => who.querySelector(`.lucide-${icon}`) !== null,
      );
    });
    // A bot that can be opened has its own picture.
    expect(marks).toEqual([
      "user",
      "bot-mascot-chat-scribe",
      "bot-mascot-chat-release",
      "bot-mascot-chat-release",
      "bot-mascot-chat-release",
      "bot-mascot-chat-release",
      "layers",
      "bot",
      "git-branch",
    ]);
  });

  it("says on hover whose worker did it and where, and names it in the opened change", async () => {
    const sorter = byWorkerOf(byBotChat("chat-rows", "Row counter", null), {
      name: "Sorter",
      taskName: "Website",
    });
    const shell = new SkillStoreShell();
    shell.addVersion("v1", { "SKILL.md": "one\n" }, {});
    shell.addVersion("v2", { "SKILL.md": "two\n" }, {});
    shell.log = [press(5, sorter, skillLine("notes", textEdit("v1", "v2")))];
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const table = await openHistory(user);
    const [row] = rowsOf(table);

    expect(await tooltipOf(within(partsOf(row)[2]).getByText("Sorter"))).toBe(
      "Sorter. A worker of Row counter, in Website.",
    );
    const dialog = await openRow(user, row);

    expect(dialog.textContent).toContain("Sorter");
    expect(dialog.textContent).not.toContain("Row counter");
  });
});

describe("edits of one skill in a row", () => {
  const edit = (
    name: string,
    time: number,
    by: Author,
    versions: readonly [string, string],
  ) =>
    logEntry({
      at: time,
      by,
      lines: [skillLine(name, textEdit(versions[0], versions[1]))],
    });

  it("are one row, whatever happens to other skills, which shows the skill before the first beside what the last made", async () => {
    const shell = new SkillStoreShell();
    for (const [version, text] of [
      ["v1", "no steps"],
      ["v2", "one step"],
      ["v3", "two steps"],
      ["v4", "three steps"],
    ])
      shell.addVersion(version, { "SKILL.md": `${text}\n` }, {});
    // One worker's own edits, which join.
    const worker = byWorkerOf(scribe, { chatId: "chat-a", name: "Sorter" });
    shell.log = [
      edit("notes", today(11, 30), worker, ["v3", "v4"]),
      edit("guide", today(11, 25), scribe, ["v1", "v2"]),
      edit("notes", today(11, 20), worker, ["v2", "v3"]),
      logEntry({
        at: today(11, 15),
        by: ada,
        lines: [skillLine("guide", { kind: "turned", on: false })],
      }),
      edit("notes", today(11, 10), worker, ["v1", "v2"]),
    ];
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const table = await openHistory(user);

    expect(toldIn(table)).toEqual([
      ["notes", "Edited 3 times", "Sorter"],
      ["guide", "Edited", "Scribe"],
      ["guide", "Turned off", "Ada"],
    ]);
    expect(readRow(rowsOf(table)[0]).when).toBe("30m");

    const dialog = await openRow(user, rowsOf(table)[0]);
    await waitFor(() =>
      expect(diffLines()).toEqual({
        removed: ["no steps"],
        added: ["three steps"],
      }),
    );
    expect(within(dialog).getByText("Edited 3 times")).toBeTruthy();
  });

  it("stop at a restored version, a change of who gets it, a turn, and somebody else's edit of that skill", async () => {
    const between: readonly (readonly [string, Author, Happened, string])[] = [
      [
        "restored",
        scribe,
        {
          kind: "changed",
          before: "v2",
          version: "v3",
          what: "text",
          places: null,
          restored: true,
        },
        "Restored an earlier version",
      ],
      [
        "moved",
        scribe,
        {
          kind: "changed",
          before: "v2",
          version: "v3",
          what: "places",
          places: [],
          restored: false,
        },
        "Who gets it: nobody here",
      ],
      ["turned", ada, { kind: "turned", on: false }, "Turned off"],
      ["theirs", ada, textEdit("v2", "v3"), "Edited"],
    ];
    const table = await openHistoryOf(
      between.flatMap(([name, by, happened], index) => [
        edit(name, today(11 - index, 30), scribe, ["v3", "v4"]),
        logEntry({
          at: today(11 - index, 20),
          by,
          lines: [skillLine(name, happened)],
        }),
        edit(name, today(11 - index, 10), scribe, ["v1", "v2"]),
      ]),
    );

    expect(toldIn(table).map(([name, happened]) => [name, happened])).toEqual(
      between.flatMap(([name, , , words]) => [
        [name, "Edited"],
        [name, words],
        [name, "Edited"],
      ]),
    );
  });

  it("join only the very same author's: one agent by its chat, a person by their picture, and never across a day or where the reader can't tell who", async () => {
    // Away from UTC, where the two saves of a new day fall on one.
    vi.stubEnv("TZ", "Asia/Kolkata");
    vi.setSystemTime(new Date(2026, 11, 20, 12));
    const loose = (taskId: string, chatId: string) =>
      byAgent({
        botChatId: null,
        botName: null,
        taskName: "Release 2.1",
        taskId,
        chatId,
      });
    const worker = (chatId: string) => byWorkerOf(scribe, { chatId });
    const alex = (picture: string) => ({
      ...byPerson("Alex"),
      avatarUrl: `https://example.invalid/${picture}.png`,
    });
    const pairs: readonly (readonly [string, Author, Author])[] = [
      // One worker, or one agent of a task, again.
      ["one-worker", worker("a"), worker("a")],
      ["one-agent", loose("task-1", "a"), loose("task-1", "a")],
      // Two of one bot, or of one task, though both go by its name.
      ["workers", worker("a"), worker("b")],
      ["worker-and-bot", worker("a"), scribe],
      ["agents", loose("task-1", "a"), loose("task-1", "b")],
      ["other-tasks", loose("task-1", "a"), loose("task-2", "b")],
      ["one-picture", alex("one"), alex("one")],
      ["two-pictures", alex("one"), alex("two")],
      ["no-picture", byPerson("Alex"), byPerson("Alex")],
      ["hidden-bot", byBot(null), byBot(null)],
      ["hidden-worker", byAgent({ botName: null }), byAgent({ botName: null })],
      [
        "hidden-task",
        byAgent({ botChatId: null, botName: null, taskName: null }),
        byAgent({ botChatId: null, botName: null, taskName: null }),
      ],
    ];
    const joined = new Set(["one-worker", "one-agent", "one-picture"]);
    const table = await openHistoryOf([
      edit("night", today(0, 1), scribe, ["v2", "v3"]),
      edit("night", today(-1, 59), scribe, ["v1", "v2"]),
      ...pairs.flatMap(([name, later, earlier], index) => [
        edit(name, today(-2 - index, 30), later, ["v2", "v3"]),
        edit(name, today(-2 - index, 20), earlier, ["v1", "v2"]),
      ]),
    ]);

    expect(toldIn(table).map(([name, happened]) => [name, happened])).toEqual([
      ["night", "Edited"],
      ["night", "Edited"],
      ...pairs.flatMap(([name]) =>
        joined.has(name)
          ? [[name, "Edited 2 times"]]
          : [
              [name, "Edited"],
              [name, "Edited"],
            ],
      ),
    ]);
    vi.unstubAllEnvs();
  });
});

describe("History's read", () => {
  it("shows all the others where the log holds entries of kinds this build does not know", async () => {
    const shell = new SkillStoreShell();
    shell.log = [
      press(5, ada, skillLine("notes", textEdit("v1", "v2"))),
      press(30, ada, skillLine("guide", textEdit("v1", "v2"))),
    ];
    addNewerPresses(shell);
    mountSkillsPage(shell, "team", "admin");

    const table = await openHistory(userEvent.setup());

    expect(rowsOf(table).map((each) => readRow(each).name)).toEqual([
      "notes",
      "guide",
    ]);
  });

  it("leaves the rows on screen as they are, with the keyboard on one, as a newer answer adds one", async () => {
    const shell = new SkillStoreShell();
    const row = (name: string, minutes: number) =>
      press(minutes, ada, skillLine(name, textEdit("v1", "v2")));
    shell.log = [row("own", 5), row("old", 30)];
    mountSkillsPage(shell, "team", "admin");
    const table = await openHistory(userEvent.setup());
    const [ownButton, oldButton] = rowsOf(table).map(openerOf);
    act(() => oldButton?.focus());

    shell.log = [row("theirs", 2), ...shell.log];
    fireEvent.focus(window);
    await within(table).findByText("theirs");

    const [, ownNow, oldNow] = rowsOf(table).map(openerOf);
    expect(ownNow).toBe(ownButton);
    expect(oldNow).toBe(oldButton);
    expect(document.activeElement).toBe(oldButton);
  });

  it("says that there were no changes, and keeps the rows where a refresh fails, saying so above them until Retry reads them", async () => {
    const shell = new SkillStoreShell();
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    await user.click(await screen.findByRole("tab", { name: /^History/ }));
    expect(
      await screen.findByText("No changes in the last 30 days."),
    ).toBeTruthy();

    shell.log = [press(5, ada, skillLine("notes", textEdit("v1", "v2")))];
    fireEvent.focus(window);
    const table = await screen.findByRole("table", { name: "History" });
    shell.failing.set("log", { kind: "no_response" });
    fireEvent.focus(window);
    const failure = await screen.findByText("Couldn't read Acme's skills.");

    expect(table.isConnected).toBe(true);
    expect(rowsOf(table).map((each) => readRow(each).name)).toEqual(["notes"]);
    expect(
      failure.compareDocumentPosition(table) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).not.toBe(0);
    shell.failing.delete("log");
    await user.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() =>
      expect(screen.queryByText("Couldn't read Acme's skills.")).toBeNull(),
    );
  });
});
