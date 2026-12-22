import "../../../../../__tests__/test-browser-apis";
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { requireViewingHostClient } from "@/components/settings/environment/__tests__/team-configuration-test-support";
import {
  NO_MARK,
  OWN_LOOK,
  THREAD_MARK,
  WORKER_MARK,
  markCounts,
  mascotMarkup,
} from "@/components/task-bots/__tests__/chat-mark-fixture";
import {
  DOCS_BOT,
  EVERYWHERE,
  PERSONAL_OWNER,
  PERSONAL_PICK,
  RELEASE_BOT,
  RELEASE_TASK,
  RELEASE_TASK_ID,
  TEAM_OWNER,
  TEAM_PICK,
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
  deletedSkill,
  findListRow,
  listedSkill,
  minutesAgo,
  mountSkillsPageForPick,
  needsApprovalRowOf,
  shippedSkillsHandlers,
  spriteIn,
  tooltipOf,
  unmountSkillsPage,
  waitingChange,
  type Author,
  type ListedSkill,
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

function shellWith(skills: SkillStoreShell["skills"]): SkillStoreShell {
  const shell = new SkillStoreShell();
  shell.skills = skills;
  return shell;
}

/** The environment's own copy of a built-in, as the store lists it; `fields` say what the copy holds. */
function builtInCopy(name: string, fields: Partial<ListedSkill>): ListedSkill {
  return listedSkill({
    skillId: `copy-${name}`,
    owner: TEAM_OWNER,
    builtIn: { name, settled: "s1" },
    ...fields,
  });
}

const FROM_TRAYCER: Author = { person: null, bot: null, traycer: true };

describe("a row's chips", () => {
  it("word where a skill applies, each with its tooltip", async () => {
    mountSkillsPageForPick(
      shellWith([
        skillOn(TEAM_OWNER, "whole-skill", [WHOLE_ENVIRONMENT]),
        skillOn(TEAM_OWNER, "everywhere-skill", [EVERYWHERE]),
        skillOn(TEAM_OWNER, "bot-skill", [RELEASE_BOT]),
        skillOn(TEAM_OWNER, "task-skill", [RELEASE_TASK]),
      ]),
      TEAM_PICK,
      "admin",
      shippedSkillsHandlers([]),
    );
    await findListRow("whole-skill");

    const chips = [
      ["whole-skill", "All of traycerai", "Every agent in traycerai."],
      [
        "everywhere-skill",
        "Everywhere",
        "Every agent in traycerai, and in each member's Personal.",
      ],
      ["bot-skill", "Only Release bot", "Used only by Release bot."],
      ["task-skill", "Only Release 2.1", "Used only in the task Release 2.1."],
    ];
    for (const [skill, chip, tooltip] of chips) {
      const row = await findListRow(skill);
      expect(
        await tooltipOf(within(row).getByText(chip)),
        `${skill}'s chip`,
      ).toBe(tooltip);
    }
  });

  it("read Only the first bot and +1 for a skill on two bots, which is listed under each of them", async () => {
    mountSkillsPageForPick(
      shellWith([
        skillOn(TEAM_OWNER, "shared-on-bots", [RELEASE_BOT, DOCS_BOT]),
      ]),
      TEAM_PICK,
      "admin",
      shippedSkillsHandlers([]),
    );

    const rows = await screen.findAllByRole("button", {
      name: /^shared-on-bots/,
    });

    expect(rows).toHaveLength(2);
    for (const row of rows)
      expect(within(row).getByText("Only Release bot +1")).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Bot · Release bot" }),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Bot · Docs bot" })).toBeTruthy();
  });

  it("word a person's own skill All of Personal, and a team's Everywhere skill under that team", async () => {
    mountSkillsPageForPick(
      shellWith([
        skillOn(PERSONAL_OWNER, "my-notes", [WHOLE_ENVIRONMENT]),
        skillOn(TEAM_OWNER, "team-everywhere", [EVERYWHERE]),
      ]),
      PERSONAL_PICK,
      "owner",
      shippedSkillsHandlers([]),
    );

    const mine = await findListRow("my-notes");

    expect(await tooltipOf(within(mine).getByText("All of Personal"))).toBe(
      "Every agent in Personal.",
    );
    expect(screen.getByText("From traycerai")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "From traycerai" })).toBeNull();
    expect(
      within(await findListRow("team-everywhere")).getByText("Everywhere"),
    ).toBeTruthy();
  });

  it("mark a built-in Built-in, a customized one Customized as well, and one on a bot with that bot", async () => {
    const shipped = [
      { name: "traycer-review", description: "Reviews a change." },
      { name: "traycer-custom", description: "Shipped text." },
      { name: "traycer-follow", description: "Shipped text." },
    ];
    mountSkillsPageForPick(
      shellWith([
        builtInCopy("traycer-custom", {
          inUse: {
            version: "copy-custom-v1",
            name: "traycer-custom",
            description: "The team's text.",
            places: [WHOLE_ENVIRONMENT],
            changedAt: minutesAgo(10),
          },
        }),
        builtInCopy("traycer-follow", {
          builtIn: {
            name: "traycer-follow",
            settled: "s1",
            places: [RELEASE_BOT],
          },
          inUse: null,
        }),
      ]),
      TEAM_PICK,
      "admin",
      shippedSkillsHandlers(shipped),
    );

    const untouched = await findListRow("traycer-review");
    const customized = await findListRow("traycer-custom");
    const following = await findListRow("traycer-follow");

    expect(await tooltipOf(within(untouched).getByText("Built-in"))).toBe(
      "Shipped with the app.",
    );
    expect(within(untouched).queryByLabelText("Frozen")).toBeNull();
    expect(within(untouched).queryByText("Customized")).toBeNull();
    expect(within(untouched).queryByText(/^(All of|Only) /)).toBeNull();
    expect(await tooltipOf(within(customized).getByText("Customized"))).toBe(
      "Edited here. Updates from Traycer wait for approval.",
    );
    expect(within(customized).getByText("Built-in")).toBeTruthy();
    expect(within(following).getByText("Built-in")).toBeTruthy();
    expect(within(following).getByText("Only Release bot")).toBeTruthy();
    expect(within(following).queryByText("Customized")).toBeNull();
  });
});

