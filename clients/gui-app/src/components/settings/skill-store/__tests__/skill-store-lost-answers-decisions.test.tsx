import "../../../../../__tests__/test-browser-apis";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  deletion,
  openHistory,
  openRow,
  rowsOf,
  skillLine,
} from "./history-test-support";
import {
  CHANGE,
  TEN_MINUTES_AGO,
  notes,
  openReview,
  shellWith,
} from "./skill-store-actions-test-support";
import {
  dismissNotices,
  loseAnswersOnly,
  loseBeforeArrival,
  saysFailed,
} from "./skill-store-lost-answers-test-support";
import {
  RESTORE_NAME,
  SkillStoreShell,
  answered,
  byPerson,
  findListRow,
  findNotice,
  historyVersion,
  listedSkill,
  logEntry,
  minutesAgo,
  mountSkillsPage,
  noticeIsShown,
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

/** `notes` with `version` in use and shared, and nothing waiting. */
function settledAt(version: string): ListedSkill {
  return notes({
    mode: "supervised",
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

/** `notes`, Supervised, with one change waiting on it. */
function shellWaiting(): SkillStoreShell {
  return shellWith(notes({ mode: "supervised", waiting: [CHANGE] }));
}

/** What the skill's history then says of the change that waited. */
function decided(shell: SkillStoreShell, as: "accepted" | "declined"): void {
  shell.histories.set("notes", [
    historyVersion({ version: "v1" }),
    historyVersion({ version: CHANGE.version, decided: as }),
  ]);
}

function decision(
  review: HTMLElement,
  name: "Approve" | "Decline",
): HTMLElement {
  return within(review).getByRole("button", { name });
}

async function canPress(button: HTMLElement): Promise<void> {
  await waitFor(() => {
    expect(button.hasAttribute("disabled")).toBe(false);
  });
}

describe("a decision whose answer is lost", () => {
  it.each([
    {
      decide: "Approve",
      as: "accepted",
      left: "w1",
      line: "Couldn't approve the change.",
      said: "Approved",
    },
    {
      decide: "Decline",
      as: "declined",
      left: "v1",
      line: "Couldn't decline the change.",
      said: "Declined",
    },
  ] as const)(
    "$decide says it failed where nothing was made, and $said where only the answer was lost",
    async ({ decide, as, left, line, said }) => {
      const shell = shellWaiting();
      shell.onWrite = () => {
        shell.skills = [settledAt(left)];
        decided(shell, as);
        return answered({ outcome: "live", skillId: "notes", version: left });
      };
      mountSkillsPage(shell, "team", "admin");
      const user = userEvent.setup();
      const review = await openReview(user);

      loseBeforeArrival(shell, "write", []);
      await user.click(decision(review, decide));
      await saysFailed(line);
      await dismissNotices();
      loseAnswersOnly(shell, "write");
      await canPress(decision(review, decide));
      await user.click(decision(review, decide));

      expect(await findNotice(said)).toBeTruthy();
      expect(document.body.textContent).not.toContain(line);
      expect(shell.writes()).toHaveLength(2);
    },
  );
});

describe("a restore whose answer is lost", () => {
  it("says it failed where nothing was made, and Restored where only the answer was lost", async () => {
    const shell = new SkillStoreShell();
    shell.addVersion("v1", { "SKILL.md": "the steps\n" }, { name: "notes" });
    shell.log = [
      logEntry({
        at: minutesAgo(20),
        by: byPerson("Dana"),
        lines: [
          skillLine(
            "notes",
            deletion("v1", { state: "open", base: "gone-1", version: "v1" }),
          ),
        ],
      }),
    ];
    shell.onWrite = () => {
      // The restored copy, a version of its own that holds what was deleted.
      shell.addVersion("v3", { "SKILL.md": "the steps\n" }, { name: "notes" });
      shell.skills = [listedSkill({ skillId: "notes", shared: "v3" })];
      return answered({ outcome: "live", skillId: "notes", version: "v3" });
    };
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const table = await openHistory(user);
    const dialog = await openRow(user, rowsOf(table)[0]);
    const press = async (): Promise<void> => {
      const restore = await within(dialog).findByRole("button", {
        name: RESTORE_NAME,
      });
      await waitFor(() => {
        expect(restore.getAttribute("aria-disabled")).toBeNull();
      });
      await user.click(restore);
    };

    loseBeforeArrival(shell, "write", []);
    await press();
    await saysFailed("Couldn't restore notes.");
    await dismissNotices();
    loseAnswersOnly(shell, "write");
    await press();

    expect(await findNotice("Restored")).toBeTruthy();
    expect(shell.writes()).toHaveLength(2);
  });
});

describe("a lost answer after somebody else got there first", () => {
  it.each([
    {
      decide: "Approve",
      they: "declined the change",
      as: "declined",
      theirs: settledAt("v1"),
      line: "Couldn't approve the change.",
      said: "Approved",
    },
    {
      decide: "Approve",
      they: "declined the change and then edited the skill",
      as: "declined",
      theirs: settledAt("v9"),
      line: "Couldn't approve the change.",
      said: "Approved",
    },
    {
      decide: "Decline",
      they: "approved the change",
      as: "accepted",
      theirs: settledAt("w1"),
      line: "Couldn't decline the change.",
      said: "Declined",
    },
  ] as const)(
    "$decide is no success of mine where another admin $they meanwhile",
    async ({ decide, as, theirs, line, said }) => {
      const shell = shellWaiting();
      shell.addVersion("v9", { "SKILL.md": "theirs\n" }, { name: "notes" });
      mountSkillsPage(shell, "team", "admin");
      const user = userEvent.setup();
      const review = await openReview(user);
      const release = shell.hold("write");

      await user.click(decision(review, decide));
      await waitFor(() => expect(shell.callsTo("write")).toHaveLength(1));
      shell.skills = [theirs];
      decided(shell, as);
      loseBeforeArrival(shell, "write", []);
      release();

      await saysFailed(line);
      expect(noticeIsShown(said)).toBe(false);
    },
  );

  it("Decline says Declined where only the answer was lost, though somebody has edited the skill since", async () => {
    const shell = shellWaiting();
    shell.addVersion("v9", { "SKILL.md": "theirs\n" }, { name: "notes" });
    shell.onWrite = () => {
      shell.skills = [settledAt("v9")];
      decided(shell, "declined");
      return answered({ outcome: "live", skillId: "notes", version: "v1" });
    };
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const review = await openReview(user);

    loseAnswersOnly(shell, "write");
    await user.click(decision(review, "Decline"));

    expect(await findNotice("Declined")).toBeTruthy();
    expect(document.body.textContent).not.toContain("Couldn't");
  });

  it("an edit is no success of mine where somebody else edited meanwhile", async () => {
    const shell = shellWith(notes({}));
    shell.addVersion(
      "v1",
      { "SKILL.md": "---\nname: notes\ndescription: Notes.\n---\nKeep.\n" },
      { name: "notes" },
    );
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    await user.click(await findListRow("notes"));
    const dialog = await screen.findByRole("dialog", { name: "notes" });
    await user.click(
      await within(dialog).findByRole("button", { name: "Edit" }),
    );
    await user.type(
      within(dialog).getByRole("textbox", { name: "Text of SKILL.md" }),
      "Mine.",
    );
    const release = shell.hold("write");

    await user.click(within(dialog).getByRole("button", { name: /^Save/ }));
    await waitFor(() => expect(shell.callsTo("write")).toHaveLength(1));
    shell.addVersion("v9", { "SKILL.md": "theirs\n" }, { name: "notes" });
    shell.skills = [settledAt("v9")];
    loseBeforeArrival(shell, "write", []);
    release();

    await saysFailed("Couldn't save notes.");
    expect(noticeIsShown("Saved")).toBe(false);
  });
});
