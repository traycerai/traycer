import "../../../../../__tests__/test-browser-apis";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  armSkillReviewOpenIntent,
  resetSettingsOpenIntentForTests,
} from "@/stores/tabs/settings-open-intent-store";
import {
  ENVIRONMENT_ID,
  RESTORE_NAME,
  SkillStoreShell,
  byPerson,
  deletedSkill,
  diffLines,
  findNotice,
  historyVersion,
  listedSkill,
  logEntry,
  minutesAgo,
  mountSkillsPage,
  tooltipOf,
  unmountSkillsPage,
  waitingChange,
} from "./skill-store-test-support";
import { deletion, openRow, rowsOf, skillLine } from "./history-test-support";

vi.mock("@/components/diff/diff-content-primitive", async () => {
  const { DiffStandIn, DiffFrameStandIn } = await import("./diff-stand-in");
  return {
    DiffContentFrame: DiffFrameStandIn,
    DiffContentPrimitive: DiffStandIn,
  };
});

afterEach(() => {
  unmountSkillsPage();
  resetSettingsOpenIntentForTests();
});

/**
 * `notes` was deleted by Dana (`notes-gone`); `restore` is what Restore brings
 * back (null where it is not offered).
 * Another skill is listed, so the page has a list to search.
 */
function shellWithNotesDeleted(restore: string | null): SkillStoreShell {
  const shell = new SkillStoreShell();
  shell.skills = [listedSkill({ skillId: "other-skill" })];
  shell.deleted = [
    deletedSkill({
      skillId: "notes",
      deleted: {
        version: "notes-gone",
        by: byPerson("Dana"),
        at: minutesAgo(3 * 60),
      },
      restore,
    }),
  ];
  shell.histories.set("notes", [
    historyVersion({
      version: "v1",
      reason: "First draft",
      at: minutesAgo(5 * 60),
    }),
    historyVersion({
      version: "notes-gone",
      reason: "Removed",
      gone: true,
      at: minutesAgo(3 * 60),
    }),
  ]);
  shell.addVersion(
    "v1",
    { "SKILL.md": "the first draft\n" },
    { name: "notes" },
  );
  shell.addVersion(
    "notes-gone",
    { "SKILL.md": "what the deletion kept\n" },
    { name: "notes", gone: true },
  );
  return shell;
}

async function openDeletedNotes(
  shell: SkillStoreShell,
  role: "admin" | "editor",
): Promise<HTMLElement> {
  mountSkillsPage(shell, "team", role);
  await screen.findByRole("searchbox", { name: "Search skills" });
  act(() =>
    armSkillReviewOpenIntent({
      environmentId: ENVIRONMENT_ID,
      skillId: "notes",
      opens: { kind: "history", version: "notes-gone" },
    }),
  );
  return screen.findByRole("dialog", { name: "notes" });
}

