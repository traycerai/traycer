import "../../../../../__tests__/test-browser-apis";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  SkillStoreShell,
  byPerson,
  bySource,
  byBotChat,
  byWorkerOf,
  logEntry,
  mountSkillsPage,
  unmountSkillsPage,
  type Author,
  type LogEntry,
} from "./skill-store-test-support";
import { box, chips, openFilter } from "./skill-store-list-test-support";
import {
  clock,
  deletion,
  groupHistoryBy,
  openHistory,
  outlineOf,
  readRow,
  rowsOf,
  skillLine,
  textEdit,
} from "./history-test-support";

const HOUR = 60;
const DAY = 24 * HOUR;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(2026, 11, 20, 12));
});

afterEach(() => {
  unmountSkillsPage();
  vi.useRealTimers();
});

function table(): HTMLElement {
  return screen.getByRole("table", { name: "History" });
}

/** Each row's name and what happened, top to bottom. */
function toldIn(): string[][] {
  return rowsOf(table())
    .map(readRow)
    .map(({ name, happened }) => [name, happened]);
}

function namesIn(): string[] {
  return rowsOf(table()).map((row) => readRow(row).name);
}

function entry(
  minutes: number,
  by: Author,
  lines: LogEntry["lines"],
): LogEntry {
  return logEntry({ at: clock().at(minutes), by, lines });
}

const dana = byPerson("Dana");
const eli = byPerson("Eli");
const ada = byPerson("Ada");

/** An approval of two skills, one of them new, and of one by one, newest first. */
function presses(): readonly LogEntry[] {
  return [
    entry(HOUR, ada, [
      skillLine("ask-first", {
        kind: "accepted",
        asked: "new",
        askedBy: eli,
        version: "v1",
      }),
      skillLine("figma", {
        kind: "accepted",
        asked: "change",
        askedBy: eli,
        before: "v1",
        version: "v2",
      }),
    ]),
    entry(2 * HOUR, eli, [skillLine("figma", textEdit("v0", "v1"))]),
    entry(3 * HOUR, dana, [
      skillLine(
        "release",
        deletion("v1", { state: "open", base: "b", version: "v1" }),
      ),
    ]),
    entry(2 * DAY, bySource("acme/skills"), [
      skillLine("synced", {
        kind: "updated",
        before: "v1",
        version: "v2",
        pullRequest: null,
      }),
    ]),
    entry(5 * DAY, dana, [
      {
        about: "setting",
        change: { setting: "agents_change_skills", on: true },
      },
    ]),
  ];
}

async function openPresses(): Promise<UserEvent> {
  const shell = new SkillStoreShell();
  shell.log = presses();
  mountSkillsPage(shell, "team", "admin");
  const user = userEvent.setup();
  await openHistory(user);
  return user;
}

const EACH_ROW = ["2 skills", "figma", "release", "synced", "Sources"];

describe("how History groups its rows", () => {
  it("groups by skill, each with its own row for a press on several, by who did it, or not at all", async () => {
    const user = await openPresses();

    await groupHistoryBy(user, "Skill");
    const bySkill = outlineOf(table());
    const toldBySkill = toldIn();
    await groupHistoryBy(user, "Who");
    const byWho = outlineOf(table());
    await groupHistoryBy(user, "None");

    expect(bySkill).toEqual([
      "ask-first 1",
      "ask-first",
      "figma 2",
      "figma",
      "figma",
      "release 1",
      "release",
      "synced 1",
      "synced",
      "Sources 1",
      "Sources",
    ]);
    // A skill's own row says what that press did to it.
    expect(toldBySkill.slice(0, 2)).toEqual([
      ["ask-first", "New skill from Eli approved"],
      ["figma", "Change from Eli approved"],
    ]);
    expect(byWho).toEqual([
      "Ada 1",
      "2 skills",
      "Eli 1",
      "figma",
      "Dana 2",
      "release",
      "Sources",
      "acme/skills 1",
      "synced",
    ]);
    expect(outlineOf(table())).toEqual(EACH_ROW);
  });
});