describe("a row's author cell", () => {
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
      traycer: false,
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

  it("names who last changed a skill with the age, and says in the tooltip where they work", async () => {
    mountSkillsPageForPick(
      shellWith([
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
        changedBy(
          "by-erased-account",
          { person: null, bot: null, traycer: false },
          5,
        ),
      ]),
      TEAM_PICK,
      "admin",
      shippedSkillsHandlers([
        { name: "traycer-review", description: "Reviews a change." },
      ]),
    );

    const worker = await findListRow("by-worker");
    const closedChat = await findListRow("by-closed-chat");
    const erasedAccount = await findListRow("by-erased-account");
    const shipped = await findListRow("traycer-review");

    expect(within(worker).getByText(/8h$/)).toBeTruthy();
    expect(await tooltipOf(within(worker).getByText("Integration head"))).toBe(
      "Last changed by Integration head, 8h ago. Release bot's worker, in Release 2.1.",
    );
    expect(await tooltipOf(within(closedChat).getByText("A bot"))).toBe(
      "Last changed by A bot, 3h ago. In a chat you can't open.",
    );
    expect(await tooltipOf(within(erasedAccount).getByText("Someone"))).toBe(
      "Last changed by Someone, 5h ago. A deleted account.",
    );
    expect(await tooltipOf(within(shipped).getByText("Traycer"))).toBe(
      "Shipped with the app.",
    );
    // A worker's name carries the mark the app gives a worker, and an agent in a
    // chat nobody can open the bot mark; a deleted account's has neither.
    expect(markCounts(worker)).toEqual(WORKER_MARK);
    expect(worker.querySelector(".lucide-bot")).toBeNull();
    expect(markCounts(closedChat)).toEqual(NO_MARK);
    expect(closedChat.querySelector(".lucide-bot")).not.toBeNull();
    expect(markCounts(erasedAccount)).toEqual(NO_MARK);
    expect(erasedAccount.querySelector(".lucide-bot")).toBeNull();
  });

  it("draws a bot's sprite in its saved look beside its name and age, in place of the bot mark, and a bot with no saved look as its id alone draws it", async () => {
    mountSkillsPageForPick(
      shellWith([
        changedBy(
          "by-styled-bot",
          byBotChat("chat-styled", "Styled bot", OWN_LOOK),
          8,
        ),
        changedBy(
          "by-plain-bot",
          byBotChat("chat-plain", "Plain bot", null),
          3,
        ),
      ]),
      TEAM_PICK,
      "admin",
      shippedSkillsHandlers([]),
    );

    const styled = await findListRow("by-styled-bot");
    const plain = await findListRow("by-plain-bot");

    expect(within(styled).getByText("Styled bot")).toBeTruthy();
    expect(within(styled).getByText(/8h$/)).toBeTruthy();
    expect(spriteIn(styled, "chat-styled")).toBe(
      mascotMarkup("chat-styled", OWN_LOOK, 12),
    );
    expect(spriteIn(styled, "chat-styled")).not.toBe(
      mascotMarkup("chat-styled", null, 12),
    );
    expect(spriteIn(plain, "chat-plain")).toBe(
      mascotMarkup("chat-plain", null, 12),
    );
    expect(styled.querySelector(".lucide-bot")).toBeNull();
  });

  it("draws what the app draws for an agent that is not a bot: a worker's mark, a thread's mark", async () => {
    mountSkillsPageForPick(
      shellWith([
        changedBy("by-worker-mark", byAgent({ kind: "worker" }), 8),
        changedBy(
          "by-thread",
          byAgent({ kind: "bot", botChatId: "chat-release" }),
          3,
        ),
      ]),
      TEAM_PICK,
      "admin",
      shippedSkillsHandlers([]),
    );

    const worker = await findListRow("by-worker-mark");
    const thread = await findListRow("by-thread");

    expect(markCounts(worker)).toEqual(WORKER_MARK);
    expect(markCounts(thread)).toEqual(THREAD_MARK);
    expect(worker.querySelector(".lucide-bot")).toBeNull();
    expect(thread.querySelector(".lucide-bot")).toBeNull();
  });

  it("draws no sprite for a person, and keeps the bot mark for a bot with no chat to draw: from an older server, or one this person cannot open", async () => {
    mountSkillsPageForPick(
      shellWith([
        changedBy("by-person", byPerson("Dana"), 8),
        changedBy("by-old-server-bot", byBot("Scribe"), 5),
        changedBy("by-closed-bot", byBotChat("chat-closed", null, null), 3),
      ]),
      TEAM_PICK,
      "admin",
      shippedSkillsHandlers([]),
    );

    const person = await findListRow("by-person");
    const oldServer = await findListRow("by-old-server-bot");
    const closed = await findListRow("by-closed-bot");

    expect(within(person).getByText("Dana")).toBeTruthy();
    expect(markCounts(person)).toEqual(NO_MARK);
    expect(person.querySelector(".lucide-bot")).toBeNull();
    expect(within(oldServer).getByText("Scribe")).toBeTruthy();
    expect(markCounts(oldServer)).toEqual(NO_MARK);
    expect(oldServer.querySelector(".lucide-bot")).not.toBeNull();
    expect(within(closed).getByText("A bot")).toBeTruthy();
    expect(markCounts(closed)).toEqual(NO_MARK);
    expect(closed.querySelector(".lucide-bot")).not.toBeNull();
  });

  it("draws a known bot's sprite on Needs approval rows (falling back to the bot mark for A bot), and keeps the bot mark on the Deleted byline", async () => {
    const knownBot = byBotChat("chat-release", "Release bot", OWN_LOOK);
    const closedBot = byBotChat("chat-closed", null, null);
    const shell = shellWith([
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
    ]);
    shell.deleted = [
      deletedSkill({
        skillId: "old-notes",
        deleted: { version: "old-gone", by: knownBot, at: minutesAgo(60) },
        restore: "old-v1",
      }),
    ];
    mountSkillsPageForPick(
      shell,
      TEAM_PICK,
      "admin",
      shippedSkillsHandlers([]),
    );
    const user = userEvent.setup();

    const strip = await screen.findByRole("region", { name: "Needs approval" });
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
    expect(deleted.querySelector(".lucide-bot")).not.toBeNull();
    expect(markCounts(deleted)).toEqual(NO_MARK);
  });
});

