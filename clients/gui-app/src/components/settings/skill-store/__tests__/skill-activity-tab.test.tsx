import "../../../../../__tests__/test-browser-apis";
import { notifyManager } from "@tanstack/react-query";
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { tooltipTextNear } from "@/components/ui/__tests__/tooltip-probe";
import { skillStoreQueryKeys } from "@/lib/query-keys";
import { SINCE_SEEN } from "@/lib/skill-store/skill-activity";
import {
  RELEASE_BOT,
  TEAM_OWNER,
  TEAM_PICK,
  skillOn,
  withWaiting,
} from "./skill-list-world";
import {
  ENVIRONMENT_ID,
  SIGNED_IN_USER,
  SkillStoreShell,
  byAgent,
  WHOLE_ENVIRONMENT,
  activityChange,
  activitySkill,
  byBot,
  byBotChat,
  byPerson,
  bySource,
  diffLines,
  mountSkillsPageForPick,
  pullRequestEvent,
  said,
  skillDecision,
  unmountSkillsPage,
  whenQueryState,
  type ShellCall,
} from "./skill-store-test-support";

vi.mock("@/components/diff/diff-content-primitive", async () => {
  const { DiffStandIn, DiffFrameStandIn } = await import("./diff-stand-in");
  return {
    DiffContentFrame: DiffFrameStandIn,
    DiffContentPrimitive: DiffStandIn,
  };
});

// Which day a save is of follows the clock, so every case reads noon: what a
// case puts minutes or hours ago is still today.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date().setHours(12, 0, 0, 0));
});

afterEach(() => {
  unmountSkillsPage();
  vi.useRealTimers();
});

const INFO = "A dot marks what is new since you last looked.";
const NEW_WORDS = "New since you last looked";

function environmentOf(call: ShellCall): string {
  const caller = call.body.caller;
  if (typeof caller !== "object" || caller === null) return "";
  if (!("environmentId" in caller)) return "";
  return typeof caller.environmentId === "string" ? caller.environmentId : "";
}

function postedSeen(shell: SkillStoreShell, environmentId: string): boolean {
  return shell
    .callsTo("seen")
    .some((call) => environmentOf(call) === environmentId);
}

function clock(): {
  readonly readAt: number;
  readonly at: (minutes: number) => number;
} {
  const readAt = Date.now();
  return { readAt, at: (minutes) => readAt - minutes * 60_000 };
}

/**
 * The period keeps everything. After seen is posted, the bell's read is empty
 * and the rows are no longer new.
 */
function answerPeriod(
  shell: SkillStoreShell,
  answer: {
    readonly readAt: number;
    readonly seenUpTo: number | null;
    readonly skills: readonly unknown[];
    readonly pullRequests: readonly unknown[];
    readonly decisions?: readonly unknown[];
  },
): void {
  shell.activityAnswer = (environmentId, since) => {
    const seen = postedSeen(shell, environmentId);
    if (since.kind === "seen" && seen) {
      return { readAt: answer.readAt, seenUpTo: answer.readAt, skills: [] };
    }
    return { ...answer, seenUpTo: seen ? answer.readAt : answer.seenUpTo };
  };
}

async function openActivity(user: UserEvent): Promise<HTMLElement> {
  await user.click(await screen.findByRole("tab", { name: /^Activity/ }));
  return screen.findByRole("table", { name: "Activity" });
}

/** What a screen reader says of a cell: its pictures are hidden from it. */
function spoken(element: HTMLElement): string {
  const copy = element.cloneNode(true);
  if (!(copy instanceof HTMLElement)) throw new Error("not an element");
  copy
    .querySelectorAll('[aria-hidden="true"]')
    .forEach((node) => node.remove());
  return said(copy).trim();
}

/** The rows under the heads. */
function rowsOf(table: HTMLElement): HTMLElement[] {
  return within(table).getAllByRole("row").slice(1);
}

/** A time on the clock's day, before its noon; hour -1 is 23:00 the day before. */
function today(hours: number, minutes: number): number {
  return new Date().setHours(hours, minutes, 0, 0);
}

/** Opens Activity on an answer that has all been seen, for an admin. */
async function openSeenActivity(
  shell: SkillStoreShell,
  answer: {
    readonly skills: readonly unknown[];
    readonly decisions: readonly unknown[];
  },
): Promise<HTMLElement> {
  answerPeriod(shell, {
    ...answer,
    readAt: Date.now(),
    seenUpTo: Date.now(),
    pullRequests: [],
  });
  mountSkillsPageForPick(shell, TEAM_PICK, "admin", {});
  return openActivity(userEvent.setup());
}

function happenedIn(table: HTMLElement): string[] {
  return rowsOf(table).map((each) => readRow(each).happened);
}

function readRow(row: HTMLElement) {
  const [name, happened, who, when] = within(row)
    .getAllByRole("cell")
    .map(spoken);
  return {
    name: name.replace(NEW_WORDS, ""),
    happened,
    who,
    when,
    isNew: name.includes(NEW_WORDS),
  };
}

/** What `readRow` reads of each row, written one line per row. */
function rowsSaying(
  lines: ReadonlyArray<
    readonly [
      name: string,
      happened: string,
      who: string,
      when: string,
      isNew: boolean,
    ]
  >,
) {
  return lines.map(([name, happened, who, when, isNew]) => ({
    name,
    happened,
    who,
    when,
    isNew,
  }));
}

function rowSaying(table: HTMLElement, happened: string): HTMLElement {
  const row = rowsOf(table).find((each) => readRow(each).happened === happened);
  if (row === undefined) throw new Error(`no row saying ${happened}`);
  return row;
}

async function viewRow(
  user: UserEvent,
  row: HTMLElement,
): Promise<HTMLElement> {
  await user.click(within(row).getByRole("button", { name: "View" }));
  return screen.findByRole("dialog");
}

async function closeDialog(user: UserEvent, dialog: HTMLElement) {
  await user.click(within(dialog).getAllByRole("button", { name: "Close" })[0]);
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
}

async function choosePeriod(user: UserEvent, label: string): Promise<void> {
  await user.click(screen.getByRole("combobox", { name: "Period" }));
  await user.click(await screen.findByRole("option", { name: label }));
}

