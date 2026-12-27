import "../../../../../__tests__/test-browser-apis";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  encoder,
  makeFile,
  shownSkill,
  skillMarkdown,
} from "./add-skill-test-support";
import {
  CHANGE,
  TEN_MINUTES_AGO,
  notes,
  openReview,
  shellWith,
} from "./skill-store-actions-test-support";
import {
  MAY_BE_MADE,
  NO_REACH,
  SOME_MAY_BE_MADE,
  loseAnswersOnly,
  loseBeforeArrival,
  saysNotKnown,
  toldAsUnknown,
} from "./skill-store-lost-answers-test-support";
import { openAddSkillDialog } from "./skill-repository-import-test-support";
import {
  SkillStoreShell,
  answered,
  binOf,
  dropFiles,
  findListRow,
  findNotice,
  historyVersion,
  listedSkill,
  mountSkillsPage,
  needsApprovalRowButtons,
  noticeIsShown,
  openNeedsApproval,
  selectionBar,
  unmountSkillsPage,
  type ListedSkill,
} from "./skill-store-test-support";

vi.mock("@/components/diff/diff-content-primitive", async () => {
  const { DiffStandIn, DiffFrameStandIn } = await import("./diff-stand-in");
  return {
    DiffContentFrame: DiffFrameStandIn,
    DiffContentPrimitive: DiffStandIn,
  };
});

afterEach(unmountSkillsPage);

const SKILL_MD =
  "---\nname: notes\ndescription: Notes.\n---\nKeep the notes.\n";

/** `notes` with `version` in use and shared, and nothing waiting. */
function settledAt(version: string): ListedSkill {
  return notes({
    shared: version,
    inUse: {
      version,
      name: "notes",
      description: null,
      places: [{ kind: "environment" }],
      changedAt: TEN_MINUTES_AGO,
    },
  });
}

async function giveDeployNotes(
  shell: SkillStoreShell,
): Promise<{ readonly user: UserEvent; readonly dialog: HTMLElement }> {
  mountSkillsPage(shell, "team", "admin");
  const user = userEvent.setup();
  const dialog = await openAddSkillDialog(user);
  dropFiles(dialog, [
    makeFile(
      "SKILL.md",
      encoder.encode(skillMarkdown("deploy-notes", "Checklist.")),
    ),
  ]);
  await shownSkill(dialog, "deploy-notes");
  return { user, dialog };
}

