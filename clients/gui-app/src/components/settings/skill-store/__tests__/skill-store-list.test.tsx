import "../../../../../__tests__/test-browser-apis";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useSkillsPickStore } from "@/stores/settings/skills-pick-store";
import {
  DOCS_BOT,
  EVERYWHERE,
  RELEASE_BOT,
  RELEASE_BOT_PICK,
  RELEASE_TASK,
  RELEASE_TASK_PICK,
  TEAM_OWNER,
  TEAM_PICK,
  TRAYCER_SKILLS,
  WHOLE_ENVIRONMENT,
  newSkillWaiting,
  skillOn,
  skillWithCopy,
  teamSkills,
} from "./skill-list-world";
import {
  SkillStoreShell,
  byPerson,
  deletedSkill,
  minutesAgo,
  mountSkillsPageForPick,
  searchBoxText,
  tooltipOf,
  traycerSkill,
  unmountSkillsPage,
} from "./skill-store-test-support";

vi.mock("@/hooks/chats/use-cloud-chat-queries", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/chats/use-cloud-chat-queries")
  >()),
  useCloudChatViewerId: () => "user-me",
}));

afterEach(unmountSkillsPage);

function shellWith(skills: SkillStoreShell["skills"]): SkillStoreShell {
  const shell = new SkillStoreShell();
  shell.skills = skills;
  return shell;
}

/** {@link teamSkills}' world with Traycer's skills beside them. */
function teamShell(): SkillStoreShell {
  const shell = shellWith(teamSkills());
  shell.traycerSkills = [...TRAYCER_SKILLS];
  return shell;
}

function tabTexts(): (string | null)[] {
  return screen.getAllByRole("tab").map((tab) => tab.textContent);
}

describe("the page's tabs", () => {
  it("count the rows listed and the removed skills, with no Built-in tab and no level filters", async () => {
    const shell = teamShell();
    shell.deleted = [
      deletedSkill({ skillId: "gone-1" }),
      deletedSkill({ skillId: "gone-2" }),
    ];
    mountSkillsPageForPick(shell, TEAM_PICK, "admin", {});

    // Eleven rows: the skill on two bots is one row under each, and
    // Traycer's skill is one more.
    await waitFor(() => {
      expect(tabTexts()).toEqual(["Skills11", "Deleted2", "Activity"]);
    });
    expect(
      screen.queryByRole("button", {
        name: /^(All|Team|Personal|Bots|Tasks)\s*\d+$/,
      }),
    ).toBeNull();
  });

  it("show no number at zero, and an empty Deleted says nothing was removed", async () => {
    const empty = new SkillStoreShell();
    mountSkillsPageForPick(empty, TEAM_PICK, "admin", {});
    const user = userEvent.setup();

    await screen.findByText("Nothing here yet.");
    await waitFor(() => {
      expect(empty.callsTo("deleted")).toHaveLength(1);
    });
    await user.click(screen.getByRole("tab", { name: "Deleted" }));

    expect(await screen.findByText("Nothing removed.")).toBeTruthy();
    expect(tabTexts()).toEqual(["Skills", "Deleted", "Activity"]);
  });

  it("count a new skill that only waits in no tab, because it has no row", async () => {
    mountSkillsPageForPick(
      shellWith([newSkillWaiting("brand-new", [WHOLE_ENVIRONMENT], 5)]),
      TEAM_PICK,
      "admin",
      {},
    );

    await screen.findByRole("region", { name: "Needs approval" });
    expect(tabTexts()).toEqual(["Skills", "Deleted", "Activity"]);
  });
});

