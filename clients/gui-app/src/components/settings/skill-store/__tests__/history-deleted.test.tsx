import "../../../../../__tests__/test-browser-apis";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  RESTORE_NAME,
  SkillStoreShell,
  activityChange,
  activitySkill,
  answered,
  byPerson,
  deletedSkill,
  findNotice,
  listedSkill,
  mountSkillsPage,
  openPageTab,
  findListRow,
  skillDecision,
  tooltipOf,
  unmountSkillsPage,
  waitingChange,
} from "./skill-store-test-support";
import {
  answerActivity,
  clock,
  closeDialog,
  openHistory,
  openRow,
  openerOf,
  outlineOf,
  readRow,
  rowSaying,
  rowsOf,
} from "./skill-activity-test-support";

vi.mock("@/components/diff/diff-content-primitive", async () => {
  const { DiffStandIn, DiffFrameStandIn } = await import("./diff-stand-in");
  return {
    DiffContentFrame: DiffFrameStandIn,
    DiffContentPrimitive: DiffStandIn,
  };
});

const DAY = 24 * 60;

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

function restoreIn(element: HTMLElement): HTMLElement | null {
  return within(element).queryByRole("button", { name: RESTORE_NAME });
}

/** `change` as a server from before it named versions sends it: with none. */
function unversioned<Change extends object>(change: Change) {
  return { ...change, version: undefined };
}

/**
 * `notes` was deleted by Eli, restored and deleted by Dana 20 minutes ago as
 * `notes-gone`, all in the last 30 days, and v1 is what Restore brings back.
 * `named`: whether the answer names a version for that last deletion, which
 * for a removal is null.
 */
function shellWithNotesDeleted(named: boolean): SkillStoreShell {
  const shell = new SkillStoreShell();
  const { readAt, at } = clock();
  const gone = (minutes: number, person: string) =>
    activityChange({
      at: at(minutes),
      by: byPerson(person),
      kind: "removed",
      before: "v1",
    });
  answerActivity(shell, {
    readAt,
    seenUpTo: readAt,
    skills: [
      activitySkill({
        skillId: "notes",
        now: null,
        changes: [
          named ? gone(20, "Dana") : unversioned(gone(20, "Dana")),
          activityChange({
            at: at(30),
            by: byPerson("Ada"),
            kind: "restored",
            before: null,
          }),
          gone(40, "Eli"),
        ],
      }),
    ],
    pullRequests: [],
  });
  shell.addVersion("v1", { "SKILL.md": "first line\n" }, { name: "notes" });
  shell.deleted = [
    deletedSkill({
      skillId: "notes",
      deleted: { version: "notes-gone", by: byPerson("Dana"), at: at(20) },
      restore: "v1",
    }),
  ];
  restoresAt(shell, "notes");
  return shell;
}

/** A restore of `skillId` takes effect: it is listed again, and no longer deleted. */
function restoresAt(shell: SkillStoreShell, skillId: string): void {
  shell.onWrite = () => {
    shell.skills = [listedSkill({ skillId })];
    shell.deleted = [];
    return answered({ outcome: "live", skillId, version: "v3" });
  };
}

/** A skill deleted 45 days ago, which only the read of the deleted skills holds. */
function deletedLongAgo(
  skillId: string,
  fields: Partial<Parameters<typeof deletedSkill>[0]>,
) {
  return deletedSkill({
    skillId,
    deleted: {
      version: `${skillId}-gone`,
      by: byPerson("Dana"),
      at: clock().at(45 * DAY),
    },
    ...fields,
  });
}

function shellWithOldDeletion(): SkillStoreShell {
  const shell = new SkillStoreShell();
  shell.deleted = [deletedLongAgo("legacy", { restore: "legacy-v1" })];
  shell.addVersion(
    "legacy-v1",
    { "SKILL.md": "the old steps\n" },
    { name: "legacy" },
  );
  restoresAt(shell, "legacy");
  return shell;
}

/** `notes`, whose deletion an admin accepted, with a declined one before it. */
function shellWithAcceptedDeletion(): SkillStoreShell {
  const shell = new SkillStoreShell();
  const { readAt, at } = clock();
  const decided = (outcome: "accepted" | "declined", minutes: number) =>
    skillDecision({
      at: at(minutes),
      kind: "removal",
      outcome,
      skillId: "notes",
      before: "v1",
    });
  answerActivity(shell, {
    readAt,
    seenUpTo: readAt,
    skills: [],
    decisions: [decided("accepted", 10), decided("declined", 50)],
    pullRequests: [],
  });
  shell.addVersion("v1", { "SKILL.md": "first line\n" }, { name: "notes" });
  shell.deleted = [deletedSkill({ skillId: "notes", restore: "v1" })];
  restoresAt(shell, "notes");
  return shell;
}

