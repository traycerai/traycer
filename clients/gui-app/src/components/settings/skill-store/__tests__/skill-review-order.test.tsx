import "../../../../../__tests__/test-browser-apis";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { resetSettingsOpenIntentForTests } from "@/stores/tabs/settings-open-intent-store";
import { RELEASE_TASK } from "./skill-list-world";
import { box, groupBy, openFilter } from "./skill-store-list-test-support";
import {
  SkillStoreShell,
  byBot,
  minutesAgo,
  mountSkillsPage,
  needsApprovalRowButton,
  queryNeedsApprovalRowButton,
  unmountSkillsPage,
  type ListedSkill,
  openNeedsApproval,
} from "./skill-store-test-support";
import {
  skillWaiting,
  changeOn,
  shellOf,
  reviewShowing,
  decide,
  stepButton,
  refocus,
  askFor,
  openReviewAt,
} from "./skill-review-steps-test-support";

vi.mock("@/components/diff/diff-content-primitive", async () => {
  const { DiffStandIn, DiffFrameStandIn } = await import("./diff-stand-in");
  return {
    DiffContentFrame: DiffFrameStandIn,
    DiffContentPrimitive: DiffStandIn,
  };
});
vi.mock(
  "@/components/settings/host-scope/use-host-scope",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/components/settings/host-scope/use-host-scope")
    >()),
    usePersonalHostScope: () => ({ hosts: [] }),
  }),
);

afterEach(() => {
  unmountSkillsPage();
  resetSettingsOpenIntentForTests();
});

describe("the order a review steps through", () => {
  /** Three that wait, "other" between two notes by how long, and on a task of its own. */
  function notesAndOther(): SkillStoreShell {
    const waitingSince = (skillId: string, minutes: number): ListedSkill =>
      skillWaiting(skillId, [
        changeOn(skillId, `${skillId}-w`, minutesAgo(minutes)),
      ]);
    const other = waitingSince("other", 60);
    if (other.inUse === null) throw new Error("other is in use");
    return shellOf(
      waitingSince("note-a", 30),
      { ...other, inUse: { ...other.inUse, places: [RELEASE_TASK] } },
      waitingSince("note-b", 90),
    );
  }

  async function open(
    user: UserEvent,
    table: HTMLElement,
    skillId: string,
  ): Promise<HTMLElement> {
    await user.click(needsApprovalRowButton(table, skillId, false));
    return reviewShowing(skillId, `${skillId}-w`);
  }

  async function sortByWhen(
    user: UserEvent,
    table: HTMLElement,
  ): Promise<void> {
    await user.click(within(table).getByRole("button", { name: "When" }));
  }

  it.each<{
    readonly table: string;
    readonly arrange: (user: UserEvent, table: HTMLElement) => Promise<void>;
    readonly opened: string;
    readonly place: string;
    readonly arrow: "Previous change" | "Next change";
    readonly beside: string;
  }>([
    {
      table: "sorted",
      arrange: sortByWhen,
      opened: "other",
      place: "2 of 3",
      arrow: "Previous change",
      beside: "note-b",
    },
    {
      table: "searched",
      arrange: (user) =>
        user.type(
          screen.getByRole("searchbox", { name: "Search changes" }),
          "note",
        ),
      opened: "note-b",
      place: "2 of 2",
      arrow: "Previous change",
      beside: "note-a",
    },
    {
      table: "filtered",
      arrange: async (user) => {
        await user.click(box(await openFilter(user), "All of Acme"));
        await user.keyboard("{Escape}");
      },
      opened: "note-b",
      place: "2 of 2",
      arrow: "Previous change",
      beside: "note-a",
    },
    {
      table: "grouped",
      arrange: (user) => groupBy(user, "Who gets it"),
      opened: "note-b",
      place: "2 of 3",
      arrow: "Next change",
      beside: "other",
    },
  ])(
    "is that of the $table table it was opened from",
    async ({ arrange, opened, place, arrow, beside }) => {
      mountSkillsPage(notesAndOther(), "team", "admin");
      const user = userEvent.setup();
      const table = await openNeedsApproval();
      await arrange(user, table);
      await waitFor(() => {
        expect(queryNeedsApprovalRowButton(table, opened, false)).toBeTruthy();
      });

      const review = await open(user, table, opened);

      expect(within(review).getByText(place)).toBeTruthy();
      await user.click(stepButton(review, arrow));
      await reviewShowing(beside, `${beside}-w`);
    },
  );

  it("is that table's also for the step after a decision", async () => {
    mountSkillsPage(notesAndOther(), "team", "admin");
    const user = userEvent.setup();
    const table = await openNeedsApproval();
    await sortByWhen(user, table);
    const review = await open(user, table, "other");

    await decide(user, review, "Approve");

    const next = await reviewShowing("note-a", "note-a-w");
    expect(within(next).getByText("2 of 2")).toBeTruthy();
  });

  it("counts a change that arrives meanwhile, where the table was opened from as it is", async () => {
    const shell = notesAndOther();
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const table = await openNeedsApproval();
    const review = await open(user, table, "note-a");
    expect(within(review).getByText("1 of 3")).toBeTruthy();

    shell.skills = [
      ...shell.skills,
      skillWaiting("later", [changeOn("later", "later-w", minutesAgo(1))]),
    ];
    refocus();

    expect(await within(review).findByText("2 of 4")).toBeTruthy();
  });
});

