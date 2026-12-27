import "../../../../../__tests__/test-browser-apis";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { OWN_SOURCE_NAME } from "@/lib/skill-store/skill-store-words";
import { HOST_LIST_ITEM_GOLDEN_FIXTURE } from "@traycer/protocol/host/__fixtures__/host-status-golden-fixture";
import { afterEach, describe, expect, it, vi } from "vitest";
import { reachableHost } from "@/components/settings/environment/__tests__/mcp-skills-test-support";
import { authnAnswer } from "@/components/settings/environment/__tests__/team-configuration-test-support";
import {
  EVERYWHERE,
  PERSONAL_OWNER,
  RELEASE_BOT,
  RELEASE_TASK,
  TEAM_OWNER,
  WHOLE_ENVIRONMENT,
  skillOn,
  skillWithCopy,
} from "./skill-list-world";
import {
  SkillStoreShell,
  botPictureIn,
  bySource,
  drawnIn,
  findListRow,
  listedSkill,
  labeledModeSelectOf,
  minutesAgo,
  modeValue,
  mountSkillsPage,
  mountSkillsPageWithHandlers,
  rowAround,
  tooltipOf,
  traycerSkill,
  unmountSkillsPage,
  waitingChange,
  type MountedSkillsPage,
  type Place,
} from "./skill-store-test-support";

afterEach(unmountSkillsPage);

/** The team Acme's Skills page on an environment that lists `skills`. */
function mountListOf(skills: SkillStoreShell["skills"]): MountedSkillsPage {
  const shell = new SkillStoreShell();
  shell.skills = skills;
  return mountSkillsPage(shell, "team", "admin");
}

function table(): Promise<HTMLElement> {
  return screen.findByRole("table", { name: "Skills" });
}

const FACTORY: Place = {
  kind: "factory",
  taskId: "task-launch",
  name: "Launch",
  taskKind: "factory",
  appearance: { color: "#e5484d" },
};
const RELEASE_BOT_IN_TASK: Place = {
  ...RELEASE_BOT,
  taskName: "Release 2.1",
};

/** A task, and a bot of another, that the person may not open. */
const PRIVATE_TASK: Place = {
  kind: "factory",
  taskId: "task-x",
  name: null,
  taskKind: "factory",
  appearance: null,
};
const PRIVATE_BOT = {
  kind: "bot",
  taskId: "task-y",
  chatId: "chat-x",
  name: null,
} as const;

