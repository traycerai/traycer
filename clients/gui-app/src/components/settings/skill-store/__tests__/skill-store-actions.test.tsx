import "../../../../../__tests__/test-browser-apis";
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SkillsRequestResult } from "@traycer-clients/shared/host-client/skills-request";
import { skillStoreQueryKeys } from "@/lib/query-keys";
import {
  ENVIRONMENT_ID,
  SIGNED_IN_USER,
  SkillStoreShell,
  answered,
  byPerson,
  chooseSkillMode,
  deletedSkill,
  findListRow,
  findNotice,
  historyVersion,
  listedSkill,
  minutesAgo,
  modeLabelOf,
  modeSelectOf,
  mountSkillsPage,
  needsApprovalRowButtons,
  searchBoxText,
  unmountSkillsPage,
  noticeIsShown,
  waitingChange,
  whenQueryState,
  type ListedSkill,
  type ShellAnswer,
  type WaitingChange,
  openNeedsApproval,
  openPageTab,
} from "./skill-store-test-support";

vi.mock("@/components/diff/diff-content-primitive", async () => {
  const { DiffStandIn, DiffFrameStandIn } = await import("./diff-stand-in");
  return {
    DiffContentFrame: DiffFrameStandIn,
    DiffContentPrimitive: DiffStandIn,
  };
});

afterEach(unmountSkillsPage);

const TEN_MINUTES_AGO = minutesAgo(10);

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

function notes(fields: Partial<ListedSkill>): ListedSkill {
  return listedSkill({
    skillId: "notes",
    shared: "v1",
    inUse: {
      version: "v1",
      name: "notes",
      description: null,
      places: [{ kind: "environment" }],
      changedAt: TEN_MINUTES_AGO,
    },
    ...fields,
  });
}

function shellWith(skill: ListedSkill): SkillStoreShell {
  const shell = new SkillStoreShell();
  shell.skills = [skill];
  shell.addVersion("v1", { "SKILL.md": "old line\n" }, {});
  for (const change of skill.waiting) {
    shell.addVersion(
      change.version,
      { "SKILL.md": "new line\n" },
      { name: change.name },
    );
  }
  shell.histories.set("notes", [historyVersion({ version: "v1" })]);
  return shell;
}

const CHANGE: WaitingChange = waitingChange({ version: "w1", name: "notes" });

async function openSkill(user: UserEvent): Promise<HTMLElement> {
  // The tab panel also reads “Skills” until its count arrives.
  const list = await screen.findByLabelText("Skills", {
    selector: "[aria-label]",
  });
  await user.click(
    within(list).getByRole("button", {
      name: /^(?:A change is waiting\.\s*)?notes/,
    }),
  );
  return screen.findByRole("dialog");
}