const ONLY_ADMINS = "Only an admin or editor can do this.";

/** What the open review says of a failed decision; null for nothing. */
function refusal(): string | null {
  const review = screen.getByRole("dialog", { name: "alpha" });
  return within(review).queryByRole("alert")?.textContent ?? null;
}

async function approve(user: UserEvent): Promise<void> {
  const review = screen.getByRole("dialog", { name: "alpha" });
  const button = await waitFor(() => {
    const found = within(review).getByRole("button", { name: /^Approve / });
    expect(found.hasAttribute("disabled")).toBe(false);
    return found;
  });
  await user.click(button);
}

describe("a refusal in a review that a chat's card asks into", () => {
  it.each([
    { asked: "the other change", version: "alpha-2" },
    { asked: "the refused change again", version: "alpha-1" },
  ])(
    "is gone where the card asks for $asked, and one of the new opening stands there",
    async ({ version }) => {
      const shell = shellOf(
        skillWaiting("alpha", [
          changeOn("alpha", "alpha-1", minutesAgo(30)),
          changeOn("alpha", "alpha-2", minutesAgo(40)),
        ]),
      );
      shell.onWrite = () => ({
        status: 403,
        body: { code: "skill_reviewer_only" },
      });
      mountSkillsPage(shell, "team", "admin");
      const user = userEvent.setup();
      await openReviewAt(user, 0);
      await reviewShowing("alpha", "alpha-1");
      await approve(user);
      await waitFor(() => expect(refusal()).toContain(ONLY_ADMINS));

      askFor("alpha", version);

      await waitFor(() => expect(refusal()).toBeNull());
      await reviewShowing("alpha", version);
      await approve(user);
      await waitFor(() => expect(refusal()).toContain(ONLY_ADMINS));
      expect(shell.writes()).toHaveLength(2);
    },
  );
});

describe("a refusal in a review of two authors' changes to one skill", () => {
  /** Opens the review, which starts on Scribe's change, the newer one, with the store refusing every write. */
  async function openRefusing(): Promise<{
    readonly user: UserEvent;
    readonly tabs: readonly [HTMLElement, HTMLElement];
  }> {
    const shell = shellOf(
      skillWaiting("alpha", [
        changeOn("alpha", "alpha-1", minutesAgo(30)),
        {
          ...changeOn("alpha", "alpha-2", minutesAgo(40)),
          by: byBot("Linter"),
        },
      ]),
    );
    shell.onWrite = () => ({
      status: 403,
      body: { code: "skill_reviewer_only" },
    });
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    await openReviewAt(user, 0);
    const review = await reviewShowing("alpha", "alpha-1");
    const [first, second] = within(review).getAllByRole("tab");
    return { user, tabs: [first, second] };
  }

  async function show(
    user: UserEvent,
    tab: HTMLElement,
    version: string,
  ): Promise<void> {
    await user.click(tab);
    await reviewShowing("alpha", version);
  }

  it("says why Approve was refused beside that change alone", async () => {
    const {
      user,
      tabs: [first, second],
    } = await openRefusing();
    await approve(user);
    await waitFor(() => expect(refusal()).toContain(ONLY_ADMINS));

    await show(user, second, "alpha-2");
    expect(refusal()).toBeNull();

    await show(user, first, "alpha-1");
    expect(refusal()).toContain(ONLY_ADMINS);
  });

  it("says why Decline both was refused beside each, as it is about both", async () => {
    const {
      user,
      tabs: [first, second],
    } = await openRefusing();
    await decide(
      user,
      screen.getByRole("dialog", { name: "alpha" }),
      "Decline both",
    );
    await waitFor(() => expect(refusal()).toContain(ONLY_ADMINS));

    await show(user, second, "alpha-2");
    expect(refusal()).toContain(ONLY_ADMINS);

    await show(user, first, "alpha-1");
    expect(refusal()).toContain(ONLY_ADMINS);
  });
});