describe("a bot's sub-heading", () => {
  it("draws the bot's sprite beside its name, in its saved look, and a task's heading draws none", async () => {
    mountSkillsPageForPick(
      shellWith([
        skillOn(TEAM_OWNER, "styled-skill", [
          { ...RELEASE_BOT, appearance: OWN_LOOK },
        ]),
        skillOn(TEAM_OWNER, "plain-skill", [DOCS_BOT]),
        skillOn(TEAM_OWNER, "task-skill", [RELEASE_TASK]),
      ]),
      TEAM_PICK,
      "admin",
      shippedSkillsHandlers([]),
    );

    const styled = await screen.findByRole("button", {
      name: "Bot · Release bot",
    });
    const plain = screen.getByRole("button", { name: "Bot · Docs bot" });
    const task = screen.getByRole("button", { name: "Task · Release 2.1" });

    expect(spriteIn(styled, "chat-release")).toBe(
      mascotMarkup("chat-release", OWN_LOOK, 14),
    );
    expect(spriteIn(styled, "chat-release")).not.toBe(
      mascotMarkup("chat-release", null, 14),
    );
    expect(spriteIn(plain, "chat-docs")).toBe(
      mascotMarkup("chat-docs", null, 14),
    );
    expect(within(task).queryByTestId(/^bot-mascot-/)).toBeNull();
  });

  it("draws no sprite for a bot the person cannot open, whose heading names it A bot", async () => {
    mountSkillsPageForPick(
      shellWith([
        skillOn(TEAM_OWNER, "private-bot-skill", [
          { kind: "bot", taskId: "task-x", chatId: "chat-x", name: null },
        ]),
      ]),
      TEAM_PICK,
      "admin",
      shippedSkillsHandlers([]),
    );

    expect(await screen.findByText("Bot · A bot")).toBeTruthy();
    expect(screen.queryByTestId("bot-mascot-chat-x")).toBeNull();
  });
});

