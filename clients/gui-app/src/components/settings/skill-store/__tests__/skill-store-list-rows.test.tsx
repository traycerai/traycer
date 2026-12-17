import "../../../../../__tests__/test-browser-apis";
import { screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { requireViewingHostClient } from "@/components/settings/environment/__tests__/team-configuration-test-support";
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
  findListRow,
  listedSkill,
  minutesAgo,
  mountSkillsPageForPick,
  shippedSkillsHandlers,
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
    expect(screen.getByRole("button", { name: "From traycerai" })).toBeTruthy();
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
    expect(within(untouched).queryByText("Customized")).toBeNull();
    expect(within(untouched).queryByText(/^(All of|Only) /)).toBeNull();
    expect(await tooltipOf(within(customized).getByText("Customized"))).toBe(
      "This environment has its own version. Traycer's updates wait for approval.",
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
    // An agent's name carries the bot mark; a deleted account's has none.
    expect(worker.querySelector(".lucide-bot")).not.toBeNull();
    expect(closedChat.querySelector(".lucide-bot")).not.toBeNull();
    expect(erasedAccount.querySelector(".lucide-bot")).toBeNull();
  });
});

describe("what marks a row", () => {
  it("shows a lock on a frozen skill and a dot on one with a change waiting, each with its tooltip", async () => {
    const shipped = [{ name: "traycer-update", description: "Shipped text." }];
    mountSkillsPageForPick(
      shellWith([
        {
          ...skillOn(TEAM_OWNER, "frozen-one", [WHOLE_ENVIRONMENT]),
          frozen: true,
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
    const loose = await findListRow("loose-one");
    const changing = await findListRow("changing-one");
    const update = await findListRow("traycer-update");

    expect(await tooltipOf(within(frozen).getByLabelText("Frozen"))).toBe(
      "Frozen. Agents' changes wait for approval.",
    );
    expect(within(loose).queryByLabelText("Frozen")).toBeNull();
    expect(
      await tooltipOf(within(changing).getByText("A change is waiting.")),
    ).toBe("A change is waiting.");
    expect(
      await tooltipOf(within(update).getByText("Traycer has an update.")),
    ).toBe("Traycer has an update.");
    expect(within(loose).queryByText("A change is waiting.")).toBeNull();
  });
});