describe("a deleted skill opened from a chat's skill card", () => {
  it("says who deleted it and when, offers Restore, and has no lock and no ⋯ menu to act on a skill that is not in use", async () => {
    const dialog = await openDeletedNotes(shellWithNotesDeleted("v1"), "admin");

    expect(
      within(dialog).getByText(
        "Deleted by Dana · 3h. Agents no longer use it.",
      ),
    ).toBeTruthy();
    expect(
      within(dialog).getByRole("button", { name: "Restore" }),
    ).toBeTruthy();
    expect(within(dialog).queryByRole("combobox", { name: "Mode" })).toBeNull();
    expect(within(dialog).queryByRole("button", { name: "More" })).toBeNull();
    expect(within(dialog).getByRole("button", { name: "Close" })).toBeTruthy();
  });

  it("offers no Restore where nothing can be brought back, and says the same of its deletion", async () => {
    const dialog = await openDeletedNotes(shellWithNotesDeleted(null), "admin");

    expect(
      within(dialog).getByText(
        "Deleted by Dana · 3h. Agents no longer use it.",
      ),
    ).toBeTruthy();
    expect(
      within(dialog).queryByRole("button", { name: "Restore" }),
    ).toBeNull();
  });

  it("says that a restore needs approval in Restore's place once one waits", async () => {
    const shell = shellWithNotesDeleted(null);
    shell.skills = [
      ...shell.skills,
      // Listed with nothing in use, its deletion shared: it is still deleted.
      listedSkill({
        skillId: "notes",
        shared: "notes-gone",
        inUse: null,
        waiting: [waitingChange({ version: "w1", reason: "Restored" })],
      }),
    ];
    const dialog = await openDeletedNotes(shell, "admin");

    expect(within(dialog).getByText("A restore needs approval.")).toBeTruthy();
    expect(
      within(dialog).queryByRole("button", { name: "Restore" }),
    ).toBeNull();
  });

  it("greys its Restore for a member, saying why, and sends nothing at a press", async () => {
    const shell = shellWithNotesDeleted("v1");
    shell.reviewer = false;
    const user = userEvent.setup();
    const dialog = await openDeletedNotes(shell, "editor");
    const restore = within(dialog).getByRole("button", { name: "Restore" });

    expect(restore.getAttribute("aria-disabled")).toBe("true");
    expect(await tooltipOf(restore)).toBe(
      "Only admins and editors change this.",
    );
    await user.click(restore);
    expect(shell.writes()).toEqual([]);
  });

  it("brings the skill back from its Restore, on top of the deletion", async () => {
    const shell = shellWithNotesDeleted("v1");
    const user = userEvent.setup();
    const dialog = await openDeletedNotes(shell, "admin");

    await user.click(within(dialog).getByRole("button", { name: "Restore" }));

    await findNotice("Restored");
    expect(shell.writes()).toEqual([
      {
        kind: "restore",
        skillId: "notes",
        base: "notes-gone",
        version: "v1",
        reason: "Restored",
      },
    ]);
  });

  it("shows the files of the version the deletion kept on its Skill tab", async () => {
    const user = userEvent.setup();
    const dialog = await openDeletedNotes(shellWithNotesDeleted("v1"), "admin");

    await user.click(within(dialog).getByRole("tab", { name: "Skill" }));

    expect(
      await within(dialog).findByText("what the deletion kept"),
    ).toBeTruthy();
  });

  it("lists every version in History with the deletion chosen and its text shown as lost, never Current, and Restore this version on none", async () => {
    const user = userEvent.setup();
    const shell = shellWithNotesDeleted("v1");
    // A deletion keeps the text it deleted.
    shell.addVersion(
      "notes-gone",
      { "SKILL.md": "the first draft\n" },
      { name: "notes", gone: true },
    );
    const dialog = await openDeletedNotes(shell, "admin");
    const restoreThisVersion = (): HTMLElement | null =>
      within(dialog).queryByRole("button", { name: "Restore this version" });

    const deletion = await within(dialog).findByRole("button", {
      name: /Deleted/,
    });
    expect(deletion.getAttribute("aria-pressed")).toBe("true");
    expect(
      await within(dialog).findByText("Deleted. Agents stopped using it."),
    ).toBeTruthy();
    await waitFor(() => {
      expect(diffLines()).toEqual({ removed: ["the first draft"], added: [] });
    });
    expect(within(dialog).getAllByRole("listitem")).toHaveLength(2);
    expect(within(dialog).queryByText("Current")).toBeNull();
    expect(restoreThisVersion()).toBeNull();

    await user.click(
      within(dialog).getByRole("button", { name: /First draft/ }),
    );
    await waitFor(() => {
      expect(diffLines()).toEqual({ removed: [], added: ["the first draft"] });
    });
    expect(restoreThisVersion()).toBeNull();
    expect(within(dialog).queryByText("Current")).toBeNull();
  });
});

const NAME_HERE_AGAIN = [
  {
    cause: "another skill here has the name",
    details: { name: "notes" },
    line: "notes is already here. Delete it first to restore this one.",
  },
  {
    cause: "a followed repository's skill has the name",
    details: { name: "notes", repository: "acme/skills" },
    line: "notes already comes from acme/skills.",
  },
];

describe("restoring a deleted skill whose name is here again", () => {
  function shellRefusingRestore(details: object): SkillStoreShell {
    const shell = shellWithNotesDeleted("v1");
    shell.onWrite = () => ({
      status: 409,
      body: { code: "skill_name_taken", details },
    });
    shell.log = [
      logEntry({
        at: minutesAgo(3 * 60),
        by: byPerson("Dana"),
        lines: [
          skillLine(
            "notes",
            deletion("v1", {
              state: "open",
              base: "notes-gone",
              version: "v1",
            }),
          ),
        ],
      }),
    ];
    return shell;
  }

  it.each(NAME_HERE_AGAIN)(
    "says so from its box on History and keeps the skill deleted, when $cause",
    async ({ details, line }) => {
      mountSkillsPage(shellRefusingRestore(details), "team", "admin");
      const user = userEvent.setup();
      await user.click(await screen.findByRole("tab", { name: "History" }));
      const table = await screen.findByRole("table", { name: "History" });
      const dialog = await openRow(user, rowsOf(table)[0]);

      await user.click(
        within(dialog).getByRole("button", { name: RESTORE_NAME }),
      );

      const notice = await findNotice("Couldn't restore notes.");
      expect(within(notice).getByText(line)).toBeTruthy();
      expect(
        within(dialog).getByRole("button", {
          name: RESTORE_NAME,
          hidden: true,
        }),
      ).toBeTruthy();
    },
  );

  it.each(NAME_HERE_AGAIN)(
    "says so from the opened skill and keeps its Restore, when $cause",
    async ({ details, line }) => {
      const user = userEvent.setup();
      const dialog = await openDeletedNotes(
        shellRefusingRestore(details),
        "admin",
      );

      await user.click(within(dialog).getByRole("button", { name: "Restore" }));

      const notice = await findNotice("Couldn't restore notes.");
      expect(within(notice).getByText(line)).toBeTruthy();
      expect(
        within(dialog).getByRole("button", { name: "Restore", hidden: true }),
      ).toBeTruthy();
    },
  );
});
