import "../../../../../__tests__/test-browser-apis";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { resetSettingsOpenIntentForTests } from "@/stores/tabs/settings-open-intent-store";
import { RELEASE_TASK } from "./skill-list-world";
import { box, groupBy, openFilter } from "./skill-store-list-test-support";
import {
  SkillStoreShell,
  chooseMode,
  minutesAgo,
  labeledModeSelectOf,
  modeValue,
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
  threeSkills,
  shellOf,
  openReviewAt,
  reviewShowing,
  needsApprovalNames,
  decide,
  stepButton,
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

/** A skill nobody has shared or used, with one change waiting: its review is a new skill's. */
function newSkillWaiting(skillId: string, minutes: number): ListedSkill {
  return {
    ...skillWaiting(skillId, [
      changeOn(skillId, `${skillId}-w`, minutesAgo(minutes)),
    ]),
    shared: null,
    inUse: null,
  };
}

/** The review of a new skill, once it shows its "Mode" choice. */
async function newSkillReviewShowing(skillId: string): Promise<HTMLElement> {
  const review = await screen.findByRole("dialog", { name: skillId });
  await within(review).findByRole("combobox", { name: "Mode" });
  return review;
}

/** Which setting a new skill's "Mode" dropdown currently shows. */
function onceAccepted(review: HTMLElement): string {
  return modeValue(labeledModeSelectOf(review, "Mode"));
}

function refocus(): void {
  fireEvent(window, new Event("focus"));
}

describe("the stepper in a review's header", () => {
  it("is not drawn when only one change waits", async () => {
    const alpha = skillWaiting("alpha", [
      changeOn("alpha", "alpha-w", minutesAgo(30)),
    ]);
    mountSkillsPage(shellOf(alpha), "team", "admin");
    const user = userEvent.setup();
    await openReviewAt(user, 0);

    const review = await reviewShowing("alpha", "alpha-w");

    expect(
      within(review).queryByRole("button", { name: "Previous change" }),
    ).toBeNull();
    expect(
      within(review).queryByRole("button", { name: "Next change" }),
    ).toBeNull();
  });

  it("opens with the focus on the review itself, not on a Previous change that leads nowhere", async () => {
    const { alpha, beta, gamma } = threeSkills();
    mountSkillsPage(shellOf(alpha, beta, gamma), "team", "admin");
    const user = userEvent.setup();
    await openReviewAt(user, 0);

    const review = await reviewShowing("alpha", "alpha-w");

    expect(within(review).getByText("1 of 3")).toBeTruthy();
    expect(document.activeElement).toBe(review);
  });

  it("moves to the change before or after without deciding anything, and ends at the first and the last", async () => {
    const { alpha, beta, gamma } = threeSkills();
    const shell = shellOf(alpha, beta, gamma);
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    await openReviewAt(user, 0);
    let review = await reviewShowing("alpha", "alpha-w");
    expect(within(review).getByText("1 of 3")).toBeTruthy();
    expect(
      stepButton(review, "Previous change").getAttribute("aria-disabled"),
    ).toBe("true");

    await user.click(stepButton(review, "Next change"));
    review = await reviewShowing("beta", "beta-w");
    expect(within(review).getByText("2 of 3")).toBeTruthy();

    await user.click(stepButton(review, "Next change"));
    review = await reviewShowing("gamma", "gamma-w");
    expect(within(review).getByText("3 of 3")).toBeTruthy();
    expect(
      stepButton(review, "Next change").getAttribute("aria-disabled"),
    ).toBe("true");

    await user.click(stepButton(review, "Previous change"));
    review = await reviewShowing("beta", "beta-w");
    expect(within(review).getByText("2 of 3")).toBeTruthy();
    expect(shell.writes()).toEqual([]);
  });

  it("keeps the focus on the arrow that reaches either end, and a further press steps nowhere", async () => {
    const { alpha, beta, gamma } = threeSkills();
    mountSkillsPage(shellOf(alpha, beta, gamma), "team", "admin");
    const user = userEvent.setup();
    await openReviewAt(user, 1);
    let review = await reviewShowing("beta", "beta-w");
    const next = stepButton(review, "Next change");
    next.focus();

    await user.keyboard("{Enter}");
    review = await reviewShowing("gamma", "gamma-w");

    expect(within(review).getByText("3 of 3")).toBeTruthy();
    expect(next.getAttribute("aria-disabled")).toBe("true");
    expect(document.activeElement).toBe(next);
    await user.keyboard("{Enter}");
    expect(within(review).getByText("3 of 3")).toBeTruthy();
    expect(document.activeElement).toBe(next);

    const previous = stepButton(review, "Previous change");
    previous.focus();
    await user.keyboard("{Enter}");
    await reviewShowing("beta", "beta-w");
    await user.keyboard("{Enter}");
    review = await reviewShowing("alpha", "alpha-w");

    expect(within(review).getByText("1 of 3")).toBeTruthy();
    expect(previous.getAttribute("aria-disabled")).toBe("true");
    expect(document.activeElement).toBe(previous);
    await user.keyboard("{Enter}");
    expect(within(review).getByText("1 of 3")).toBeTruthy();
    expect(document.activeElement).toBe(previous);
  });

  it("hands the focus to Close when a re-read leaves one change and the stepper goes", async () => {
    const { alpha, beta } = threeSkills();
    const shell = shellOf(alpha, beta);
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    await openReviewAt(user, 0);
    const review = await reviewShowing("alpha", "alpha-w");
    stepButton(review, "Next change").focus();
    shell.skills = [alpha, { ...beta, waiting: [] }];

    refocus();

    await waitFor(() => {
      expect(
        within(review).queryByRole("button", { name: "Next change" }),
      ).toBeNull();
    });
    expect(document.activeElement).toBe(
      within(review).getByRole("button", { name: "Close" }),
    );
  });

  it("follows the list as read again: a change another admin settled leaves the count, and Next skips it", async () => {
    const { alpha, beta, gamma } = threeSkills();
    const shell = shellOf(alpha, beta, gamma);
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    await openReviewAt(user, 0);
    const review = await reviewShowing("alpha", "alpha-w");
    expect(within(review).getByText("1 of 3")).toBeTruthy();
    shell.skills = [alpha, { ...beta, waiting: [] }, gamma];

    refocus();

    expect(await within(review).findByText("1 of 2")).toBeTruthy();
    await user.click(stepButton(review, "Next change"));
    const next = await reviewShowing("gamma", "gamma-w");
    expect(within(next).getByText("2 of 2")).toBeTruthy();
  });

  it("follows the list as read again: a change that arrives is counted, and Previous goes to it", async () => {
    const { alpha, beta, gamma } = threeSkills();
    const zeta = skillWaiting("zeta", [
      changeOn("zeta", "zeta-w", minutesAgo(5)),
    ]);
    const shell = shellOf(alpha, beta, gamma, zeta);
    shell.skills = [alpha, beta, gamma];
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    await openReviewAt(user, 0);
    const review = await reviewShowing("alpha", "alpha-w");
    expect(within(review).getByText("1 of 3")).toBeTruthy();
    shell.skills = [zeta, alpha, beta, gamma];

    refocus();

    expect(await within(review).findByText("2 of 4")).toBeTruthy();
    await user.click(stepButton(review, "Previous change"));
    const previous = await reviewShowing("zeta", "zeta-w");
    expect(within(previous).getByText("1 of 4")).toBeTruthy();
  });

  it("steps across the double-digit boundary from 9 of 10 to 10 of 10 and back while keeping focus on Next change at the end", async () => {
    const ten = Array.from({ length: 10 }, (_, index) => {
      const id = `skill-${String(index + 1).padStart(2, "0")}`;
      return skillWaiting(id, [changeOn(id, `${id}-w`, minutesAgo(index + 1))]);
    });
    mountSkillsPage(shellOf(...ten), "team", "admin");
    const user = userEvent.setup();
    await openReviewAt(user, 8);

    const ninth = await reviewShowing("skill-09", "skill-09-w");
    expect(within(ninth).getByText("9 of 10")).toBeTruthy();

    await user.click(stepButton(ninth, "Next change"));
    const tenth = await reviewShowing("skill-10", "skill-10-w");
    expect(within(tenth).getByText("10 of 10")).toBeTruthy();
    const nextAtEnd = stepButton(tenth, "Next change");
    expect(nextAtEnd.getAttribute("aria-disabled")).toBe("true");
    expect(document.activeElement).toBe(nextAtEnd);

    await user.click(stepButton(tenth, "Previous change"));
    const back = await reviewShowing("skill-09", "skill-09-w");
    expect(within(back).getByText("9 of 10")).toBeTruthy();
  });
});

describe("a step to a change that is not drawn yet", () => {
  /** alpha's review on screen, with beta's text still being read. */
  async function withBetaHeld(user: UserEvent): Promise<{
    readonly shell: SkillStoreShell;
    readonly review: HTMLElement;
    readonly release: () => void;
  }> {
    const { alpha, beta, gamma } = threeSkills();
    const shell = shellOf(alpha, beta, gamma);
    const release = shell.holdVersion("beta-w");
    mountSkillsPage(shell, "team", "admin");
    await openReviewAt(user, 0);
    const review = await reviewShowing("alpha", "alpha-w");
    return { shell, review, release };
  }

  /** Approve and Decline are there to see and take no press. */
  async function expectNothingDecides(
    user: UserEvent,
    review: HTMLElement,
    shell: SkillStoreShell,
    writes: number,
  ): Promise<void> {
    for (const name of ["Approve", "Decline"] as const) {
      const button = within(review).getByRole("button", { name });
      expect(button.hasAttribute("disabled")).toBe(false);
      expect(button.getAttribute("aria-disabled")).toBe("true");
      await user.click(button);
    }
    expect(shell.writes()).toHaveLength(writes);
  }

  it("keeps the change on screen, with its name, text and place, until the next is drawn, and then changes them all", async () => {
    const user = userEvent.setup();
    const { shell, review, release } = await withBetaHeld(user);
    const next = stepButton(review, "Next change");

    await user.click(next);

    expect(
      await within(review).findByText("Loading the next change"),
    ).toBeTruthy();
    expect(screen.getByRole("dialog", { name: "alpha" })).toBe(review);
    expect(within(review).getByText("alpha-w")).toBeTruthy();
    expect(within(review).getByText("1 of 3")).toBeTruthy();
    expect(document.activeElement).toBe(next);
    await expectNothingDecides(user, review, shell, 0);

    release();

    await reviewShowing("beta", "beta-w");
    expect(within(review).getByText("2 of 3")).toBeTruthy();
    expect(within(review).queryByText("alpha-w")).toBeNull();
  });

  it("goes on from the coming change on a second press, past one that was not ready", async () => {
    const user = userEvent.setup();
    const { review } = await withBetaHeld(user);
    const next = stepButton(review, "Next change");

    await user.click(next);
    expect(within(review).getByText("1 of 3")).toBeTruthy();
    await user.click(next);

    await reviewShowing("gamma", "gamma-w");
    expect(within(review).getByText("3 of 3")).toBeTruthy();
  });

  it("waits the same way for the next after a decision", async () => {
    const user = userEvent.setup();
    const { shell, review, release } = await withBetaHeld(user);

    await decide(user, review, "Approve");

    await waitFor(() => {
      expect(needsApprovalNames()).toEqual(["beta", "gamma"]);
    });
    expect(
      await within(review).findByText("Loading the next change"),
    ).toBeTruthy();
    expect(screen.getByRole("dialog", { name: "alpha" })).toBe(review);
    expect(within(review).getByText("alpha-w")).toBeTruthy();
    await expectNothingDecides(user, review, shell, 1);

    release();

    await reviewShowing("beta", "beta-w");
    expect(within(review).getByText("1 of 2")).toBeTruthy();
  });

  it("puts a change that cannot be read in the place of the one before, with Retry", async () => {
    const { alpha, beta, gamma } = threeSkills();
    const shell = shellOf(alpha, beta, gamma);
    shell.failingVersions.set("beta-w", { kind: "no_response" });
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    await openReviewAt(user, 0);
    const review = await reviewShowing("alpha", "alpha-w");

    await user.click(stepButton(review, "Next change"));

    expect(await screen.findByRole("dialog", { name: "beta" })).toBe(review);
    expect(
      await within(review).findByRole("button", { name: "Retry" }),
    ).toBeTruthy();
    expect(within(review).getByText("2 of 3")).toBeTruthy();
    expect(within(review).queryByText("alpha-w")).toBeNull();
  });

  it("has the changes before and after the one on screen read ahead of a press", async () => {
    const { alpha, beta, gamma } = threeSkills();
    const shell = shellOf(alpha, beta, gamma);
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();

    await openReviewAt(user, 1);
    await reviewShowing("beta", "beta-w");

    await waitFor(() => {
      expect(shell.callsTo("version").map(({ body }) => body.version)).toEqual(
        expect.arrayContaining(["alpha-w", "gamma-w"]),
      );
    });
  });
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

describe("a review of a new skill", () => {
  it("starts each new skill on how new skills start here, and Accept carries the choice made on that skill", async () => {
    const shell = shellOf(
      newSkillWaiting("new-a", 60),
      newSkillWaiting("new-b", 90),
    );
    shell.newSkillsMode = "supervised";
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    await openReviewAt(user, 0);
    let review = await newSkillReviewShowing("new-a");
    expect(onceAccepted(review)).toBe("Supervised");
    await chooseMode(user, review, "Mode", "Self-evolving");
    expect(onceAccepted(review)).toBe("Self-evolving");

    await decide(user, review, "Approve");

    review = await newSkillReviewShowing("new-b");
    expect(onceAccepted(review)).toBe("Supervised");
    await decide(user, review, "Approve");
    await waitFor(() => {
      expect(shell.writes()).toHaveLength(2);
    });
    expect(shell.writes()).toEqual([
      {
        kind: "reconcile",
        skillId: "new-a",
        base: null,
        replaced: ["new-a-w"],
        result: { version: "new-a-w" },
        reason: "Accepted",
        mode: "self_evolving",
      },
      {
        kind: "reconcile",
        skillId: "new-b",
        base: null,
        replaced: ["new-b-w"],
        result: { version: "new-b-w" },
        reason: "Accepted",
        mode: "supervised",
      },
    ]);
  });

  it("starts a new skill on how new skills start here again when the arrows step away from it and back, without deciding", async () => {
    const shell = shellOf(
      newSkillWaiting("new-a", 60),
      newSkillWaiting("new-b", 90),
    );
    shell.newSkillsMode = "supervised";
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    await openReviewAt(user, 0);
    let review = await newSkillReviewShowing("new-a");
    await chooseMode(user, review, "Mode", "Self-evolving");
    expect(onceAccepted(review)).toBe("Self-evolving");

    await user.click(stepButton(review, "Next change"));
    review = await newSkillReviewShowing("new-b");
    expect(onceAccepted(review)).toBe("Supervised");
    await user.click(stepButton(review, "Previous change"));

    review = await newSkillReviewShowing("new-a");
    expect(onceAccepted(review)).toBe("Supervised");
    expect(shell.writes()).toEqual([]);
  });

  it("advances to the next skill after deciding from a later tab of a competing-changes skill", async () => {
    const alpha = skillWaiting("alpha", [
      changeOn("alpha", "alpha-bot", minutesAgo(90)),
      changeOn("alpha", "alpha-late", minutesAgo(30)),
    ]);
    const beta = skillWaiting("beta", [
      changeOn("beta", "beta-w", minutesAgo(60)),
    ]);
    const shell = shellOf(alpha, beta);
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();

    // The newest change is the first tab and opens first.
    await openReviewAt(user, 0);
    const review = await reviewShowing("alpha", "alpha-late");
    expect(within(review).getByText("1 of 2")).toBeTruthy();

    const tabs = within(review).getAllByRole("tab");
    const olderTab = tabs.at(1);
    if (olderTab === undefined) throw new Error("expected competing tab");
    await user.click(olderTab);
    await waitFor(() => {
      expect(within(review).getByText("alpha-bot")).toBeTruthy();
    });

    await decide(user, review, "Decline both");
    const next = await reviewShowing("beta", "beta-w");
    expect(within(next).queryByText(/\d+ of \d+/)).toBeNull();
  });
});
