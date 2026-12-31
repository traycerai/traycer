import "../../../../../__tests__/test-browser-apis";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  SkillStoreShell,
  answered,
  byBot,
  bySource,
  findListRow,
  findNotice,
  historyVersion,
  listedSkill,
  mountSkillsPage,
  noticeIsShown,
  unmountSkillsPage,
  waitingChange,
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

const REPOSITORY = "acme/skills";

/** The repository's newer text, waiting on the imported skill. */
const UPDATE = waitingChange({
  version: "upstream",
  name: "notes",
  by: bySource(REPOSITORY),
});
/** A bot's change waiting on the same skill. */
const PROPOSAL = waitingChange({
  version: "scribes",
  name: "notes",
  by: byBot("Scribe"),
});

/** A skill imported from a branch, at `notes-v1`, with `fields` saying what waits. */
function notes(fields: Partial<ListedSkill>): ListedSkill {
  return listedSkill({
    skillId: "notes",
    mode: "supervised",
    source: {
      label: REPOSITORY,
      home: "traycer",
      refKind: "branch",
      ref: "main",
      commitSha: "4f2a9c1000000000000000000000000000000000",
      subpath: "",
      settled: "notes-v1",
    },
    ...fields,
  });
}

function shellWithSkill(skill: ListedSkill): SkillStoreShell {
  const shell = new SkillStoreShell();
  shell.skills = [skill];
  shell.reviewer = skill.reviewer;
  for (const [version, text] of [
    ["notes-v1", "# Old notes\n"],
    ["upstream", "# New notes\n"],
    ["scribes", "# Scribe's notes\n"],
  ])
    shell.addVersion(version, { "SKILL.md": text }, { name: "notes" });
  shell.histories.set("notes", [
    historyVersion({ version: "notes-v1", reason: "Imported" }),
  ]);
  return shell;
}

async function openNotes(user: UserEvent): Promise<HTMLElement> {
  await user.click(await findListRow("notes"));
  return screen.findByRole("dialog", { name: "notes" });
}

/** Opens the review of what waits from the opened skill. */
async function openReviewOf(
  shell: SkillStoreShell,
  user: UserEvent,
): Promise<HTMLElement> {
  mountSkillsPage(shell, "team", "admin");
  const dialog = await openNotes(user);
  await user.click(within(dialog).getByRole("button", { name: "Review" }));
  await screen.findByRole("button", { name: /^(Approve|Delete it)$/ });
  return screen.getByRole("dialog");
}

describe("a review opened from the skill", () => {
  it("goes back to the skill when it is closed", async () => {
    const user = userEvent.setup();
    const review = await openReviewOf(
      shellWithSkill(notes({ waiting: [PROPOSAL] })),
      user,
    );

    await user.click(within(review).getByRole("button", { name: "Close" }));

    const dialog = await screen.findByRole("dialog", { name: "notes" });
    expect(within(dialog).getByRole("tab", { name: "History" })).toBeTruthy();
  });

  it("leaves the keyboard on Review when Escape closes it", async () => {
    const user = userEvent.setup();
    await openReviewOf(shellWithSkill(notes({ waiting: [PROPOSAL] })), user);

    await user.keyboard("{Escape}");

    const dialog = await screen.findByRole("dialog", { name: "notes" });
    await waitFor(() => {
      expect(document.activeElement).toBe(
        within(dialog).getByRole("button", { name: "Review" }),
      );
    });
  });

  it("goes back to the skill once its last change is approved", async () => {
    const shell = shellWithSkill(notes({ waiting: [PROPOSAL] }));
    shell.onWrite = () => {
      shell.skills = [notes({ waiting: [] })];
      return answered({
        outcome: "live",
        skillId: "notes",
        version: "scribes",
      });
    };
    const user = userEvent.setup();
    const review = await openReviewOf(shell, user);

    await user.click(within(review).getByRole("button", { name: "Approve" }));

    await findNotice("Approved");
    const dialog = await screen.findByRole("dialog", { name: "notes" });
    expect(within(dialog).getByRole("tab", { name: "History" })).toBeTruthy();
  });

  it("closes on the page when the decision took the skill away", async () => {
    const shell = shellWithSkill(
      notes({ waiting: [{ ...PROPOSAL, gone: true }] }),
    );
    shell.onWrite = () => {
      shell.skills = [];
      return answered({
        outcome: "live",
        skillId: "notes",
        version: "scribes",
      });
    };
    const user = userEvent.setup();
    const review = await openReviewOf(shell, user);

    await user.click(within(review).getByRole("button", { name: "Delete it" }));

    await findNotice("Approved");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(noticeIsShown("This changed while you were looking.")).toBe(false);
  });
});

describe("what waits on an opened skill that was imported", () => {
  it.each([
    {
      waits: "an update from its repository",
      waiting: [UPDATE],
      line: "acme/skills has an update.",
    },
    {
      waits: "that and a bot's change",
      waiting: [UPDATE, PROPOSAL],
      line: "2 changes need approval.",
    },
  ])(
    "is one line with Review, which takes nothing by itself, for $waits",
    async ({ waiting, line }) => {
      const shell = shellWithSkill(notes({ waiting }));
      mountSkillsPage(shell, "team", "admin");
      const user = userEvent.setup();
      const dialog = await openNotes(user);

      expect(within(dialog).getByText(line)).toBeTruthy();
      await user.click(within(dialog).getByRole("button", { name: "Review" }));

      await screen.findByRole("button", { name: /^Approve/ });
      expect(shell.writes()).toEqual([]);
    },
  );

  it("has View in place of Review for a member", async () => {
    mountSkillsPage(
      shellWithSkill(notes({ waiting: [UPDATE], reviewer: false })),
      "team",
      "editor",
    );
    const user = userEvent.setup();
    const dialog = await openNotes(user);

    expect(within(dialog).getByText("acme/skills has an update.")).toBeTruthy();
    expect(within(dialog).getByRole("button", { name: "View" })).toBeTruthy();
    expect(within(dialog).queryByRole("button", { name: "Review" })).toBeNull();
  });
});