describe("the Activity tab", () => {
  it("dots its label, opens on the last 7 days and says what a dot marks", async () => {
    const shell = new SkillStoreShell();
    const { readAt, at } = clock();
    answerPeriod(shell, {
      readAt,
      seenUpTo: at(15),
      skills: [
        activitySkill({
          skillId: "checks",
          changes: [activityChange({ at: at(2), by: byBot("Scribe") })],
        }),
      ],
      pullRequests: [],
    });
    mountSkillsPageForPick(shell, TEAM_PICK, "admin", {});
    const user = userEvent.setup();

    await screen.findByText("New changes since you last looked");
    await openActivity(user);

    expect(
      screen.getByRole("combobox", { name: "Period" }).textContent,
    ).toContain("Last 7 days");
    expect(screen.getByRole("button", { name: INFO })).toBeTruthy();
    expect(screen.queryByText("New changes since you last looked")).toBeNull();
    await user.click(screen.getByRole("combobox", { name: "Period" }));
    expect(
      screen.getAllByRole("option").map((option) => option.textContent),
    ).toEqual([
      "Last hour",
      "Last 12 hours",
      "Last day",
      "Last 7 days",
      "Last 30 days",
    ]);
  });

  it("dots its label when only a pull request happened since the person last looked", async () => {
    const shell = new SkillStoreShell();
    const { readAt, at } = clock();
    answerPeriod(shell, {
      readAt,
      seenUpTo: at(15),
      skills: [],
      pullRequests: [
        pullRequestEvent({
          at: at(2),
          kind: "raised",
          number: 7,
          skillId: null,
          name: "deploy-notes",
          by: byBot("Scribe"),
        }),
      ],
    });
    mountSkillsPageForPick(shell, TEAM_PICK, "admin", {});

    expect(
      await screen.findByText("New changes since you last looked"),
    ).toBeTruthy();
  });

  it("draws no dot for a pull request the person raised by hand, on its row or the label, and both for its merge", async () => {
    const shell = new SkillStoreShell();
    const { readAt, at } = clock();
    const proposed = {
      skillId: null,
      name: "deploy-notes",
      number: 7,
      by: byBot("Scribe"),
    };
    const raised = pullRequestEvent({
      ...proposed,
      at: at(10),
      kind: "raised",
      mine: true,
    });
    answerPeriod(shell, {
      readAt,
      seenUpTo: at(15),
      skills: [],
      pullRequests: [raised],
    });
    const release = shell.hold("activity");
    const { harness } = mountSkillsPageForPick(shell, TEAM_PICK, "admin", {});
    const labelRead = skillStoreQueryKeys.activity(
      SIGNED_IN_USER,
      ENVIRONMENT_ID,
      SINCE_SEEN,
    );
    await screen.findByRole("tab", { name: /^Activity/ });
    // The label's dot comes of this read, so wait until it has been drawn from.
    await act(async () => {
      release();
      await whenQueryState(harness, labelRead, () => {
        const state = harness.queryClient.getQueryState(labelRead);
        return state?.status === "success" && state.fetchStatus === "idle";
      });
      await new Promise<void>((resolve) => notifyManager.schedule(resolve));
    });
    expect(screen.queryByText("New changes since you last looked")).toBeNull();

    answerPeriod(shell, {
      readAt,
      seenUpTo: at(15),
      skills: [],
      pullRequests: [
        pullRequestEvent({ ...proposed, at: at(2), kind: "merged" }),
        raised,
      ],
    });
    fireEvent.focus(window);
    expect(
      await screen.findByText("New changes since you last looked"),
    ).toBeTruthy();

    const table = await openActivity(userEvent.setup());

    expect(rowsOf(table).map(readRow)).toEqual(
      rowsSaying([
        [
          "deploy-notes",
          "Pull request #7 merged",
          "Proposed by Scribe",
          "2m",
          true,
        ],
        [
          "deploy-notes",
          "Pull request #7 raised",
          "Proposed by Scribe",
          "10m",
          false,
        ],
      ]),
    );
  });

  it("is a table with a row for each thing that happened, newest first by time, each saying what that change did and dotted when new", async () => {
    const shell = new SkillStoreShell();
    const { readAt, at } = clock();
    answerPeriod(shell, {
      readAt,
      seenUpTo: at(15),
      skills: [
        activitySkill({
          skillId: "checks",
          changes: [
            activityChange({
              at: at(10),
              text: false,
              places: true,
              by: byBot("Scribe"),
            }),
            activityChange({ at: at(20), by: byBot("Scribe") }),
            activityChange({
              at: at(30),
              kind: "created",
              before: null,
              by: byBot("Scribe"),
            }),
          ],
        }),
        activitySkill({
          skillId: "notes",
          places: [RELEASE_BOT],
          changes: [
            // Their own change, newer than the seen moment: not new to them.
            activityChange({
              at: at(5),
              places: true,
              by: byPerson("Ada"),
              mine: true,
            }),
          ],
        }),
        activitySkill({
          skillId: "triage",
          changes: [
            activityChange({
              at: at(3),
              kind: "restored",
              by: byBot("Scribe"),
            }),
            activityChange({
              at: at(40),
              kind: "removed",
              by: byPerson("Dana"),
            }),
          ],
        }),
      ],
      pullRequests: [],
    });
    mountSkillsPageForPick(shell, TEAM_PICK, "admin", {});
    const user = userEvent.setup();

    const table = await openActivity(user);

    expect(
      within(table)
        .getAllByRole("columnheader")
        .map((head) => head.textContent),
    ).toEqual(["Skill", "What happened", "Who", "When", "Actions"]);
    expect(rowsOf(table).map(readRow)).toEqual(
      rowsSaying([
        ["triage", "Restored", "Scribe", "3m", true],
        ["notes", "Edited · Applies to changed", "Ada", "5m", false],
        ["checks", "Applies to changed", "Scribe", "10m", true],
        ["checks", "Edited", "Scribe", "20m", false],
        ["checks", "Created", "Scribe", "30m", false],
        ["triage", "Removed", "Dana", "40m", false],
      ]),
    );
    // Said, because a long table does not hold every row: the heads are the first.
    expect(table.getAttribute("aria-rowcount")).toBe("7");
    expect(
      rowsOf(table).map((each) => each.getAttribute("aria-rowindex")),
    ).toEqual(["2", "3", "4", "5", "6", "7"]);
  });

  it("draws who changed a skill beside their name: a person, a bot, a repository", async () => {
    const shell = new SkillStoreShell();
    const { readAt, at } = clock();
    answerPeriod(shell, {
      readAt,
      seenUpTo: readAt,
      skills: [
        activitySkill({
          skillId: "by-person",
          changes: [activityChange({ at: at(1), by: byPerson("Dana") })],
        }),
        activitySkill({
          skillId: "by-bot",
          changes: [
            activityChange({
              at: at(2),
              by: byBotChat("chat-scribe", "Scribe", null),
            }),
          ],
        }),
        activitySkill({
          skillId: "by-repository",
          changes: [activityChange({ at: at(3), by: bySource("acme/skills") })],
        }),
        activitySkill({
          skillId: "by-hidden-bot",
          changes: [activityChange({ at: at(4), by: byBot(null) })],
        }),
      ],
      pullRequests: [],
    });
    mountSkillsPageForPick(shell, TEAM_PICK, "editor", {});
    const user = userEvent.setup();

    const table = await openActivity(user);

    expect(rowsOf(table).map((each) => readRow(each).who)).toEqual([
      "Dana",
      "Scribe",
      "acme/skills",
      "A bot",
    ]);
    const [person, bot, repository] = rowsOf(table).map(
      (each) => within(each).getAllByRole("cell")[2],
    );
    expect(within(person).getByTestId("person-avatar").textContent).toBe("D");
    expect(within(bot).getByTestId("bot-mascot-chat-scribe")).toBeTruthy();
    expect(repository.querySelector(".lucide-git-branch")).not.toBeNull();
  });

  it("opens the skill from its name while it is listed, and leaves a name whose skill is not here as plain text", async () => {
    const shell = new SkillStoreShell();
    const { readAt, at } = clock();
    shell.skills = [skillOn(TEAM_OWNER, "checks", [WHOLE_ENVIRONMENT])];
    answerPeriod(shell, {
      readAt,
      seenUpTo: readAt,
      skills: [
        activitySkill({
          skillId: "checks",
          changes: [activityChange({ at: at(2) })],
        }),
        activitySkill({
          skillId: "gone-from-list",
          changes: [activityChange({ at: at(3) })],
        }),
      ],
      pullRequests: [],
    });
    mountSkillsPageForPick(shell, TEAM_PICK, "admin", {});
    const user = userEvent.setup();

    const table = await openActivity(user);

    expect(
      within(table).queryByRole("button", { name: "gone-from-list" }),
    ).toBeNull();
    expect(within(table).getByText("gone-from-list")).toBeTruthy();
    // A long name is cut on its row, so each says itself whole on hover.
    for (const name of ["checks", "gone-from-list"]) {
      expect(tooltipTextNear(within(table).getByText(name))).toBe(name);
    }
    await user.click(within(table).getByRole("button", { name: "checks" }));
    expect(await screen.findByRole("dialog", { name: "checks" })).toBeTruthy();
  });

  it("gives each pull request event its own row: raised, merged and closed, with who proposed it", async () => {
    const shell = new SkillStoreShell();
    const { readAt, at } = clock();
    shell.skills = [skillOn(TEAM_OWNER, "deploys", [WHOLE_ENVIRONMENT])];
    const scribe = byBot("Scribe");
    answerPeriod(shell, {
      readAt,
      seenUpTo: at(15),
      skills: [
        activitySkill({
          skillId: "deploys",
          changes: [activityChange({ at: at(20), by: scribe })],
        }),
      ],
      pullRequests: [
        pullRequestEvent({
          at: at(5),
          kind: "closed",
          number: 8,
          skillId: "deploys",
          name: "deploys",
          by: byBot(null),
        }),
        pullRequestEvent({
          at: at(10),
          kind: "merged",
          number: 7,
          skillId: "deploys",
          name: "deploys",
          by: scribe,
        }),
        // A skill proposed as new is not here: its name is the proposal's.
        pullRequestEvent({
          at: at(25),
          kind: "raised",
          number: 9,
          skillId: null,
          name: "new-runbook",
          by: scribe,
        }),
        pullRequestEvent({
          at: at(30),
          kind: "raised",
          number: 7,
          skillId: "deploys",
          name: "deploys",
          by: scribe,
        }),
      ],
    });
    mountSkillsPageForPick(shell, TEAM_PICK, "admin", {});
    const user = userEvent.setup();

    const table = await openActivity(user);

    expect(rowsOf(table).map(readRow)).toEqual(
      rowsSaying([
        ["deploys", "Pull request #8 closed", "Proposed by a bot", "5m", true],
        [
          "deploys",
          "Pull request #7 merged",
          "Proposed by Scribe",
          "10m",
          true,
        ],
        ["deploys", "Edited", "Scribe", "20m", false],
        [
          "new-runbook",
          "Pull request #9 raised",
          "Proposed by Scribe",
          "25m",
          false,
        ],
        [
          "deploys",
          "Pull request #7 raised",
          "Proposed by Scribe",
          "30m",
          false,
        ],
      ]),
    );
    expect(
      within(table).queryByRole("button", { name: "new-runbook" }),
    ).toBeNull();
    expect(
      within(rowSaying(table, "Pull request #7 merged")).getByRole("button", {
        name: "deploys",
      }),
    ).toBeTruthy();
  });

  it("opens a pull request on GitHub from its View", async () => {
    const shell = new SkillStoreShell();
    const { readAt, at } = clock();
    answerPeriod(shell, {
      readAt,
      seenUpTo: readAt,
      skills: [],
      pullRequests: [
        pullRequestEvent({
          at: at(5),
          kind: "raised",
          number: 7,
          skillId: null,
          name: "deploys",
          by: byBot("Scribe"),
        }),
      ],
    });
    const { harness } = mountSkillsPageForPick(shell, TEAM_PICK, "admin", {});
    const opened = vi.spyOn(harness.runnerHost, "openExternalLink");
    const user = userEvent.setup();

    await openActivity(user);
    const view = screen.getByRole("button", { name: "View pull request #7" });
    expect(view.querySelector(".lucide-external-link")).not.toBeNull();
    await user.click(view);

    await waitFor(() => expect(opened).toHaveBeenCalledTimes(1));
    expect(opened).toHaveBeenCalledWith(
      "https://github.com/acme/skills/pull/7",
    );
  });

  it("View compares the skill just before that change with the version that change made", async () => {
    const shell = new SkillStoreShell();
    const { readAt, at } = clock();
    for (const [version, text] of [
      ["made", "first steps"],
      ["own", "the bot's steps"],
      ["taken", "the reviewer's taking"],
    ]) {
      shell.addVersion(version, { "SKILL.md": text }, { name: "release" });
    }
    // The taking of the bot's copy is told against the shared copy it
    // replaced, so the bot's change is not the `before` of the one above it.
    answerPeriod(shell, {
      readAt,
      seenUpTo: readAt,
      skills: [
        activitySkill({
          skillId: "release",
          now: "taken",
          changes: [
            activityChange({
              at: at(2),
              version: "taken",
              before: "made",
              text: false,
              places: true,
            }),
            activityChange({
              at: at(5),
              version: "own",
              before: "made",
              by: byBot("Scribe"),
            }),
            activityChange({
              at: at(9),
              version: "made",
              before: null,
              kind: "created",
              by: byPerson("Dana"),
            }),
          ],
        }),
      ],
      pullRequests: [],
    });
    mountSkillsPageForPick(shell, TEAM_PICK, "admin", {});
    const user = userEvent.setup();
    const table = await openActivity(user);

    const edited = await viewRow(user, rowSaying(table, "Edited"));
    expect(within(edited).getByText("Edited · Scribe · 5m")).toBeTruthy();
    await within(edited).findByTestId("diff-patch");
    expect(diffLines()).toEqual({
      removed: ["first steps"],
      added: ["the bot's steps"],
    });
    await closeDialog(user, edited);

    // Nothing was here just before a creation: only what it made.
    const creation = await viewRow(user, rowSaying(table, "Created"));
    expect(within(creation).getByText("Created · Dana · 9m")).toBeTruthy();
    await within(creation).findByTestId("diff-patch");
    expect(diffLines()).toEqual({ removed: [], added: ["first steps"] });
  });

  it.each([
    { left: "a removal", kind: "removed", happened: "Removed" },
    {
      left: "a move to where this environment is not",
      kind: "changed",
      happened: "Applies to changed",
    },
  ] as const)(
    "View of $left shows the skill as it was and where it applied, with nothing beside it",
    async ({ kind, happened }) => {
      const shell = new SkillStoreShell();
      const { readAt, at } = clock();
      shell.addVersion(
        "lived",
        { "SKILL.md": "the steps" },
        { name: "old", places: [WHOLE_ENVIRONMENT] },
      );
      answerPeriod(shell, {
        readAt,
        seenUpTo: readAt,
        skills: [
          activitySkill({
            skillId: "old",
            now: null,
            changes: [
              // The store names no version for a change that left nothing here.
              activityChange({
                at: at(2),
                kind,
                text: false,
                places: true,
                version: null,
                before: "lived",
              }),
            ],
          }),
        ],
        pullRequests: [],
      });
      mountSkillsPageForPick(shell, TEAM_PICK, "admin", {});
      const user = userEvent.setup();

      const table = await openActivity(user);
      const dialog = await viewRow(user, rowSaying(table, happened));

      expect(await within(dialog).findByText("the steps")).toBeTruthy();
      expect(within(dialog).getByText("All of traycerai")).toBeTruthy();
      expect(within(dialog).queryByTestId("diff-patch")).toBeNull();
    },
  );

  it("offers no View of a change from a server that does not say what it made", async () => {
    const shell = new SkillStoreShell();
    const { readAt, at } = clock();
    // Left out of the answer, which is not the null of a change that left
    // nothing of the skill here.
    function unsaid<Change extends object>(change: Change) {
      return { ...change, version: undefined };
    }
    answerPeriod(shell, {
      readAt,
      seenUpTo: readAt,
      skills: [
        activitySkill({
          skillId: "edited",
          changes: [unsaid(activityChange({ at: at(1) }))],
        }),
        activitySkill({
          skillId: "removed",
          changes: [unsaid(activityChange({ at: at(2), kind: "removed" }))],
        }),
        activitySkill({
          skillId: "moved",
          changes: [
            unsaid(activityChange({ at: at(3), text: false, places: true })),
          ],
        }),
      ],
      pullRequests: [],
    });
    mountSkillsPageForPick(shell, TEAM_PICK, "admin", {});

    const table = await openActivity(userEvent.setup());

    expect(happenedIn(table)).toEqual([
      "Edited",
      "Removed",
      "Applies to changed",
    ]);
    expect(within(table).queryByRole("button", { name: "View" })).toBeNull();
  });

  it("View shows the old and new chips when only where a skill applies changed", async () => {
    const shell = new SkillStoreShell();
    const { readAt, at } = clock();
    shell.addVersion(
      "was",
      { "SKILL.md": "same steps" },
      { name: "deploys", places: [WHOLE_ENVIRONMENT] },
    );
    shell.addVersion(
      "moved",
      { "SKILL.md": "same steps" },
      { name: "deploys", places: [RELEASE_BOT] },
    );
    answerPeriod(shell, {
      readAt,
      seenUpTo: readAt,
      skills: [
        activitySkill({
          skillId: "deploys",
          owner: TEAM_OWNER,
          now: "moved",
          places: [RELEASE_BOT],
          changes: [
            activityChange({
              at: at(4),
              version: "moved",
              before: "was",
              text: false,
              places: true,
            }),
          ],
        }),
      ],
      pullRequests: [],
    });
    mountSkillsPageForPick(shell, TEAM_PICK, "admin", {});
    const user = userEvent.setup();

    const table = await openActivity(user);
    const dialog = await viewRow(user, rowSaying(table, "Applies to changed"));

    expect(await within(dialog).findByText("No file changes.")).toBeTruthy();
    expect(within(dialog).getByText("All of traycerai")).toBeTruthy();
    expect(within(dialog).getByText("Only Release bot")).toBeTruthy();
  });

  it("does not link a removed skill that an older Skills listing still holds", async () => {
    const shell = new SkillStoreShell();
    const { readAt, at } = clock();
    shell.addVersion("lived", { "SKILL.md": "steps" }, { name: "migrations" });
    answerPeriod(shell, {
      readAt,
      seenUpTo: readAt,
      skills: [
        activitySkill({
          skillId: "migrations",
          now: null,
          changes: [
            activityChange({ at: at(2), kind: "removed", before: "lived" }),
            activityChange({ at: at(9), before: "lived" }),
          ],
        }),
      ],
      pullRequests: [],
    });
    // A list read before the removal still holds the skill.
    shell.skills = [skillOn(TEAM_OWNER, "migrations", [WHOLE_ENVIRONMENT])];
    mountSkillsPageForPick(shell, TEAM_PICK, "admin", {});
    const user = userEvent.setup();

    const table = await openActivity(user);

    expect(
      within(table).queryByRole("button", { name: "migrations" }),
    ).toBeNull();
    const dialog = await viewRow(user, rowSaying(table, "Removed"));
    expect(
      within(dialog).queryByRole("button", { name: "Open skill" }),
    ).toBeNull();
  });

  it("takes Open skill away from an open View when a later answer says the skill was removed", async () => {
    const shell = new SkillStoreShell();
    const { readAt, at } = clock();
    shell.addVersion(
      "was",
      { "SKILL.md": "old steps" },
      { name: "migrations" },
    );
    shell.addVersion(
      "after",
      { "SKILL.md": "new steps" },
      { name: "migrations" },
    );
    const edited = activityChange({ at: at(5), before: "was" });
    answerPeriod(shell, {
      readAt,
      seenUpTo: readAt,
      skills: [
        activitySkill({
          skillId: "migrations",
          now: "after",
          changes: [edited],
        }),
      ],
      pullRequests: [],
    });
    // The list keeps the skill throughout, as one read before the removal would.
    shell.skills = [skillOn(TEAM_OWNER, "migrations", [WHOLE_ENVIRONMENT])];
    mountSkillsPageForPick(shell, TEAM_PICK, "admin", {});
    const user = userEvent.setup();

    const table = await openActivity(user);
    const dialog = await viewRow(user, rowSaying(table, "Edited"));
    expect(
      within(dialog).getByRole("button", { name: "Open skill" }),
    ).toBeTruthy();

    answerPeriod(shell, {
      readAt,
      seenUpTo: readAt,
      skills: [
        activitySkill({
          skillId: "migrations",
          now: null,
          changes: [
            activityChange({ at: at(1), kind: "removed", before: "after" }),
            edited,
          ],
        }),
      ],
      pullRequests: [],
    });
    fireEvent.focus(window);

    await waitFor(() => {
      expect(
        within(dialog).queryByRole("button", { name: "Open skill" }),
      ).toBeNull();
    });
    expect(screen.getByRole("dialog")).toBe(dialog);
  });

  it("clears every dot on Mark all read, and the label's", async () => {
    const shell = new SkillStoreShell();
    const { readAt, at } = clock();
    answerPeriod(shell, {
      readAt,
      seenUpTo: at(15),
      skills: [
        activitySkill({
          skillId: "checks",
          changes: [activityChange({ at: at(2) })],
        }),
      ],
      pullRequests: [
        pullRequestEvent({
          at: at(3),
          kind: "raised",
          number: 7,
          skillId: null,
          name: "deploys",
          by: byBot("Scribe"),
        }),
      ],
    });
    mountSkillsPageForPick(shell, TEAM_PICK, "admin", {});
    const user = userEvent.setup();

    const table = await openActivity(user);
    expect(rowsOf(table).map((each) => readRow(each).isNew)).toEqual([
      true,
      true,
    ]);
    await waitFor(() => {
      expect(
        shell.callsTo("seen").some((call) => call.body.upTo === readAt),
      ).toBe(true);
    });

    const mark = screen.getByRole("button", { name: "Mark all read" });
    expect((mark as HTMLButtonElement).disabled).toBe(false);
    await user.click(mark);
    await waitFor(() => {
      expect(screen.queryByText(NEW_WORDS)).toBeNull();
      expect((mark as HTMLButtonElement).disabled).toBe(true);
    });
    await user.click(screen.getByRole("tab", { name: /^Skills/ }));
    await waitFor(() => {
      expect(
        screen.queryByText("New changes since you last looked"),
      ).toBeNull();
    });
  });

  it("keeps the dots and says so when Mark all read fails", async () => {
    const shell = new SkillStoreShell();
    const { readAt, at } = clock();
    answerPeriod(shell, {
      readAt,
      seenUpTo: at(15),
      skills: [
        activitySkill({
          skillId: "checks",
          changes: [activityChange({ at: at(2), by: byBot("Scribe") })],
        }),
      ],
      pullRequests: [],
    });
    mountSkillsPageForPick(shell, TEAM_PICK, "admin", {});
    const user = userEvent.setup();

    await openActivity(user);
    await waitFor(() => {
      expect(
        shell.callsTo("seen").some((call) => call.body.upTo === readAt),
      ).toBe(true);
    });
    const marksBefore = shell.callsTo("seen").length;
    shell.failing.set("seen", { kind: "no_response" });

    await user.click(screen.getByRole("button", { name: "Mark all read" }));

    expect(
      await screen.findByText("Couldn't mark these changes as read."),
    ).toBeTruthy();
    expect(shell.callsTo("seen")).toHaveLength(marksBefore + 1);
    expect(screen.getByText(NEW_WORDS)).toBeTruthy();
    const mark = screen.getByRole("button", { name: "Mark all read" });
    expect((mark as HTMLButtonElement).disabled).toBe(false);
  });

  it("shows no dots for what was already shown when Activity is opened again", async () => {
    const shell = new SkillStoreShell();
    const { readAt, at } = clock();
    answerPeriod(shell, {
      readAt,
      seenUpTo: at(15),
      skills: [
        activitySkill({
          skillId: "checks",
          changes: [activityChange({ at: at(2), by: byBot("Scribe") })],
        }),
      ],
      pullRequests: [],
    });
    mountSkillsPageForPick(shell, TEAM_PICK, "admin", {});
    const user = userEvent.setup();

    await openActivity(user);
    expect(screen.getByText(NEW_WORDS)).toBeTruthy();
    await waitFor(() => {
      expect(postedSeen(shell, ENVIRONMENT_ID)).toBe(true);
    });

    await user.click(screen.getByRole("tab", { name: /^Skills/ }));
    const table = await openActivity(user);
    expect(rowsOf(table).map((each) => readRow(each).isNew)).toEqual([false]);
  });

  it("says there were no changes, in the period's own words", async () => {
    const shell = new SkillStoreShell();
    mountSkillsPageForPick(shell, TEAM_PICK, "admin", {});
    const user = userEvent.setup();

    await user.click(await screen.findByRole("tab", { name: /^Activity/ }));
    expect(
      await screen.findByText("No changes in the last 7 days."),
    ).toBeTruthy();
    await choosePeriod(user, "Last hour");
    expect(
      await screen.findByText("No changes in the last hour."),
    ).toBeTruthy();
  });

  it("keeps the rows when a refresh fails and says so above them, until Retry reads them", async () => {
    const shell = new SkillStoreShell();
    const { readAt, at } = clock();
    answerPeriod(shell, {
      readAt,
      seenUpTo: readAt,
      skills: [
        activitySkill({
          skillId: "notes",
          changes: [activityChange({ at: at(5) })],
        }),
      ],
      pullRequests: [],
    });
    mountSkillsPageForPick(shell, TEAM_PICK, "admin", {});
    const user = userEvent.setup();
    const table = await openActivity(user);

    shell.failing.set("activity", { kind: "no_response" });
    fireEvent.focus(window);
    const failure = await screen.findByText(
      "Couldn't read traycerai's skills.",
    );

    expect(table.isConnected).toBe(true);
    expect(rowsOf(table).map((each) => readRow(each).name)).toEqual(["notes"]);
    expect(
      failure.compareDocumentPosition(table) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).not.toBe(0);

    shell.failing.delete("activity");
    await user.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => {
      expect(
        screen.queryByText("Couldn't read traycerai's skills."),
      ).toBeNull();
    });
  });

  it("leaves out a change that is still waiting", async () => {
    const shell = new SkillStoreShell();
    const { readAt, at } = clock();
    // A waiting change is on the list and not yet in the activity answer, and
    // Activity grows no row for it.
    shell.skills = [
      withWaiting(
        skillOn(TEAM_OWNER, "pending", [WHOLE_ENVIRONMENT]),
        "pending-w",
        5,
      ),
      skillOn(TEAM_OWNER, "migrations", [WHOLE_ENVIRONMENT]),
    ];
    answerPeriod(shell, {
      readAt,
      seenUpTo: readAt,
      skills: [
        activitySkill({
          skillId: "migrations",
          changes: [activityChange({ at: at(6) })],
        }),
      ],
      pullRequests: [],
    });
    mountSkillsPageForPick(shell, TEAM_PICK, "admin", {});
    const user = userEvent.setup();

    const table = await openActivity(user);

    expect(rowsOf(table).map((each) => readRow(each).name)).toEqual([
      "migrations",
    ]);
  });
});

