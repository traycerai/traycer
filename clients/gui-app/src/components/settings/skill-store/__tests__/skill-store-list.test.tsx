import "../../../../../__tests__/test-browser-apis";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { reachableHost } from "@/components/settings/environment/__tests__/mcp-skills-test-support";
import { requireViewingHostClient } from "@/components/settings/environment/__tests__/team-configuration-test-support";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import { useSkillsPickStore } from "@/stores/settings/skills-pick-store";
import {
  DOCS_BOT,
  EVERYWHERE,
  PERSONAL_OWNER,
  PERSONAL_PICK,
  RELEASE_BOT,
  RELEASE_BOT_PICK,
  RELEASE_TASK,
  RELEASE_TASK_PICK,
  SHIPPED,
  TEAM_OWNER,
  TEAM_PICK,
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
  findListRow,
  listedSkill,
  minutesAgo,
  mountSkillsPageForPick,
  searchBoxText,
  shippedSkillsHandlers,
  tooltipOf,
  unmountSkillsPage,
} from "./skill-store-test-support";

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

/** What the built-in group says, in place of built-ins, while no computer can be read from. */
const BUILT_INS_SHOW_WHEN_ONLINE =
  "Built-in skills show when a computer in traycerai is online.";

function shellWith(skills: SkillStoreShell["skills"]): SkillStoreShell {
  const shell = new SkillStoreShell();
  shell.skills = skills;
  return shell;
}

function tabTexts(): (string | null)[] {
  return screen.getAllByRole("tab").map((tab) => tab.textContent);
}

