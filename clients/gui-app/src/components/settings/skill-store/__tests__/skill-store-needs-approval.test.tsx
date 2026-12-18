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
  labeledModeSelectOf,
  modeValue,
  mountSkillsPageForPick,
  shippedSkillsHandlers,
  tooltipOf,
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

/** The line of the strip that names `skill`. */
function lineOf(strip: HTMLElement, skill: string): HTMLElement {
  const line = within(strip)
    .getByRole("button", { name: skill })
    .closest("div");
  if (line === null) throw new Error(`the strip has no line for ${skill}`);
  return line;
}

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
  it("lists one line per waiting change, longest-waiting first, with who asked and how long ago", async () => {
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

    expect(strip.textContent).toMatch(/^Needs approval4 waiting/);
    expect(strip.textContent).toMatch(
      /beta.*Change\s·\sDana\s·\s3h.*gamma.*Change\s·\sA bot\s·\s1h.*alpha.*Change\s·\sScribe\s·\s5m.*delta.*Change\s·\sSomeone\s·\s2m/s,
    );
  });

  it("says what a change does first, then who asked with the one task or bot it reaches, then how long ago", async () => {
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
    const bot = lineOf(strip, "alpha");
    const removal = lineOf(strip, "beta");
    const moved = lineOf(strip, "gamma");

    expect(bot.textContent).toMatch(
      /Change\s·\sScribe\s·\sfor Release bot\s·\s5m/,
    );
    expect(removal.textContent).toMatch(/Removal\s·\sDana\s·\s15m/);
    expect(moved.textContent).toMatch(
      /Where it applies\s·\sDana\s·\sin Release 2\.1\s·\s3m/,
    );
    // The mark sits beside the name of an agent who asked, and a person has none.
    expect(
      bot.querySelector(".lucide-bot")?.nextElementSibling?.textContent,
    ).toBe("Scribe · for Release bot");
    expect(removal.querySelector(".lucide-bot")).toBeNull();
    expect(moved.querySelector(".lucide-bot")).toBeNull();
  });

  it("opens the skill from its name on a line", async () => {
    const shell = new SkillStoreShell();
    shell.skills = [waitingOn("alpha", { version: "w-a" })];
    shell.addVersion("alpha-v1", { "SKILL.md": "# Alpha\n" }, {});
    mountSkillsPageForPick(
      shell,
      TEAM_PICK,
      "admin",
      shippedSkillsHandlers([]),
    );
    const user = userEvent.setup();

    const strip = await screen.findByRole("region", { name: "Needs approval" });
    await user.click(within(strip).getByRole("button", { name: "alpha" }));

    expect(await screen.findByRole("dialog", { name: "alpha" })).toBeTruthy();
  });

  it("opens the exact waiting change when pressing the name of a skill with no row", async () => {
    const shell = new SkillStoreShell();
    shell.skills = [
      {
        ...listedSkill({ skillId: "brand-new-1", owner: TEAM_OWNER }),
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
        ],
      },
      {
        ...listedSkill({ skillId: "brand-new-2", owner: TEAM_OWNER }),
        shared: null,
        inUse: null,
        waiting: [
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
    const lines = within(strip).getAllByRole("button", { name: "brand-new" });
    expect(lines).toHaveLength(2);
    await user.click(lines[1]);

    const review = await screen.findByRole("dialog");
    // A skill with no row is new, so its name opens the reading of that
    // change: the second proposal, not a comparison with an empty Now.
    expect(
      within(review).getByRole("heading", { name: "brand-new" }),
    ).toBeTruthy();
    expect(
      within(review).getByText("New skill from Scribe · 10m"),
    ).toBeTruthy();
    expect(within(review).queryByText(/^Change from/)).toBeNull();
    expect(within(review).queryByText("Now")).toBeNull();
    expect(within(review).queryByText("Proposed")).toBeNull();
    expect(within(review).queryByTestId("diff-patch")).toBeNull();
    expect(
      await within(review).findByText("Why: Second proposal."),
    ).toBeTruthy();
    expect(within(review).queryByText("First proposal.")).toBeNull();
    expect(within(review).queryByText("Why: First proposal.")).toBeNull();
    expect(await within(review).findByText("second line")).toBeTruthy();
    expect(within(review).queryByText("first line")).toBeNull();
    const text = review.textContent;
    const whyAt = text.indexOf("Why: Second proposal.");
    const appliesAt = text.indexOf("Applies to");
    const onceAt = text.indexOf("Once accepted");
    const bodyAt = text.indexOf("second line");
    expect(whyAt).toBeGreaterThanOrEqual(0);
    expect(appliesAt).toBeGreaterThan(whyAt);
    expect(onceAt).toBeGreaterThan(appliesAt);
    expect(bodyAt).toBeGreaterThan(onceAt);
    expect(within(review).getByText("Applies to")).toBeTruthy();
    expect(within(review).getByText("All of traycerai")).toBeTruthy();
    const choice = labeledModeSelectOf(review, "Once accepted");
    expect(modeValue(choice)).toBe("Frozen");
    expect(choice.hasAttribute("disabled")).toBe(false);
    expect(
      within(review).getByRole("button", { name: "Decline" }),
    ).toBeTruthy();
    expect(within(review).getByRole("button", { name: "Accept" })).toBeTruthy();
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
    await user.click(
      within(strip).getAllByRole("button", { name: "Review" })[0],
    );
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

  it("gives an admin Review on each line, reads only a never-shared skill as a new skill, and Traycer's update as from Traycer", async () => {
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

    expect(
      within(strip).getAllByRole("button", { name: "Review" }),
    ).toHaveLength(4);
    expect(within(strip).queryByText("View")).toBeNull();
    expect(
      await tooltipOf(
        within(strip).getByRole("button", { name: "Any admin can decide." }),
      ),
    ).toBe("Any admin can decide.");
    expect(within(strip).queryByText("new")).toBeNull();
    expect(lineOf(strip, "brand-new").textContent).toMatch(
      /New skill\s·\sScribe\s·\s10m/,
    );
    expect(lineOf(strip, "restoring-one").textContent).toMatch(
      /Change\s·\sScribe\s·\s15m/,
    );
    expect(lineOf(strip, "traycer-update").textContent).toMatch(
      /Update\s·\sTraycer\s·\s2h/,
    );
  });

  it("gives a member View, and says an admin decides", async () => {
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

    const strip = await screen.findByRole("region", { name: "Needs approval" });

    expect(within(strip).getByText("Waiting for an admin")).toBeTruthy();
    expect(within(strip).getByRole("button", { name: "View" })).toBeTruthy();
    expect(within(strip).queryByRole("button", { name: "Review" })).toBeNull();
    expect(
      within(strip).getByRole("button", { name: "An admin decides." }),
    ).toBeTruthy();
  });
});
