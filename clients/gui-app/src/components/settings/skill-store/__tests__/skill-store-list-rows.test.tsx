import "../../../../../__tests__/test-browser-apis";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HOST_LIST_ITEM_GOLDEN_FIXTURE } from "@traycer/protocol/host/__fixtures__/host-status-golden-fixture";
import { afterEach, describe, expect, it, vi } from "vitest";
import { reachableHost } from "@/components/settings/environment/__tests__/mcp-skills-test-support";
import { authnAnswer } from "@/components/settings/environment/__tests__/team-configuration-test-support";
import {
  NO_MARK,
  OWN_LOOK,
  THREAD_MARK,
  WORKER_MARK,
  markCounts,
  mascotMarkup,
} from "@/components/task-bots/__tests__/chat-mark-fixture";
import {
  EVERYWHERE,
  PERSONAL_OWNER,
  RELEASE_BOT,
  RELEASE_TASK,
  RELEASE_TASK_ID,
  TEAM_OWNER,
  WHOLE_ENVIRONMENT,
  skillOn,
  skillWithCopy,
} from "./skill-list-world";
import {
  SkillStoreShell,
  byAgent,
  byBot,
  byBotChat,
  byPerson,
  bySource,
  deletedSkill,
  drawnIn,
  findListRow,
  listedSkill,
  minutesAgo,
  mountSkillsPage,
  mountSkillsPageWithHandlers,
  needsApprovalRowOf,
  openNeedsApproval,
  spriteIn,
  tooltipOf,
  traycerSkill,
  unmountSkillsPage,
  waitingChange,
  type Author,
  type MountedSkillsPage,
  type Place,
} from "./skill-store-test-support";

vi.mock("@/hooks/chats/use-cloud-chat-queries", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/chats/use-cloud-chat-queries")
  >()),
  useCloudChatViewerId: () => "user-me",
}));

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
  appearance: OWN_LOOK,
};

describe("the list's rows", () => {
  it("are one per skill, Traycer's among them and none for one that only waits, each with its name, one line of description, its source and when it last changed", async () => {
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

    // Each row is one cell that holds its button.
    expect(within(await table()).getAllByRole("cell")).toHaveLength(2);
    expect(
      within(careful).getByText("Review before merging. Then label it."),
    ).toBeTruthy();
    expect(within(careful).getByText("Made here")).toBeTruthy();
    expect(within(careful).getByText("10m")).toBeTruthy();
    // Its source and, in place of a time, its last change.
    expect(within(traycers).getAllByText("Traycer")).toHaveLength(2);
    expect(within(traycers).queryByText(/^\d+[mhdw]$|^now$/)).toBeNull();
  });

  it("name at most two places and then …, say them all with their kind on hover and in the row's own name, and draw a bot's mascot in its saved look", async () => {
    mountListOf([
      skillOn(TEAM_OWNER, "on-three", [
        FACTORY,
        RELEASE_TASK,
        RELEASE_BOT_IN_TASK,
      ]),
      skillOn(TEAM_OWNER, "on-a-bot", [RELEASE_BOT_IN_TASK]),
      skillOn(TEAM_OWNER, "on-all", [WHOLE_ENVIRONMENT]),
      skillOn(TEAM_OWNER, "on-everywhere", [EVERYWHERE]),
    ]);

    const three = await findListRow("on-three");
    const bot = await findListRow("on-a-bot");

    expect(within(three).getByText("Launch")).toBeTruthy();
    expect(within(three).getByText("Release 2.1")).toBeTruthy();
    expect(within(three).getByText("…")).toBeTruthy();
    expect(within(three).queryByText("Release bot")).toBeNull();
    const everyPlace = [
      "Factory · Launch",
      "Task · Release 2.1",
      "Bot · Release bot",
    ];
    expect(await tooltipOf(within(three).getByText("Launch"))).toBe(
      everyPlace.join("\n"),
    );
    expect(
      screen.getByRole("button", {
        name: new RegExp(everyPlace.join(", ").replaceAll(".", "\\.")),
      }),
    ).toBe(three);
    expect(within(bot).getByText("Release bot")).toBeTruthy();
    expect(within(bot).queryByText("…")).toBeNull();
    expect(spriteIn(bot, "chat-release")).toBe(
      mascotMarkup("chat-release", OWN_LOOK, "xs"),
    );
    expect(drawnIn(await findListRow("on-all"), "All of Acme")).toBeTruthy();
    expect(
      drawnIn(await findListRow("on-everywhere"), "Everywhere"),
    ).toBeTruthy();
  });

  it("show a task or a bot the person may not open as A task and A bot, never a name or a mascot, in the cell, on hover, in the filter and as a heading", async () => {
    mountListOf([
      skillOn(TEAM_OWNER, "private-notes", [
        {
          kind: "factory",
          taskId: "task-x",
          name: null,
          taskKind: "factory",
          appearance: null,
        },
        {
          kind: "bot",
          taskId: "task-y",
          chatId: "chat-x",
          name: null,
          appearance: OWN_LOOK,
        },
      ]),
    ]);
    const user = userEvent.setup();
    const row = await findListRow("private-notes");

    expect(within(row).getByText("A task")).toBeTruthy();
    expect(await tooltipOf(within(row).getByText("A bot"))).toBe(
      "A task\nA bot",
    );
    await user.click(
      screen.getByRole("button", { name: "Filter Who gets it" }),
    );
    const filter = await screen.findByRole("dialog", {
      name: "Filter Who gets it",
    });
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
    expect(screen.queryByTestId("bot-mascot-chat-x")).toBeNull();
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
      within(await findListRow("my-notes")).getByText("Made here"),
    ).toBeTruthy();
    expect(
      drawnIn(await findListRow("my-notes"), "All of Personal"),
    ).toBeTruthy();
    expect(
      within(await findListRow("followed")).getByText("acme/followed"),
    ).toBeTruthy();
    expect(
      within(await findListRow("imported")).getByText("acme/imported"),
    ).toBeTruthy();
    const teams = await findListRow("from-the-team");
    expect(within(teams).getByText("traycerai")).toBeTruthy();
    expect(within(teams).queryByText("acme/team")).toBeNull();
  });
});

