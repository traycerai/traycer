import "../../../../../__tests__/test-browser-apis";
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  RELEASE_BOT,
  RELEASE_TASK,
  TEAM_OWNER,
  TEAM_PICK,
  WHOLE_ENVIRONMENT,
  newSkillWaiting,
  skillOn,
} from "./skill-list-world";
import {
  SkillStoreShell,
  byBot,
  byPerson,
  bySource,
  listedSkill,
  minutesAgo,
  labeledModeSelectOf,
  modeValue,
  mountSkillsPageForPick,
  needsApprovalRowButton,
  needsApprovalRowButtons,
  needsApprovalRowOf,
  openPageTab,
  pullRequestEvent,
  said,
  unmountSkillsPage,
  waitingChange,
  type ListedSkill,
  openNeedsApproval,
} from "./skill-store-test-support";

vi.mock("@/components/diff/diff-content-primitive", async () => {
  const { DiffStandIn, DiffFrameStandIn } = await import("./diff-stand-in");
  return {
    DiffContentFrame: DiffFrameStandIn,
    DiffContentPrimitive: DiffStandIn,
  };
});

vi.mock("@/hooks/chats/use-cloud-chat-queries", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/chats/use-cloud-chat-queries")
  >()),
  useCloudChatViewerId: () => "user-me",
}));

afterEach(unmountSkillsPage);

/** A skill in use on the whole environment with one change waiting on it. */
function waitingOn(
  name: string,
  change: Parameters<typeof waitingChange>[0],
): ListedSkill {
  return {
    ...skillOn(TEAM_OWNER, name, [WHOLE_ENVIRONMENT]),
    waiting: [waitingChange(change)],
  };
}

