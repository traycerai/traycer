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
  SkillStoreShell,
  byPerson,
  deletedSkill,
  diffLines,
  findNotice,
  historyVersion,
  listedSkill,
  minutesAgo,
  mountSkillsPage,
  unmountSkillsPage,
} from "./skill-store-test-support";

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
 * `notes` was removed by Dana (`notes-gone`) and sits under Deleted, where
 * `restore` is what Restore brings back (null where it is not offered).
 * Another skill is listed, so the page has a list to search.
 */
function shellWithNotesRemoved(restore: string | null): SkillStoreShell {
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
    { "SKILL.md": "what the removal kept\n" },
    { name: "notes", gone: true },
  );
  return shell;
}

async function openRemovedNotes(shell: SkillStoreShell): Promise<HTMLElement> {
  mountSkillsPage(shell, "team", "admin");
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

describe("a removed skill opened from a chat's skill card", () => {
  it("says who removed it and when, offers Restore, and has no lock and no ⋯ menu to act on a skill that is not in use", async () => {
    const dialog = await openRemovedNotes(shellWithNotesRemoved("v1"));

    expect(
      within(dialog).getByText(
        "Removed by Dana · 3h. Agents no longer use it.",
      ),
    ).toBeTruthy();
    expect(
      within(dialog).getByRole("button", { name: "Restore" }),
    ).toBeTruthy();
    expect(
      within(dialog).queryByRole("combobox", { name: "Skill setting" }),
    ).toBeNull();
    expect(within(dialog).queryByRole("button", { name: "More" })).toBeNull();
    expect(within(dialog).getByRole("button", { name: "Close" })).toBeTruthy();
  });

  it("offers no Restore where Deleted offers none, and says the same of its removal", async () => {
    const dialog = await openRemovedNotes(shellWithNotesRemoved(null));

    expect(
      within(dialog).getByText(
        "Removed by Dana · 3h. Agents no longer use it.",
      ),
    ).toBeTruthy();
    expect(
      within(dialog).queryByRole("button", { name: "Restore" }),
    ).toBeNull();
  });

  it("brings the skill back from its Restore, on top of the removal, as Deleted's Restore does", async () => {
    const shell = shellWithNotesRemoved("v1");
    const user = userEvent.setup();
    const dialog = await openRemovedNotes(shell);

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

  it("shows the files of the version the removal kept on its Skill tab", async () => {
    const user = userEvent.setup();
    const dialog = await openRemovedNotes(shellWithNotesRemoved("v1"));

    await user.click(within(dialog).getByRole("tab", { name: "Skill" }));

    expect(
      await within(dialog).findByText("what the removal kept"),
    ).toBeTruthy();
  });

  it("lists every version in History with the removal chosen and its text shown as lost, never Current, and Restore this version on none", async () => {
    const user = userEvent.setup();
    const shell = shellWithNotesRemoved("v1");
    // A removal keeps the text it removed.
    shell.addVersion(
      "notes-gone",
      { "SKILL.md": "the first draft\n" },
      { name: "notes", gone: true },
    );
    const dialog = await openRemovedNotes(shell);
    const restoreThisVersion = (): HTMLElement | null =>
      within(dialog).queryByRole("button", { name: "Restore this version" });

    const removal = await within(dialog).findByRole("button", {
      name: /Removed/,
    });
    expect(removal.getAttribute("aria-pressed")).toBe("true");
    expect(
      await within(dialog).findByText(
        "Removed. Agents stopped using it, and it went under Deleted.",
      ),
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
    line: "notes is already here. Remove it first to restore this one.",
  },
  {
    cause: "a followed repository's skill has the name",
    details: { name: "notes", repository: "acme/skills" },
    line: "notes already comes from acme/skills.",
  },
];

describe("restoring a removed skill whose name is here again", () => {
  function shellRefusingRestore(details: object): SkillStoreShell {
    const shell = shellWithNotesRemoved("v1");
    shell.onWrite = () => ({
      status: 409,
      body: { code: "skill_name_taken", details },
    });
    return shell;
  }

  it.each(NAME_HERE_AGAIN)(
    "says so from its Deleted row and keeps the row, when $cause",
    async ({ details, line }) => {
      mountSkillsPage(shellRefusingRestore(details), "team", "admin");
      const user = userEvent.setup();
      await user.click(await screen.findByRole("tab", { name: /^Deleted/ }));

      await user.click(await screen.findByRole("button", { name: "Restore" }));

      const notice = await findNotice("Couldn't restore notes.");
      expect(within(notice).getByText(line)).toBeTruthy();
      const list = screen.getByLabelText("Deleted skills");
      expect(within(list).getByText("notes")).toBeTruthy();
      expect(
        within(list).getByRole("button", { name: "Restore" }),
      ).toBeTruthy();
    },
  );

  it.each(NAME_HERE_AGAIN)(
    "says so from the opened skill and keeps its Restore, when $cause",
    async ({ details, line }) => {
      const user = userEvent.setup();
      const dialog = await openRemovedNotes(shellRefusingRestore(details));

      await user.click(within(dialog).getByRole("button", { name: "Restore" }));

      const notice = await findNotice("Couldn't restore notes.");
      expect(within(notice).getByText(line)).toBeTruthy();
      expect(
        within(dialog).getByRole("button", { name: "Restore", hidden: true }),
      ).toBeTruthy();
    },
  );
});
