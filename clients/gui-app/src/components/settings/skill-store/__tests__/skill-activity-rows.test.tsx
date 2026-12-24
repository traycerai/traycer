import "../../../../../__tests__/test-browser-apis";
import { notifyManager } from "@tanstack/react-query";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { tooltipTextNear } from "@/components/ui/__tests__/tooltip-probe";
import { skillStoreQueryKeys } from "@/lib/query-keys";
import { SINCE_SEEN } from "@/lib/skill-store/skill-activity";
import {
  OWN_LOOK,
  mascotMarkup,
} from "@/components/task-bots/__tests__/chat-mark-fixture";
import { TEAM_PICK } from "./skill-list-world";
import {
  ENVIRONMENT_ID,
  SIGNED_IN_USER,
  SkillStoreShell,
  byAgent,
  activityChange,
  activitySkill,
  byBot,
  byBotChat,
  byWorkerOf,
  byPerson,
  bySource,
  diffLines,
  mountSkillsPageForPick,
  pullRequestEvent,
  skillDecision,
  spriteIn,
  unmountSkillsPage,
  whenQueryState,
} from "./skill-store-test-support";
import {
  clock,
  answerPeriod,
  openActivity,
  rowsOf,
  happenedIn,
  readRow,
  rowSaying,
  viewRow,
  closeDialog,
} from "./skill-activity-test-support";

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

  it("joins a bot's own saves with its workers' into one run, and the saves of workers with no known bot by their task", async () => {
    const workerOfScribe = (chatId: string) => byWorkerOf(scribe, { chatId });
    // The two tasks share a title, and are still two tasks.
    const underNoBot = (taskId: string, chatId: string) =>
      byAgent({
        botChatId: null,
        botName: null,
        taskName: "Release 2.1",
        taskId,
        chatId,
      });
    const table = await openSeenActivity(new SkillStoreShell(), {
      skills: [
        activitySkill({
          skillId: "notes",
          changes: [
            activityChange({ at: today(11, 30), by: workerOfScribe("chat-a") }),
            activityChange({ at: today(11, 20), by: scribe }),
            activityChange({ at: today(11, 10), by: workerOfScribe("chat-b") }),
          ],
        }),
        activitySkill({
          skillId: "guide",
          changes: [
            activityChange({
              at: today(10, 50),
              by: underNoBot("task-1", "chat-a"),
            }),
            activityChange({
              at: today(10, 40),
              by: underNoBot("task-1", "chat-b"),
            }),
          ],
        }),
        activitySkill({
          skillId: "checks",
          changes: [
            activityChange({
              at: today(10, 30),
              by: underNoBot("task-1", "chat-a"),
            }),
            activityChange({
              at: today(10, 20),
              by: underNoBot("task-2", "chat-b"),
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
      ["guide", "Edited 2 times", "Release 2.1"],
      ["checks", "Edited", "Release 2.1"],
      ["checks", "Edited", "Release 2.1"],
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
      what: "the saves of a worker whose bot the reader can't open",
      by: byAgent({ botName: null }),
      says: "Edited",
    },
    {
      what: "the saves of a worker with no known bot in a task the reader can't open",
      by: byAgent({ botChatId: null, botName: null, taskName: null }),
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
      happenedIn(table).filter(
        (happened) => happened !== "Change declined from Scout",
      ),
    ).toEqual(saves);
  });
});

describe("who Activity says made a thread's or a worker's change", () => {
  it("names its bot, or its task where no bot is known, in Who with that sign, after what an admin decided, and on a pull request", async () => {
    const releaseBot = byBotChat("chat-release", "Release bot", OWN_LOOK);
    const scribeWorker = byAgent({});
    const shell = new SkillStoreShell();
    answerPeriod(shell, {
      readAt: Date.now(),
      seenUpTo: Date.now(),
      skills: [
        activitySkill({
          skillId: "by-worker",
          changes: [
            activityChange({
              at: today(11, 30),
              by: byWorkerOf(releaseBot, {}),
            }),
          ],
        }),
        activitySkill({
          skillId: "by-loose-worker",
          changes: [
            activityChange({
              at: today(11, 20),
              by: byAgent({
                botChatId: null,
                botName: null,
                taskName: "Release 2.1",
              }),
            }),
          ],
        }),
      ],
      decisions: [
        skillDecision({
          at: today(11, 10),
          kind: "change",
          outcome: "accepted",
          skillId: "decided",
          askedBy: scribeWorker,
        }),
      ],
      pullRequests: [
        pullRequestEvent({
          at: today(11, 0),
          kind: "raised",
          number: 7,
          skillId: null,
          name: "proposed",
          by: scribeWorker,
        }),
      ],
    });
    mountSkillsPageForPick(shell, TEAM_PICK, "admin", {});

    const table = await openActivity(userEvent.setup());

    const rows = rowsOf(table);
    expect(
      rows.map(readRow).map(({ name, happened, who }) => [name, happened, who]),
    ).toEqual([
      ["by-worker", "Edited", "Release bot"],
      ["by-loose-worker", "Edited", "Release 2.1"],
      ["decided", "Change accepted from Scribe", "Ada"],
      ["proposed", "Pull request #7 raised", "Proposed by Scribe"],
    ]);
    const [worker, loose] = rows.map(
      (each) => within(each).getAllByRole("cell")[2],
    );
    expect(spriteIn(worker, "chat-release")).toBe(
      mascotMarkup("chat-release", OWN_LOOK, "xs"),
    );
    expect(loose.querySelector(".lucide-layers")).not.toBeNull();
    expect(loose.querySelector(".lucide-bot")).toBeNull();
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
      ["notes", "Change accepted from Scout", "Ada"],
      ["guide", "Change accepted from Scout", "Ada"],
      ["guide", "Edited", "Scout"],
    ]);
  });

  it("says each kind of change accepted or declined and whose it was, and an accepted update by its repository alone", async () => {
    const decided = [
      ["new", "accepted", "New skill accepted from Scout"],
      ["new", "declined", "New skill declined from Scout"],
      ["change", "accepted", "Change accepted from Scout"],
      ["change", "declined", "Change declined from Scout"],
      ["removal", "accepted", "Removal accepted from Scout"],
      ["removal", "declined", "Removal declined from Scout"],
      ["restore", "accepted", "Restore accepted from Scout"],
      ["restore", "declined", "Restore declined from Scout"],
      ["update", "accepted", "Updated from acme/skills"],
      ["update", "declined", "Update declined from acme/skills"],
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
      const said = `Change from ${asked} · Accepted by Ada`;
      expect(tooltipTextNear(within(row).getByText("Ada"))).toBe(said);
      expect(tooltipTextNear(within(row).getByText(`from ${asked}`))).toBe(
        said,
      );
    },
  );

  it.each([
    {
      whose: "another person's",
      askedBy: byPerson("Mo Member"),
      says: "Change accepted from Mo Member",
    },
    {
      whose: "a bot's the reader can't open",
      askedBy: byBot(null),
      says: "Change accepted from a bot",
    },
    {
      whose: "the admin's own",
      askedBy: byPerson("Ada"),
      says: "Change accepted",
    },
  ])(
    "says after what an admin decided whose change it was: $whose",
    async ({ askedBy, says }) => {
      const table = await openSeenActivity(new SkillStoreShell(), {
        skills: [],
        decisions: [
          skillDecision({
            at: today(11, 0),
            kind: "change",
            outcome: "accepted",
            skillId: "notes",
            by: byPerson("Ada"),
            askedBy,
          }),
        ],
      });

      expect(happenedIn(table)).toEqual([says]);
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
      ).toEqual([["Change accepted from Scout", isNew]]);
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
      "Change declined from Scout",
      "Change declined from Scout",
      "Change declined from Scout",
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

    expect(happenedIn(table)).toEqual([
      "Change accepted from Scout",
      "Change declined from Scout",
    ]);
    const dialog = await viewRow(
      user,
      rowSaying(table, "Change declined from Scout"),
    );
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
