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
  markCounts,
  mascotMarkup,
} from "@/components/task-bots/__tests__/chat-mark-fixture";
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
  byAgent,
  byBot,
  byBotChat,
  byPerson,
  bySource,
  byWorkerOf,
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
// The sheet's image is held only for a mark that asks about the agent's task.
vi.mock(
  "@/components/task-bots/use-task-sprite-sheet-source",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/components/task-bots/use-task-sprite-sheet-source")
    >()),
    useTaskSpriteSheet: (taskId: string | null) =>
      taskId === "task-release"
        ? { columns: 4, rows: 2, url: "blob:release-sheet" }
        : null,
  }),
);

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
  const RELEASE_BOT_AUTHOR = byBotChat("chat-release", "Release bot", OWN_LOOK);
  const CLOSED_BOT_AUTHOR = byBotChat("chat-closed", null, null);
  /** A worker's save where the server knows of no bot above the worker. */
  const UNDER_NO_BOT = { botChatId: null, botName: null };

  function changedBy(name: string, by: Author, hoursAgo: number) {
    return skillWithCopy(TEAM_OWNER, name, {
      places: [WHOLE_ENVIRONMENT],
      by,
      changedAt: minutesAgo(hoursAgo * 60),
    });
  }

  // The bot above and the task, each openable, not, or with no bot known.
  it.each([
    {
      whom: "the bot, then its task",
      by: byWorkerOf(RELEASE_BOT_AUTHOR, { taskName: "Release 2.1" }),
      line: "Last changed by Release bot, 8h ago. In Release 2.1.",
    },
    {
      // As a deleted bot is told: by name still, its worker's chat gone.
      whom: "the bot, though the worker's own chat is no longer there",
      by: byWorkerOf(RELEASE_BOT_AUTHOR, {
        name: null,
        taskName: "Release 2.1",
      }),
      line: "Last changed by Release bot, 8h ago. In Release 2.1.",
    },
    {
      whom: "the bot alone, where the task may not be opened",
      by: byWorkerOf(RELEASE_BOT_AUTHOR, { taskName: null }),
      line: "Last changed by Release bot, 8h ago.",
    },
    {
      whom: "a bot it cannot name, though the worker's own chat opens",
      by: byWorkerOf(CLOSED_BOT_AUTHOR, { taskName: "Release 2.1" }),
      line: "Last changed by a bot, 8h ago. In Release 2.1.",
    },
    {
      whom: "a bot it cannot name, with nothing else to tell",
      by: byWorkerOf(CLOSED_BOT_AUTHOR, { name: null, taskName: null }),
      line: "Last changed by a bot, 8h ago. In a chat you can't open.",
    },
    {
      whom: "the task, where no bot is known",
      by: byAgent({ ...UNDER_NO_BOT, taskName: "Release 2.1" }),
      line: "Last changed by Release 2.1, 8h ago.",
    },
    {
      whom: "a task, where no bot is known and the task may not be opened",
      by: byAgent({ ...UNDER_NO_BOT, name: null, taskName: null }),
      line: "Last changed by a task, 8h ago. In a chat you can't open.",
    },
    {
      whom: "the task, for a chat that is neither bot, thread nor worker",
      by: byAgent({
        ...UNDER_NO_BOT,
        kind: "agent",
        taskName: "Release 2.1",
      }),
      line: "Last changed by Release 2.1, 8h ago.",
    },
    {
      whom: "a deleted account",
      by: { person: null, bot: null },
      line: "Last changed by someone, 8h ago. A deleted account.",
    },
  ])("says on hover who changed it: $whom", async ({ by, line }) => {
    mountListOf([changedBy("changed", by, 8)]);

    const row = await findListRow("changed");

    expect(await tooltipOf(within(row).getByText("8h"))).toBe(line);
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

  it("pictures a thread's or a worker's change as its bot's mascot, one with no known bot as its task's sign, and a bot it cannot name as the plain bot", async () => {
    mountListOf([
      changedBy("by-worker", byWorkerOf(RELEASE_BOT_AUTHOR, {}), 8),
      changedBy(
        "by-thread",
        byWorkerOf(RELEASE_BOT_AUTHOR, { kind: "bot" }),
        3,
      ),
      changedBy("by-loose-worker", byAgent(UNDER_NO_BOT), 7),
      changedBy(
        "by-loose-chat",
        byAgent({ ...UNDER_NO_BOT, kind: "agent" }),
        6,
      ),
      changedBy("by-old-server-bot", byBot("Scribe"), 5),
      changedBy("by-closed-bot", byWorkerOf(CLOSED_BOT_AUTHOR, {}), 4),
    ]);

    for (const name of ["by-worker", "by-thread"]) {
      const row = await findListRow(name);
      expect(spriteIn(row, "chat-release")).toBe(
        mascotMarkup("chat-release", OWN_LOOK, "xs"),
      );
      expect(markCounts(row)).toEqual({
        mascots: ["bot-mascot-chat-release"],
        thread: 0,
        worker: 0,
      });
      expect(row.querySelector(".lucide-bot")).toBeNull();
    }
    for (const name of ["by-loose-worker", "by-loose-chat"]) {
      const row = await findListRow(name);
      expect(row.querySelector(".lucide-layers")).not.toBeNull();
      expect(markCounts(row)).toEqual(NO_MARK);
      expect(row.querySelector(".lucide-bot")).toBeNull();
    }
    for (const name of ["by-old-server-bot", "by-closed-bot"]) {
      const row = await findListRow(name);
      expect(row.querySelector(".lucide-bot")).not.toBeNull();
      expect(row.querySelector(".lucide-layers")).toBeNull();
      expect(markCounts(row)).toEqual(NO_MARK);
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

  it("draws a worker's bot in Deleted from the sheet of the task its agent is in", async () => {
    const iconBot = byBotChat("chat-release", "Release bot", {
      ...OWN_LOOK,
      sprite: { sheet: "robots.avatars-4x2.png", cell: 1 },
    });
    const shell = new SkillStoreShell();
    shell.deleted = [
      deletedSkill({
        skillId: "old-notes",
        deleted: {
          version: "old-gone",
          by: byWorkerOf(iconBot, { taskId: "task-release" }),
          at: minutesAgo(60),
        },
      }),
    ];
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();

    await user.click(await screen.findByRole("tab", { name: /^Deleted/ }));
    const deleted = await screen.findByLabelText("Deleted skills");

    expect(
      within(deleted)
        .getByTestId("bot-mascot-chat-release")
        .querySelector<HTMLElement>('[data-slot="bot-sprite"]')
        ?.style.getPropertyValue("--sprite-image"),
    ).toBe('url("blob:release-sheet")');
  });

  it("names a worker's bot, and its task where no bot is known, on Needs approval rows and in Deleted", async () => {
    const ofRelease = byWorkerOf(RELEASE_BOT_AUTHOR, {});
    const underNoBot = byAgent({ ...UNDER_NO_BOT, taskName: "Release 2.1" });
    const shell = new SkillStoreShell();
    shell.skills = [
      listedSkill({
        skillId: "notes",
        waiting: [
          waitingChange({ version: "w1", name: "notes", by: ofRelease }),
        ],
      }),
      listedSkill({
        skillId: "loose-notes",
        waiting: [
          waitingChange({ version: "w2", name: "loose-notes", by: underNoBot }),
        ],
      }),
    ];
    shell.deleted = [
      deletedSkill({
        skillId: "old-notes",
        deleted: { version: "old-gone", by: ofRelease, at: minutesAgo(60) },
      }),
      deletedSkill({
        skillId: "old-loose-notes",
        deleted: { version: "loose-gone", by: underNoBot, at: minutesAgo(90) },
      }),
    ];
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();

    const strip = await openNeedsApproval();
    const botRow = needsApprovalRowOf(strip, "notes");
    expect(within(botRow).getByText("Release bot")).toBeTruthy();
    expect(spriteIn(botRow, "chat-release")).toBe(
      mascotMarkup("chat-release", OWN_LOOK, 12),
    );
    const taskRow = needsApprovalRowOf(strip, "loose-notes");
    expect(within(taskRow).getByText("Release 2.1")).toBeTruthy();
    expect(taskRow.querySelector(".lucide-layers")).not.toBeNull();
    expect(taskRow.querySelector(".lucide-bot")).toBeNull();
    expect(markCounts(taskRow)).toEqual(NO_MARK);

    await user.click(screen.getByRole("tab", { name: /^Deleted/ }));
    const deleted = await screen.findByLabelText("Deleted skills");
    expect(within(deleted).getByText("Release bot")).toBeTruthy();
    expect(spriteIn(deleted, "chat-release")).toBe(
      mascotMarkup("chat-release", OWN_LOOK, 12),
    );
    expect(within(deleted).getByText("Release 2.1")).toBeTruthy();
    expect(deleted.querySelectorAll(".lucide-layers")).toHaveLength(1);
    expect(deleted.querySelector(".lucide-bot")).toBeNull();
    expect(markCounts(deleted).worker).toBe(0);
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
