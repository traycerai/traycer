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
  byBotChat,
  botPictureIn,
  byPerson,
  bySource,
  cellsOf,
  listedSkill,
  minutesAgo,
  labeledModeSelectOf,
  modeValue,
  mountSkillsPageForPick,
  needsApprovalRowButton,
  needsApprovalRowButtons,
  needsApprovalRowOf,
  openPageTab,
  logEntry,
  rowAround,
  said,
  unmountSkillsPage,
  waitingChange,
  type ListedSkill,
  openNeedsApproval,
  REVIEW_ALL_NAME,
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

/** Each row's cells: the skill, what it is, whose, who gets it and how long it has waited. */
function rowsIn(table: HTMLElement): string[][] {
  return needsApprovalRowButtons(table, false).map((opener) => {
    const [, , ...rest] = cellsOf(rowAround(opener));
    return [said(opener), ...rest];
  });
}

describe("the Needs approval table", () => {
  it("lists one row per skill, the newest first, with who asked and how long ago", async () => {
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
    expect(
      rowsIn(strip).map(([name, , from, , when]) => [name, from, when]),
    ).toEqual([
      ["delta", "Someone", "2m"],
      ["alpha", "Scribe", "5m"],
      ["gamma", "A bot", "1h"],
      ["beta", "Dana", "3h"],
    ]);
  });

  it("says on each row what it is, whose, who gets the skill and how long it has waited", async () => {
    const shell = new SkillStoreShell();
    shell.skills = [
      waitingOn("alpha", {
        version: "w-a",
        by: byBotChat("chat-scribe", "Scribe", null),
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

    expect(rowsIn(strip)).toEqual([
      ["gamma", "Who gets it", "Dana", "Task · Release 2.1", "3m"],
      ["alpha", "Change", "Scribe", "Bot · Release bot", "5m"],
      ["beta", "Deletion", "Dana", "Every agent in traycerai.", "15m"],
    ]);
    // A bot who asked has its picture, and a person has no bot's sign.
    const from = (row: HTMLElement) => within(row).getAllByRole("cell")[3];
    expect(botPictureIn(from(bot), "chat-scribe")).not.toBeNull();
    expect(from(removal).querySelector(".lucide-bot")).toBeNull();
    expect(from(moved).querySelector(".lucide-bot")).toBeNull();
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
    expect(rowsIn(strip)).toEqual([
      [
        "brand-new",
        "2 changes",
        "Scribe, Scribe",
        "Every agent in traycerai.",
        "10m",
      ],
    ]);
    await user.click(needsApprovalRowButton(strip, "brand-new", false));

    const review = await screen.findByRole("dialog");
    expect(
      within(review).getByRole("heading", { name: "brand-new" }),
    ).toBeTruthy();
    expect(within(review).getByText("2 changes need approval")).toBeTruthy();
    expect(
      within(review).getByText("Approving one drops the other."),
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
    expect(within(review).getByText("Who gets it")).toBeTruthy();
    expect(within(review).getByText("All of traycerai")).toBeTruthy();
    const choice = labeledModeSelectOf(review, "Mode");
    expect(modeValue(choice)).toBe("Supervised");
    expect(choice.hasAttribute("disabled")).toBe(false);
    expect(
      within(review).getByRole("button", { name: "Decline both" }),
    ).toBeTruthy();
    expect(
      within(review).getByRole("button", { name: "Approve Scribe's" }),
    ).toBeTruthy();

    await user.click(tabs[1]);
    expect(
      await within(review).findByText("Why: First proposal."),
    ).toBeTruthy();
    expect(await within(review).findByText("first line")).toBeTruthy();
  });

  it("reads only a never-shared skill as a new skill, a deleted one's as a restore, and a repository's change as an update", async () => {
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

    expect(
      rowsIn(strip).map(([name, what, from]) => [name, what, from]),
    ).toEqual([
      ["brand-new", "New skill", "Scribe"],
      ["restoring-one", "Restore", "Scribe"],
      ["style-guide", "Change", "Scribe"],
      ["imported-one", "Update", "acme/skills"],
    ]);
  });

  it("lets a member read what waits, and says an admin decides", async () => {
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

    expect(
      screen.getByText("An admin or editor decides on these."),
    ).toBeTruthy();
    expect(within(strip).queryAllByRole("checkbox")).toEqual([]);
    expect(screen.queryByRole("button", { name: REVIEW_ALL_NAME })).toBeNull();

    await user.click(needsApprovalRowButton(strip, "style-guide", false));
    const review = await screen.findByRole("dialog", { name: "style-guide" });
    expect(
      within(review).getByText("Waiting for an admin or editor of traycerai."),
    ).toBeTruthy();
  });

  it("does not list a pull request a bot raised, which shows in History and on the skill", async () => {
    const shell = new SkillStoreShell();
    shell.skills = [skillOn(TEAM_OWNER, "deploys", [WHOLE_ENVIRONMENT])];
    shell.log = [
      logEntry({
        at: minutesAgo(5),
        by: byBot("Scribe"),
        lines: [
          {
            about: "pull_request",
            skillId: "deploys",
            name: "deploys",
            did: "raised",
            repository: "acme/skills",
            number: 7,
            url: "https://github.com/acme/skills/pull/7",
          },
        ],
      }),
    ];
    mountSkillsPageForPick(shell, TEAM_PICK, "admin", {});

    await openPageTab("Needs approval");

    expect(await screen.findByText("Nothing to approve.")).toBeTruthy();
    expect(screen.queryByText(/Pull request/)).toBeNull();
  });
});