describe("what marks a row", () => {
  it("shows a lock on a Frozen skill alone, not a Supervised one, and a dot on one with a change waiting, each with its tooltip", async () => {
    const shipped = [{ name: "traycer-update", description: "Shipped text." }];
    mountSkillsPageForPick(
      shellWith([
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
        builtInCopy("traycer-update", {
          inUse: null,
          waiting: [waitingChange({ version: "w-update", by: FROM_TRAYCER })],
        }),
      ]),
      TEAM_PICK,
      "admin",
      shippedSkillsHandlers(shipped),
    );

    const frozen = await findListRow("frozen-one");
    const supervised = await findListRow("supervised-one");
    const loose = await findListRow("loose-one");
    const changing = await findListRow("changing-one");
    const update = await findListRow("traycer-update");

    expect(await tooltipOf(within(frozen).getByLabelText("Frozen"))).toBe(
      "Frozen. Agents can't change it.",
    );
    expect(within(supervised).queryByLabelText("Frozen")).toBeNull();
    expect(within(loose).queryByLabelText("Frozen")).toBeNull();
    expect(
      await tooltipOf(within(changing).getByText("A change is waiting.")),
    ).toBe("A change is waiting.");
    expect(
      await tooltipOf(within(update).getByText("Traycer has an update.")),
    ).toBe("Traycer has an update.");
    expect(within(loose).queryByText("A change is waiting.")).toBeNull();
  });

  it("shows no lock on an untouched built-in, renders From <repo> chips, and promises a changed one an update only where one can arrive", async () => {
    const shipped = [{ name: "traycer-review", description: "Shipped text." }];
    mountSkillsPageForPick(
      shellWith([
        {
          ...skillOn(PERSONAL_OWNER, "repo-skill", [WHOLE_ENVIRONMENT]),
          mode: "supervised",
          source: { kind: "repo", label: "acme/skills", customized: true },
        },
        {
          ...skillOn(PERSONAL_OWNER, "frozen-repo", [WHOLE_ENVIRONMENT]),
          mode: "frozen",
          source: { kind: "repo", label: "acme/frozen", customized: true },
        },
        {
          ...skillOn(PERSONAL_OWNER, "untouched-repo", [WHOLE_ENVIRONMENT]),
          mode: "supervised",
          source: { kind: "repo", label: "acme/untouched" },
        },
      ]),
      PERSONAL_PICK,
      "owner",
      shippedSkillsHandlers(shipped),
    );

    const repoRow = await findListRow("repo-skill");
    const frozenRepoRow = await findListRow("frozen-repo");
    const untouchedRepoRow = await findListRow("untouched-repo");
    const untouched = await findListRow("traycer-review");

    expect(within(untouched).queryByLabelText("Frozen")).toBeNull();
    expect(within(untouched).getByText("Built-in")).toBeTruthy();
    expect(await tooltipOf(within(repoRow).getByText("From acme/skills"))).toBe(
      "Imported from acme/skills.",
    );
    expect(await tooltipOf(within(repoRow).getByText("Customized"))).toBe(
      "Updates from acme/skills wait for approval.",
    );
    expect(
      await tooltipOf(within(frozenRepoRow).getByText("Customized")),
    ).toBe("Edited here.");
    expect(
      within(untouchedRepoRow).getByText("From acme/untouched"),
    ).toBeTruthy();
    expect(within(untouchedRepoRow).queryByText("Customized")).toBeNull();
  });
});