describe("what History's filter and search leave", () => {
  it("lists what happened in one order, whichever is the newest", async () => {
    const user = await openPresses();

    const filter = await openFilter(user);

    expect(
      within(filter)
        .getAllByRole("checkbox")
        .slice(0, 6)
        .map((value) => value.textContent),
    ).toEqual([
      "Added1",
      "Changed3",
      "Approved and declined1",
      "GitHub1",
      "Deleted1",
      "Sources1",
    ]);
  });

  it.each([
    { ticked: "Added", left: ["2 skills"] },
    { ticked: "Changed", left: ["2 skills", "figma", "synced"] },
    { ticked: "Approved and declined", left: ["2 skills"] },
    { ticked: "GitHub", left: ["synced"] },
    { ticked: "Deleted", left: ["release"] },
    { ticked: "Sources", left: ["Sources"] },
    { ticked: "Dana", left: ["release", "Sources"] },
    // An admin who decided, whoever asked.
    { ticked: "Ada", left: ["2 skills"] },
  ])("$ticked leaves its rows", async ({ ticked, left }) => {
    const user = await openPresses();
    expect(namesIn()).toEqual(EACH_ROW);

    const filter = await openFilter(user);
    await user.click(box(filter, ticked));

    expect(namesIn()).toEqual(left);
    expect(chips()).toEqual([ticked]);
  });

  it("leaves a row that both columns' ticks name, and every row again once the chips are cleared", async () => {
    const user = await openPresses();
    const filter = await openFilter(user);
    await user.click(box(filter, "Deleted"));
    await user.click(box(filter, "Sources"));
    await user.click(box(filter, "Dana"));
    await user.keyboard("{Escape}");

    expect(namesIn()).toEqual(["release", "Sources"]);
    expect(screen.getByText("2 of 5")).toBeTruthy();
    expect(chips()).toEqual(["Deleted", "Sources", "Dana"]);

    await user.click(screen.getByRole("button", { name: "Remove Sources" }));
    expect(namesIn()).toEqual(["release"]);

    await user.click(screen.getByRole("button", { name: "Clear filters" }));
    expect(namesIn()).toEqual(EACH_ROW);
    expect(screen.getByText("5 entries")).toBeTruthy();
  });

  it("finds a skill in a row about several and names it, by what happened and by who, and says where nothing matches", async () => {
    const user = await openPresses();
    const search = screen.getByRole("searchbox", { name: "Search history" });
    const find = async (words: string, left: string[]) => {
      await user.clear(search);
      await user.type(search, words);
      await waitFor(() => expect(namesIn()).toEqual(left));
    };

    await find("ask-first", ["ask-first and 1 more"]);
    await find("figma", ["figma and 1 more", "figma"]);
    await find("new skill", ["2 skills"]);
    await find("eli", ["2 skills", "figma"]);

    await user.clear(search);
    await user.type(search, "no such thing");
    await within(table()).findByText("Nothing matches.");
    await user.click(within(table()).getByRole("button", { name: "Clear" }));
    await waitFor(() => expect(namesIn()).toEqual(EACH_ROW));
  });

  it("goes by a skill's own row alone where it is grouped by skill", async () => {
    const user = await openPresses();
    await groupHistoryBy(user, "Skill");
    const search = screen.getByRole("searchbox", { name: "Search history" });

    await user.type(search, "ask-first");
    await waitFor(() => expect(namesIn()).toEqual(["ask-first"]));
    await user.clear(search);
    await waitFor(() => expect(namesIn()).toHaveLength(6));

    const filter = await openFilter(user);
    // Only one of the two that the press approved was new.
    await user.click(box(filter, "Added"));
    expect(namesIn()).toEqual(["ask-first"]);
  });
});

describe("a worker in History", () => {
  const rowCounter = byBotChat("chat-rows", "Row counter", null);
  const sorter = byWorkerOf(rowCounter, {
    chatId: "chat-sorter",
    name: "Sorter",
  });

  /** One edit by the worker, and one by the bot itself. */
  async function openBoth(): Promise<UserEvent> {
    const shell = new SkillStoreShell();
    shell.log = [
      entry(HOUR, sorter, [skillLine("tidy", textEdit("v1", "v2"))]),
      entry(2 * HOUR, rowCounter, [skillLine("tally", textEdit("v1", "v2"))]),
    ];
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    await openHistory(user);
    return user;
  }

  it("is grouped and filtered under its own name, apart from its bot", async () => {
    const user = await openBoth();

    await groupHistoryBy(user, "Who");
    expect(outlineOf(table())).toEqual([
      "Sorter 1",
      "tidy",
      "Row counter 1",
      "tally",
    ]);
    await groupHistoryBy(user, "None");
    const filter = await openFilter(user);
    await user.click(box(filter, "Sorter"));

    expect(namesIn()).toEqual(["tidy"]);
    expect(chips()).toEqual(["Sorter"]);
  });

  it.each([
    { by: "its own name", words: "Sorter", left: ["tidy"] },
    { by: "its bot's", words: "Row counter", left: ["tidy", "tally"] },
  ])("is found by $by", async ({ words, left }) => {
    const user = await openBoth();
    expect(namesIn()).toEqual(["tidy", "tally"]);

    await user.type(
      screen.getByRole("searchbox", { name: "Search history" }),
      words,
    );
    await waitFor(() => expect(namesIn()).toEqual(left));
  });
});

describe("the GitHub filter after Stop following", () => {
  it("still lists the skills it kept and the ones it deleted, grouped by skill", async () => {
    const shell = new SkillStoreShell();
    shell.log = [
      entry(HOUR, ada, [
        { about: "unfollowed", repository: "acme/skills", skills: "kept" },
        skillLine("held", { kind: "kept", mode: "supervised" }),
      ]),
      entry(2 * HOUR, ada, [
        { about: "unfollowed", repository: "acme/playbook", skills: "deleted" },
        skillLine("dropped", deletion("v1", { state: "done" })),
      ]),
      entry(3 * HOUR, ada, [skillLine("other", textEdit("v1", "v2"))]),
    ];
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    await openHistory(user);

    await groupHistoryBy(user, "Skill");
    await user.click(box(await openFilter(user), "GitHub"));

    expect(namesIn()).toEqual(expect.arrayContaining(["held", "dropped"]));
    expect(namesIn()).not.toContain("other");
  });
});
