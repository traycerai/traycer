import "../../../../../__tests__/test-browser-apis";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  SkillStoreShell,
  activityChange,
  activitySkill,
  byBot,
  byPerson,
  bySource,
  deletedSkill,
  mountSkillsPage,
  pullRequestEvent,
  skillDecision,
  unmountSkillsPage,
} from "./skill-store-test-support";
import { box, chips, openFilter } from "./skill-store-list-test-support";
import {
  answerActivity,
  clock,
  groupHistoryBy,
  openHistory,
  outlineOf,
  readRow,
  rowsOf,
} from "./skill-activity-test-support";

const HOUR = 60;
const DAY = 24 * HOUR;

// Noon in the first days of a year: a few days ago is another month, and
// another year.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(2026, 0, 3, 12));
});

afterEach(() => {
  unmountSkillsPage();
  vi.useRealTimers();
});

function table(): HTMLElement {
  return screen.getByRole("table", { name: "History" });
}

/** The skills of the rows, top to bottom. */
function namesIn(): string[] {
  return rowsOf(table()).map((row) => readRow(row).name);
}

/**
 * One row of each kind, newest first: an update from a repository, a new skill,
 * a deleted one, an accepted deletion, a declined change, a pull request, and a
 * skill deleted before the 30 days.
 */
async function openEachKind(): Promise<UserEvent> {
  const shell = new SkillStoreShell();
  const { readAt, at } = clock();
  answerActivity(shell, {
    readAt,
    seenUpTo: readAt,
    skills: [
      activitySkill({
        skillId: "synced",
        changes: [activityChange({ at: at(5), by: bySource("acme/skills") })],
      }),
      activitySkill({
        skillId: "checks",
        changes: [
          activityChange({
            at: at(10),
            by: byPerson("Dana"),
            kind: "created",
            before: null,
          }),
        ],
      }),
      activitySkill({
        skillId: "triage",
        changes: [
          activityChange({ at: at(20), by: byPerson("Eli"), kind: "removed" }),
        ],
      }),
    ],
    decisions: [
      skillDecision({
        at: at(30),
        kind: "removal",
        outcome: "accepted",
        skillId: "deploy",
      }),
      skillDecision({
        at: at(40),
        kind: "change",
        outcome: "declined",
        skillId: "release",
      }),
    ],
    pullRequests: [
      pullRequestEvent({
        at: at(50),
        kind: "raised",
        number: 7,
        skillId: "synced",
        name: "synced",
        by: byBot("Scribe"),
      }),
    ],
  });
  shell.deleted = [
    deletedSkill({
      skillId: "legacy",
      deleted: {
        version: "legacy-gone",
        by: byPerson("Dana"),
        at: at(45 * DAY),
      },
    }),
  ];
  mountSkillsPage(shell, "team", "admin");
  const user = userEvent.setup();
  await openHistory(user);
  await waitFor(() => expect(namesIn()).toContain("legacy"));
  return user;
}

const EACH_KIND = [
  "synced",
  "checks",
  "triage",
  "deploy",
  "release",
  "synced",
  "legacy",
];

describe("how History groups its rows", () => {
  async function openSpread(): Promise<UserEvent> {
    const shell = new SkillStoreShell();
    const { readAt, at } = clock();
    const changed = (minutes: number, person: string) =>
      activityChange({ at: at(minutes), by: byPerson(person) });
    answerActivity(shell, {
      readAt,
      seenUpTo: readAt,
      skills: [
        activitySkill({
          skillId: "notes",
          changes: [changed(HOUR, "Dana"), changed(13 * HOUR, "Eli")],
        }),
        activitySkill({
          skillId: "checks",
          changes: [changed(2 * HOUR, "Eli"), changed(5 * DAY, "Dana")],
        }),
        activitySkill({
          skillId: "triage",
          changes: [changed(2 * DAY, "Dana")],
        }),
      ],
      pullRequests: [],
    });
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    await openHistory(user);
    return user;
  }

  it("opens by day: Today, Yesterday, then the date, with the year of another one", async () => {
    await openSpread();

    expect(outlineOf(table())).toEqual([
      "Today 2",
      "notes",
      "checks",
      "Yesterday 1",
      "notes",
      "Jan 1 1",
      "triage",
      "Dec 29, 2025 1",
      "checks",
    ]);
  });

  it("groups by skill, by who did it, or not at all, what happened last first", async () => {
    const user = await openSpread();

    await groupHistoryBy(user, "Skill");
    const bySkill = outlineOf(table());
    await groupHistoryBy(user, "Who");
    const byWho = outlineOf(table());
    await groupHistoryBy(user, "None");

    expect(bySkill).toEqual([
      "notes 2",
      "notes",
      "notes",
      "checks 2",
      "checks",
      "checks",
      "triage 1",
      "triage",
    ]);
    expect(byWho).toEqual([
      "Dana 3",
      "notes",
      "triage",
      "checks",
      "Eli 2",
      "checks",
      "notes",
    ]);
    expect(outlineOf(table())).toEqual([
      "notes",
      "checks",
      "notes",
      "triage",
      "checks",
    ]);
  });
});