describe("a row's last change", () => {
  /** The agent whose tool call made a copy. */
  function agentAuthor(agent: {
    readonly kind: "bot" | "worker";
    readonly name: string | null;
    readonly botName: string | null;
    readonly taskName: string | null;
  }): Author {
    return {
      person: null,
      bot: null,
      agent: {
        taskId: RELEASE_TASK_ID,
        chatId: "chat-agent",
        botChatId: null,
        blockId: "block-1",
        ...agent,
      },
    };
  }

  function changedBy(name: string, by: Author, hoursAgo: number) {
    return skillWithCopy(TEAM_OWNER, name, {
      places: [WHOLE_ENVIRONMENT],
      by,
      changedAt: minutesAgo(hoursAgo * 60),
    });
  }

  it("shows the age, and says on hover who changed it and where they work", async () => {
    mountListOf([
      changedBy(
        "by-worker",
        agentAuthor({
          kind: "worker",
          name: "Integration head",
          botName: "Release bot",
          taskName: "Release 2.1",
        }),
        8,
      ),
      changedBy(
        "by-closed-chat",
        agentAuthor({
          kind: "bot",
          name: null,
          botName: null,
          taskName: null,
        }),
        3,
      ),
      changedBy("by-erased-account", { person: null, bot: null }, 5),
    ]);

    const worker = await findListRow("by-worker");
    const closedChat = await findListRow("by-closed-chat");
    const erasedAccount = await findListRow("by-erased-account");

    expect(await tooltipOf(within(worker).getByText("8h"))).toBe(
      "Last changed by Integration head, 8h ago. Release bot's worker, in Release 2.1.",
    );
    expect(await tooltipOf(within(closedChat).getByText("3h"))).toBe(
      "Last changed by a bot, 3h ago. In a chat you can't open.",
    );
    expect(await tooltipOf(within(erasedAccount).getByText("5h"))).toBe(
      "Last changed by someone, 5h ago. A deleted account.",
    );
    // A worker's picture is the mark the app gives a worker, and an agent in a
    // chat nobody can open the bot mark; a deleted account has initials.
    expect(markCounts(worker)).toEqual(WORKER_MARK);
    expect(worker.querySelector(".lucide-bot")).toBeNull();
    expect(markCounts(closedChat)).toEqual(NO_MARK);
    expect(closedChat.querySelector(".lucide-bot")).not.toBeNull();
    expect(markCounts(erasedAccount)).toEqual(NO_MARK);
    expect(erasedAccount.querySelector(".lucide-bot")).toBeNull();
  });

  it("pictures a bot as its mascot in its saved look, a bot with none as its id alone draws it, a person as their initials and a repository's update as the Git mark", async () => {
    mountListOf([
      changedBy(
        "by-styled-bot",
        byBotChat("chat-styled", "Styled bot", OWN_LOOK),
        8,
      ),
      changedBy("by-plain-bot", byBotChat("chat-plain", "Plain bot", null), 3),
      changedBy("by-person", byPerson("Dana"), 2),
      changedBy("by-repository", bySource("acme/skills"), 1),
    ]);

    const styled = await findListRow("by-styled-bot");
    const plain = await findListRow("by-plain-bot");
    const person = await findListRow("by-person");
    const repository = await findListRow("by-repository");

    expect(spriteIn(styled, "chat-styled")).toBe(
      mascotMarkup("chat-styled", OWN_LOOK, "xs"),
    );
    expect(spriteIn(styled, "chat-styled")).not.toBe(
      mascotMarkup("chat-styled", null, "xs"),
    );
    expect(spriteIn(plain, "chat-plain")).toBe(
      mascotMarkup("chat-plain", null, "xs"),
    );
    expect(styled.querySelector(".lucide-bot")).toBeNull();
    expect(within(person).getByTestId("person-avatar").textContent).toBe("D");
    expect(markCounts(person)).toEqual(NO_MARK);
    expect(await tooltipOf(within(person).getByText("2h"))).toBe(
      "Last changed by Dana, 2h ago.",
    );
    expect(repository.querySelector(".lucide-git-branch")).not.toBeNull();
    expect(await tooltipOf(within(repository).getByText("1h"))).toBe(
      "Last changed by acme/skills, 1h ago.",
    );
  });

  it("pictures what the app draws for an agent that is not a bot: a worker's mark, a thread's mark, and the bot mark for a bot with no chat to draw", async () => {
    mountListOf([
      changedBy("by-worker-mark", byAgent({ kind: "worker" }), 8),
      changedBy(
        "by-thread",
        byAgent({ kind: "bot", botChatId: "chat-release" }),
        3,
      ),
      changedBy("by-old-server-bot", byBot("Scribe"), 5),
      changedBy("by-closed-bot", byBotChat("chat-closed", null, null), 3),
    ]);

    const worker = await findListRow("by-worker-mark");
    const thread = await findListRow("by-thread");
    const oldServer = await findListRow("by-old-server-bot");
    const closed = await findListRow("by-closed-bot");

    expect(markCounts(worker)).toEqual(WORKER_MARK);
    expect(markCounts(thread)).toEqual(THREAD_MARK);
    expect(worker.querySelector(".lucide-bot")).toBeNull();
    expect(thread.querySelector(".lucide-bot")).toBeNull();
    for (const row of [oldServer, closed]) {
      expect(markCounts(row)).toEqual(NO_MARK);
      expect(row.querySelector(".lucide-bot")).not.toBeNull();
    }
  });

  it("draws a known bot's sprite on Needs approval rows and in Deleted, and the plain bot mark for A bot", async () => {
    const knownBot = byBotChat("chat-release", "Release bot", OWN_LOOK);
    const closedBot = byBotChat("chat-closed", null, null);
    const shell = new SkillStoreShell();
    shell.skills = [
      listedSkill({
        skillId: "notes",
        waiting: [
          waitingChange({ version: "w1", name: "notes", by: knownBot }),
        ],
      }),
      listedSkill({
        skillId: "hidden-notes",
        waiting: [
          waitingChange({ version: "w2", name: "hidden-notes", by: closedBot }),
        ],
      }),
    ];
    shell.deleted = [
      deletedSkill({
        skillId: "old-notes",
        deleted: { version: "old-gone", by: knownBot, at: minutesAgo(60) },
        restore: "old-v1",
      }),
      deletedSkill({
        skillId: "closed-notes",
        deleted: { version: "closed-gone", by: closedBot, at: minutesAgo(90) },
        restore: "closed-v1",
      }),
    ];
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();

    const strip = await openNeedsApproval();
    const knownRow = needsApprovalRowOf(strip, "notes");
    expect(within(knownRow).getByText("Release bot")).toBeTruthy();
    expect(spriteIn(knownRow, "chat-release")).toBe(
      mascotMarkup("chat-release", OWN_LOOK, 12),
    );
    expect(knownRow.querySelector(".lucide-bot")).toBeNull();

    const closedRow = needsApprovalRowOf(strip, "hidden-notes");
    expect(within(closedRow).getByText("A bot")).toBeTruthy();
    expect(closedRow.querySelector(".lucide-bot")).not.toBeNull();
    expect(markCounts(closedRow)).toEqual(NO_MARK);

    await user.click(screen.getByRole("tab", { name: /^Deleted/ }));
    const deleted = await screen.findByLabelText("Deleted skills");
    expect(within(deleted).getByText("Release bot")).toBeTruthy();
    expect(spriteIn(deleted, "chat-release")).toBe(
      mascotMarkup("chat-release", OWN_LOOK, 12),
    );
    expect(within(deleted).getByText("A bot")).toBeTruthy();
    expect(deleted.querySelectorAll(".lucide-bot")).toHaveLength(1);
  });
});