async function openHistoryOf(
  shell: SkillStoreShell,
  role: "admin" | "editor",
): Promise<UserEvent> {
  mountSkillsPage(shell, "team", role);
  const user = userEvent.setup();
  await openHistory(user);
  return user;
}

/** The row of `name`, the first there is, once History has it. */
async function rowOf(name: string): Promise<HTMLElement> {
  await within(table()).findAllByText(name);
  const row = rowsOf(table()).find((each) => readRow(each).name === name);
  if (row === undefined) throw new Error(`no row of ${name}`);
  return row;
}

describe("a deleted skill on History", () => {
  it.each([
    {
      deletion: "in the last 30 days",
      shell: () => shellWithNotesDeleted(true),
      skillId: "notes",
      asItWas: "first line",
      base: "notes-gone",
      version: "v1",
      opensAgain: true,
    },
    {
      deletion: "from before the 30 days",
      shell: shellWithOldDeletion,
      skillId: "legacy",
      asItWas: "the old steps",
      base: "legacy-gone",
      version: "legacy-v1",
      opensAgain: false,
    },
    {
      deletion: "that an admin accepted",
      shell: shellWithAcceptedDeletion,
      skillId: "notes",
      asItWas: "first line",
      base: "notes-gone",
      version: "v1",
      opensAgain: true,
    },
    {
      deletion: "whose version an older server leaves out",
      shell: () => shellWithNotesDeleted(false),
      skillId: "notes",
      asItWas: "first line",
      base: "notes-gone",
      version: "v1",
      opensAgain: false,
    },
  ])(
    "opens a deletion $deletion on the skill as it was, and Restore there brings it back",
    async ({ shell: build, skillId, asItWas, base, version, opensAgain }) => {
      const shell = build();
      const user = await openHistoryOf(shell, "admin");
      const opener = openerOf(await rowOf(skillId));
      if (opener === null) throw new Error("the row opens nothing");
      act(() => opener.focus());
      await user.keyboard("{Enter}");
      const dialog = await screen.findByRole("dialog");
      expect(await within(dialog).findByText(asItWas)).toBeTruthy();

      const restore = within(dialog).getByRole("button", {
        name: RESTORE_NAME,
      });
      act(() => restore.focus());
      await user.keyboard("{Enter}");

      await findNotice("Restored");
      expect(shell.writes()).toEqual([
        { kind: "restore", skillId, base, version, reason: "Restored" },
      ]);
      await waitFor(() => expect(restoreIn(dialog)).toBeNull());
      // The button that had the keyboard is gone, and the box keeps it.
      expect(dialog.contains(document.activeElement)).toBe(true);
      await user.keyboard("{Escape}");
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      // Back on the row, or on History where nothing is left of it to open.
      await waitFor(() =>
        expect(document.activeElement).toBe(
          opensAgain ? opener : screen.getByRole("tabpanel"),
        ),
      );
      // The older deletion was History's only row, and goes with it.
      if (skillId === "legacy")
        expect(
          screen.getByText("No changes in the last 30 days."),
        ).toBeTruthy();
      await openPageTab("Shared");
      expect(await findListRow(skillId)).toBeTruthy();
    },
  );

  it("has a row of its own for a skill deleted before the 30 days, under its date", async () => {
    const shell = shellWithNotesDeleted(true);
    shell.deleted = [deletedLongAgo("legacy", {}), ...shell.deleted];
    await openHistoryOf(shell, "admin");
    await within(table()).findByText("legacy");

    expect(outlineOf(table())).toEqual([
      "Today 3",
      "notes",
      "notes",
      "notes",
      "Nov 5 1",
      "legacy",
    ]);
    expect(readRow(rowsOf(table())[3])).toEqual({
      name: "legacy",
      happened: "Deleted",
      who: "Dana",
      when: "Nov 5",
    });
  });

  it("offers Restore from the last deletion only, not from an earlier one", async () => {
    const user = await openHistoryOf(shellWithNotesDeleted(true), "admin");
    await rowOf("notes");
    const [last, , earlier] = rowsOf(table());

    const earlierBox = await openRow(user, earlier);
    await within(earlierBox).findByText("first line");
    expect(restoreIn(earlierBox)).toBeNull();
    await closeDialog(user, earlierBox);

    expect(restoreIn(await openRow(user, last))).not.toBeNull();
  });

  it("says a restore is waiting in Restore's place, and has neither where nothing can be brought back", async () => {
    const shell = new SkillStoreShell();
    shell.skills = [
      // Listed with nothing in use, its deletion shared: it is still deleted.
      listedSkill({
        skillId: "restoring",
        shared: "restoring-gone",
        inUse: null,
        waiting: [waitingChange({ version: "w1", reason: "Restored" })],
      }),
    ];
    shell.deleted = [
      deletedLongAgo("restoring", { restore: null }),
      deletedLongAgo("erased", { restore: null }),
    ];
    for (const name of ["restoring", "erased"])
      shell.addVersion(
        `${name}-gone`,
        { "SKILL.md": "what the deletion kept\n" },
        { name, gone: true },
      );
    const user = await openHistoryOf(shell, "admin");
    const opened = async (name: string) => {
      const dialog = await openRow(user, await rowOf(name));
      await within(dialog).findByText("what the deletion kept");
      return dialog;
    };

    const waiting = await opened("restoring");
    expect(within(waiting).getByText("A restore is waiting.")).toBeTruthy();
    expect(restoreIn(waiting)).toBeNull();
    await closeDialog(user, waiting);

    const erased = await opened("erased");
    expect(within(erased).queryByText("A restore is waiting.")).toBeNull();
    expect(restoreIn(erased)).toBeNull();
  });

  it("greys Restore for a member, says why, and sends nothing at a press", async () => {
    const shell = shellWithOldDeletion();
    shell.reviewer = false;
    const user = await openHistoryOf(shell, "editor");
    const dialog = await openRow(user, await rowOf("legacy"));
    const restore = within(dialog).getByRole("button", { name: RESTORE_NAME });

    expect(restore.getAttribute("aria-disabled")).toBe("true");
    expect(await tooltipOf(restore)).toBe("Only admins change this.");
    await user.click(restore);
    act(() => restore.focus());
    await user.keyboard("{Enter}");
    expect(shell.writes()).toEqual([]);
  });
});