describe("the groups of a pick", () => {
  it.each([
    {
      name: "an environment",
      pick: TEAM_PICK,
      notShown: [],
      headings: [
        ["For all of traycerai", "Skills every agent in traycerai uses."],
        [
          "For specific tasks and bots in traycerai",
          "Skills that only specific tasks or bots in traycerai use.",
        ],
        [
          "From outside traycerai",
          "Skills that reach traycerai from somewhere else.",
        ],
      ],
    },
    {
      name: "a task",
      pick: RELEASE_TASK_PICK,
      notShown: [],
      headings: [
        ["For Release 2.1", "Skills every agent in Release 2.1 uses."],
        [
          "For specific bots in Release 2.1",
          "Skills that only specific bots in Release 2.1 use.",
        ],
        [
          "From outside Release 2.1",
          "Skills that reach Release 2.1 from somewhere else.",
        ],
      ],
    },
    {
      // A bot has nothing inside it to list.
      name: "a bot",
      pick: RELEASE_BOT_PICK,
      notShown: [/^For specific/],
      headings: [
        ["For Release bot", "Skills only Release bot uses."],
        [
          "From outside Release bot",
          "Skills that reach Release bot from somewhere else.",
        ],
      ],
    },
  ])(
    "head $name's list with its three headings, each marked with its line",
    async ({ pick, headings, notShown }) => {
      mountSkillsPageForPick(teamShell(), pick, "admin", {});

      for (const [heading, line] of headings) {
        const group = await screen.findByText(heading);
        expect(within(group).getByRole("button", { name: line })).toBeTruthy();
      }
      for (const heading of notShown)
        expect(screen.queryByText(heading)).toBeNull();
    },
  );

  it("says nothing is here yet under an empty first group, and draws no Needs approval strip with nothing waiting", async () => {
    mountSkillsPageForPick(
      shellWith([skillOn(TEAM_OWNER, "release-checklist", [RELEASE_TASK])]),
      TEAM_PICK,
      "admin",
      {},
    );

    expect(await screen.findByText("Nothing here yet.")).toBeTruthy();
    expect(screen.queryByRole("region", { name: "Needs approval" })).toBeNull();
  });

  it("picks a task from its sub-heading, and leaves Traycer's skills' heading as plain words", async () => {
    mountSkillsPageForPick(teamShell(), TEAM_PICK, "admin", {});
    const user = userEvent.setup();

    await user.click(
      await screen.findByRole("button", { name: "Task · Release 2.1" }),
    );
    expect(useSkillsPickStore.getState().pick).toEqual(RELEASE_TASK_PICK);
    expect(await screen.findByText("For Release 2.1")).toBeTruthy();

    await user.click(await screen.findByText("From Traycer · built-in"));
    expect(
      screen.queryByRole("button", { name: "From Traycer · built-in" }),
    ).toBeNull();
    expect(useSkillsPickStore.getState().pick).toEqual(RELEASE_TASK_PICK);
  });
});

describe("the search", () => {
  function describedSkills(): SkillStoreShell["skills"] {
    return [
      skillOn(TEAM_OWNER, "release-notes", [RELEASE_TASK]),
      skillWithCopy(TEAM_OWNER, "triage", {
        places: [RELEASE_BOT],
        description: "Sort notes by urgency.",
      }),
      skillWithCopy(TEAM_OWNER, "style-guide", {
        places: [WHOLE_ENVIRONMENT],
        description: "Keep the build green.",
      }),
    ];
  }

  it("leaves only the rows whose name or description match, Traycer's among them, hides the headings, and says so when none does", async () => {
    const shell = shellWith(describedSkills());
    shell.traycerSkills = [
      traycerSkill({
        name: "traycer-changelog",
        description: "Release notes from the commits.",
      }),
      traycerSkill({ name: "traycer-debate" }),
    ];
    mountSkillsPageForPick(shell, TEAM_PICK, "admin", {});
    const user = userEvent.setup();
    const search = await screen.findByRole("searchbox", {
      name: "Search skills",
    });
    await screen.findByRole("button", { name: /^style-guide/ });

    await user.type(search, "NOTES");

    expect(screen.getByRole("button", { name: /^release-notes/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: /^triage/ })).toBeTruthy();
    expect(
      screen.getByRole("button", { name: /^traycer-changelog/ }),
    ).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: /^traycer-debate/ }),
    ).toBeNull();
    expect(screen.queryByRole("button", { name: /^style-guide/ })).toBeNull();
    expect(screen.queryByText("For all of traycerai")).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Task · Release 2.1" }),
    ).toBeNull();

    await user.clear(search);
    await user.type(search, "no such skill");

    expect(screen.getByText("No skills match.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^triage/ })).toBeNull();

    await user.clear(search);

    expect(await screen.findByText("For all of traycerai")).toBeTruthy();
    expect(screen.getByRole("button", { name: /^style-guide/ })).toBeTruthy();
  });

  it("lists a skill that is on two bots once", async () => {
    mountSkillsPageForPick(
      shellWith([
        skillOn(TEAM_OWNER, "shared-on-bots", [RELEASE_BOT, DOCS_BOT]),
      ]),
      TEAM_PICK,
      "admin",
      {},
    );
    const user = userEvent.setup();
    await screen.findAllByRole("button", { name: /^shared-on-bots/ });

    await user.type(
      screen.getByRole("searchbox", { name: "Search skills" }),
      "shared",
    );

    expect(
      screen.getAllByRole("button", { name: /^shared-on-bots/ }),
    ).toHaveLength(1);
  });

  it("matches a description's later lines as one line", async () => {
    mountSkillsPageForPick(
      shellWith([
        skillWithCopy(TEAM_OWNER, "careful", {
          places: [WHOLE_ENVIRONMENT],
          description: "Review before merging.\nThen label it.",
        }),
      ]),
      TEAM_PICK,
      "admin",
      {},
    );
    const user = userEvent.setup();

    const row = await screen.findByRole("button", { name: /^careful/ });
    expect(
      within(row).getByText("Review before merging. Then label it."),
    ).toBeTruthy();

    await user.type(
      screen.getByRole("searchbox", { name: "Search skills" }),
      "merging. Then",
    );

    expect(screen.getByRole("button", { name: /^careful/ })).toBeTruthy();
  });
});