describe("the page's tabs", () => {
  it("count the rows listed and the removed skills, with no Built-in tab and no level filters", async () => {
    const shell = shellWith(teamSkills());
    shell.deleted = [
      deletedSkill({ skillId: "gone-1" }),
      deletedSkill({ skillId: "gone-2" }),
    ];
    mountSkillsPageForPick(
      shell,
      TEAM_PICK,
      "admin",
      shippedSkillsHandlers(SHIPPED),
    );

    // Eleven rows: the skill on two bots is one row under each, and
    // Traycer's built-in is one more.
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
    mountSkillsPageForPick(
      empty,
      TEAM_PICK,
      "admin",
      shippedSkillsHandlers([]),
    );
    const user = userEvent.setup();

    await screen.findByText("No skills yet");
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
      shippedSkillsHandlers([]),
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
      mountSkillsPageForPick(
        shellWith(teamSkills()),
        pick,
        "admin",
        shippedSkillsHandlers(SHIPPED),
      );

      for (const [heading, line] of headings) {
        const group = await screen.findByText(heading);
        expect(within(group).getByRole("button", { name: line })).toBeTruthy();
      }
      for (const heading of notShown)
        expect(screen.queryByText(heading)).toBeNull();
    },
  );

  it("says there are no skills yet under an empty first group, and draws no Needs approval strip with nothing waiting", async () => {
    mountSkillsPageForPick(
      shellWith([skillOn(TEAM_OWNER, "release-checklist", [RELEASE_TASK])]),
      TEAM_PICK,
      "admin",
      shippedSkillsHandlers([]),
    );

    expect(await screen.findByText("No skills yet")).toBeTruthy();
    expect(screen.queryByRole("region", { name: "Needs approval" })).toBeNull();
  });

  it("does not claim an empty group is empty after a failed re-read", async () => {
    const shell = shellWith([
      skillOn(TEAM_OWNER, "release-checklist", [RELEASE_TASK]),
    ]);
    const { harness } = mountSkillsPageForPick(
      shell,
      TEAM_PICK,
      "admin",
      shippedSkillsHandlers([]),
    );
    await screen.findByText("No skills yet");

    shell.failing.set("list", { kind: "no_response" });
    await act(() => harness.queryClient.refetchQueries());

    expect(
      await screen.findByText("Couldn’t check for skills here."),
    ).toBeTruthy();
    expect(screen.queryByText("No skills yet")).toBeNull();
  });

  it("picks a task from its sub-heading, and leaves Traycer's built-ins as plain words", async () => {
    mountSkillsPageForPick(
      shellWith(teamSkills()),
      TEAM_PICK,
      "admin",
      shippedSkillsHandlers(SHIPPED),
    );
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

  it("leaves only the rows whose name or description match, hides the headings, and says so when none does", async () => {
    mountSkillsPageForPick(
      shellWith(describedSkills()),
      TEAM_PICK,
      "admin",
      shippedSkillsHandlers([]),
    );
    const user = userEvent.setup();
    const search = await screen.findByRole("searchbox", {
      name: "Search skills",
    });
    await screen.findByRole("button", { name: /^style-guide/ });

    await user.type(search, "NOTES");

    expect(screen.getByRole("button", { name: /^release-notes/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: /^triage/ })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^style-guide/ })).toBeNull();
    expect(screen.queryByText("For all of traycerai")).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Task · Release 2.1" }),
    ).toBeNull();

    await user.clear(search);
    await user.type(search, "no such skill");

    expect(screen.getByText(/^No skills match/)).toBeTruthy();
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
      shippedSkillsHandlers([]),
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
      shippedSkillsHandlers([]),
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

  it("keeps showing that built-ins are still being read while searching, then lists a matching one once read", async () => {
    const reading = Promise.withResolvers<{
      readonly outcome: "listed";
      readonly release: string;
      readonly skills: {
        readonly id: string;
        readonly name: string;
        readonly description: string;
      }[];
    }>();
    mountSkillsPageForPick(shellWith([]), TEAM_PICK, "admin", {
      "environment.host.list": () => ({
        hosts: [{ ...reachableHost, hostId: "mock-remote" }],
      }),
      "environment.builtInSkills.list": () => reading.promise,
    });
    const user = userEvent.setup();
    const search = await screen.findByRole("searchbox", {
      name: "Search skills",
    });

    await user.type(search, "traycer");

    const panel = screen.getByRole("tabpanel", { name: /^Skills/ });
    expect(within(panel).getByText(/^No skills match/)).toBeTruthy();
    expect(panel.querySelector('[aria-hidden="true"]')).not.toBeNull();

    reading.resolve({
      outcome: "listed",
      release: "app-v1",
      skills: [
        {
          id: "traycer-review",
          name: "traycer-review",
          description: "Reviews a change.",
        },
      ],
    });

    expect(
      await within(panel).findByRole("button", { name: /^traycer-review/ }),
    ).toBeTruthy();
    expect(within(panel).queryByText(/^No skills match/)).toBeNull();
  });

  it("reads the built-ins as loading while the environment's computers are still being read, then says when they show once none answers", async () => {
    const computers = Promise.withResolvers<{ readonly hosts: [] }>();
    mountSkillsPageForPick(shellWith([]), TEAM_PICK, "admin", {
      "environment.host.list": () => computers.promise,
    });
    expect(await screen.findByText("Loading skills…")).toBeTruthy();
    await screen.findByRole("searchbox", { name: "Search skills" });
    expect(screen.getByText("Loading built-in skills…")).toBeTruthy();

    expect(screen.queryByText(BUILT_INS_SHOW_WHEN_ONLINE)).toBeNull();
    expect(
      screen
        .getByRole("tabpanel", { name: /^Skills/ })
        .querySelector('[aria-hidden="true"]'),
    ).not.toBeNull();

    computers.resolve({ hosts: [] });

    expect(await screen.findByText(BUILT_INS_SHOW_WHEN_ONLINE)).toBeTruthy();
  });

  it("keeps saying when built-ins show while searching", async () => {
    mountSkillsPageForPick(shellWith([]), TEAM_PICK, "admin", {
      "environment.host.list": () => ({ hosts: [] }),
    });
    const user = userEvent.setup();
    const search = await screen.findByRole("searchbox", {
      name: "Search skills",
    });

    await user.type(search, "traycer");

    const panel = screen.getByRole("tabpanel", { name: /^Skills/ });
    expect(within(panel).getByText(/^No skills match/)).toBeTruthy();
    expect(within(panel).getByText(BUILT_INS_SHOW_WHEN_ONLINE)).toBeTruthy();
  });

  it("says only when built-ins show where the environment's one listed computer cannot be reached, with no retry or sandbox, and keeps its own skills listed", async () => {
    mountSkillsPageForPick(
      shellWith([skillOn(TEAM_OWNER, "style-guide", [WHOLE_ENVIRONMENT])]),
      TEAM_PICK,
      "admin",
      {
        "environment.host.list": () => ({
          hosts: [
            {
              ...reachableHost,
              hostId: "offline-computer",
              hostLabel: "Offline computer",
              reachable: false,
            },
          ],
        }),
      },
    );

    expect(await findListRow("style-guide")).toBeTruthy();
    expect(await screen.findByText(BUILT_INS_SHOW_WHEN_ONLINE)).toBeTruthy();
    const panel = screen.getByRole("tabpanel", { name: /^Skills/ });
    expect(within(panel).queryByText(/can be reached/)).toBeNull();
    expect(within(panel).queryByRole("button", { name: "Retry" })).toBeNull();
    expect(within(panel).queryByText(/sandbox/i)).toBeNull();
  });

  it("says only when built-ins show on Personal served by Traycer cloud with no computer or sandbox, offers nobody one, and keeps its own skills listed", async () => {
    mountTestSelectionAuthority({ hosts: [] });
    mountSkillsPageForPick(
      shellWith([skillOn(PERSONAL_OWNER, "my-notes", [WHOLE_ENVIRONMENT])]),
      PERSONAL_PICK,
      "owner",
      { "environment.host.list": () => ({ hosts: [] }) },
    );

    expect(await findListRow("my-notes")).toBeTruthy();
    expect(
      await screen.findByText(
        "Built-in skills show when a computer in Personal is online.",
      ),
    ).toBeTruthy();
    expect(screen.queryByText(/sandbox/i)).toBeNull();
    expect(
      screen.queryByRole("button", { name: /sandbox|Connect a computer/i }),
    ).toBeNull();
  });

  it("says the built-ins could not be read, not that they show when a computer is online, while the environment's computer list fails, and reads the list again on Retry", async () => {
    let listFails = true;
    mountSkillsPageForPick(
      shellWith([skillOn(TEAM_OWNER, "style-guide", [WHOLE_ENVIRONMENT])]),
      TEAM_PICK,
      "admin",
      {
        "environment.host.list": () => {
          if (listFails) throw new Error("computer list down");
          return { hosts: [] };
        },
      },
    );
    const user = userEvent.setup();

    expect(await findListRow("style-guide")).toBeTruthy();
    const panel = screen.getByRole("tabpanel", { name: /^Skills/ });
    expect(
      await within(panel).findByText("Couldn't read traycerai's skills."),
    ).toBeTruthy();
    expect(screen.queryByText(BUILT_INS_SHOW_WHEN_ONLINE)).toBeNull();

    listFails = false;
    await user.click(within(panel).getByRole("button", { name: "Retry" }));

    expect(await screen.findByText(BUILT_INS_SHOW_WHEN_ONLINE)).toBeTruthy();
    expect(
      within(panel).queryByText("Couldn't read traycerai's skills."),
    ).toBeNull();
    expect(within(panel).queryByRole("button", { name: "Retry" })).toBeNull();
  });

  it("keeps showing built-ins' read failure and Retry while searching, and lists a matching one after Retry", async () => {
    let attempts = 0;
    mountSkillsPageForPick(shellWith([]), TEAM_PICK, "admin", {
      "environment.host.list": () => ({
        hosts: [{ ...reachableHost, hostId: "mock-remote" }],
      }),
      "environment.builtInSkills.list": () => {
        attempts += 1;
        if (attempts === 1) throw new Error("catalog down");
        return {
          outcome: "listed",
          release: "app-v1",
          skills: [
            {
              id: "traycer-review",
              name: "traycer-review",
              description: "Reviews a change.",
            },
          ],
        };
      },
    });
    const user = userEvent.setup();
    const search = await screen.findByRole("searchbox", {
      name: "Search skills",
    });
    await screen.findByText("Couldn't read traycerai's skills.");

    await user.type(search, "traycer");

    const panel = screen.getByRole("tabpanel", { name: /^Skills/ });
    expect(within(panel).getByText(/^No skills match/)).toBeTruthy();
    expect(
      within(panel).getByText("Couldn't read traycerai's skills."),
    ).toBeTruthy();

    await user.click(within(panel).getByRole("button", { name: "Retry" }));

    expect(
      await within(panel).findByRole("button", { name: /^traycer-review/ }),
    ).toBeTruthy();
    expect(
      within(panel).queryByText("Couldn't read traycerai's skills."),
    ).toBeNull();
  });
});

describe("a new pick", () => {
  it("starts on Skills with nothing searched, where a trip through Deleted keeps the search", async () => {
    mountSkillsPageForPick(
      shellWith(teamSkills()),
      TEAM_PICK,
      "admin",
      shippedSkillsHandlers([]),
    );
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
      shippedSkillsHandlers([]),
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

describe("a built-in another skill of its name wins over", () => {
  it("reads not in use while it follows the app", async () => {
    const wins = skillOn(TEAM_OWNER, "traycer-review", [WHOLE_ENVIRONMENT]);
    const follower = {
      ...listedSkill({
        skillId: "copy-traycer-review",
        owner: TEAM_OWNER,
        builtIn: { name: "traycer-review", settled: "s1" },
        inUse: null,
      }),
      usedInstead: wins.skillId,
    };
    mountSkillsPageForPick(
      shellWith([wins, follower]),
      TEAM_PICK,
      "admin",
      shippedSkillsHandlers(SHIPPED),
    );

    // The one that is used is listed first, among the environment's own.
    await screen.findByText("not in use");
    const rows = screen.getAllByRole("button", { name: /^traycer-review/ });

    expect(
      rows.map((row) => within(row).queryByText("not in use") !== null),
    ).toEqual([false, true]);
  });

  it("marks a stock built-in not in use when a same-name skill reaches the whole environment, and keeps it active when scoped only to a bot or task", async () => {
    const shipped = [
      { name: "traycer-review", description: "Shipped review." },
      { name: "traycer-bot", description: "Shipped bot." },
      { name: "traycer-task", description: "Shipped task." },
    ];
    mountSkillsPageForPick(
      shellWith([
        skillOn(TEAM_OWNER, "traycer-review", [WHOLE_ENVIRONMENT]),
        skillOn(TEAM_OWNER, "traycer-bot", [RELEASE_BOT]),
        skillOn(TEAM_OWNER, "traycer-task", [RELEASE_TASK]),
      ]),
      TEAM_PICK,
      "admin",
      shippedSkillsHandlers(shipped),
    );

    await screen.findByText("not in use");
    const envRows = screen.getAllByRole("button", { name: /^traycer-review/ });
    const botRows = screen.getAllByRole("button", { name: /^traycer-bot/ });
    const taskRows = screen.getAllByRole("button", { name: /^traycer-task/ });

    expect(
      envRows.map((row) => within(row).queryByText("not in use") !== null),
    ).toEqual([false, true]);
    expect(await tooltipOf(within(envRows[1]).getByText("not in use"))).toBe(
      "Another skill with this name is used instead.",
    );
    expect(
      botRows.map((row) => within(row).queryByText("not in use") !== null),
    ).toEqual([false, false]);
    expect(
      taskRows.map((row) => within(row).queryByText("not in use") !== null),
    ).toEqual([false, false]);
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
    mountSkillsPageForPick(
      shell,
      TEAM_PICK,
      "admin",
      shippedSkillsHandlers([]),
    );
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