describe("the list's rows", () => {
  it("are one per skill, Traycer's among them and none for one that only waits, each with its name, one line of description, its source and its mode", async () => {
    const shell = new SkillStoreShell();
    shell.skills = [
      skillWithCopy(TEAM_OWNER, "careful", {
        places: [WHOLE_ENVIRONMENT],
        description: "Review before merging.\nThen label it.",
        changedAt: minutesAgo(10),
      }),
      {
        ...listedSkill({ skillId: "not-yet", owner: TEAM_OWNER }),
        shared: null,
        inUse: null,
        waiting: [waitingChange({ version: "w1", name: "not-yet" })],
      },
    ];
    shell.traycerSkills = [traycerSkill({ name: "traycer-review" })];
    mountSkillsPage(shell, "team", "admin");

    const careful = await findListRow("careful");
    const traycers = await findListRow("traycer-review");

    expect(within(await table()).getAllByRole("row")).toHaveLength(3);
    expect(
      within(careful).getByText("Review before merging. Then label it."),
    ).toBeTruthy();
    const source = within(careful).getByText(OWN_SOURCE_NAME);
    expect(source.parentElement?.querySelector(".lucide-pencil")).toBeTruthy();
    expect(modeValue(labeledModeSelectOf(careful, "Mode of careful"))).toBe(
      "Self-evolving",
    );
    expect(within(traycers).getByText("Traycer built-in")).toBeTruthy();
    // The app updates them, so there is no mode to pick.
    const mode = within(traycers).getByText("Auto-update");
    expect(within(traycers).queryByRole("combobox")).toBeNull();
    expect(await tooltipOf(mode)).toBe("Updates with the app.");
  });

  it("name the first of several places and how many more, say them all with their kind on hover and to a screen reader, and mark a bot with its own picture", async () => {
    mountListOf([
      skillOn(TEAM_OWNER, "on-three", [
        FACTORY,
        RELEASE_TASK,
        RELEASE_BOT_IN_TASK,
      ]),
      skillOn(TEAM_OWNER, "on-a-bot", [RELEASE_BOT_IN_TASK]),
      skillOn(TEAM_OWNER, "bot-first", [RELEASE_BOT_IN_TASK, FACTORY]),
      skillOn(TEAM_OWNER, "on-all", [WHOLE_ENVIRONMENT]),
      skillOn(TEAM_OWNER, "on-everywhere", [EVERYWHERE]),
    ]);

    const three = await findListRow("on-three");
    const bot = await findListRow("on-a-bot");

    expect(within(three).getByText("Launch")).toBeTruthy();
    expect(within(three).getByText("+2")).toBeTruthy();
    expect(within(three).queryByText("Release 2.1")).toBeNull();
    expect(within(three).queryByText("Release bot")).toBeNull();
    const everyPlace = [
      "Factory · Launch",
      "Task · Release 2.1",
      "Bot · Release bot",
    ];
    expect(await tooltipOf(within(three).getByText("Launch"))).toBe(
      everyPlace.join("\n"),
    );
    expect(within(three).getByText(everyPlace.join(", "))).toBeTruthy();
    expect(within(bot).getByText("Release bot")).toBeTruthy();
    expect(within(bot).queryByText(/^\+/)).toBeNull();
    expect(botPictureIn(bot, RELEASE_BOT.chatId)).not.toBeNull();
    const botFirst = await findListRow("bot-first");
    expect(drawnIn(botFirst, "Release bot")).toBeTruthy();
    expect(drawnIn(botFirst, "+1")).toBeTruthy();
    expect(botPictureIn(botFirst, RELEASE_BOT.chatId)).not.toBeNull();
    expect(within(botFirst).queryByText("Launch")).toBeNull();
    expect(drawnIn(await findListRow("on-all"), "All of Acme")).toBeTruthy();
    expect(
      drawnIn(
        await findListRow("on-everywhere"),
        "Acme and everyone's Personal",
      ),
    ).toBeTruthy();
  });

  it("show a task or a bot the person may not open as A task and A bot, never a name, in the cell, on hover, in the filter and as a heading", async () => {
    mountListOf([
      skillOn(TEAM_OWNER, "private-notes", [PRIVATE_TASK, PRIVATE_BOT]),
    ]);
    const user = userEvent.setup();
    const row = await findListRow("private-notes");

    expect(within(row).getByText("+1")).toBeTruthy();
    expect(await tooltipOf(within(row).getByText("A task"))).toBe(
      "A task\nA bot",
    );
    await user.click(screen.getByRole("button", { name: "Filter" }));
    const filter = await screen.findByRole("dialog", { name: "Filter" });
    await user.click(within(filter).getByRole("button", { name: "Its bots" }));
    expect(
      within(filter).getByRole("checkbox", { name: /^A task/ }),
    ).toBeTruthy();
    expect(
      within(filter).getByRole("checkbox", { name: /^A bot/ }),
    ).toBeTruthy();
    await user.keyboard("{Escape}");
    await user.click(screen.getByRole("button", { name: /^Group by/ }));
    await user.click(
      await screen.findByRole("menuitemradio", { name: "Who gets it" }),
    );

    expect(
      await within(await table()).findByRole("button", {
        name: /^A task\s*1$/,
        expanded: true,
      }),
    ).toBeTruthy();
  });

  it("give a bot the person may not open the plain sign and no picture, as A bot", async () => {
    mountListOf([skillOn(TEAM_OWNER, "private-notes", [PRIVATE_BOT])]);

    const row = await findListRow("private-notes");

    expect(drawnIn(row, "A bot")).toBeTruthy();
    expect(row.querySelector(".lucide-bot")).not.toBeNull();
    expect(botPictureIn(row, PRIVATE_BOT.chatId)).toBeNull();
  });

  it("say where a skill comes from, followed and imported alike, and in Personal name the team of a skill that reaches it", async () => {
    const shell = new SkillStoreShell();
    shell.skills = [
      skillOn(PERSONAL_OWNER, "my-notes", [WHOLE_ENVIRONMENT]),
      {
        ...skillOn(PERSONAL_OWNER, "followed", [WHOLE_ENVIRONMENT]),
        source: { kind: "repo", label: "acme/followed", home: "git" },
      },
      {
        ...skillOn(PERSONAL_OWNER, "imported", [WHOLE_ENVIRONMENT]),
        source: { kind: "repo", label: "acme/imported", home: "traycer" },
      },
      {
        ...skillOn(TEAM_OWNER, "from-the-team", [EVERYWHERE]),
        source: { kind: "repo", label: "acme/team", home: "git" },
      },
    ];
    mountSkillsPage(shell, "personal", "owner");

    expect(
      within(await findListRow("my-notes")).getByText(OWN_SOURCE_NAME),
    ).toBeTruthy();
    expect(
      drawnIn(await findListRow("my-notes"), "All your agents"),
    ).toBeTruthy();
    for (const [name, repository] of [
      ["followed", "acme/followed"],
      ["imported", "acme/imported"],
    ]) {
      const source = within(await findListRow(name)).getByText(repository);
      // It may be cut in its column, so the whole name is on hover.
      expect(await tooltipOf(source)).toBe(repository);
    }
    const teams = await findListRow("from-the-team");
    expect(within(teams).getByText("traycerai")).toBeTruthy();
    expect(within(teams).queryByText("acme/team")).toBeNull();
  });
});