describe("Activity's runs of saves", () => {
  const scribe = byBotChat("chat-scribe", "Scribe", null);

  it("joins the saves one bot or person made of a skill in a day into one row at the newest one's time, which a creation can start", async () => {
    const dana = byPerson("Dana");
    const table = await openSeenActivity(new SkillStoreShell(), {
      skills: [
        activitySkill({
          skillId: "notes",
          changes: [
            activityChange({ at: today(11, 30), by: scribe }),
            activityChange({ at: today(11, 10), by: scribe }),
            activityChange({ at: today(11, 0), by: scribe }),
          ],
        }),
        // Another skill's row lies between a run's saves without ending it.
        activitySkill({
          skillId: "between",
          changes: [activityChange({ at: today(11, 20), by: scribe })],
        }),
        activitySkill({
          skillId: "checks",
          changes: [
            activityChange({ at: today(10, 50), by: dana }),
            activityChange({
              at: today(10, 40),
              by: dana,
              kind: "created",
              before: null,
            }),
          ],
        }),
      ],
      decisions: [],
    });

    expect(
      rowsOf(table)
        .map(readRow)
        .map(({ name, happened, who }) => [name, happened, who]),
    ).toEqual([
      ["notes", "Edited 3 times", "Scribe"],
      ["between", "Edited", "Scribe"],
      ["checks", "Created and edited", "Dana"],
    ]);
  });

  it("gives a run one dot when any of its saves is new to the reader", async () => {
    const shell = new SkillStoreShell();
    const saves = (skillId: string, hour: number, newestMine: boolean) =>
      activitySkill({
        skillId,
        changes: [
          activityChange({
            at: today(hour, 30),
            by: scribe,
            mine: newestMine,
          }),
          activityChange({ at: today(hour, 10), by: scribe }),
        ],
      });
    answerPeriod(shell, {
      readAt: Date.now(),
      seenUpTo: today(10, 0),
      // Only the older save of `half` is new to the reader.
      skills: [saves("half", 11, true), saves("seen", 9, false)],
      pullRequests: [],
    });
    mountSkillsPageForPick(shell, TEAM_PICK, "admin", {});

    const table = await openActivity(userEvent.setup());

    expect(
      rowsOf(table)
        .map(readRow)
        .map(({ name, happened, isNew }) => [name, happened, isNew]),
    ).toEqual([
      ["half", "Edited 2 times", true],
      ["seen", "Edited 2 times", false],
    ]);
  });

  it("compares the skill before a run's first save with what its last one made, also when part of the run was seen", async () => {
    const shell = new SkillStoreShell();
    const texts = ["no steps", "one step", "two steps", "three steps"];
    texts.forEach((text, index) =>
      shell.addVersion(`v${String(index)}`, { "SKILL.md": `${text}\n` }, {}),
    );
    const save = (to: number) =>
      activityChange({
        at: today(11, to * 10),
        by: scribe,
        before: `v${String(to - 1)}`,
        version: `v${String(to)}`,
      });
    answerPeriod(shell, {
      readAt: Date.now(),
      seenUpTo: today(11, 15),
      skills: [
        activitySkill({
          skillId: "notes",
          changes: [save(3), save(2), save(1)],
        }),
      ],
      pullRequests: [],
    });
    mountSkillsPageForPick(shell, TEAM_PICK, "admin", {});
    const user = userEvent.setup();
    const table = await openActivity(user);

    const dialog = await viewRow(user, rowSaying(table, "Edited 3 times"));

    await waitFor(() => {
      expect(diffLines()).toEqual({
        removed: ["no steps"],
        added: ["three steps"],
      });
    });
    expect(within(dialog).getByText(/Edited 3 times/)).toBeTruthy();
  });

  it.each([
    {
      what: "somebody else's edit",
      between: { by: byPerson("Dana") },
      says: "Edited",
    },
    {
      what: "a change of where it applies",
      between: { by: scribe, text: false, places: true },
      says: "Applies to changed",
    },
    {
      what: "a save that edits and moves",
      between: { by: scribe, places: true },
      says: "Edited · Applies to changed",
    },
    {
      what: "a removal",
      between: { by: scribe, kind: "removed" as const },
      says: "Removed",
    },
    {
      what: "a restore",
      between: { by: scribe, kind: "restored" as const },
      says: "Restored",
    },
  ])("ends a run at $what", async ({ between, says }) => {
    const table = await openSeenActivity(new SkillStoreShell(), {
      skills: [
        activitySkill({
          skillId: "notes",
          changes: [
            activityChange({ at: today(11, 30), by: scribe }),
            activityChange({ at: today(11, 15), ...between }),
            activityChange({ at: today(11, 0), by: scribe }),
          ],
        }),
      ],
      decisions: [],
    });

    expect(happenedIn(table)).toEqual(["Edited", says, "Edited"]);
  });

  it("ends a run at a new day in the reader's own time", async () => {
    // Away from UTC, where the two saves fall on one day.
    vi.stubEnv("TZ", "Asia/Kolkata");
    const table = await openSeenActivity(new SkillStoreShell(), {
      skills: [
        activitySkill({
          skillId: "notes",
          changes: [
            activityChange({ at: today(0, 1), by: scribe }),
            activityChange({ at: today(-1, 59), by: scribe }),
          ],
        }),
      ],
      decisions: [],
    });

    expect(happenedIn(table)).toEqual(["Edited", "Edited"]);
    vi.unstubAllEnvs();
  });

  it.each([
    {
      whose: "two people of one name",
      later: "https://example.invalid/alex-two.png",
      says: ["Edited", "Edited"],
    },
    {
      whose: "one person",
      later: "https://example.invalid/alex-one.png",
      says: ["Edited 2 times"],
    },
  ])(
    "joins the saves under one name only where the picture is the same: $whose",
    async ({ later, says }) => {
      const alex = (avatarUrl: string) => ({ ...byPerson("Alex"), avatarUrl });
      const table = await openSeenActivity(new SkillStoreShell(), {
        skills: [
          activitySkill({
            skillId: "notes",
            changes: [
              activityChange({ at: today(11, 10), by: alex(later) }),
              activityChange({
                at: today(11, 0),
                by: alex("https://example.invalid/alex-one.png"),
              }),
            ],
          }),
        ],
        decisions: [],
      });

      expect(happenedIn(table)).toEqual(says);
    },
  );

  it.each([
    {
      what: "a repository's updates",
      by: bySource("acme/skills"),
      says: "Updated from acme/skills",
    },
    {
      what: "the saves of a bot the reader can't open",
      by: byBotChat("chat-hidden", null, null),
      says: "Edited",
    },
    {
      what: "the saves of a worker the reader can't open",
      by: byAgent({ chatId: "chat-hidden", name: null }),
      says: "Edited",
    },
  ])("never joins $what", async ({ by, says }) => {
    const table = await openSeenActivity(new SkillStoreShell(), {
      skills: [
        activitySkill({
          skillId: "notes",
          changes: [
            activityChange({ at: today(11, 10), by }),
            activityChange({ at: today(11, 0), by }),
          ],
        }),
      ],
      decisions: [],
    });

    expect(happenedIn(table)).toEqual([says, says]);
  });

  it.each([
    {
      on: "the same skill",
      skillId: "notes",
      saves: ["Edited", "Edited 2 times"],
    },
    { on: "another skill", skillId: "guide", saves: ["Edited 3 times"] },
  ])("ends a run at a decision on $on only", async ({ skillId, saves }) => {
    const table = await openSeenActivity(new SkillStoreShell(), {
      skills: [
        activitySkill({
          skillId: "notes",
          changes: [
            activityChange({ at: today(11, 20), by: scribe }),
            activityChange({ at: today(11, 10), by: scribe }),
            activityChange({ at: today(11, 0), by: scribe }),
          ],
        }),
      ],
      decisions: [
        skillDecision({
          at: today(11, 15),
          kind: "change",
          outcome: "declined",
          skillId,
        }),
      ],
    });

    expect(
      happenedIn(table).filter((happened) => happened !== "Change declined"),
    ).toEqual(saves);
  });
});