describe("a write the list can't show, though the store made it", () => {
  it("Add says it may have been made, and not Added, in a window that stays with Add off and asks for no new name", async () => {
    const shell = new SkillStoreShell();
    shell.skills = [listedSkill({ skillId: "taken" })];
    shell.onWrite = () => {
      shell.skills = [
        ...shell.skills,
        listedSkill({ skillId: "deploy-notes" }),
      ];
      return answered({ outcome: "live", skillId: "deploy-notes" });
    };
    const { user, dialog } = await giveDeployNotes(shell);
    const add = () => within(dialog).getByRole("button", { name: "Add" });

    await toldAsUnknown(shell, "write", "Added", () => user.click(add()));

    expect(screen.getByRole("dialog", { name: "Add skill" })).toBe(dialog);
    // Why Add is off, without asking to rename a file that may be the one added.
    expect(
      await within(dialog).findByText("This name is in use."),
    ).toBeTruthy();
    expect(within(dialog).queryByText(/Rename it in the file/)).toBeNull();
    expect(add().hasAttribute("disabled")).toBe(true);
    expect(within(dialog).getAllByRole("alert").at(-1)?.textContent).toContain(
      MAY_BE_MADE,
    );

    // Another file of a name in use was not added by this press.
    await user.click(within(dialog).getByRole("button", { name: "Replace" }));
    dropFiles(dialog, [
      makeFile("SKILL.md", encoder.encode(skillMarkdown("taken", "Other."))),
    ]);
    await shownSkill(dialog, "taken");

    expect(
      within(dialog).getByText("This name is in use. Rename it in the file."),
    ).toBeTruthy();
  });

  it("Add leaves the keyboard on Cancel, Add being off after it, and Escape gives it back to Add skill", async () => {
    const shell = new SkillStoreShell();
    shell.onWrite = () => {
      shell.skills = [listedSkill({ skillId: "deploy-notes" })];
      return answered({ outcome: "live", skillId: "deploy-notes" });
    };
    loseAnswersOnly(shell, "write");
    const release = shell.hold("write");
    const { user, dialog } = await giveDeployNotes(shell);
    act(() => within(dialog).getByRole("button", { name: "Add" }).focus());
    await user.keyboard("{Enter}");
    // A browser takes the keyboard off a button that is turned off; jsdom does not.
    act(() => dialog.focus());

    release();

    await saysNotKnown();
    const cancel = within(dialog).getByRole("button", { name: "Cancel" });
    await waitFor(() => expect(document.activeElement).toBe(cancel));
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => {
      expect(document.activeElement).toBe(
        screen.getByRole("button", { name: "Add skill" }),
      );
    });
  });

  it("Add as a pull request says it may have been made, and not that one opened", async () => {
    const shell = new SkillStoreShell();
    shell.newSkillsIn = { sourceId: "source-1" };
    shell.repositories = [{ mayPropose: true, skills: [] }];
    shell.onWrite = () =>
      answered({
        outcome: "raised",
        skillId: null,
        repository: "acme/skills",
        number: 7,
        url: "https://github.com/acme/skills/pull/7",
        joined: false,
        stillOpen: null,
      });
    const { user, dialog } = await giveDeployNotes(shell);
    const open = await within(dialog).findByRole("button", {
      name: "Open pull request",
    });
    await waitFor(() => expect(open.hasAttribute("disabled")).toBe(false));

    await toldAsUnknown(shell, "write", "Pull request #7 opened.", () =>
      user.click(open),
    );
  });

  it("Save of an edit says it may have been made, and not Saved", async () => {
    const shell = shellWith(notes({}));
    shell.addVersion("v1", { "SKILL.md": SKILL_MD }, { name: "notes" });
    shell.onWrite = () => {
      shell.addVersion(
        "v2",
        { "SKILL.md": `${SKILL_MD}Date them.` },
        { name: "notes" },
      );
      shell.skills = [settledAt("v2")];
      return answered({ outcome: "live", skillId: "notes", version: "v2" });
    };
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    await user.click(await findListRow("notes"));
    const dialog = await screen.findByRole("dialog", { name: "notes" });
    await user.click(
      await within(dialog).findByRole("button", { name: "Edit" }),
    );
    await user.type(
      within(dialog).getByRole("textbox", { name: "Text of SKILL.md" }),
      "Date them.",
    );

    await toldAsUnknown(shell, "write", "Saved", () =>
      user.click(within(dialog).getByRole("button", { name: /^Save/ })),
    );
  });

  it("Restore this version says it may have been made, and not Restored", async () => {
    const shell = shellWith(settledAt("v2"));
    shell.addVersion("v2", { "SKILL.md": "second\n" }, { name: "notes" });
    shell.histories.set("notes", [
      historyVersion({ version: "v1", reason: "First draft" }),
      historyVersion({ version: "v2", reason: "Second draft" }),
    ]);
    shell.onWrite = () => {
      shell.addVersion("v3", { "SKILL.md": "old line\n" }, { name: "notes" });
      shell.skills = [settledAt("v3")];
      return answered({ outcome: "live", skillId: "notes", version: "v3" });
    };
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    await user.click(await findListRow("notes"));
    const dialog = await screen.findByRole("dialog", { name: "notes" });
    await user.click(within(dialog).getByRole("tab", { name: "History" }));
    await user.click(
      await within(dialog).findByRole("button", { name: /First draft/ }),
    );
    const restore = await within(dialog).findByRole("button", {
      name: "Restore this version",
    });

    await toldAsUnknown(shell, "write", "Restored", () => user.click(restore));
  });
});

