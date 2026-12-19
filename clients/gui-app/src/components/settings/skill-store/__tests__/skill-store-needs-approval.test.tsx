import "../../../../../__tests__/test-browser-apis";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { requireViewingHostClient } from "@/components/settings/environment/__tests__/team-configuration-test-support";
import {
  HOTFIX_BOT,
  RELEASE_BOT,
  RELEASE_BOT_PICK,
  RELEASE_TASK,
  TEAM_OWNER,
  TEAM_PICK,
  WHOLE_ENVIRONMENT,
  newSkillWaiting,
  skillOn,
  withWaiting,
} from "./skill-list-world";
import {
  SkillStoreShell,
  answered,
  byBot,
  byPerson,
  listedSkill,
  minutesAgo,
  mountSkillsPageForPick,
  needsApprovalRowButton,
  needsApprovalRowButtons,
  needsApprovalRowOf,
  said,
  shippedSkillsHandlers,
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

vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: (hostId: string | null) =>
    hostId === null ? null : requireViewingHostClient(),
}));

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
    mountSkillsPageForPick(
      shell,
      TEAM_PICK,
      "admin",
      shippedSkillsHandlers([]),
    );

    const strip = await screen.findByRole("region", { name: "Needs approval" });

    expect(
      within(strip).getByTestId("skills-needs-approval-count").textContent,
    ).toBe("4 waiting");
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
    mountSkillsPageForPick(
      shell,
      TEAM_PICK,
      "admin",
      shippedSkillsHandlers([]),
    );

    const strip = await screen.findByRole("region", { name: "Needs approval" });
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
    mountSkillsPageForPick(
      shell,
      TEAM_PICK,
      "admin",
      shippedSkillsHandlers([]),
    );
    const user = userEvent.setup();

    const strip = await screen.findByRole("region", { name: "Needs approval" });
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
    mountSkillsPageForPick(
      shell,
      TEAM_PICK,
      "admin",
      shippedSkillsHandlers([]),
    );
    const user = userEvent.setup();

    const strip = await screen.findByRole("region", { name: "Needs approval" });
    const rows = needsApprovalRowButtons(strip, false);
    expect(rows).toHaveLength(1);
    expect(
      within(strip).getByTestId("skills-needs-approval-count").textContent,
    ).toBe("1 waiting");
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
    const choice = within(review).getByRole("group", { name: "Once accepted" });
    expect(
      within(choice).getByRole("button", { name: "Frozen", pressed: true }),
    ).toBeTruthy();
    expect(
      within(choice).getByRole("button", {
        name: "Self-evolving",
        pressed: false,
      }),
    ).toBeTruthy();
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

  it("steps a review through only the changes a bot's strip lists, and moves on to the next of them after a decision", async () => {
    const shell = new SkillStoreShell();
    shell.skills = [
      withWaiting(
        skillOn(TEAM_OWNER, "review-steps", [RELEASE_BOT]),
        "w-steps",
        50,
      ),
      // Waits in the environment, but on another bot's skill.
      withWaiting(skillOn(TEAM_OWNER, "triage", [HOTFIX_BOT]), "w-triage", 45),
      withWaiting(
        skillOn(TEAM_OWNER, "style-guide", [WHOLE_ENVIRONMENT]),
        "w-style",
        40,
      ),
    ];
    for (const skill of shell.skills) {
      shell.addVersion(
        `${skill.skillId}-v1`,
        { "SKILL.md": "old line\n" },
        { name: skill.skillId },
      );
      for (const change of skill.waiting) {
        shell.addVersion(
          change.version,
          { "SKILL.md": "new line\n" },
          { name: skill.skillId },
        );
      }
    }
    shell.onWrite = (operation) => {
      const skillId = String(operation.skillId);
      shell.skills = shell.skills.map((skill) =>
        skill.skillId === skillId ? { ...skill, waiting: [] } : skill,
      );
      return answered({ outcome: "live", skillId, version: `${skillId}-v1` });
    };
    mountSkillsPageForPick(
      shell,
      RELEASE_BOT_PICK,
      "admin",
      shippedSkillsHandlers([]),
    );
    const user = userEvent.setup();
    const strip = await screen.findByRole("region", { name: "Needs approval" });
    await user.click(needsApprovalRowButtons(strip, false)[0]);
    const review = await screen.findByRole("dialog", { name: "review-steps" });
    expect(within(review).getByText("1 of 2")).toBeTruthy();

    const accept = await waitFor(() => {
      const found = within(review).getByRole("button", { name: "Accept" });
      if (found.hasAttribute("disabled")) throw new Error("Accept is off");
      return found;
    });
    await user.click(accept);

    expect(
      await screen.findByRole("dialog", { name: "style-guide" }),
    ).toBeTruthy();
  });

  it("gives an admin row checkboxes and header actions, reads only a never-shared skill as a new skill, and Traycer's update as Update · Traycer", async () => {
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
      listedSkill({
        skillId: "copy-traycer-update",
        owner: TEAM_OWNER,
        builtIn: { name: "traycer-update", settled: "s1" },
        inUse: null,
        waiting: [
          waitingChange({
            version: "w-update",
            by: { person: null, bot: null, traycer: true },
            at: minutesAgo(2 * 60),
          }),
        ],
      }),
    ];
    mountSkillsPageForPick(
      shell,
      TEAM_PICK,
      "admin",
      shippedSkillsHandlers([
        { name: "traycer-update", description: "Shipped text." },
      ]),
    );

    const strip = await screen.findByRole("region", { name: "Needs approval" });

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
      /^Change.*restoring-one.*Scribe · 15m$/,
    );
    expect(said(needsApprovalRowOf(strip, "traycer-update"))).toMatch(
      /^Update · Traycer.*traycer-update.*Traycer · 2h$/,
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
    mountSkillsPageForPick(
      shell,
      TEAM_PICK,
      "viewer",
      shippedSkillsHandlers([]),
    );
    const user = userEvent.setup();

    const strip = await screen.findByRole("region", { name: "Needs approval" });

    expect(within(strip).queryAllByRole("checkbox")).toEqual([]);
    expect(within(strip).queryByRole("button", { name: "Decline" })).toBeNull();
    expect(within(strip).queryByRole("button", { name: "Accept" })).toBeNull();
    expect(
      within(strip).queryByRole("button", { name: "Review with an agent" }),
    ).toBeNull();
    expect(
      within(strip).getByRole("button", { name: "An admin decides." }),
    ).toBeTruthy();

    await user.click(needsApprovalRowButton(strip, "style-guide", false));
    const review = await screen.findByRole("dialog", { name: "style-guide" });
    expect(within(review).getByText("Waiting for an admin")).toBeTruthy();
  });
});
