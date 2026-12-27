import "../../../../../__tests__/test-browser-apis";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SkillListAnswer } from "@/hooks/skill-store/use-skill-store-reads";
import { skillStoreQueryKeys } from "@/lib/query-keys";
import {
  armSkillReviewOpenIntent,
  resetSettingsOpenIntentForTests,
} from "@/stores/tabs/settings-open-intent-store";
import {
  ENVIRONMENT_ID,
  SIGNED_IN_USER,
  findNotice,
  minutesAgo,
  mountSkillsPage,
  needsApprovalRowButton,
  noticeIsShown,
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

const CHANGED = "This changed while you were looking.";

/** Two skills whose changes were made at the same moment. */
function sameMoment(): {
  readonly alpha: ListedSkill;
  readonly beta: ListedSkill;
} {
  const at = minutesAgo(30);
  return {
    alpha: skillWaiting("alpha", [changeOn("alpha", "alpha-w", at)]),
    beta: skillWaiting("beta", [changeOn("beta", "beta-w", at)]),
  };
}

function decisionsAreOff(review: HTMLElement): boolean {
  return (["Approve", "Decline"] as const).every((choice) =>
    within(review)
      .getByRole("button", { name: choice })
      .hasAttribute("disabled"),
  );
}

describe("a review that steps through the changes waiting", () => {
  it("stays open on the next change after Accept, counting what is left", async () => {
    const { alpha, beta, gamma } = threeSkills();
    const shell = shellOf(alpha, beta, gamma);
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    await openReviewAt(user, 1);
    const review = await reviewShowing("beta", "beta-w");
    expect(within(review).getByText("2 of 3")).toBeTruthy();

    await decide(user, review, "Approve");

    const next = await reviewShowing("gamma", "gamma-w");
    expect(within(next).getByText("2 of 2")).toBeTruthy();
    expect(shell.writes()).toEqual([
      {
        kind: "reconcile",
        skillId: "beta",
        base: "beta-v1",
        replaced: ["beta-w"],
        result: { version: "beta-w" },
        reason: "Accepted",
        mode: null,
      },
    ]);
    expect(noticeIsShown(CHANGED)).toBe(false);
  });

  it("keeps the focus in the review as Accept moves it on, so Tab reaches only the review's controls", async () => {
    const { alpha, beta, gamma } = threeSkills();
    mountSkillsPage(shellOf(alpha, beta, gamma), "team", "admin");
    const user = userEvent.setup();
    await openReviewAt(user, 1);
    const review = await reviewShowing("beta", "beta-w");

    await decide(user, review, "Approve");

    const next = await reviewShowing("gamma", "gamma-w");
    expect(next.contains(document.activeElement)).toBe(true);
    expect(document.activeElement).not.toBe(document.body);
    await user.tab();
    expect(next.contains(document.activeElement)).toBe(true);
    expect(document.activeElement).not.toBe(document.body);
  });

  it("closes after the last change is decided, and leaves the earlier ones in Needs approval", async () => {
    const { alpha, beta, gamma } = threeSkills();
    mountSkillsPage(shellOf(alpha, beta, gamma), "team", "admin");
    const user = userEvent.setup();
    const review = await openReviewAt(user, 2);
    await reviewShowing("gamma", "gamma-w");

    await decide(user, review, "Decline");

    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    const strip = await openNeedsApproval();
    await waitFor(() => {
      expect(queryNeedsApprovalRowButton(strip, "gamma", false)).toBeNull();
    });
    expect(needsApprovalRowButton(strip, "alpha", false)).toBeTruthy();
    expect(needsApprovalRowButton(strip, "beta", false)).toBeTruthy();
    expect(noticeIsShown(CHANGED)).toBe(false);
  });

  it("passes over the decided skill's competing changes, which the decision settled with it", async () => {
    const alpha = skillWaiting("alpha", [
      changeOn("alpha", "alpha-w1", minutesAgo(60)),
      changeOn("alpha", "alpha-w2", minutesAgo(30)),
    ]);
    const beta = skillWaiting("beta", [
      changeOn("beta", "beta-w", minutesAgo(90)),
    ]);
    const shell = shellOf(alpha, beta);
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const review = await openReviewAt(user, 0);
    expect(within(review).getByText("1 of 2")).toBeTruthy();
    expect(within(review).getByText("2 changes need approval")).toBeTruthy();
    const accept = await waitFor(() => {
      const found = within(review).getByRole("button", {
        name: "Approve Scribe's",
      });
      if (found.hasAttribute("disabled")) throw new Error("Accept is off");
      return found;
    });

    await user.click(accept);

    await reviewShowing("beta", "beta-w");
    expect(shell.writes()).toEqual([
      {
        kind: "reconcile",
        skillId: "alpha",
        base: "alpha-v1",
        replaced: ["alpha-w1", "alpha-w2"],
        result: { version: "alpha-w2" },
        reason: "Accepted",
        mode: null,
      },
    ]);
    expect(noticeIsShown(CHANGED)).toBe(false);
  });

  it("closes a review whose decision came too late, and never opens the change after it", async () => {
    const { alpha, beta } = threeSkills();
    const shell = shellOf(alpha, beta);
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const review = await openReviewAt(user, 0);
    await reviewShowing("alpha", "alpha-w");
    // Another admin settled alpha first, which this window has not read yet.
    shell.skills = [{ ...alpha, waiting: [] }, beta];
    shell.onWrite = () => ({
      status: 409,
      body: { outcome: "stale", skillId: "alpha", version: "alpha-v1" },
    });
    const releaseDeleted = shell.hold("deleted");

    await decide(user, review, "Approve");

    await waitFor(() => {
      expect(needsApprovalNames()).toEqual(["beta"]);
    });
    expect(screen.getByRole("dialog", { name: "alpha" })).toBeTruthy();
    releaseDeleted();
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    await findNotice(CHANGED);
    expect(shell.writes()).toHaveLength(1);
  });

  it("keeps the review on its change, counted as before, while its own decision is on its way", async () => {
    const { alpha, beta, gamma } = threeSkills();
    const shell = shellOf(alpha, beta, gamma);
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const review = await openReviewAt(user, 0);
    await reviewShowing("alpha", "alpha-w");
    const releaseList = shell.hold("list");

    await decide(user, review, "Approve");

    await waitFor(() => {
      expect(needsApprovalNames()).toEqual(["beta", "gamma"]);
    });
    expect(screen.getByRole("dialog", { name: "alpha" })).toBeTruthy();
    expect(within(review).getByText("1 of 3")).toBeTruthy();
    expect(decisionsAreOff(review)).toBe(true);
    releaseList();
    const next = await reviewShowing("beta", "beta-w");
    expect(within(next).getByText("1 of 2")).toBeTruthy();
  });

  it("moves to the change after it in the list as read again, not to one another admin settled meanwhile", async () => {
    const { alpha, beta, gamma } = threeSkills();
    const shell = shellOf(alpha, beta, gamma);
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const review = await openReviewAt(user, 0);
    await reviewShowing("alpha", "alpha-w");
    // Another admin settled beta, which this window has not read yet.
    shell.skills = [alpha, { ...beta, waiting: [] }, gamma];

    await decide(user, review, "Approve");

    const next = await reviewShowing("gamma", "gamma-w");
    expect(
      within(next).queryByRole("button", { name: "Previous change" }),
    ).toBeNull();
    expect(noticeIsShown(CHANGED)).toBe(false);
  });

  it("holds a review opened from a chat card on its change until Deleted is read, then moves it on", async () => {
    const { alpha, beta } = threeSkills();
    const shell = shellOf(alpha, beta);
    const releaseDeleted = shell.hold("deleted");
    const { harness } = mountSkillsPage(shell, "team", "admin");
    act(() =>
      armSkillReviewOpenIntent({
        environmentId: ENVIRONMENT_ID,
        skillId: "alpha",
        opens: { kind: "review", version: "alpha-w" },
      }),
    );
    const review = await reviewShowing("alpha", "alpha-w");
    const user = userEvent.setup();

    await decide(user, review, "Approve");

    await waitFor(() => {
      const list = harness.queryClient.getQueryData<SkillListAnswer>(
        skillStoreQueryKeys.list(SIGNED_IN_USER, ENVIRONMENT_ID),
      );
      expect(
        list?.skills.find((skill) => skill.skillId === "alpha")?.waiting,
      ).toEqual([]);
    });
    expect(screen.getByRole("dialog", { name: "alpha" })).toBeTruthy();
    expect(decisionsAreOff(review)).toBe(true);
    releaseDeleted();
    await reviewShowing("beta", "beta-w");
    expect(noticeIsShown(CHANGED)).toBe(false);
  });

  it("closes a decided review rather than step on when Skills cannot be read again", async () => {
    const { alpha, beta, gamma } = threeSkills();
    const shell = shellOf(alpha, beta, gamma);
    const { harness } = mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const review = await openReviewAt(user, 0);
    await reviewShowing("alpha", "alpha-w");
    // Another admin settled beta, which this window has not read yet.
    shell.skills = [alpha, { ...beta, waiting: [] }, gamma];
    shell.failing.set("list", { kind: "no_response" });

    await decide(user, review, "Approve");

    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    await waitFor(() => {
      expect(harness.queryClient.isMutating()).toBe(0);
    });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(shell.writes()).toHaveLength(1);
    expect(noticeIsShown(CHANGED)).toBe(false);
  });

  it("holds a card's review while its reads are on their way, then closes it on the page's failed read", async () => {
    const { alpha, beta } = threeSkills();
    const shell = shellOf(alpha, beta);
    mountSkillsPage(shell, "team", "admin");
    act(() =>
      armSkillReviewOpenIntent({
        environmentId: ENVIRONMENT_ID,
        skillId: "alpha",
        opens: { kind: "review", version: "alpha-w" },
      }),
    );
    const review = await reviewShowing("alpha", "alpha-w");
    const user = userEvent.setup();
    const releaseList = shell.hold("list");
    shell.failing.set("list", { kind: "no_response" });

    await decide(user, review, "Approve");

    await waitFor(() => {
      expect(shell.writes()).toHaveLength(1);
    });
    expect(screen.getByRole("dialog", { name: "alpha" })).toBeTruthy();
    expect(decisionsAreOff(review)).toBe(true);
    releaseList();
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    expect(
      await screen.findByText("Couldn't read Acme's skills."),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
    expect(noticeIsShown(CHANGED)).toBe(false);
  });

  it("stays closed when the person closes it before its decision is answered", async () => {
    const { alpha, beta, gamma } = threeSkills();
    const shell = shellOf(alpha, beta, gamma);
    const { harness } = mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const review = await openReviewAt(user, 0);
    await reviewShowing("alpha", "alpha-w");
    const answer = shell.hold("write");
    await decide(user, review, "Approve");
    await user.click(within(review).getByRole("button", { name: "Close" }));

    answer();

    await waitFor(() => {
      expect(harness.queryClient.isMutating()).toBe(0);
    });
    expect(shell.writes()).toHaveLength(1);
    expect(noticeIsShown(CHANGED)).toBe(false);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("stays on the review that a chat card opened while a decision was on its way, and tells what that came to", async () => {
    const { alpha, beta, gamma } = threeSkills();
    const shell = shellOf(alpha, beta, gamma);
    const releaseGamma = shell.holdVersion("gamma-w");
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    await openReviewAt(user, 0);
    const review = await reviewShowing("alpha", "alpha-w");
    const answer = shell.hold("write");
    await decide(user, review, "Approve");
    act(() =>
      armSkillReviewOpenIntent({
        environmentId: ENVIRONMENT_ID,
        skillId: "gamma",
        opens: { kind: "review", version: "gamma-w" },
      }),
    );
    // Until the one asked for is drawn, the decided one is on screen.
    expect(screen.getByRole("dialog", { name: "alpha" })).toBeTruthy();

    answer();
    await findNotice("Approved");
    releaseGamma();

    await reviewShowing("gamma", "gamma-w");
  });

  it("steps nowhere while its decision is on its way, with the keyboard kept on the arrow, and then moves on", async () => {
    const { alpha, beta, gamma } = threeSkills();
    const shell = shellOf(alpha, beta, gamma);
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    await openReviewAt(user, 1);
    const review = await reviewShowing("beta", "beta-w");
    const answer = shell.hold("write");
    await decide(user, review, "Approve");
    const arrows = [
      stepButton(review, "Previous change"),
      stepButton(review, "Next change"),
    ];
    for (const arrow of arrows) {
      await waitFor(() =>
        expect(arrow.getAttribute("aria-disabled")).toBe("true"),
      );
      await user.click(arrow);
      expect(document.activeElement).toBe(arrow);
    }

    answer();

    const next = await reviewShowing("gamma", "gamma-w");
    expect(within(next).getByText("2 of 2")).toBeTruthy();
    expect(
      stepButton(next, "Previous change").getAttribute("aria-disabled"),
    ).toBeNull();
  });

  describe("for changes made at the same moment", () => {
    it("closes after the one Needs approval lists last", async () => {
      const { alpha, beta } = sameMoment();
      mountSkillsPage(shellOf(beta, alpha), "team", "admin");
      const user = userEvent.setup();
      await openNeedsApproval();
      expect(needsApprovalNames()).toEqual(["alpha", "beta"]);
      const review = await openReviewAt(user, 1);
      await reviewShowing("beta", "beta-w");

      await decide(user, review, "Decline");

      await waitFor(() => {
        expect(screen.queryByRole("dialog")).toBeNull();
      });
      expect(noticeIsShown(CHANGED)).toBe(false);
    });

    it("opens the one listed after it", async () => {
      const { alpha, beta } = sameMoment();
      mountSkillsPage(shellOf(beta, alpha), "team", "admin");
      const user = userEvent.setup();
      const review = await openReviewAt(user, 0);
      await reviewShowing("alpha", "alpha-w");

      await decide(user, review, "Decline");

      await reviewShowing("beta", "beta-w");
    });
  });
});