describe("a deletion whose answer is lost, though the store made it", () => {
  it("says it may have been made, and not Deleted", async () => {
    const shell = shellWith(notes({}));
    shell.addVersion("v1", { "SKILL.md": SKILL_MD }, { name: "notes" });
    shell.onWrite = () => {
      shell.skills = [];
      return answered({ outcome: "live", skillId: "notes", version: "gone-1" });
    };
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    await user.click(await findListRow("notes"));
    const dialog = await screen.findByRole("dialog", { name: "notes" });
    await user.click(binOf(dialog, "notes"));
    const question = await screen.findByRole("dialog", {
      name: "Delete notes?",
    });

    await toldAsUnknown(shell, "write", "Deleted", () =>
      user.click(within(question).getByRole("button", { name: "Delete" })),
    );
  });

  it("says some may have been made of several from the bar, and none as Deleted", async () => {
    const shell = new SkillStoreShell();
    shell.skills = ["alpha", "beta"].map((skillId) => listedSkill({ skillId }));
    shell.onWrite = (operation) => {
      const skillId = String(operation.skillId);
      shell.skills = shell.skills.filter((skill) => skill.skillId !== skillId);
      return answered({ outcome: "live", skillId, version: `${skillId}-gone` });
    };
    loseAnswersOnly(shell, "write");
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    for (const name of ["alpha", "beta"])
      await user.click(
        await screen.findByRole("checkbox", { name: `Select ${name}` }),
      );
    await user.click(
      within(selectionBar()).getByRole("button", { name: "Delete" }),
    );
    const question = await screen.findByRole("dialog");

    await user.click(within(question).getByRole("button", { name: "Delete" }));

    const notice = await findNotice(NO_REACH);
    expect(within(notice).getByText(SOME_MAY_BE_MADE)).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/Deleted \d/);
    expect(shell.writes()).toHaveLength(2);
    // Both are gone, as the store made them.
    await waitFor(() => {
      expect(screen.queryAllByRole("checkbox", { name: /^Select / })).toEqual(
        [],
      );
    });
  });
});

describe("a decision whose answer is lost in a change's window", () => {
  /** The review of the one change that waits on `notes`, a write of which is held. */
  async function openHeld(): Promise<{
    readonly shell: SkillStoreShell;
    readonly user: UserEvent;
    readonly review: HTMLElement;
    readonly release: () => void;
  }> {
    const shell = shellWith(notes({ mode: "supervised", waiting: [CHANGE] }));
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const review = await openReview(user);
    return { shell, user, review, release: shell.hold("write") };
  }

  it.each([
    {
      decide: "Approve",
      // Another admin's choice is the one that was approved.
      theirs: settledAt("w2"),
      success: "Approved",
    },
    { decide: "Decline", theirs: settledAt("v1"), success: "Declined" },
  ] as const)(
    "$decide closes the window and says it may have been made, also once the change has left the list",
    async ({ decide, theirs, success }) => {
      const { shell, user, review, release } = await openHeld();
      shell.addVersion("w2", { "SKILL.md": "theirs\n" }, { name: "notes" });

      await user.click(within(review).getByRole("button", { name: decide }));
      await waitFor(() => expect(shell.callsTo("write")).toHaveLength(1));
      shell.skills = [theirs];
      loseBeforeArrival(shell, "write", []);
      release();

      const notice = await findNotice(NO_REACH);
      expect(within(notice).getByText(MAY_BE_MADE)).toBeTruthy();
      await waitFor(() => {
        expect(screen.queryByRole("dialog")).toBeNull();
        expect(
          screen.queryByRole("table", { name: "Needs approval" }),
        ).toBeNull();
      });
      // Still there, and not taken for a change that moved under the person.
      expect(noticeIsShown(NO_REACH)).toBe(true);
      expect(noticeIsShown("This changed while you were looking.")).toBe(false);
      expect(noticeIsShown(success)).toBe(false);
    },
  );

  it("closes the window on a decision that never arrived, and the change can be opened again", async () => {
    const { shell, user, review, release } = await openHeld();

    await user.click(within(review).getByRole("button", { name: "Approve" }));
    await waitFor(() => expect(shell.callsTo("write")).toHaveLength(1));
    loseBeforeArrival(shell, "write", []);
    release();

    await saysNotKnown();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    const table = await openNeedsApproval();
    await user.click(needsApprovalRowButtons(table, false)[0]);
    expect(await screen.findByRole("dialog", { name: "notes" })).toBeTruthy();
  });
});