describe("a deletion that is on screen", () => {
  it("offers no Restore once the skill was deleted anew, which it does not show", async () => {
    const shell = shellWithNotesDeleted(true);
    const user = await openHistoryOf(shell, "admin");
    const dialog = await openRow(user, await rowOf("notes"));
    await waitFor(() => expect(restoreIn(dialog)).not.toBeNull());

    shell.deleted = [
      deletedSkill({
        skillId: "notes",
        deleted: {
          version: "notes-gone-again",
          by: byPerson("Eli"),
          at: clock().at(1),
        },
        restore: "v2",
      }),
    ];
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });

    await waitFor(() => expect(restoreIn(dialog)).toBeNull());
  });
});

describe("reads that fail on History", () => {
  it("says so above the rows when the deleted skills cannot be read, and Retry brings them", async () => {
    const shell = shellWithNotesDeleted(true);
    shell.deleted = [deletedLongAgo("legacy", {}), ...shell.deleted];
    shell.failing.set("deleted", { kind: "no_response" });
    const user = await openHistoryOf(shell, "admin");
    expect(
      await screen.findByText("Couldn't read Acme's skills."),
    ).toBeTruthy();
    expect(rowSaying(table(), "Restored")).toBeTruthy();
    expect(within(table()).queryByText("legacy")).toBeNull();

    shell.failing.delete("deleted");
    await user.click(screen.getByRole("button", { name: "Retry" }));

    expect(await within(table()).findByText("legacy")).toBeTruthy();
    expect(screen.queryByText("Couldn't read Acme's skills.")).toBeNull();
  });

  it("restores a deleted skill though the skills cannot be read", async () => {
    const shell = shellWithNotesDeleted(true);
    shell.failing.set("list", { kind: "no_response" });
    const user = await openHistoryOf(shell, "admin");
    expect(
      await screen.findByText("Couldn't read Acme's skills."),
    ).toBeTruthy();
    const dialog = await openRow(user, await rowOf("notes"));

    await user.click(
      await within(dialog).findByRole("button", { name: RESTORE_NAME }),
    );

    await findNotice("Restored");
    expect(shell.writes()).toMatchObject([
      { kind: "restore", skillId: "notes", version: "v1" },
    ]);
  });
});