async function openReview(user: UserEvent): Promise<HTMLElement> {
  const approval = await openNeedsApproval();
  await user.click(needsApprovalRowButtons(approval, false)[0]);
  const review = await screen.findByRole("dialog");
  await waitFor(() => {
    expect(
      within(review)
        .getByRole("button", { name: "Accept" })
        .hasAttribute("disabled"),
    ).toBe(false);
  });
  return review;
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

  it("restores a deleted skill from the removed version, brings it back to the list, and says Restored", async () => {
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

describe("a click that comes too late", () => {
  it("does nothing, says the skill changed, closes the review and shows the current state", async () => {
    const shell = shellWith(notes({ mode: "supervised", waiting: [CHANGE] }));
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const review = await openReview(user);
    // Another admin settled it first.
    shell.skills = [notes({ mode: "supervised" })];
    shell.onWrite = () => ({
      status: 409,
      body: { outcome: "stale", skillId: "notes", version: "v1" },
    });

    await user.click(within(review).getByRole("button", { name: "Accept" }));

    await findNotice("This changed while you were looking.");
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    await waitFor(() => {
      expect(screen.getByText("Nothing waits.")).toBeTruthy();
    });
    expect(noticeIsShown("Accepted")).toBe(false);
  });
});

describe("while a write is on its way", () => {
  it("keeps Accept and Decline off, with their labels unchanged, even when the review is closed and opened again", async () => {
    const shell = shellWith(notes({ mode: "supervised", waiting: [CHANGE] }));
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const review = await openReview(user);
    const release = shell.hold("write");

    await user.click(within(review).getByRole("button", { name: "Accept" }));

    expect(
      within(review)
        .getByRole("button", { name: "Accept" })
        .hasAttribute("disabled"),
    ).toBe(true);
    expect(
      within(review)
        .getByRole("button", { name: "Decline" })
        .hasAttribute("disabled"),
    ).toBe(true);

    await user.click(within(review).getByRole("button", { name: "Close" }));
    const strip = await openNeedsApproval();
    await user.click(needsApprovalRowButtons(strip, false)[0]);
    const reopened = await screen.findByRole("dialog");

    expect(
      within(reopened)
        .getByRole("button", { name: "Accept" })
        .hasAttribute("disabled"),
    ).toBe(true);
    expect(
      within(reopened)
        .getByRole("button", { name: "Decline" })
        .hasAttribute("disabled"),
    ).toBe(true);
    expect(shell.writes()).toHaveLength(1);

    release();
    await findNotice("Accepted");
  });

  it("closes only the dialog that started the write, and says nothing of a change under the person", async () => {
    const shell = shellWith(notes({ mode: "supervised", waiting: [CHANGE] }));
    const other = listedSkill({ skillId: "other" });
    shell.skills = [...shell.skills, other];
    shell.addVersion("other-v1", { "SKILL.md": "other\n" }, {});
    shell.histories.set("other", [historyVersion({ version: "other-v1" })]);
    shell.onWrite = () => {
      shell.skills = [notes({ mode: "supervised" }), other];
      return answered({ outcome: "live", skillId: "notes", version: "v1" });
    };
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const review = await openReview(user);
    const release = shell.hold("write");
    await user.click(within(review).getByRole("button", { name: "Accept" }));
    await user.click(within(review).getByRole("button", { name: "Close" }));
    await openPageTab("Skills");
    await user.click(await findListRow("other"));
    await screen.findByRole("dialog", { name: "other" });

    release();
    await findNotice("Accepted");
    // Nothing waits any more, so its tab has lost its number.
    await waitFor(() => {
      expect(
        screen.getByRole("tab", { name: "Needs approval", hidden: true }),
      ).toBeTruthy();
    });

    expect(screen.getByRole("dialog", { name: "other" })).toBeTruthy();
    expect(noticeIsShown("This changed while you were looking.")).toBe(false);
  });

  it("keeps the lock off while a decision on the same skill is on its way", async () => {
    const shell = shellWith(notes({ mode: "supervised", waiting: [CHANGE] }));
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const review = await openReview(user);
    const release = shell.hold("write");
    await user.click(within(review).getByRole("button", { name: "Decline" }));
    await user.click(within(review).getByRole("button", { name: "Close" }));

    await openPageTab("Skills");
    await user.click(await findListRow("notes"));
    const dialog = await screen.findByRole("dialog");

    expect(modeSelectOf(dialog).getAttribute("aria-disabled")).toBe("true");
    await user.click(modeSelectOf(dialog));
    expect(screen.queryByRole("listbox")).toBeNull();

    release();
    await findNotice("Declined");
  });

  it("says to decide first when the store refuses Self-evolving, and leaves the setting as it was", async () => {
    const shell = shellWith(notes({ mode: "supervised" }));
    shell.onWrite = () => ({
      status: 409,
      body: { code: "skill_decide_first" },
    });
    mountSkillsPage(shell, "team", "admin");
    const dialog = await openSkill(userEvent.setup());

    chooseSkillMode(dialog, "self_evolving");

    const notice = await findNotice("Couldn't update notes.");
    expect(
      within(notice).getByText("Decide on what waits first."),
    ).toBeTruthy();
    expect(modeLabelOf(dialog)).toBe("Supervised");
  });

  it("keeps the focus on the setting while the chosen one is on its way", async () => {
    const shell = shellWith(notes({ mode: "supervised" }));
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
    const dialog = await openSkill(userEvent.setup());
    const release = shell.hold("write");

    chooseSkillMode(dialog, "frozen");

    await waitFor(() => {
      expect(modeSelectOf(dialog).getAttribute("aria-disabled")).toBe("true");
      expect(document.activeElement).toBe(modeSelectOf(dialog));
    });

    release();
    await findNotice("Set to Frozen.");
    expect(document.activeElement).toBe(modeSelectOf(dialog));
  });
});

describe("the page keeps itself true", () => {
  function refocus(): void {
    fireEvent(window, new Event("focus"));
  }

  it("closes an open skill that is gone when the list is read again, and says so", async () => {
    const shell = shellWith(notes({}));
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    await openSkill(user);
    // Another window removed it.
    shell.skills = [];

    refocus();

    await findNotice("This changed while you were looking.");
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });

    // Someone restored it: its dialog does not come back by itself.
    shell.skills = [notes({})];
    refocus();
    expect(await findListRow("notes")).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it.each(["list", "deleted"] as const)(
    "drops what Deleted listed when the %s read is refused, and shows it again after Retry",
    async (route) => {
      const shell = new SkillStoreShell();
      shell.deleted = [deletedSkill({ skillId: "notes", restore: "v1" })];
      mountSkillsPage(shell, "team", "admin");
      const user = userEvent.setup();
      await user.click(await screen.findByRole("tab", { name: /^Deleted/ }));
      const panel = within(screen.getByRole("tabpanel", { name: /^Deleted/ }));
      expect(await panel.findByText("notes")).toBeTruthy();

      shell.failing.set(route, {
        kind: "answered",
        status: 403,
        text: JSON.stringify({ code: "environment_action_forbidden" }),
      });
      refocus();

      expect(
        await panel.findByText("Couldn't read Acme's skills."),
      ).toBeTruthy();
      expect(panel.queryByText("notes")).toBeNull();
      shell.failing.delete(route);
      await user.click(panel.getByRole("button", { name: "Retry" }));
      expect(await panel.findByText("notes")).toBeTruthy();
    },
  );

  it("reads a refused Deleted list again on Retry from the Skills tab", async () => {
    const shell = shellWith(notes({}));
    shell.failing.set("deleted", {
      kind: "answered",
      status: 403,
      text: JSON.stringify({ code: "environment_action_forbidden" }),
    });
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const panel = within(
      await screen.findByRole("tabpanel", { name: /^Skills/ }),
    );
    expect(await panel.findByText("Couldn't read Acme's skills.")).toBeTruthy();

    shell.failing.delete("deleted");
    await user.click(panel.getByRole("button", { name: "Retry" }));

    expect(await findListRow("notes")).toBeTruthy();
    expect(panel.queryByText("Couldn't read Acme's skills.")).toBeNull();
  });

  it("closes an open review whose change was settled elsewhere, and says so", async () => {
    const shell = shellWith(notes({ mode: "supervised", waiting: [CHANGE] }));
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    await openReview(user);
    shell.skills = [notes({ mode: "supervised" })];

    refocus();

    await findNotice("This changed while you were looking.");
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    expect(screen.getByText("Nothing waits.")).toBeTruthy();
  });

  it("shows a change made elsewhere when the window regains focus, with no reload", async () => {
    const shell = shellWith(notes({}));
    mountSkillsPage(shell, "team", "admin");
    await findListRow("notes");
    expect(screen.getByRole("tab", { name: "Needs approval" })).toBeTruthy();
    shell.skills = [notes({ waiting: [CHANGE] })];

    refocus();

    expect(await openNeedsApproval()).toBeTruthy();
  });

  it("keeps the list and the search when a read fails with no network, says so with Retry beside them, and Retry reads the list again", async () => {
    const shell = shellWith(notes({}));
    const { harness } = mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const listKey = skillStoreQueryKeys.list(SIGNED_IN_USER, ENVIRONMENT_ID);
    await findListRow("notes");
    await user.type(
      screen.getByRole("searchbox", { name: "Search skills" }),
      "not",
    );
    shell.failing.set("list", { kind: "no_response" });
    const failed = whenQueryState(harness, listKey, () => {
      const state = harness.queryClient.getQueryState(listKey);
      return state?.status === "error" && state.fetchStatus === "idle";
    });

    refocus();
    await act(async () => {
      await failed;
    });

    expect(await findListRow("notes")).toBeTruthy();
    expect(searchBoxText()).toBe("not");
    expect(screen.getByText("Couldn't read Acme's skills.")).toBeTruthy();
    const retry = screen.getByRole("button", { name: "Retry" });

    // What the fresh read returns that the kept list does not, so recovery shows.
    shell.failing.delete("list");
    shell.skills = [notes({ waiting: [CHANGE] })];
    const readsBeforeRetry = shell.callsTo("list").length;
    const recovered = whenQueryState(harness, listKey, () => {
      const state = harness.queryClient.getQueryState(listKey);
      return state?.status === "success" && state.fetchStatus === "idle";
    });
    await user.click(retry);
    await act(async () => {
      await recovered;
    });

    expect(shell.callsTo("list")).toHaveLength(readsBeforeRetry + 1);
    expect(
      screen.getByRole("tab", { name: /^Needs approval\s*1$/ }),
    ).toBeTruthy();
    expect(screen.queryByText("Couldn't read Acme's skills.")).toBeNull();
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    expect(searchBoxText()).toBe("not");
  });

  it("says it could not read the skills, with Retry, when there is nothing to show, and Retry reads them again", async () => {
    const shell = shellWith(notes({}));
    shell.failing.set("list", { kind: "no_response" });
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();

    expect(
      await screen.findByText("Couldn't read Acme's skills."),
    ).toBeTruthy();
    shell.failing.delete("list");
    await user.click(screen.getAllByRole("button", { name: "Retry" })[0]);

    expect(await findListRow("notes")).toBeTruthy();
  });

  it("leaves a failed action's dialog and search as they were when there is no network", async () => {
    const shell = shellWith(notes({ mode: "supervised", waiting: [CHANGE] }));
    const { harness } = mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const listKey = skillStoreQueryKeys.list(SIGNED_IN_USER, ENVIRONMENT_ID);
    await user.type(
      await screen.findByRole("searchbox", { name: "Search skills" }),
      "not",
    );
    const review = await openReview(user);
    shell.failing.set("write", { kind: "no_response" });
    shell.failing.set("list", { kind: "no_response" });
    // The failed write re-reads the list, which fails in the same outage.
    const listReadFailed = whenQueryState(harness, listKey, () => {
      const state = harness.queryClient.getQueryState(listKey);
      return state?.status === "error" && state.fetchStatus === "idle";
    });

    await user.click(within(review).getByRole("button", { name: "Accept" }));

    await findNotice("Couldn't accept the change.");
    await act(async () => {
      await listReadFailed;
    });
    const open = screen.getByRole("dialog");
    expect(screen.getByText("Couldn't read Acme's skills.")).toBeTruthy();
    await user.click(within(open).getByRole("button", { name: "Close" }));
    await openPageTab("Skills");
    expect(searchBoxText()).toBe("not");
  });
});