describe("what marks a row", () => {
  it("shows a lock on a Frozen skill alone, not a Supervised one, and a dot on one with a change waiting, each with its tooltip", async () => {
    mountListOf([
      {
        ...skillOn(TEAM_OWNER, "frozen-one", [WHOLE_ENVIRONMENT]),
        mode: "frozen",
      },
      {
        ...skillOn(TEAM_OWNER, "supervised-one", [WHOLE_ENVIRONMENT]),
        mode: "supervised",
      },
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

    const frozen = await findListRow("frozen-one");
    const supervised = await findListRow("supervised-one");
    const loose = await findListRow("loose-one");
    const changing = await findListRow("changing-one");
    const update = await findListRow("imported-one");

    expect(await tooltipOf(within(frozen).getByLabelText("Frozen"))).toBe(
      "Frozen. Agents can't change it.",
    );
    expect(within(supervised).queryByLabelText("Frozen")).toBeNull();
    expect(within(loose).queryByLabelText("Frozen")).toBeNull();
    expect(
      await tooltipOf(within(changing).getByText("A change is waiting.")),
    ).toBe("A change is waiting.");
    expect(
      await tooltipOf(within(update).getByText("acme/skills has an update.")),
    ).toBe("acme/skills has an update.");
    expect(within(loose).queryByText("A change is waiting.")).toBeNull();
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

describe("a row under a task's heading", () => {
  async function groupByWho(): Promise<void> {
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: /^Group by/ }));
    await user.click(
      await screen.findByRole("menuitemradio", { name: "Who gets it" }),
    );
  }

  it("says Whole task or Whole factory where the skill is for all of it, and nothing under the environment's or Everywhere's", async () => {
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
    expect(drawnIn(both, "Release bot")).toBeTruthy();
    expect(within(both).queryByText(/^Whole /)).toBeNull();
  });
});

describe("the lock on a Frozen skill", () => {
  it("says that updates stop too for one that takes a branch's, and not for a pinned one", async () => {
    const pinned = {
      kind: "repo",
      label: "acme/pinned",
      refKind: "pinned",
      ref: "4f2a9c1000000000000000000000000000000000",
      commitSha: "4f2a9c1000000000000000000000000000000000",
      subpath: "",
      settled: "v1",
    } as const;
    mountListOf([
      {
        ...skillOn(TEAM_OWNER, "from-a-branch", [WHOLE_ENVIRONMENT]),
        mode: "frozen",
        source: { kind: "repo", label: "acme/skills", home: "git" },
      },
      {
        ...skillOn(TEAM_OWNER, "from-a-commit", [WHOLE_ENVIRONMENT]),
        mode: "frozen",
        source: pinned,
      },
    ]);
    const lock = async (name: string) =>
      tooltipOf(within(await findListRow(name)).getByLabelText("Frozen"));

    expect(await lock("from-a-branch")).toBe(
      "Frozen. Agents can't change it, and no update from acme/skills arrives.",
    );
    expect(await lock("from-a-commit")).toBe("Frozen. Agents can't change it.");
  });
});

describe("pressing a row", () => {
  it.each(["admin", "editor"] as const)(
    "opens its skill for an %s and reads the list again, so it opens on the newest there is",
    async (role) => {
      const shell = new SkillStoreShell();
      shell.skills = [skillOn(TEAM_OWNER, "notes", [WHOLE_ENVIRONMENT])];
      mountSkillsPage(shell, "team", role);
      const row = await findListRow("notes");
      const reads = shell.callsTo("list").length;

      await userEvent.setup().click(row);

      expect(await screen.findByRole("dialog", { name: "notes" })).toBeTruthy();
      await waitFor(() => {
        expect(shell.callsTo("list")).toHaveLength(reads + 1);
      });
    },
  );
});

describe("a skill a computer sets differently", () => {
  it.each([
    ["the whole environment", WHOLE_ENVIRONMENT],
    ["everywhere", EVERYWHERE],
    ["one bot", RELEASE_BOT],
  ])(
    "on %s keeps its Differs on link beside its row, and no other row has one",
    async (_, place) => {
      const shell = new SkillStoreShell();
      shell.skills = [
        skillOn(TEAM_OWNER, "deploy", [place]),
        skillOn(TEAM_OWNER, "notes", [place]),
      ];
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

      const link = await screen.findByTestId("differs-on-link");

      expect(link.textContent).toContain("Differs on Mac mini");
      const row = link.closest('[role="row"]');
      expect(row?.textContent).toContain("deploy");
      expect(screen.getAllByTestId("differs-on-link")).toHaveLength(1);
    },
  );
});