describe("a new pick", () => {
  it("starts on Skills with nothing searched, where a trip through Deleted keeps the search", async () => {
    mountSkillsPageForPick(shellWith(teamSkills()), TEAM_PICK, "admin", {});
    const user = userEvent.setup();
    const search = await screen.findByRole("searchbox", {
      name: "Search skills",
    });
    await user.type(search, "notes");

    await user.click(screen.getByRole("tab", { name: /^Deleted/ }));
    await user.click(await screen.findByRole("tab", { name: /^Skills/ }));
    expect(searchBoxText()).toBe("notes");

    await user.click(screen.getByRole("tab", { name: /^Deleted/ }));
    act(() => {
      useSkillsPickStore.getState().setPick(RELEASE_TASK_PICK);
    });

    expect(
      screen
        .getByRole("tab", { name: /^Skills/ })
        .getAttribute("aria-selected"),
    ).toBe("true");
    expect(searchBoxText()).toBe("");
    expect(await screen.findByText("For Release 2.1")).toBeTruthy();
  });
});

describe("a skill another of its name wins over", () => {
  it("reads not in use, muted, while the skill that is used reads nothing", async () => {
    const used = skillWithCopy(TEAM_OWNER, "review", {
      places: [WHOLE_ENVIRONMENT],
      description: "Current copy",
    });
    const overridden = {
      ...skillWithCopy(
        { kind: "team", name: "Elsewhere", environmentId: "env-elsewhere" },
        "review-old",
        {
          version: "review-old-v1",
          name: "review",
          places: [EVERYWHERE],
          description: "Displaced copy",
        },
      ),
      usedInstead: "review",
    };
    mountSkillsPageForPick(
      shellWith([used, overridden]),
      TEAM_PICK,
      "admin",
      {},
    );

    const rows = await screen.findAllByRole("button", { name: /^review/ });
    const currentRow = rows.find(
      (row) => within(row).queryByText("Current copy") !== null,
    );
    const overriddenRow = rows.find(
      (row) => within(row).queryByText("Displaced copy") !== null,
    );
    if (currentRow === undefined || overriddenRow === undefined)
      throw new Error("could not identify the two skill rows");

    expect(within(currentRow).queryByText("not in use")).toBeNull();
    const mark = within(overriddenRow).getByText("not in use");
    expect(within(overriddenRow).getByText("review").className).toContain(
      "text-muted-foreground",
    );
    expect(await tooltipOf(mark)).toBe("traycerai's review is used instead.");
  });
});

describe("Deleted", () => {
  it("lists a removed skill with who removed it and how long ago, and Restore", async () => {
    const shell = new SkillStoreShell();
    shell.deleted = [
      deletedSkill({
        skillId: "old-rule",
        deleted: {
          version: "old-rule-gone",
          by: byPerson("Dana"),
          at: minutesAgo(2 * 60),
        },
      }),
    ];
    mountSkillsPageForPick(shell, TEAM_PICK, "admin", {});
    const user = userEvent.setup();

    await user.click(await screen.findByRole("tab", { name: /^Deleted/ }));
    const panel = await screen.findByRole("tabpanel", { name: /^Deleted/ });

    expect(within(panel).getByText("old-rule")).toBeTruthy();
    expect(within(panel).getByRole("button", { name: "Restore" })).toBeTruthy();
    expect(await tooltipOf(within(panel).getByText("Dana"))).toBe(
      "Removed by Dana, 2h ago.",
    );
    expect(within(panel).getByText(/2h$/)).toBeTruthy();
  });
});
