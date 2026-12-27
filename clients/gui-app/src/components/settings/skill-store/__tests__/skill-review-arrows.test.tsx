import "../../../../../__tests__/test-browser-apis";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { resetSettingsOpenIntentForTests } from "@/stores/tabs/settings-open-intent-store";
import {
  SkillStoreShell,
  minutesAgo,
  mountSkillsPage,
  unmountSkillsPage,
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
  refocus,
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
