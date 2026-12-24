import "../../../../../__tests__/test-browser-apis";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SkillsRequestResult } from "@traycer-clients/shared/host-client/skills-request";
import {
  SkillStoreShell,
  answered,
  byPerson,
  chooseSkillMode,
  deletedSkill,
  findListRow,
  findNotice,
  historyVersion,
  minutesAgo,
  modeLabelOf,
  mountSkillsPage,
  unmountSkillsPage,
  noticeIsShown,
  type ShellAnswer,
  openPageTab,
} from "./skill-store-test-support";
import {
  TEN_MINUTES_AGO,
  notes,
  shellWith,
  CHANGE,
  openSkill,
  openReview,
} from "./skill-store-actions-test-support";

vi.mock("@/components/diff/diff-content-primitive", async () => {
  const { DiffStandIn, DiffFrameStandIn } = await import("./diff-stand-in");
  return {
    DiffContentFrame: DiffFrameStandIn,
    DiffContentPrimitive: DiffStandIn,
  };
});

afterEach(unmountSkillsPage);

/** What a row reads as, its spaces collapsed. */
function rowText(row: HTMLElement): string {
  return row.textContent.replace(/\s+/g, " ");
}

/** One row in Deleted: the sole direct child of the list that names `name`. */
function deletedRow(list: HTMLElement, name: string): HTMLElement {
  const rows = Array.from(list.children).filter(
    (entry): entry is HTMLElement =>
      entry instanceof HTMLElement && within(entry).queryByText(name) !== null,
  );
  if (rows.length !== 1) {
    throw new Error(
      `expected 1 deleted row for ${name}, found ${String(rows.length)}`,
    );
  }
  return rows[0];
}

async function confirmRemoval(
  user: UserEvent,
  dialog: HTMLElement,
): Promise<void> {
  await user.click(within(dialog).getByRole("button", { name: "More" }));
  await user.click(await screen.findByRole("menuitem", { name: "Remove" }));
  const question = await screen.findByRole("dialog", { name: "Remove notes?" });
  await user.click(within(question).getByRole("button", { name: "Remove" }));
}

describe("changing the skill setting", () => {
  it("sends set_mode Frozen with its reason, says Set to Frozen., and the lock appears on the row once the server has taken it", async () => {
    const shell = shellWith(notes({}));
    shell.onWrite = () => {
      shell.skills = [notes({ mode: "frozen" })];
      return answered({
        outcome: "mode_set",
        skillId: "notes",
        mode: "frozen",
        held: [],
        released: [],
      });
    };
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const dialog = await openSkill(user);

    chooseSkillMode(dialog, "frozen");

    await findNotice("Set to Frozen.");
    expect(shell.writes()).toEqual([
      {
        kind: "set_mode",
        skillId: "notes",
        mode: "frozen",
        reason: "Set to Frozen",
      },
    ]);
    await waitFor(() => {
      expect(modeLabelOf(dialog)).toBe("Frozen");
    });
    expect(
      within(await findListRow("notes")).getByLabelText("Frozen"),
    ).toBeTruthy();
  });

  it("sends set_mode Self-evolving with its reason, and says Set to Self-evolving.", async () => {
    const shell = shellWith(notes({ mode: "supervised" }));
    shell.onWrite = () => {
      shell.skills = [notes({ mode: "self_evolving" })];
      return answered({
        outcome: "mode_set",
        skillId: "notes",
        mode: "self_evolving",
        held: [],
        released: [],
      });
    };
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const dialog = await openSkill(user);

    chooseSkillMode(dialog, "self_evolving");

    await findNotice("Set to Self-evolving.");
    expect(shell.writes()).toEqual([
      {
        kind: "set_mode",
        skillId: "notes",
        mode: "self_evolving",
        reason: "Set to Self-evolving",
      },
    ]);
    await waitFor(() => {
      expect(modeLabelOf(dialog)).toBe("Self-evolving");
    });
  });

  it.each([
    {
      held: 1,
      notice: "Set to Supervised. A change that was in use now waits.",
    },
    {
      held: 2,
      notice: "Set to Supervised. 2 changes that were in use now wait.",
    },
  ])(
    "says what setting Supervised took out of use when $held change(s) were in use",
    async ({ held, notice }) => {
      const shell = shellWith(notes({ waiting: [CHANGE] }));
      shell.onWrite = () =>
        answered({
          outcome: "mode_set",
          skillId: "notes",
          mode: "supervised",
          held: Array.from({ length: held }, () => ({
            environmentName: "Acme",
          })),
          released: [],
        });
      mountSkillsPage(shell, "team", "admin");
      const user = userEvent.setup();
      const dialog = await openSkill(user);

      chooseSkillMode(dialog, "supervised");

      await findNotice(notice);
    },
  );

  it("says that setting Self-evolving put the waiting change into use", async () => {
    const shell = shellWith(notes({ mode: "supervised", waiting: [CHANGE] }));
    shell.onWrite = () =>
      answered({
        outcome: "mode_set",
        skillId: "notes",
        mode: "self_evolving",
        held: [],
        released: [{ environmentName: "Acme" }],
      });
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const dialog = await openSkill(user);

    chooseSkillMode(dialog, "self_evolving");

    await findNotice("Set to Self-evolving. The waiting change is now in use.");
  });

  it("leaves the setting where it was and says it could not update when the server refuses", async () => {
    const shell = shellWith(notes({}));
    shell.onWrite = () => ({ status: 500, body: { code: "internal" } });
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const dialog = await openSkill(user);

    chooseSkillMode(dialog, "frozen");

    await findNotice("Couldn't update notes.");
    expect(modeLabelOf(dialog)).toBe("Self-evolving");
  });
});