describe("Activity's rows for what admins decided", () => {
  const scout = byBotChat("chat-scout", "Scout", null);

  it("shows an accepted change once, under the admin, and keeps the row of one that was in use already", async () => {
    const acceptance = { kind: "change", outcome: "accepted" } as const;
    const table = await openSeenActivity(new SkillStoreShell(), {
      skills: [
        activitySkill({
          skillId: "notes",
          changes: [activityChange({ at: today(11, 30), by: scout })],
        }),
        activitySkill({
          skillId: "guide",
          changes: [activityChange({ at: today(10, 0), by: scout })],
        }),
      ],
      decisions: [
        // It took effect as it was accepted: one moment, one row.
        skillDecision({
          ...acceptance,
          at: today(11, 30),
          skillId: "notes",
        }),
        // It was saved, and in use here, before an admin accepted it.
        skillDecision({
          ...acceptance,
          at: today(11, 0),
          skillId: "guide",
        }),
      ],
    });

    expect(
      rowsOf(table)
        .map(readRow)
        .map(({ name, happened, who }) => [name, happened, who]),
    ).toEqual([
      ["notes", "Change accepted", "Ada"],
      ["guide", "Change accepted", "Ada"],
      ["guide", "Edited", "Scout"],
    ]);
  });

  it("says each kind of change accepted or declined, and an accepted update by its repository", async () => {
    const decided = [
      ["new", "accepted", "New skill accepted"],
      ["new", "declined", "New skill declined"],
      ["change", "accepted", "Change accepted"],
      ["change", "declined", "Change declined"],
      ["removal", "accepted", "Removal accepted"],
      ["removal", "declined", "Removal declined"],
      ["restore", "accepted", "Restore accepted"],
      ["restore", "declined", "Restore declined"],
      ["update", "accepted", "Updated from acme/skills"],
      ["update", "declined", "Update declined"],
    ] as const;

    const table = await openSeenActivity(new SkillStoreShell(), {
      skills: [],
      decisions: decided.map(([kind, outcome], index) =>
        skillDecision({
          at: today(11, 30 - index),
          kind,
          outcome,
          skillId: `skill-${String(index)}`,
          askedBy: kind === "update" ? bySource("acme/skills") : scout,
        }),
      ),
    });

    expect(happenedIn(table)).toEqual(decided.map(([, , words]) => words));
  });

  it.each([
    { from: "a bot they can open", askedBy: scout, asked: "Scout" },
    { from: "a bot they cannot", askedBy: byBot(null), asked: "a bot" },
    {
      from: "a person without a name",
      askedBy: { person: null, bot: null },
      asked: "someone",
    },
  ])(
    "names the admin even when their agent carried the decision, and says on hover whose change it was: $from",
    async ({ askedBy, asked }) => {
      const table = await openSeenActivity(new SkillStoreShell(), {
        skills: [],
        decisions: [
          skillDecision({
            at: today(11, 0),
            kind: "change",
            outcome: "accepted",
            skillId: "notes",
            by: { ...byAgent({ name: "Reviewer" }), person: "Ada" },
            askedBy,
          }),
        ],
      });
      const [row] = rowsOf(table);

      expect(readRow(row).who).toBe("Ada");
      expect(tooltipTextNear(within(row).getByText("Ada"))).toBe(
        `Change from ${asked} · Accepted by Ada`,
      );
    },
  );

  it("shows an accepted change before and after, a declined one before beside declined, an accepted removal as the skill was, and nothing for a declined one", async () => {
    const shell = new SkillStoreShell();
    const { readAt, at } = clock();
    for (const [version, text] of [
      ["n0", "old notes"],
      ["n1", "new notes"],
      ["g0", "kept guide"],
      ["g1", "declined guide"],
      ["r0", "the steps"],
    ]) {
      shell.addVersion(version, { "SKILL.md": `${text}\n` }, {});
    }
    answerPeriod(shell, {
      readAt,
      seenUpTo: readAt,
      skills: [],
      decisions: [
        skillDecision({
          at: at(5),
          kind: "change",
          outcome: "accepted",
          skillId: "notes",
          before: "n0",
          version: "n1",
          askedBy: scout,
        }),
        skillDecision({
          at: at(6),
          kind: "change",
          outcome: "declined",
          skillId: "guide",
          before: "g0",
          version: "g1",
          askedBy: scout,
        }),
        skillDecision({
          at: at(7),
          kind: "removal",
          outcome: "accepted",
          skillId: "runbook",
          before: "r0",
        }),
        skillDecision({
          at: at(8),
          kind: "removal",
          outcome: "declined",
          skillId: "checks",
        }),
      ],
      pullRequests: [],
    });
    mountSkillsPageForPick(shell, TEAM_PICK, "admin", {});
    const user = userEvent.setup();
    const table = await openActivity(user);
    const [accepted, declined, removed, kept] = rowsOf(table);

    const change = await viewRow(user, accepted);
    await waitFor(() => {
      expect(diffLines()).toEqual({
        removed: ["old notes"],
        added: ["new notes"],
      });
    });
    expect(within(change).getByText("Before")).toBeTruthy();
    expect(within(change).getByText("This version")).toBeTruthy();
    await closeDialog(user, change);

    const refused = await viewRow(user, declined);
    await waitFor(() => {
      expect(diffLines()).toEqual({
        removed: ["kept guide"],
        added: ["declined guide"],
      });
    });
    expect(within(refused).getByText("Before")).toBeTruthy();
    expect(within(refused).getByText("Declined")).toBeTruthy();
    expect(
      within(refused).getByText("Change from Scout · Declined by Ada · 6m"),
    ).toBeTruthy();
    await closeDialog(user, refused);

    const gone = await viewRow(user, removed);
    expect(await within(gone).findByText("the steps")).toBeTruthy();
    expect(within(gone).getByText("All of Acme")).toBeTruthy();
    expect(within(gone).queryByTestId("diff-patch")).toBeNull();
    await closeDialog(user, gone);

    expect(within(kept).queryByRole("button", { name: "View" })).toBeNull();
  });

  it.each([
    { whose: "their own", mine: true, isNew: false },
    { whose: "somebody else's", mine: false, isNew: true },
  ])(
    "dots a decision only when it is not the reader's: $whose, on its row and on the label",
    async ({ mine, isNew }) => {
      const shell = new SkillStoreShell();
      const { readAt, at } = clock();
      answerPeriod(shell, {
        readAt,
        seenUpTo: at(60),
        // The reader made the change by hand, so its own row would have no dot.
        skills: [
          activitySkill({
            skillId: "notes",
            changes: [
              activityChange({ at: at(30), by: byPerson("Me"), mine: true }),
            ],
          }),
        ],
        decisions: [
          skillDecision({
            at: at(30),
            kind: "change",
            outcome: "accepted",
            skillId: "notes",
            mine,
          }),
        ],
        pullRequests: [],
      });
      const release = shell.hold("activity");
      const { harness } = mountSkillsPageForPick(shell, TEAM_PICK, "admin", {});
      const labelRead = skillStoreQueryKeys.activity(
        SIGNED_IN_USER,
        ENVIRONMENT_ID,
        SINCE_SEEN,
      );
      await screen.findByRole("tab", { name: /^Activity/ });
      await act(async () => {
        release();
        await whenQueryState(harness, labelRead, () => {
          const state = harness.queryClient.getQueryState(labelRead);
          return state?.status === "success" && state.fetchStatus === "idle";
        });
        await new Promise<void>((resolve) => notifyManager.schedule(resolve));
      });
      expect(
        screen.queryByText("New changes since you last looked") !== null,
      ).toBe(isNew);

      const table = await openActivity(userEvent.setup());

      expect(
        rowsOf(table)
          .map(readRow)
          .map((row) => [row.happened, row.isNew]),
      ).toEqual([["Change accepted", isNew]]);
    },
  );

  it("gives every decision its own row, also several at one moment or on one request, beside the change none of them accepted", async () => {
    const moment = today(11, 0);
    const decline = {
      at: moment,
      kind: "change",
      outcome: "declined",
      skillId: "notes",
    } as const;

    const table = await openSeenActivity(new SkillStoreShell(), {
      skills: [
        activitySkill({
          skillId: "notes",
          changes: [activityChange({ at: moment, by: scout })],
        }),
      ],
      decisions: [
        skillDecision({ ...decline, request: "first" }),
        skillDecision({ ...decline, request: "second" }),
        // A declined update can wait again and be declined once more.
        skillDecision({ ...decline, request: "first", at: today(9, 0) }),
      ],
    });

    expect(happenedIn(table).toSorted()).toEqual([
      "Change declined",
      "Change declined",
      "Change declined",
      "Edited",
    ]);
  });

  it("gives two rows when one of two changes is accepted, the declined one headed beside what it was decided against", async () => {
    const shell = new SkillStoreShell();
    shell.addVersion("n0", { "SKILL.md": "old notes\n" }, {});
    shell.addVersion("n2", { "SKILL.md": "the other wording\n" }, {});
    const moment = today(11, 0);
    const request = {
      at: moment,
      kind: "change",
      skillId: "notes",
      before: "n0",
    } as const;
    answerPeriod(shell, {
      readAt: Date.now(),
      seenUpTo: Date.now(),
      skills: [
        activitySkill({
          skillId: "notes",
          changes: [activityChange({ at: moment, by: scout })],
        }),
      ],
      decisions: [
        skillDecision({
          ...request,
          outcome: "accepted",
          request: "n1",
          version: "n1",
        }),
        skillDecision({
          ...request,
          outcome: "declined",
          request: "n2",
          version: "n2",
        }),
      ],
      pullRequests: [],
    });
    mountSkillsPageForPick(shell, TEAM_PICK, "admin", {});
    const user = userEvent.setup();
    const table = await openActivity(user);

    expect(happenedIn(table)).toEqual(["Change accepted", "Change declined"]);
    const dialog = await viewRow(user, rowSaying(table, "Change declined"));
    await waitFor(() => {
      expect(diffLines()).toEqual({
        removed: ["old notes"],
        added: ["the other wording"],
      });
    });
    expect(within(dialog).getByText("Before")).toBeTruthy();
    expect(within(dialog).getByText("Declined")).toBeTruthy();
  });
});
