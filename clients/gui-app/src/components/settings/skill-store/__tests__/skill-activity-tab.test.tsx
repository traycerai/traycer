import "../../../../../__tests__/test-browser-apis";
import { notifyManager } from "@tanstack/react-query";
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { skillStoreQueryKeys } from "@/lib/query-keys";
import { LAST_30_DAYS, SINCE_SEEN } from "@/lib/skill-store/skill-activity";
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
  WHOLE_ENVIRONMENT,
  activityChange,
  activitySkill,
  byBot,
  byBotChat,
  byPerson,
  bySource,
  byWorkerOf,
  diffLines,
  laterSave,
  mountSkillsPageForPick,
  pullRequestEvent,
  unmountSkillsPage,
  whenQueryState,
} from "./skill-store-test-support";
import {
  clock,
  answerActivity,
  openHistory,
  rowsOf,
  newIn,
  openerOf,
  outlineOf,
  happenedIn,
  partsOf,
  readRow,
  rowSaying,
  openRow,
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

/** What `readRow` reads of each row, written one line per row. */
function rowsSaying(
  lines: ReadonlyArray<
    readonly [name: string, happened: string, who: string, when: string]
  >,
) {
  return lines.map(([name, happened, who, when]) => ({
    name,
    happened,
    who,
    when,
  }));
}

describe("the History tab", () => {
  it("dots its label until it is open, and says how far back it goes", async () => {
    const shell = new SkillStoreShell();
    const { readAt, at } = clock();
    answerActivity(shell, {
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

    await screen.findByText("New changes since you last looked");
    await openHistory(userEvent.setup());

    expect(screen.queryByText("New changes since you last looked")).toBeNull();
    expect(
      screen.getByText(
        "Goes back 30 days. A deleted skill stays longer, so you can restore it.",
      ),
    ).toBeTruthy();
    expect(
      shell.callsTo("activity").map((call) => call.body.since),
    ).toContainEqual({ kind: "hours", hours: 720 });
  });

  it("dots its label when only a pull request happened since the person last looked", async () => {
    const shell = new SkillStoreShell();
    const { readAt, at } = clock();
    answerActivity(shell, {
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

  it("dots its label for the merge of a pull request the person raised by hand, and not for raising it", async () => {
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
    answerActivity(shell, {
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
    await screen.findByRole("tab", { name: /^History/ });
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

    answerActivity(shell, {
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
  });

  it("tells what later bots put on a pull request as changed, a bot's saves in a row on one day as one row, except those of a bot the reader may not open", async () => {
    const shell = new SkillStoreShell();
    const { readAt, at } = clock();
    const on = (number: number) => ({
      number,
      skillId: "deploy",
      name: `deploy-${String(number)}`,
    });
    const wren = byBotChat("chat-wren", "Wren", null);
    const scribe = byBotChat("chat-scribe", "Scribe", null);
    const hidden = byBotChat("chat-hidden", null, null);
    answerActivity(shell, {
      readAt,
      seenUpTo: at(4),
      skills: [],
      pullRequests: [],
      laterSaves: [
        laterSave({ ...on(7), at: at(2), by: byWorkerOf(wren, {}) }),
        // On another pull request, which does not end Wren's run on #7.
        laterSave({ ...on(9), at: at(3), by: scribe }),
        // Another worker of the same bot, which is the same bot's save.
        laterSave({
          ...on(7),
          at: at(5),
          by: byWorkerOf(wren, { chatId: "chat-another-worker" }),
        }),
        laterSave({ ...on(7), at: at(8), by: scribe }),
        laterSave({ ...on(7), at: at(10), by: wren }),
        laterSave({ ...on(7), at: at(12), by: hidden }),
        laterSave({ ...on(7), at: at(14), by: hidden }),
        laterSave({ ...on(7), at: at(16), by: wren }),
        // Yesterday, as the clock reads noon.
        laterSave({ ...on(7), at: at(26 * 60), by: wren }),
      ],
    });
    mountSkillsPageForPick(shell, TEAM_PICK, "admin", {});

    const table = await openHistory(userEvent.setup());

    const changed7 = "Pull request #7 changed";
    expect(rowsOf(table).map(readRow)).toEqual(
      rowsSaying([
        ["deploy-7", changed7, "Proposed by Wren", "2m"],
        ["deploy-9", "Pull request #9 changed", "Proposed by Scribe", "3m"],
        ["deploy-7", changed7, "Proposed by Scribe", "8m"],
        ["deploy-7", changed7, "Proposed by Wren", "10m"],
        ["deploy-7", changed7, "Proposed by a bot", "12m"],
        ["deploy-7", changed7, "Proposed by a bot", "14m"],
        ["deploy-7", changed7, "Proposed by Wren", "16m"],
        ["deploy-7", changed7, "Proposed by Wren", "1d"],
      ]),
    );
  });

  it("dots its label when only a later bot's change to a pull request happened since the person last looked", async () => {
    const shell = new SkillStoreShell();
    const { readAt, at } = clock();
    answerActivity(shell, {
      readAt,
      seenUpTo: at(15),
      skills: [],
      pullRequests: [],
      laterSaves: [
        laterSave({
          at: at(2),
          number: 7,
          skillId: "deploy",
          name: "deploy",
          by: byBot("Wren"),
        }),
      ],
    });
    mountSkillsPageForPick(shell, TEAM_PICK, "admin", {});

    expect(
      await screen.findByText("New changes since you last looked"),
    ).toBeTruthy();
  });

  it("is a table with a row for each thing that happened, newest first by time, each saying what that change did", async () => {
    const shell = new SkillStoreShell();
    const { readAt, at } = clock();
    answerActivity(shell, {
      readAt,
      seenUpTo: readAt,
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

    const table = await openHistory(user);

    expect(
      within(table)
        .getAllByRole("columnheader")
        .map((head) => head.textContent),
    ).toEqual(["Skill", "What happened", "Who", "When", "Restore"]);
    expect(rowsOf(table).map(readRow)).toEqual(
      rowsSaying([
        ["triage", "Restored", "Scribe", "3m"],
        ["notes", "Edited · Applies to changed", "Ada", "5m"],
        ["checks", "Applies to changed", "Scribe", "10m"],
        ["checks", "Edited", "Scribe", "20m"],
        ["checks", "Created", "Scribe", "30m"],
        ["triage", "Deleted", "Dana", "40m"],
      ]),
    );
    // Said, because a long table does not hold every row: the heads are the
    // first, and "Today" the second.
    expect(table.getAttribute("aria-rowcount")).toBe("8");
    expect(
      rowsOf(table).map((each) => each.getAttribute("aria-rowindex")),
    ).toEqual(["3", "4", "5", "6", "7", "8"]);
  });

  // `boundary` changed exactly at the seen moment 15 minutes ago.
  it.each([
    {
      when: "they looked before someone else's change",
      seenMinutesAgo: 15,
      marked: ["other"],
    },
    {
      when: "only their own came since they looked",
      seenMinutesAgo: 7,
      marked: [],
    },
    {
      when: "they never looked",
      seenMinutesAgo: null,
      marked: ["other", "boundary", "old"],
    },
  ])(
    "marks what the person has not seen, when $when",
    async ({ seenMinutesAgo, marked }) => {
      const shell = new SkillStoreShell();
      const { readAt, at } = clock();
      const changed = (skillId: string, minutes: number, mine: boolean) =>
        activitySkill({
          skillId,
          changes: [activityChange({ at: at(minutes), mine })],
        });
      answerActivity(shell, {
        readAt,
        seenUpTo: seenMinutesAgo === null ? null : at(seenMinutesAgo),
        skills: [
          changed("own", 5, true),
          changed("other", 10, false),
          changed("boundary", 15, false),
          changed("old", 30, false),
        ],
        pullRequests: [],
      });
      mountSkillsPageForPick(shell, TEAM_PICK, "admin", {});

      const table = await openHistory(userEvent.setup());

      expect(outlineOf(table)).toEqual([
        "Today 4",
        "own",
        "other",
        "boundary",
        "old",
      ]);
      expect(newIn(table)).toEqual(marked);
    },
  );

  it("leaves the rows on screen as they are, with the keyboard on one, as a newer answer adds one", async () => {
    const shell = new SkillStoreShell();
    const { readAt, at } = clock();
    const own = activitySkill({
      skillId: "own",
      changes: [activityChange({ at: at(5), mine: true })],
    });
    const old = activitySkill({
      skillId: "old",
      changes: [activityChange({ at: at(30) })],
    });
    const answer = (skills: readonly unknown[]) =>
      answerActivity(shell, {
        readAt,
        seenUpTo: at(15),
        skills,
        pullRequests: [],
      });
    answer([own, old]);
    mountSkillsPageForPick(shell, TEAM_PICK, "admin", {});
    const table = await openHistory(userEvent.setup());
    const [ownButton, oldButton] = rowsOf(table).map(openerOf);
    act(() => oldButton?.focus());

    answer([
      activitySkill({
        skillId: "theirs",
        changes: [activityChange({ at: at(2) })],
      }),
      own,
      old,
    ]);
    fireEvent.focus(window);
    await within(table).findByText("theirs");

    const [, ownNow, oldNow] = rowsOf(table).map(openerOf);
    expect(ownNow).toBe(ownButton);
    expect(oldNow).toBe(oldButton);
    expect(document.activeElement).toBe(oldButton);
  });

  it("draws who changed a skill beside their name: a person, a bot, a repository", async () => {
    const shell = new SkillStoreShell();
    const { readAt, at } = clock();
    answerActivity(shell, {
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

    const table = await openHistory(user);

    expect(rowsOf(table).map((each) => readRow(each).who)).toEqual([
      "Dana",
      "Scribe",
      "acme/skills",
      "A bot",
    ]);
    const [person, bot, repository] = rowsOf(table).map(
      (each) => partsOf(each)[2],
    );
    expect(person.querySelector(".lucide-user")).not.toBeNull();
    expect(bot.querySelector(".lucide-bot")).not.toBeNull();
    expect(repository.querySelector(".lucide-git-branch")).not.toBeNull();
  });

  it("opens what changed from a row, by its name or anywhere on it, with Open skill while Shared lists the skill", async () => {
    const shell = new SkillStoreShell();
    const { readAt, at } = clock();
    shell.skills = [skillOn(TEAM_OWNER, "checks", [WHOLE_ENVIRONMENT])];
    answerActivity(shell, {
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

    const table = await openHistory(user);
    const [listed, unlisted] = rowsOf(table);

    const unlistedBox = await openRow(user, unlisted);
    expect(
      within(unlistedBox).queryByRole("button", { name: "Open skill" }),
    ).toBeNull();
    await closeDialog(user, unlistedBox);

    act(() => openerOf(listed)?.focus());
    await user.keyboard("{Enter}");
    const listedBox = await screen.findByRole("dialog");
    await user.click(
      within(listedBox).getByRole("button", { name: "Open skill" }),
    );
    // The skill's own box, which has no Open skill.
    expect(await screen.findByRole("dialog", { name: "checks" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Open skill" })).toBeNull();
  });

  it("gives each pull request event its own row: raised, merged and closed, with who proposed it", async () => {
    const shell = new SkillStoreShell();
    const { readAt, at } = clock();
    shell.skills = [skillOn(TEAM_OWNER, "deploys", [WHOLE_ENVIRONMENT])];
    const scribe = byBot("Scribe");
    answerActivity(shell, {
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

    const table = await openHistory(user);

    expect(rowsOf(table).map(readRow)).toEqual(
      rowsSaying([
        ["deploys", "Pull request #8 closed", "Proposed by a bot", "5m"],
        ["deploys", "Pull request #7 merged", "Proposed by Scribe", "10m"],
        ["deploys", "Edited", "Scribe", "20m"],
        ["new-runbook", "Pull request #9 raised", "Proposed by Scribe", "25m"],
        ["deploys", "Pull request #7 raised", "Proposed by Scribe", "30m"],
      ]),
    );
  });

  it("opens a pull request on GitHub from its row, whose arrow says so", async () => {
    const shell = new SkillStoreShell();
    const { readAt, at } = clock();
    answerActivity(shell, {
      readAt,
      seenUpTo: readAt,
      skills: [
        activitySkill({
          skillId: "notes",
          changes: [activityChange({ at: at(9) })],
        }),
      ],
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
    await openHistory(userEvent.setup());

    // The one row with the arrow: the change beside it has none.
    fireEvent.click(screen.getByRole("img", { name: "Opens on GitHub" }));

    await waitFor(() => expect(opened).toHaveBeenCalledTimes(1));
    expect(opened).toHaveBeenCalledWith(
      "https://github.com/acme/skills/pull/7",
    );
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("opens a change's row on the skill just before it beside the version it made", async () => {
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
    answerActivity(shell, {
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
    const table = await openHistory(user);

    const edited = await openRow(user, rowSaying(table, "Edited"));
    expect(within(edited).getByText("Edited · Scribe · 5m")).toBeTruthy();
    await within(edited).findByTestId("diff-patch");
    expect(diffLines()).toEqual({
      removed: ["first steps"],
      added: ["the bot's steps"],
    });
    await closeDialog(user, edited);

    // Nothing was here just before a creation: only what it made.
    const creation = await openRow(user, rowSaying(table, "Created"));
    expect(within(creation).getByText("Created · Dana · 9m")).toBeTruthy();
    await within(creation).findByTestId("diff-patch");
    expect(diffLines()).toEqual({ removed: [], added: ["first steps"] });
  });

  it.each([
    { left: "a deletion", kind: "removed", happened: "Deleted" },
    {
      left: "a move to where this environment is not",
      kind: "changed",
      happened: "Applies to changed",
    },
  ] as const)(
    "opens $left on the skill as it was and where it applied, with nothing beside it",
    async ({ kind, happened }) => {
      const shell = new SkillStoreShell();
      const { readAt, at } = clock();
      shell.addVersion(
        "lived",
        { "SKILL.md": "the steps" },
        { name: "old", places: [WHOLE_ENVIRONMENT] },
      );
      answerActivity(shell, {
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

      const table = await openHistory(user);
      const dialog = await openRow(user, rowSaying(table, happened));

      expect(await within(dialog).findByText("the steps")).toBeTruthy();
      expect(within(dialog).getByText("All of traycerai")).toBeTruthy();
      expect(within(dialog).queryByTestId("diff-patch")).toBeNull();
    },
  );

  it("makes no button of a change from a server that does not say what it made", async () => {
    const shell = new SkillStoreShell();
    const { readAt, at } = clock();
    // Left out of the answer, which is not the null of a change that left
    // nothing of the skill here.
    function unsaid<Change extends object>(change: Change) {
      return { ...change, version: undefined };
    }
    answerActivity(shell, {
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

    const table = await openHistory(userEvent.setup());

    expect(happenedIn(table)).toEqual([
      "Edited",
      "Deleted",
      "Applies to changed",
    ]);
    expect(rowsOf(table).map(openerOf)).toEqual([null, null, null]);
  });

  it("shows the old and new chips when only where a skill applies changed", async () => {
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
    answerActivity(shell, {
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

    const table = await openHistory(user);
    const dialog = await openRow(user, rowSaying(table, "Applies to changed"));

    expect(await within(dialog).findByText("No file changes.")).toBeTruthy();
    expect(within(dialog).getByText("All of traycerai")).toBeTruthy();
    expect(within(dialog).getByText("Only Release bot")).toBeTruthy();
  });

  it("offers no Open skill for a deleted skill that an older listing still holds", async () => {
    const shell = new SkillStoreShell();
    const { readAt, at } = clock();
    shell.addVersion("lived", { "SKILL.md": "steps" }, { name: "migrations" });
    answerActivity(shell, {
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

    const table = await openHistory(user);

    const dialog = await openRow(user, rowSaying(table, "Deleted"));
    expect(
      within(dialog).queryByRole("button", { name: "Open skill" }),
    ).toBeNull();
  });

  it("takes Open skill away from an open box when a later answer says the skill was deleted", async () => {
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
    answerActivity(shell, {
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

    const table = await openHistory(user);
    const dialog = await openRow(user, rowSaying(table, "Edited"));
    expect(
      within(dialog).getByRole("button", { name: "Open skill" }),
    ).toBeTruthy();

    answerActivity(shell, {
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

  it("moves the seen moment once an answer is shown, and the next visit starts from there", async () => {
    const shell = new SkillStoreShell();
    const { readAt, at } = clock();
    answerActivity(shell, {
      readAt,
      seenUpTo: at(15),
      skills: [
        activitySkill({
          skillId: "checks",
          changes: [activityChange({ at: at(2) })],
        }),
      ],
      pullRequests: [],
    });
    const { harness } = mountSkillsPageForPick(shell, TEAM_PICK, "admin", {});
    // The app keeps an answer after its tab closes, unlike the harness.
    harness.queryClient.setQueryDefaults(
      skillStoreQueryKeys.activity(
        SIGNED_IN_USER,
        ENVIRONMENT_ID,
        LAST_30_DAYS,
      ),
      { gcTime: Number.POSITIVE_INFINITY },
    );
    const user = userEvent.setup();

    const table = await openHistory(user);
    expect(newIn(table)).toEqual(["checks"]);
    await waitFor(() => {
      expect(shell.callsTo("seen").map((call) => call.body.upTo)).toContain(
        readAt,
      );
    });

    await user.click(screen.getByRole("tab", { name: /^Shared/ }));
    const again = await openHistory(user);
    expect(rowsOf(again)).toHaveLength(1);
    expect(newIn(again)).toEqual([]);
  });

  it("keeps what is new for the whole visit, also once the server says it was seen", async () => {
    const shell = new SkillStoreShell();
    const { readAt, at } = clock();
    const checks = activitySkill({
      skillId: "checks",
      changes: [activityChange({ at: at(2) })],
    });
    const answer = (skills: readonly unknown[]) =>
      answerActivity(shell, {
        readAt,
        seenUpTo: at(15),
        skills,
        pullRequests: [],
      });
    answer([checks]);
    mountSkillsPageForPick(shell, TEAM_PICK, "admin", {});
    const table = await openHistory(userEvent.setup());
    // Once it holds the move, an answer says all of it was seen.
    await waitFor(() => {
      expect(shell.callsTo("seen")).not.toHaveLength(0);
    });

    const notes = activitySkill({
      skillId: "notes",
      changes: [activityChange({ at: at(20) })],
    });
    answer([checks, notes]);
    fireEvent.focus(window);
    await within(table).findByText("notes");

    expect(newIn(table)).toEqual(["checks"]);
  });

  it("says there were no changes", async () => {
    mountSkillsPageForPick(new SkillStoreShell(), TEAM_PICK, "admin", {});
    const user = userEvent.setup();

    await user.click(await screen.findByRole("tab", { name: /^History/ }));

    expect(
      await screen.findByText("No changes in the last 30 days."),
    ).toBeTruthy();
  });

  it("keeps the rows when a refresh fails and says so above them, until Retry reads them", async () => {
    const shell = new SkillStoreShell();
    const { readAt, at } = clock();
    answerActivity(shell, {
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
    const table = await openHistory(user);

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
    // History grows no row for it.
    shell.skills = [
      withWaiting(
        skillOn(TEAM_OWNER, "pending", [WHOLE_ENVIRONMENT]),
        "pending-w",
        5,
      ),
      skillOn(TEAM_OWNER, "migrations", [WHOLE_ENVIRONMENT]),
    ];
    answerActivity(shell, {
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

    const table = await openHistory(user);

    expect(rowsOf(table).map((each) => readRow(each).name)).toEqual([
      "migrations",
    ]);
  });
});