describe("removing and restoring", () => {
  it("asks once, and Cancel changes nothing", async () => {
    const shell = shellWith(notes({}));
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const dialog = await openSkill(user);

    await user.click(within(dialog).getByRole("button", { name: "More" }));
    await user.click(await screen.findByRole("menuitem", { name: "Remove" }));
    const question = await screen.findByRole("dialog", {
      name: "Remove notes?",
    });

    expect(within(question).getByText("Remove notes?")).toBeTruthy();
    expect(
      within(question).getByText(
        "Agents stop using it. It stays under Deleted.",
      ),
    ).toBeTruthy();

    await user.click(within(question).getByRole("button", { name: "Cancel" }));

    expect(screen.queryByRole("dialog", { name: "Remove notes?" })).toBeNull();
    expect(screen.getByRole("dialog", { name: "notes" })).toBeTruthy();
    expect(shell.writes()).toEqual([]);
  });

  it("removes the skill: the dialog closes, the row leaves for Deleted, and the app says Removed", async () => {
    const shell = shellWith(notes({}));
    shell.onWrite = () => {
      shell.skills = [];
      shell.deleted = [deletedSkill({ skillId: "notes", restore: "v1" })];
      return answered({ outcome: "live", skillId: "notes", version: "gone-1" });
    };
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const dialog = await openSkill(user);

    await confirmRemoval(user, dialog);

    await findNotice("Removed");
    expect(shell.writes()).toEqual([
      {
        kind: "delete",
        skillId: "notes",
        base: "v1",
        reason: "Removed",
      },
    ]);
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    expect(await screen.findByText("Nothing here yet.")).toBeTruthy();
    expect(
      screen.queryByText("This changed while you were looking."),
    ).toBeNull();
    await user.click(screen.getByRole("tab", { name: "Deleted" }));
    const removed = await screen.findByLabelText("Deleted skills");
    expect(within(removed).getByText("notes")).toBeTruthy();
  });

  it("lists what was removed with who and when, and offers Restore exactly where the answer names a version", async () => {
    const shell = new SkillStoreShell();
    shell.deleted = [
      deletedSkill({
        skillId: "can-restore",
        restore: "v1",
        deleted: { version: "g1", by: byPerson("Dana"), at: minutesAgo(60) },
      }),
      deletedSkill({
        skillId: "cannot-restore",
        restore: null,
        deleted: { version: "g2", by: byPerson("Eli"), at: minutesAgo(3 * 60) },
      }),
    ];
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();

    await user.click(await screen.findByRole("tab", { name: /^Deleted/ }));
    const list = await screen.findByLabelText("Deleted skills");

    // The author and the age are separate slots, so a long name truncates
    // before the age. The phrase is still the one line the row reads as.
    expect(rowText(deletedRow(list, "can-restore"))).toContain("Dana · 1h");
    expect(rowText(deletedRow(list, "cannot-restore"))).toContain("Eli · 3h");
    expect(
      within(list).getAllByRole("button", { name: "Restore" }),
    ).toHaveLength(1);
    within(deletedRow(list, "can-restore")).getByRole("button", {
      name: "Restore",
    });
    expect(
      within(deletedRow(list, "cannot-restore")).queryByRole("button", {
        name: "Restore",
      }),
    ).toBeNull();
  });

  it("restores a removed skill though the Skills read fails", async () => {
    const shell = new SkillStoreShell();
    shell.deleted = [deletedSkill({ skillId: "notes", restore: "v1" })];
    shell.failing.set("list", { kind: "no_response" });
    shell.onWrite = () => {
      shell.deleted = [];
      return answered({ outcome: "live", skillId: "notes", version: "v3" });
    };
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    await user.click(await screen.findByRole("tab", { name: /^Deleted/ }));
    expect(
      await screen.findByText("Couldn't read Acme's skills."),
    ).toBeTruthy();

    await user.click(await screen.findByRole("button", { name: "Restore" }));

    await findNotice("Restored");
    expect(shell.writes()).toMatchObject([
      { kind: "restore", skillId: "notes", version: "v1" },
    ]);
  });

  it("says nothing is deleted when nothing is", async () => {
    mountSkillsPage(new SkillStoreShell(), "team", "admin");
    const user = userEvent.setup();

    await user.click(await screen.findByRole("tab", { name: /^Deleted/ }));

    expect(await screen.findByText("Nothing removed.")).toBeTruthy();
  });

  it("restores a deleted skill from the removed version, brings it back to the list, says Restored, and leaves the keyboard on the open tab", async () => {
    const shell = new SkillStoreShell();
    shell.deleted = [
      deletedSkill({
        skillId: "notes",
        restore: "v1",
        deleted: { version: "g1", by: byPerson("Dana"), at: minutesAgo(60) },
      }),
    ];
    shell.onWrite = () => {
      shell.skills = [notes({})];
      shell.deleted = [];
      return answered({ outcome: "live", skillId: "notes", version: "v3" });
    };
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    await user.click(await screen.findByRole("tab", { name: /^Deleted/ }));

    await user.click(await screen.findByRole("button", { name: "Restore" }));

    await findNotice("Restored");
    expect(shell.writes()).toEqual([
      {
        kind: "restore",
        skillId: "notes",
        base: "g1",
        version: "v1",
        reason: "Restored",
      },
    ]);
    expect(await screen.findByText("Nothing removed.")).toBeTruthy();
    expect(document.activeElement).toBe(
      screen.getByRole("tab", { name: /^Deleted/ }),
    );
    await openPageTab("Skills");
    expect(await findListRow("notes")).toBeTruthy();
  });
});