describe("what marks a row", () => {
  it("shows a dot on one with a change waiting, which says whether that is its repository's update", async () => {
    mountListOf([
      skillOn(TEAM_OWNER, "loose-one", [WHOLE_ENVIRONMENT]),
      {
        ...skillOn(TEAM_OWNER, "changing-one", [WHOLE_ENVIRONMENT]),
        waiting: [waitingChange({ version: "w-change" })],
      },
      {
        ...skillOn(TEAM_OWNER, "imported-one", [WHOLE_ENVIRONMENT]),
        source: { kind: "repo", label: "acme/skills" },
        waiting: [
          waitingChange({ version: "w-update", by: bySource("acme/skills") }),
        ],
      },
    ]);

    const loose = await findListRow("loose-one");
    const changing = await findListRow("changing-one");
    const update = await findListRow("imported-one");

    expect(
      await tooltipOf(within(changing).getByText("A change needs approval.")),
    ).toBe("A change needs approval.");
    expect(
      await tooltipOf(within(update).getByText("acme/skills has an update.")),
    ).toBe("acme/skills has an update.");
    expect(within(loose).queryByText("A change needs approval.")).toBeNull();
  });

  it("reads not in use, muted, on a skill another of its name wins over, and nothing on the one used", async () => {
    mountListOf([
      skillWithCopy(TEAM_OWNER, "review", {
        places: [WHOLE_ENVIRONMENT],
        description: "Current copy",
      }),
      {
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
      },
    ]);

    const rows = (await screen.findAllByRole("button", { name: "review" })).map(
      rowAround,
    );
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

describe("a row under a task's heading", () => {
  async function groupByWho(): Promise<void> {
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: /^Group by/ }));
    await user.click(
      await screen.findByRole("menuitemradio", { name: "Who gets it" }),
    );
  }

  it("says Whole task or Whole factory where the skill is for all of it, and nothing under the environment's or everyone's", async () => {
    mountListOf([
      skillOn(TEAM_OWNER, "for-the-task", [RELEASE_TASK]),
      skillOn(TEAM_OWNER, "for-the-factory", [FACTORY]),
      skillOn(TEAM_OWNER, "for-everyone", [WHOLE_ENVIRONMENT]),
      skillOn(TEAM_OWNER, "everywhere", [EVERYWHERE]),
      skillOn(TEAM_OWNER, "for-both", [RELEASE_TASK, RELEASE_BOT_IN_TASK]),
    ]);
    await findListRow("for-the-task");
    expect(screen.queryByText(/^Whole /)).toBeNull();

    await groupByWho();

    await waitFor(async () => {
      expect(
        within(await findListRow("for-the-task")).getByText("Whole task"),
      ).toBeTruthy();
    });
    expect(
      within(await findListRow("for-the-factory")).getByText("Whole factory"),
    ).toBeTruthy();
    for (const name of ["for-everyone", "everywhere"])
      expect(within(await findListRow(name)).queryByText(/^Whole /)).toBeNull();
    // Both of its places are under the one heading, which cannot say them all.
    const both = await findListRow("for-both");
    expect(drawnIn(both, "Release 2.1")).toBeTruthy();
    expect(drawnIn(both, "+1")).toBeTruthy();
    expect(within(both).queryByText(/^Whole /)).toBeNull();
  });
});

describe("pressing a row", () => {
  it.each(["admin", "editor"] as const)(
    "opens its skill for an %s at a press beside the name, reads the list again, and leaves the keyboard on the name as that closes",
    async (role) => {
      const shell = new SkillStoreShell();
      shell.skills = [skillOn(TEAM_OWNER, "notes", [WHOLE_ENVIRONMENT])];
      mountSkillsPage(shell, "team", role);
      const row = await findListRow("notes");
      const reads = shell.callsTo("list").length;
      const user = userEvent.setup();

      await user.click(drawnIn(row, "All of Acme"));

      expect(await screen.findByRole("dialog", { name: "notes" })).toBeTruthy();
      await waitFor(() => {
        expect(shell.callsTo("list")).toHaveLength(reads + 1);
      });
      await user.keyboard("{Escape}");
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      await waitFor(() =>
        expect(document.activeElement).toBe(
          within(row).getByRole("button", { name: "notes" }),
        ),
      );
    },
  );
});

/** Mounts the team's page where the computer "Mac mini" sets `deploy` differently. */
function withDeployDifferingOnMacMini(shell: SkillStoreShell): void {
  const { harness } = mountSkillsPageWithHandlers(shell, "team", "admin", {
    "environment.host.list": () => ({ hosts: [reachableHost] }),
  });
  vi.spyOn(harness.auth, "fetchRegisteredHosts").mockResolvedValue({
    hosts: [
      {
        ...HOST_LIST_ITEM_GOLDEN_FIXTURE,
        hostId: reachableHost.hostId,
        displayName: "Mac mini",
      },
    ],
  });
  harness.cloudResponses.set(
    "GET /api/v3/environments/env-a/host-overrides/summary",
    () =>
      authnAnswer(200, {
        hosts: [
          {
            hostId: reachableHost.hostId,
            overrideRevision: "1",
            entries: [
              {
                kind: "skill_provider_toggle",
                key: "claude:store:deploy",
                effectiveEnvOs: null,
              },
            ],
          },
        ],
      }),
  );
}

describe("a skill a computer sets differently", () => {
  it.each([
    ["the whole environment", WHOLE_ENVIRONMENT],
    ["everyone", EVERYWHERE],
    ["one bot", RELEASE_BOT],
  ])(
    "on %s has its Differs on link in the last of the row's six cells, and no other row has one",
    async (_, place) => {
      const shell = new SkillStoreShell();
      shell.skills = [
        skillOn(TEAM_OWNER, "deploy", [place]),
        skillOn(TEAM_OWNER, "notes", [place]),
      ];
      withDeployDifferingOnMacMini(shell);

      const link = await screen.findByTestId("differs-on-link");

      expect(link.textContent).toContain("Differs on Mac mini");
      const row = link.closest<HTMLElement>('[role="row"]');
      if (row === null) throw new Error("the link is in no row");
      expect(row.textContent).toContain("deploy");
      expect(screen.getAllByTestId("differs-on-link")).toHaveLength(1);
      const cells = within(row).getAllByRole("cell");
      expect(cells).toHaveLength(6);
      expect(cells[5].contains(link)).toBe(true);
      expect(
        within(await findListRow("notes")).getAllByRole("cell"),
      ).toHaveLength(6);
    },
  );

  it("is not opened by a press on the link, and is by one beside it", async () => {
    const shell = new SkillStoreShell();
    shell.skills = [skillOn(TEAM_OWNER, "deploy", [WHOLE_ENVIRONMENT])];
    withDeployDifferingOnMacMini(shell);
    const user = userEvent.setup();
    const link = await screen.findByTestId("differs-on-link");
    const beside = link.parentElement;
    if (beside === null) throw new Error("the link stands in nothing");

    await user.click(link);
    expect(screen.queryByRole("dialog", { name: "deploy" })).toBeNull();

    await user.click(beside);
    expect(await screen.findByRole("dialog", { name: "deploy" })).toBeTruthy();
  });
});
