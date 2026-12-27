import "../../../../../__tests__/test-browser-apis";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  competingImportedSkill,
  customizedRepositoryUpdate,
  ordinaryChangeSkill,
  shellWithSettlement,
} from "./skill-needs-approval-test-support";
import {
  SkillStoreShell,
  byBot,
  findListRow,
  findNotice,
  labeledModeSelectOf,
  listedSkill,
  minutesAgo,
  mountSkillsPage,
  needsApprovalRowButton,
  openNeedsApproval,
  unmountSkillsPage,
  waitingChange,
  type ListedSkill,
  type ShellAnswer,
} from "./skill-store-test-support";

vi.mock("@/components/diff/diff-content-primitive", async () => {
  const { DiffStandIn, DiffFrameStandIn } = await import("./diff-stand-in");
  return {
    DiffContentFrame: DiffFrameStandIn,
    DiffContentPrimitive: DiffStandIn,
  };
});

afterEach(unmountSkillsPage);

const REFUSED: ShellAnswer = { status: 500, body: { code: "internal_error" } };

const ALPHA = ordinaryChangeSkill("alpha", "alpha-w1", "A.", minutesAgo(60));
const BETA = ordinaryChangeSkill("beta", "beta-w1", "B.", minutesAgo(30));

/** A skill made here on which a bot's change and a second one wait. */
const COMPETING: ListedSkill = listedSkill({
  skillId: "notes",
  mode: "supervised",
  waiting: [
    waitingChange({
      version: "notes-w1",
      name: "notes",
      by: byBot("Release bot"),
      at: minutesAgo(40),
    }),
    waitingChange({
      version: "notes-w2",
      name: "notes",
      by: byBot("Scribe"),
      at: minutesAgo(10),
    }),
  ],
});

/** Every notice on the screen, in words. */
function notices(): string[] {
  return Array.from(
    document.querySelectorAll("[data-sonner-toast]"),
    (notice) => notice.textContent,
  );
}

async function openReview(
  user: UserEvent,
  shell: SkillStoreShell,
  name: string,
): Promise<HTMLElement> {
  mountSkillsPage(shell, "team", "admin");
  const table = await openNeedsApproval();
  await user.click(needsApprovalRowButton(table, name, false));
  const review = await screen.findByRole("dialog", { name });
  await within(review).findByTestId("diff-patch");
  return review;
}

/** The footer's button, once it takes a press. */
async function choice(review: HTMLElement, name: string): Promise<HTMLElement> {
  const button = within(review).getByRole("button", { name });
  await waitFor(() => expect(button.hasAttribute("disabled")).toBe(false));
  return button;
}