describe("every failure is said with what failed and why", () => {
  // The notice's first line names the action; its second says why when the app knows.
  const WHY: ReadonlyArray<{
    readonly cause: string;
    readonly answer: SkillsRequestResult | ShellAnswer;
    readonly line: string | null;
  }> = [
    {
      cause: "no answer",
      answer: { kind: "no_response" },
      line: "Couldn't reach Traycer. Try again in a moment.",
    },
    {
      cause: "no sign-in held by the shell",
      answer: { kind: "unauthorized" },
      line: "Sign in again.",
    },
    {
      cause: "a lapsed sign-in",
      answer: { status: 401, body: { code: "unauthorized" } },
      line: "Sign in again.",
    },
    {
      cause: "no longer an admin",
      answer: { status: 403, body: { code: "skill_reviewer_only" } },
      line: "Only an admin can do this.",
    },
    {
      cause: "no longer the person's own",
      answer: { status: 403, body: { code: "skill_personal_reviewer_only" } },
      line: "Only an admin can do this.",
    },
    {
      cause: "made a viewer meanwhile",
      answer: { status: 403, body: { code: "skill_reads_only" } },
      line: "Only admins and editors change skills.",
    },
    {
      cause: "any other refusal",
      answer: { status: 500, body: { code: "something_else" } },
      line: null,
    },
    {
      cause: "an answer that is none of the contract's",
      answer: { status: 200, body: { surprise: true } },
      line: null,
    },
  ];

  function failWith(
    shell: SkillStoreShell,
    answer: SkillsRequestResult | ShellAnswer,
  ): void {
    if ("kind" in answer) shell.failing.set("write", answer);
    else shell.onWrite = () => answer;
  }

  it.each(WHY)(
    "Accept fails with $cause and leaves the review open",
    async ({ answer, line }) => {
      const shell = shellWith(notes({ mode: "supervised", waiting: [CHANGE] }));
      failWith(shell, answer);
      mountSkillsPage(shell, "team", "admin");
      const user = userEvent.setup();
      const review = await openReview(user);

      await user.click(within(review).getByRole("button", { name: "Accept" }));

      const notice = await findNotice("Couldn't accept the change.");
      if (line === null) {
        expect(notice.textContent).toBe("Couldn't accept the change.");
      } else {
        expect(within(notice).getByText(line)).toBeTruthy();
      }
      expect(noticeIsShown("Accepted")).toBe(false);
      expect(screen.getByRole("dialog")).toBeTruthy();
      expect(
        screen.getByRole("region", { name: "Needs approval", hidden: true }),
      ).toBeTruthy();
    },
  );

  it("Decline names its own failure", async () => {
    const shell = shellWith(notes({ mode: "supervised", waiting: [CHANGE] }));
    failWith(shell, { status: 500, body: { code: "x" } });
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const review = await openReview(user);

    await user.click(within(review).getByRole("button", { name: "Decline" }));

    await findNotice("Couldn't decline the change.");
    expect(screen.getByRole("dialog")).toBeTruthy();
  });

  it("Remove names its own failure and keeps the skill and its dialog", async () => {
    const shell = shellWith(notes({}));
    failWith(shell, { status: 403, body: { code: "skill_reviewer_only" } });
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const dialog = await openSkill(user);

    await confirmRemoval(user, dialog);

    const notice = await findNotice("Couldn't remove notes.");
    expect(within(notice).getByText("Only an admin can do this.")).toBeTruthy();
    // The skill stays open behind the question, which hides it from assistive tech.
    expect(
      screen.getByRole("tab", { name: "History", hidden: true }),
    ).toBeTruthy();
    expect(noticeIsShown("Removed")).toBe(false);
  });

  it("Restore in Deleted names its own failure and keeps the skill deleted", async () => {
    const shell = new SkillStoreShell();
    shell.deleted = [deletedSkill({ skillId: "notes", restore: "v1" })];
    failWith(shell, { status: 404, body: { code: "skill_version_not_found" } });
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    await user.click(await screen.findByRole("tab", { name: /^Deleted/ }));

    await user.click(await screen.findByRole("button", { name: "Restore" }));

    const notice = await findNotice("Couldn't restore notes.");
    expect(notice.textContent).toBe("Couldn't restore notes.");
    expect(screen.getByRole("button", { name: "Restore" })).toBeTruthy();
  });

  it("Restore this version names its own failure", async () => {
    const shell = shellWith(
      notes({
        shared: "v2",
        inUse: {
          version: "v2",
          name: "notes",
          description: null,
          places: [{ kind: "environment" }],
          changedAt: TEN_MINUTES_AGO,
        },
      }),
    );
    shell.histories.set("notes", [
      historyVersion({ version: "v1", reason: "First draft" }),
      historyVersion({ version: "v2", reason: "Second draft" }),
    ]);
    shell.addVersion("v2", { "SKILL.md": "second\n" }, {});
    failWith(shell, { status: 404, body: { code: "skill_version_not_found" } });
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const dialog = await openSkill(user);
    await user.click(within(dialog).getByRole("tab", { name: "History" }));
    await user.click(
      await within(dialog).findByRole("button", { name: /First draft/ }),
    );

    await user.click(
      await within(dialog).findByRole("button", {
        name: "Restore this version",
      }),
    );

    const notice = await findNotice("Couldn't restore notes.");
    expect(notice.textContent).toBe("Couldn't restore notes.");
  });
});
