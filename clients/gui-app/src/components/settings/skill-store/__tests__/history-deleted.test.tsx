import "../../../../../__tests__/test-browser-apis";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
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
  happenedIn,
  newIn,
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
  return within(element).queryByRole("button", { name: "Restore" });
}

/** Whether each row offers Restore, top to bottom. */
function offersRestore(): boolean[] {
  return rowsOf(table()).map((row) => restoreIn(row) !== null);
}

/**
 * `notes` was deleted by Eli, restored and deleted by Dana 20 minutes ago as
 * `notes-gone`, all in the last 30 days, and v1 is what Restore brings back.
 */
function shellWithNotesDeleted(): SkillStoreShell {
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
          gone(20, "Dana"),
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
  shell.onWrite = () => {
    shell.skills = [listedSkill({ skillId: "notes" })];
    shell.deleted = [];
    return answered({ outcome: "live", skillId: "notes", version: "v3" });
  };
  return shell;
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

async function openHistoryOf(
  shell: SkillStoreShell,
  role: "admin" | "viewer",
): Promise<UserEvent> {
  mountSkillsPage(shell, "team", role);
  const user = userEvent.setup();
  await openHistory(user);
  return user;
}

describe("Restore on History", () => {
  it("stands on the last deletion of a skill that is still deleted, and brings the skill back without opening the row", async () => {
    const shell = shellWithNotesDeleted();
    const user = await openHistoryOf(shell, "admin");
    await waitFor(() => expect(offersRestore()).toEqual([true, false, false]));
    expect(happenedIn(table())).toEqual(["Deleted", "Restored", "Deleted"]);

    await user.click(screen.getByRole("button", { name: "Restore" }));

    await findNotice("Restored");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(shell.writes()).toEqual([
      {
        kind: "restore",
        skillId: "notes",
        base: "notes-gone",
        version: "v1",
        reason: "Restored",
      },
    ]);
    await waitFor(() => expect(offersRestore()).toEqual([false, false, false]));
    // The button that had the keyboard is gone.
    expect(document.activeElement).toBe(
      screen.getByRole("tab", { name: "History" }),
    );
    await openPageTab("Shared");
    expect(await findListRow("notes")).toBeTruthy();
  });

  it("stands on the accepted deletion, not on one that was declined", async () => {
    const shell = new SkillStoreShell();
    const { readAt, at } = clock();
    const decided = (outcome: "accepted" | "declined", minutes: number) =>
      skillDecision({
        at: at(minutes),
        kind: "removal",
        outcome,
        skillId: "notes",
      });
    answerActivity(shell, {
      readAt,
      seenUpTo: readAt,
      skills: [],
      decisions: [decided("accepted", 10), decided("declined", 50)],
      pullRequests: [],
    });
    shell.deleted = [deletedSkill({ skillId: "notes" })];
    await openHistoryOf(shell, "admin");

    await waitFor(() => expect(offersRestore()).toEqual([true, false]));
    expect(happenedIn(table())).toEqual([
      "Deletion accepted from Scout",
      "Deletion declined from Scout",
    ]);
  });

  it("stands on a row of its own for a skill deleted before the 30 days, which opens nothing and is not new", async () => {
    const shell = shellWithNotesDeleted();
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
    const row = rowsOf(table())[3];
    expect(readRow(row)).toEqual({
      name: "legacy",
      happened: "Deleted",
      who: "Dana",
      when: "Nov 5",
    });
    expect(restoreIn(row)).not.toBeNull();
    expect(openerOf(row)).toBeNull();
    expect(newIn(table())).toEqual([]);
  });

  it("gives way to a dot where a restore already waits, and is not there where nothing can be brought back", async () => {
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
    await openHistoryOf(shell, "admin");

    const rows = rowsOf(table());
    expect(rows.map((row) => readRow(row).name)).toEqual([
      "restoring",
      "erased",
    ]);
    expect(offersRestore()).toEqual([false, false]);
    expect(
      rows.map((row) => within(row).queryByText("A restore is waiting.")),
    ).toEqual([expect.any(HTMLElement), null]);
  });

  it("is off for a viewer, who is told why", async () => {
    const shell = new SkillStoreShell();
    shell.deleted = [deletedLongAgo("legacy", {})];
    const user = await openHistoryOf(shell, "viewer");

    const restore = screen.getByRole("button", { name: "Restore" });
    expect(restore.getAttribute("aria-disabled")).toBe("true");
    expect(await tooltipOf(restore)).toBe(
      "Only admins and editors change this.",
    );
    await user.click(restore);
    expect(shell.writes()).toEqual([]);
  });

  it("stands in the dialog its deletion opens too, and goes from there once the skill is back", async () => {
    const shell = shellWithNotesDeleted();
    const user = await openHistoryOf(shell, "admin");
    await waitFor(() => expect(offersRestore()).toEqual([true, false, false]));
    const [last, , earlier] = rowsOf(table());

    const earlierBox = await openRow(user, earlier);
    expect(restoreIn(earlierBox)).toBeNull();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    const dialog = await openRow(user, last);
    await user.click(within(dialog).getByRole("button", { name: "Restore" }));

    await findNotice("Restored");
    expect(shell.writes()).toMatchObject([
      { kind: "restore", skillId: "notes", version: "v1" },
    ]);
    await waitFor(() => expect(restoreIn(dialog)).toBeNull());
  });
});

describe("a deletion that is on screen", () => {
  it("offers no Restore once the skill was deleted anew, which it does not show", async () => {
    const shell = shellWithNotesDeleted();
    const user = await openHistoryOf(shell, "admin");
    await waitFor(() => expect(offersRestore()).toEqual([true, false, false]));
    const dialog = await openRow(user, rowsOf(table())[0]);
    expect(restoreIn(dialog)).toBeTruthy();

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
    const shell = shellWithNotesDeleted();
    shell.failing.set("deleted", { kind: "no_response" });
    const user = await openHistoryOf(shell, "admin");
    expect(
      await screen.findByText("Couldn't read Acme's skills."),
    ).toBeTruthy();
    expect(rowSaying(table(), "Restored")).toBeTruthy();
    expect(offersRestore()).toEqual([false, false, false]);

    shell.failing.delete("deleted");
    await user.click(screen.getByRole("button", { name: "Retry" }));

    await waitFor(() => expect(offersRestore()).toEqual([true, false, false]));
    expect(screen.queryByText("Couldn't read Acme's skills.")).toBeNull();
  });

  it("restores a deleted skill though the skills cannot be read", async () => {
    const shell = shellWithNotesDeleted();
    shell.failing.set("list", { kind: "no_response" });
    const user = await openHistoryOf(shell, "admin");
    expect(
      await screen.findByText("Couldn't read Acme's skills."),
    ).toBeTruthy();

    await user.click(await screen.findByRole("button", { name: "Restore" }));

    await findNotice("Restored");
    expect(shell.writes()).toMatchObject([
      { kind: "restore", skillId: "notes", version: "v1" },
    ]);
  });
});