describe("what History's filter and search leave", () => {
  it("lists what happened in one order, whichever is the newest", async () => {
    const user = await openEachKind();

    const filter = await openFilter(user);

    expect(
      within(filter)
        .getAllByRole("checkbox")
        .slice(0, 5)
        .map((value) => value.textContent),
    ).toEqual([
      "Added1",
      "Changed1",
      "Accepted and declined2",
      "From and to GitHub2",
      "Deleted3",
    ]);
  });

  it.each([
    { ticked: "Added", left: ["checks"] },
    { ticked: "Changed", left: ["synced"] },
    { ticked: "Accepted and declined", left: ["deploy", "release"] },
    { ticked: "From and to GitHub", left: ["synced", "synced"] },
    // An accepted deletion is one too, and so is one from before the 30 days.
    { ticked: "Deleted", left: ["triage", "deploy", "legacy"] },
    { ticked: "Dana", left: ["checks", "legacy"] },
    { ticked: "Ada", left: ["deploy", "release"] },
  ])("$ticked leaves its rows", async ({ ticked, left }) => {
    const user = await openEachKind();
    expect(namesIn()).toEqual(EACH_KIND);

    const filter = await openFilter(user);
    await user.click(box(filter, ticked));

    expect(namesIn()).toEqual(left);
    expect(chips()).toEqual([ticked]);
  });

  it("leaves a row that both columns' ticks name, and every row again once the chips are cleared", async () => {
    const user = await openEachKind();
    const filter = await openFilter(user);
    await user.click(box(filter, "Added"));
    await user.click(box(filter, "Deleted"));
    await user.click(box(filter, "Dana"));
    await user.keyboard("{Escape}");

    expect(namesIn()).toEqual(["checks", "legacy"]);
    expect(screen.getByText("2 of 7")).toBeTruthy();
    expect(chips()).toEqual(["Added", "Deleted", "Dana"]);

    await user.click(screen.getByRole("button", { name: "Remove Deleted" }));
    expect(namesIn()).toEqual(["checks"]);

    await user.click(screen.getByRole("button", { name: "Clear filters" }));
    expect(namesIn()).toEqual(EACH_KIND);
    expect(screen.getByText("7 entries")).toBeTruthy();
  });

  it.each([
    { looked: "a skill's name", typed: "legacy", left: ["legacy"] },
    { looked: "what happened", typed: "declined", left: ["release"] },
    { looked: "who did it", typed: "eli", left: ["triage"] },
  ])("finds rows by $looked", async ({ typed, left }) => {
    const user = await openEachKind();

    await user.type(
      screen.getByRole("searchbox", { name: "Search history" }),
      typed,
    );

    await waitFor(() => expect(namesIn()).toEqual(left));
  });

  it("says that nothing matches, and Clear brings the rows back", async () => {
    const user = await openEachKind();

    await user.type(
      screen.getByRole("searchbox", { name: "Search history" }),
      "no such thing",
    );
    await within(table()).findByText("Nothing matches.");
    await user.click(within(table()).getByRole("button", { name: "Clear" }));

    await waitFor(() => expect(namesIn()).toEqual(EACH_KIND));
  });
});