describe("what comes of a decision, in the review's window", () => {
  it.each([
    { pressed: "Approve", skill: ALPHA, said: "Approved" },
    { pressed: "Approve Scribe's", skill: COMPETING, said: "Approved" },
    { pressed: "Decline both", skill: COMPETING, said: "Declined" },
  ])(
    "says over the buttons that $pressed failed, and a second press sends it",
    async ({ pressed, skill, said }) => {
      const shell = shellWithSettlement([skill]);
      const made = shell.onWrite;
      shell.onWrite = () => REFUSED;
      const user = userEvent.setup();
      const review = await openReview(user, shell, skill.skillId);
      const button = await choice(review, pressed);

      await user.click(button);

      const alert = await within(review).findByRole("alert");
      expect(alert.textContent).toContain("Couldn't");
      expect(alert.compareDocumentPosition(button)).toBe(
        Node.DOCUMENT_POSITION_FOLLOWING,
      );
      shell.onWrite = made;
      await user.click(await choice(review, pressed));
      // Later than a notice of the failure would have been.
      await waitFor(() =>
        expect(notices().some((words) => words.startsWith(said))).toBe(true),
      );
      expect(notices().filter((words) => words.includes("Couldn't"))).toEqual(
        [],
      );
    },
  );

  it("tells a screen reader of each anew, until a step by an arrow or another window", async () => {
    const shell = shellWithSettlement(
      ["alpha", "beta", "gamma", "delta"].map((skillId, index) =>
        ordinaryChangeSkill(
          skillId,
          `${skillId}-w1`,
          "Changed.",
          minutesAgo(90 - index),
        ),
      ),
    );
    const user = userEvent.setup();
    const review = await openReview(user, shell, "alpha");
    const approveAndSee = async (next: string): Promise<HTMLElement> => {
      await user.click(await choice(review, "Approve"));
      await screen.findByRole("dialog", { name: next });
      return within(review).getByText("Approved", {
        selector: "[role=status] *",
      });
    };

    const first = await approveAndSee("beta");
    // The same words again are a new line, which is read again.
    expect(await approveAndSee("gamma")).not.toBe(first);
    await user.click(
      within(review).getByRole("button", { name: "Next change" }),
    );
    await screen.findByRole("dialog", { name: "delta" });
    expect(within(review).queryByText("Approved")).toBeNull();

    await user.click(
      within(review).getByRole("button", { name: "Previous change" }),
    );
    await screen.findByRole("dialog", { name: "gamma" });
    await approveAndSee("delta");
    await user.click(within(review).getByRole("button", { name: "Close" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await user.click(
      needsApprovalRowButton(await openNeedsApproval(), "delta", false),
    );
    const again = await screen.findByRole("dialog", { name: "delta" });
    expect(within(again).queryByText("Approved")).toBeNull();
  });

  it("says the last in a notice, and none before it", async () => {
    const shell = shellWithSettlement([ALPHA, BETA]);
    const user = userEvent.setup();
    const review = await openReview(user, shell, "alpha");
    await user.click(await choice(review, "Approve"));
    await screen.findByRole("dialog", { name: "beta" });

    await user.click(await choice(review, "Approve"));

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await findNotice("Approved");
    expect(notices()).toHaveLength(1);
  });

  it.each([
    { outcome: "what was done", answer: null, words: "Approved" },
    { outcome: "a failure", answer: REFUSED, words: "Couldn't" },
  ])(
    "says $outcome in a notice where the window is closed before the answer",
    async ({ answer, words }) => {
      const shell = shellWithSettlement([ALPHA, BETA]);
      if (answer !== null) shell.onWrite = () => answer;
      const user = userEvent.setup();
      const review = await openReview(user, shell, "alpha");
      const release = shell.hold("write");
      await user.click(await choice(review, "Approve"));

      await user.keyboard("{Escape}");
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      expect(notices()).toEqual([]);
      release();

      await waitFor(() =>
        expect(notices().some((notice) => notice.includes(words))).toBe(true),
      );
    },
  );
});

describe("the review of a repository's update to a skill edited here", () => {
  const update = customizedRepositoryUpdate({
    at: minutesAgo(20),
    owner: { kind: "team", name: "Acme" },
  });

  it.each<{
    readonly where: string;
    readonly on: "team" | "personal";
    readonly role: "admin" | "owner" | "editor";
    readonly skill: ListedSkill;
    readonly line: string | null;
  }>([
    {
      where: "a team",
      on: "team",
      role: "admin",
      skill: update,
      line: "Taking theirs replaces your team's edits.",
    },
    {
      where: "Personal",
      on: "personal",
      role: "owner",
      skill: customizedRepositoryUpdate({
        at: minutesAgo(20),
        owner: { kind: "user", name: null },
      }),
      line: "Taking theirs replaces your edits.",
    },
    {
      where: "a team where another change competes",
      on: "team",
      role: "admin",
      skill: competingImportedSkill({ reviewer: true }),
      line: "Approving it replaces your team's edits.",
    },
    {
      where: "a team, to a member",
      on: "team",
      role: "editor",
      skill: { ...update, reviewer: false },
      line: null,
    },
  ])(
    "says what taking it does to the edits, in $where",
    async ({ on, role, skill, line }) => {
      const shell = shellWithSettlement([skill]);
      shell.reviewer = skill.reviewer;
      mountSkillsPage(shell, on, role);
      const user = userEvent.setup();
      const table = await openNeedsApproval();
      const name = skill.inUse?.name ?? skill.skillId;

      await user.click(needsApprovalRowButton(table, name, false));
      const review = await screen.findByRole("dialog", { name });
      // The line is said of the update, which is not the first where others wait.
      const tab = within(review).queryByRole("tab", { name: /^acme\/skills/ });
      if (tab !== null) await user.click(tab);
      await within(review).findByTestId("diff-patch");

      expect(
        within(review).queryByText(/ replaces .* edits\.$/)?.textContent ??
          null,
      ).toBe(line);
    },
  );
});

describe("the left side of two changes that compete", () => {
  it.each([
    { on: "a skill made here", skill: COMPETING, side: "Now", not: "Yours" },
    {
      on: "an edited import",
      skill: competingImportedSkill({ reviewer: true }),
      side: "Yours",
      not: "Now",
    },
  ])('is "$side" on $on', async ({ skill, side, not }) => {
    const user = userEvent.setup();
    const review = await openReview(
      user,
      shellWithSettlement([skill]),
      skill.inUse?.name ?? skill.skillId,
    );

    expect(within(review).getByText(side)).toBeTruthy();
    expect(within(review).queryByText(not)).toBeNull();
  });
});

describe("a review opened from Review in a row's mode list", () => {
  it("gives the keyboard back to that mode as it closes", async () => {
    const shell = shellWithSettlement([COMPETING]);
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const row = await findListRow("notes");
    await user.click(labeledModeSelectOf(row, "Mode of notes"));
    const option = await screen.findByRole("option", { name: "Review" });
    fireEvent.focus(option);
    fireEvent.keyDown(option, { key: "Enter" });
    await screen.findByRole("dialog", { name: "notes" });

    await user.keyboard("{Escape}");

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() =>
      expect(document.activeElement).toBe(
        labeledModeSelectOf(row, "Mode of notes"),
      ),
    );
  });
});