describe("the Needs approval strip", () => {
  it("lists one row per skill, longest-waiting first, with who asked and how long ago", async () => {
    const shell = new SkillStoreShell();
    shell.skills = [
      waitingOn("alpha", {
        version: "w-a",
        by: { person: null, bot: { name: "Scribe" } },
        at: minutesAgo(5),
      }),
      waitingOn("beta", {
        version: "w-b",
        by: { person: "Dana", bot: null },
        at: minutesAgo(3 * 60),
      }),
      waitingOn("gamma", {
        version: "w-c",
        by: { person: null, bot: { name: null } },
        at: minutesAgo(60),
      }),
      waitingOn("delta", {
        version: "w-d",
        by: { person: null, bot: null },
        at: minutesAgo(2),
      }),
    ];
    mountSkillsPageForPick(shell, TEAM_PICK, "admin", {});

    const strip = await openNeedsApproval();

    // The tab carries the name and the number, so the panel says neither.
    expect(within(strip).queryByText("Needs approval")).toBeNull();
    expect(within(strip).queryByText(/^4( waiting)?$/)).toBeNull();
    const rows = needsApprovalRowButtons(strip, false).map(said);
    expect(rows).toHaveLength(4);
    expect(rows[0]).toMatch(/^Change.*beta.*Dana · 3h$/);
    expect(rows[1]).toMatch(/^Change.*gamma.*A bot · 1h$/);
    expect(rows[2]).toMatch(/^Change.*alpha.*Scribe · 5m$/);
    expect(rows[3]).toMatch(/^Change.*delta.*Someone · 2m$/);
  });

  it("shows kind, reach chip, who asked (with bot mark for agents only) and age on each row", async () => {
    const shell = new SkillStoreShell();
    shell.skills = [
      waitingOn("alpha", {
        version: "w-a",
        by: byBot("Scribe"),
        places: [RELEASE_BOT],
        changes: { text: true, places: false },
        at: minutesAgo(5),
      }),
      waitingOn("beta", {
        version: "w-b",
        by: byPerson("Dana"),
        gone: true,
        at: minutesAgo(15),
      }),
      waitingOn("gamma", {
        version: "w-c",
        by: byPerson("Dana"),
        places: [RELEASE_TASK],
        changes: { text: false, places: true },
        at: minutesAgo(3),
      }),
    ];
    mountSkillsPageForPick(shell, TEAM_PICK, "admin", {});

    const strip = await openNeedsApproval();
    const bot = needsApprovalRowOf(strip, "alpha");
    const removal = needsApprovalRowOf(strip, "beta");
    const moved = needsApprovalRowOf(strip, "gamma");

    expect(said(bot)).toMatch(/^Change.*alpha.*Only Release bot.*Scribe · 5m$/);
    expect(said(removal)).toMatch(
      /^Removal.*beta.*All of traycerai.*Dana · 15m$/,
    );
    expect(said(moved)).toMatch(
      /^Where it applies.*gamma.*Only Release 2\.1.*Dana · 3m$/,
    );
    // The mark sits beside the name of an agent who asked, and a person has none.
    expect(
      bot.querySelector(".lucide-bot")?.nextElementSibling?.textContent,
    ).toBe("Scribe");
    expect(removal.querySelector(".lucide-bot")).toBeNull();
    expect(moved.querySelector(".lucide-bot")).toBeNull();
  });

  it("opens the review dialog when clicking a row body without toggling its checkbox", async () => {
    const shell = new SkillStoreShell();
    shell.skills = [waitingOn("alpha", { version: "w-a", name: "alpha" })];
    shell.addVersion(
      "alpha-v1",
      { "SKILL.md": "# Alpha\n" },
      { name: "alpha" },
    );
    shell.addVersion(
      "w-a",
      { "SKILL.md": "# Alpha updated\n" },
      { name: "alpha" },
    );
    mountSkillsPageForPick(shell, TEAM_PICK, "admin", {});
    const user = userEvent.setup();

    const strip = await openNeedsApproval();
    await user.click(needsApprovalRowButton(strip, "alpha", false));

    const review = await screen.findByRole("dialog", { name: "alpha" });
    expect(within(review).getByText(/^Change from Scribe/)).toBeTruthy();
    await user.click(within(review).getByRole("button", { name: "Close" }));
    expect(
      within(strip)
        .getByRole("checkbox", { name: "Select alpha" })
        .getAttribute("aria-checked"),
    ).toBe("false");
  });

  it("groups two waiting proposals for a brand-new skill into one 2 changes row and opens the two-tab new-skill review", async () => {
    const shell = new SkillStoreShell();
    shell.skills = [
      {
        ...listedSkill({ skillId: "brand-new", owner: TEAM_OWNER }),
        shared: null,
        inUse: null,
        waiting: [
          waitingChange({
            version: "w-first",
            name: "brand-new",
            reason: "First proposal.",
            places: [WHOLE_ENVIRONMENT],
            at: minutesAgo(30),
          }),
          waitingChange({
            version: "w-second",
            name: "brand-new",
            reason: "Second proposal.",
            places: [WHOLE_ENVIRONMENT],
            at: minutesAgo(10),
          }),
        ],
      },
    ];
    shell.newSkillsMode = "supervised";
    shell.addVersion(
      "w-first",
      { "SKILL.md": "first line\n" },
      { name: "brand-new" },
    );
    shell.addVersion(
      "w-second",
      { "SKILL.md": "second line\n" },
      { name: "brand-new" },
    );
    mountSkillsPageForPick(shell, TEAM_PICK, "admin", {});
    const user = userEvent.setup();

    const strip = await openNeedsApproval();
    const rows = needsApprovalRowButtons(strip, false);
    expect(rows).toHaveLength(1);
    expect(within(rows[0]).getByText("2 changes")).toBeTruthy();
    await user.click(rows[0]);

    const review = await screen.findByRole("dialog");
    expect(
      within(review).getByRole("heading", { name: "brand-new" }),
    ).toBeTruthy();
    expect(within(review).getByText("2 changes waiting")).toBeTruthy();
    expect(
      within(review).getByText("Accepting one drops the other."),
    ).toBeTruthy();
    const tabs = within(review).getAllByRole("tab");
    expect(tabs).toHaveLength(2);
    expect(within(review).queryByText("Now")).toBeNull();
    expect(within(review).queryByText("Proposed")).toBeNull();
    expect(within(review).queryByTestId("diff-patch")).toBeNull();
    expect(
      await within(review).findByText("Why: Second proposal."),
    ).toBeTruthy();
    expect(within(review).queryByText("First proposal.")).toBeNull();
    expect(await within(review).findByText("second line")).toBeTruthy();
    expect(within(review).queryByText("first line")).toBeNull();
    expect(within(review).getByText("Applies to")).toBeTruthy();
    expect(within(review).getByText("All of traycerai")).toBeTruthy();
    const choice = labeledModeSelectOf(review, "Once accepted");
    expect(modeValue(choice)).toBe("Supervised");
    expect(choice.hasAttribute("disabled")).toBe(false);
    expect(
      within(review).getByRole("button", { name: "Decline both" }),
    ).toBeTruthy();
    expect(
      within(review).getByRole("button", { name: "Accept Scribe's" }),
    ).toBeTruthy();

    await user.click(tabs[1]);
    expect(
      await within(review).findByText("Why: First proposal."),
    ).toBeTruthy();
    expect(await within(review).findByText("first line")).toBeTruthy();
  });

  it("gives an admin row checkboxes and header actions, reads only a never-shared skill as a new skill, a removed one's as a restore, and a repository's update as Update · <repository>", async () => {
    const shell = new SkillStoreShell();
    shell.skills = [
      waitingOn("style-guide", {
        version: "w-style",
        by: { person: null, bot: { name: "Scribe" } },
        at: minutesAgo(30),
      }),
      newSkillWaiting("brand-new", [WHOLE_ENVIRONMENT], 10),
      // A removed skill someone asked to restore was shared before, so it is not new.
      {
        ...newSkillWaiting("restoring-one", [WHOLE_ENVIRONMENT], 15),
        shared: "restoring-one-v1",
      },
      waitingOn("imported-one", {
        version: "w-update",
        by: bySource("acme/skills"),
        at: minutesAgo(2 * 60),
      }),
    ];
    mountSkillsPageForPick(shell, TEAM_PICK, "admin", {});

    const strip = await openNeedsApproval();

    expect(needsApprovalRowButtons(strip, false)).toHaveLength(4);
    expect(within(strip).queryByRole("button", { name: "Review" })).toBeNull();
    expect(within(strip).queryByRole("button", { name: "View" })).toBeNull();
    expect(
      within(strip).getByRole("checkbox", {
        name: "Select all waiting changes",
      }),
    ).toBeTruthy();
    expect(within(strip).getByRole("button", { name: "Decline" })).toBeTruthy();
    expect(within(strip).getByRole("button", { name: "Accept" })).toBeTruthy();
    expect(
      within(strip).getByRole("button", { name: "Review with an agent" }),
    ).toBeTruthy();
    expect(within(strip).queryByText("new")).toBeNull();
    expect(said(needsApprovalRowOf(strip, "brand-new"))).toMatch(
      /^New skill.*brand-new.*Scribe · 10m$/,
    );
    expect(said(needsApprovalRowOf(strip, "restoring-one"))).toMatch(
      /^Restore.*restoring-one.*Scribe · 15m$/,
    );
    expect(said(needsApprovalRowOf(strip, "imported-one"))).toMatch(
      /^Update · acme\/skills.*imported-one.*acme\/skills · 2h$/,
    );
  });

  it("shows a member rows with no checkboxes or action buttons, and says an admin decides", async () => {
    const shell = new SkillStoreShell();
    shell.reviewer = false;
    shell.skills = [
      {
        ...waitingOn("style-guide", { version: "w-style" }),
        reviewer: false,
      },
    ];
    mountSkillsPageForPick(shell, TEAM_PICK, "viewer", {});
    const user = userEvent.setup();

    const strip = await openNeedsApproval();

    expect(within(strip).queryAllByRole("checkbox")).toEqual([]);
    expect(within(strip).queryByRole("button", { name: "Decline" })).toBeNull();
    expect(within(strip).queryByRole("button", { name: "Accept" })).toBeNull();
    expect(
      within(strip).queryByRole("button", { name: "Review with an agent" }),
    ).toBeNull();
    // A line where the admin's header is, above the rows.
    expect(said(strip)).toMatch(/^An admin decides\./);
    expect(
      within(strip).queryByRole("button", { name: "An admin decides." }),
    ).toBeNull();

    await user.click(needsApprovalRowButton(strip, "style-guide", false));
    const review = await screen.findByRole("dialog", { name: "style-guide" });
    expect(within(review).getByText("Waiting for an admin")).toBeTruthy();
  });

  it("does not list a pull request a bot raised, which shows in Activity and on the skill", async () => {
    const shell = new SkillStoreShell();
    shell.skills = [skillOn(TEAM_OWNER, "deploys", [WHOLE_ENVIRONMENT])];
    shell.activityAnswer = () => ({
      readAt: Date.now(),
      seenUpTo: null,
      skills: [],
      pullRequests: [
        pullRequestEvent({
          at: minutesAgo(5),
          kind: "raised",
          number: 7,
          skillId: "deploys",
          name: "deploys",
          by: byBot("Scribe"),
        }),
      ],
    });
    mountSkillsPageForPick(shell, TEAM_PICK, "admin", {});

    await openPageTab("Needs approval");

    expect(await screen.findByText("Nothing waits.")).toBeTruthy();
    expect(screen.queryByText(/Pull request/)).toBeNull();
  });
});
