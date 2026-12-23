import { describe, expect, it } from "vitest";
import type { ChatAppearance } from "@traycer/protocol/host/epic/chat-appearance";
import {
  deletedSkillsSchema,
  skillListSchema,
  skillName,
  type DeletedSkill as AnsweredDeletedSkill,
  type ListedSkill as AnsweredSkill,
} from "@/lib/skill-store/skill-store-answers";
import type { SkillsPick } from "@/lib/skill-store/skills-pick";
import {
  isCustomizedSourcedSkill,
  listedRows,
  listRows,
  orderedWaitingChanges,
  pickList,
  waitingRowsFor,
  type PickList,
  type ShippedSkill,
  type SubGroup,
  type WaitingRow,
} from "../skill-list-model";
import {
  ACME_OWNER,
  EVERYWHERE,
  HOTFIX_BOT,
  HOTFIX_TASK,
  HOTFIX_TASK_ID,
  PERSONAL_ENVIRONMENT,
  PERSONAL_OWNER,
  PERSONAL_PICK,
  RELEASE_BOT,
  RELEASE_BOT_PICK,
  RELEASE_TASK,
  RELEASE_TASK_ID,
  RELEASE_TASK_PICK,
  SHIPPED,
  TEAM_ENVIRONMENT,
  TEAM_OWNER,
  TEAM_PICK,
  WHOLE_ENVIRONMENT,
  newSkillWaiting,
  skillOn,
  skillWithCopy,
  teamSkills,
  withWaiting,
} from "./skill-list-world";
import {
  BY_TRAYCER,
  byBot,
  deletedSkill,
  listedSkill,
  minutesAgo,
  waitingChange,
  type ListedSkill,
  type Place,
} from "./skill-store-test-support";

/** The environment's skills as the app reads them, once parsed. */
function answered(skills: readonly ListedSkill[]): readonly AnsweredSkill[] {
  return skillListSchema.parse({
    reviewer: true,
    newSkillsMode: "self_evolving",
    skills,
  }).skills;
}

function answeredDeleted(
  skills: readonly Parameters<typeof deletedSkill>[0][],
): readonly AnsweredDeletedSkill[] {
  return deletedSkillsSchema.parse({ skills: skills.map(deletedSkill) }).skills;
}

/** What the page lists for `pick`, with Traycer's one shipped built-in and nothing removed. */
function listFor(pick: SkillsPick, skills: readonly ListedSkill[]): PickList {
  return pickList(
    pick,
    listRows(pick.environment, answered(skills), SHIPPED, []),
    false,
  );
}

/** The owner's changed copy of Traycer's one shipped built-in, in use on `places`. */
function changedCopyOn(places: readonly Place[]): ListedSkill {
  return listedSkill({
    skillId: "copy-review",
    owner: TEAM_OWNER,
    builtIn: { name: "traycer-review", settled: "s1" },
    inUse: {
      version: "copy-review-v1",
      name: "traycer-review",
      description: "The team's text.",
      places,
      changedAt: minutesAgo(10),
    },
  });
}

interface NamedGroup {
  readonly heading: string;
  readonly rows: readonly string[];
}

/** A list as its three groups of names, each sub-heading with the names under it. */
function namesIn(list: PickList): {
  readonly own: readonly string[];
  readonly inside: readonly NamedGroup[];
  readonly outside: readonly NamedGroup[];
} {
  const named = (group: SubGroup): NamedGroup => ({
    heading: group.heading,
    rows: group.rows.map((row) => row.name),
  });
  return {
    own: list.own.map((row) => row.name),
    inside: list.inside.map(named),
    outside: list.outside.map(named),
  };
}

/** What pressing each sub-heading picks, by its heading. */
function picksBy(
  groups: readonly SubGroup[],
): Record<string, SkillsPick | null> {
  return Object.fromEntries(
    groups.map((group) => [group.heading, group.picks]),
  );
}

describe("what a pick's list holds", () => {
  it("lists an environment's own skills, then those on its tasks and bots (tasks first), then Traycer's, each by name", () => {
    expect(namesIn(listFor(TEAM_PICK, teamSkills()))).toEqual({
      own: ["alpha-rule", "everywhere-rule", "style-guide"],
      inside: [
        { heading: "Task · Hotfix", rows: ["hotfix-notes"] },
        {
          heading: "Task · Release 2.1",
          rows: ["release-checklist", "release-notes"],
        },
        { heading: "Bot · Docs bot", rows: ["shared-on-bots"] },
        { heading: "Bot · Hotfix bot", rows: ["triage"] },
        {
          heading: "Bot · Release bot",
          rows: ["review-steps", "shared-on-bots"],
        },
      ],
      outside: [
        { heading: "From Traycer · built-in", rows: ["traycer-review"] },
      ],
    });
  });

  it("lists a task's own skills, only its bots' skills inside, and what reaches it from outside", () => {
    expect(namesIn(listFor(RELEASE_TASK_PICK, teamSkills()))).toEqual({
      own: ["release-checklist", "release-notes"],
      inside: [
        { heading: "Bot · Docs bot", rows: ["shared-on-bots"] },
        {
          heading: "Bot · Release bot",
          rows: ["review-steps", "shared-on-bots"],
        },
      ],
      outside: [
        {
          heading: "From traycerai",
          rows: ["alpha-rule", "everywhere-rule", "style-guide"],
        },
        { heading: "From Traycer · built-in", rows: ["traycer-review"] },
      ],
    });
  });

  it("lists a bot's own skills and what reaches it from outside, with no inside group, and keeps a chat of another task out", () => {
    // A chat id is unique only within its task.
    const sameChatInAnotherTask = skillOn(TEAM_OWNER, "other-task-same-chat", [
      { ...RELEASE_BOT, taskId: HOTFIX_TASK_ID },
    ]);

    expect(
      namesIn(
        listFor(RELEASE_BOT_PICK, [...teamSkills(), sameChatInAnotherTask]),
      ),
    ).toEqual({
      own: ["review-steps", "shared-on-bots"],
      inside: [],
      outside: [
        {
          heading: "From its task · Release 2.1",
          rows: ["release-checklist", "release-notes"],
        },
        {
          heading: "From traycerai",
          rows: ["alpha-rule", "everywhere-rule", "style-guide"],
        },
        { heading: "From Traycer · built-in", rows: ["traycer-review"] },
      ],
    });
  });

  it("lists a team's Everywhere skill in Personal under that team, whose heading picks the team's own environment", () => {
    const list = listFor(PERSONAL_PICK, [
      skillOn(PERSONAL_OWNER, "my-notes", [WHOLE_ENVIRONMENT]),
      skillOn(TEAM_OWNER, "team-everywhere", [EVERYWHERE]),
      skillOn(ACME_OWNER, "acme-everywhere", [EVERYWHERE]),
    ]);

    expect(namesIn(list)).toEqual({
      own: ["my-notes"],
      inside: [],
      outside: [
        { heading: "From Acme", rows: ["acme-everywhere"] },
        { heading: "From traycerai", rows: ["team-everywhere"] },
        { heading: "From Traycer · built-in", rows: ["traycer-review"] },
      ],
    });
    expect(picksBy(list.outside)["From traycerai"]).toEqual(TEAM_PICK);
  });

  /** Two skills that share a name, so the nearer one can take it. */
  const styleGuide = (id: string, places: readonly Place[]) =>
    skillWithCopy(TEAM_OWNER, id, { name: "style-guide", places });
  const nearerOnABot = [
    styleGuide("style-guide-env", [WHOLE_ENVIRONMENT]),
    styleGuide("style-guide-bot", [RELEASE_BOT]),
  ];
  const OPS_BOT_PICK: SkillsPick = {
    kind: "bot",
    taskId: RELEASE_TASK_ID,
    chatId: "chat-ops",
    name: "Ops bot",
    appearance: null,
    taskName: null,
    environment: TEAM_ENVIRONMENT,
  };

  it("marks an environment-wide skill not in use on a bot when that bot has its own same-name skill", () => {
    const list = listFor(RELEASE_BOT_PICK, nearerOnABot);
    const botsOwn = list.own.find((row) => row.name === "style-guide");
    const fromOutside = list.outside
      .flatMap((group) => group.rows)
      .find((row) => row.name === "style-guide");

    expect(botsOwn?.skill?.skillId).toBe("style-guide-bot");
    expect(botsOwn?.notInUse).toBeNull();
    expect(fromOutside?.notInUse).toEqual({ usedInstead: botsOwn?.skill });
  });

  it("names the unmarked one of two same-level skills as used instead, not the one the service already marked", () => {
    const list = listFor(RELEASE_BOT_PICK, [
      {
        ...styleGuide("style-guide-env-a", [WHOLE_ENVIRONMENT]),
        usedInstead: "style-guide-env-b",
      },
      styleGuide("style-guide-env-b", [WHOLE_ENVIRONMENT]),
      styleGuide("style-guide-everywhere", [EVERYWHERE]),
    ]);
    const styleGuides = list.outside
      .flatMap((group) => group.rows)
      .filter((row) => row.name === "style-guide");
    const usedInsteadBy = (skillId: string) =>
      styleGuides.find((row) => row.skill?.skillId === skillId)?.notInUse
        ?.usedInstead?.skillId;

    expect(usedInsteadBy("style-guide-env-a")).toBe("style-guide-env-b");
    expect(usedInsteadBy("style-guide-env-b")).toBeUndefined();
    expect(usedInsteadBy("style-guide-everywhere")).toBe("style-guide-env-b");
  });

  it("leaves the environment-wide skill in use on another bot, which does not list the first bot's copy", () => {
    const list = listFor(OPS_BOT_PICK, nearerOnABot);
    const listed = [
      ...list.own,
      ...list.inside.flatMap((group) => group.rows),
      ...list.outside.flatMap((group) => group.rows),
    ].filter((row) => row.name === "style-guide");

    expect(listed.map((row) => row.skill?.skillId)).toEqual([
      "style-guide-env",
    ]);
    expect(listed[0]?.notInUse).toBeNull();
  });

  it("leaves both same-name skills unmarked on the environment's own pick", () => {
    const list = listFor(TEAM_PICK, nearerOnABot);
    const listed = [
      ...list.own,
      ...list.inside.flatMap((group) => group.rows),
      ...list.outside.flatMap((group) => group.rows),
    ].filter((row) => row.name === "style-guide");

    expect(listed.map((row) => [row.skill?.skillId, row.notInUse])).toEqual([
      ["style-guide-env", null],
      ["style-guide-bot", null],
    ]);
  });

  it("marks an environment-wide skill not in use on a task when that task has its own same-name skill", () => {
    const list = listFor(RELEASE_TASK_PICK, [
      styleGuide("style-guide-env", [WHOLE_ENVIRONMENT]),
      styleGuide("style-guide-task", [RELEASE_TASK]),
    ]);
    const tasksOwn = list.own.find((row) => row.name === "style-guide");
    const fromOutside = list.outside
      .flatMap((group) => group.rows)
      .find((row) => row.name === "style-guide");

    expect(tasksOwn?.skill?.skillId).toBe("style-guide-task");
    expect(tasksOwn?.notInUse).toBeNull();
    expect(fromOutside?.notInUse).toEqual({ usedInstead: tasksOwn?.skill });
  });

  it("marks Traycer's own row not in use on the bot a changed copy covers, and on no other pick", () => {
    const skills = [changedCopyOn([RELEASE_BOT])];
    const stockOn = (pick: SkillsPick) =>
      listedRows(listFor(pick, skills)).find((row) => row.skill === null);

    expect(stockOn(RELEASE_BOT_PICK)?.notInUse?.usedInstead?.skillId).toBe(
      "copy-review",
    );
    expect(stockOn(OPS_BOT_PICK)?.notInUse).toBeNull();
    expect(stockOn(TEAM_PICK)?.notInUse).toBeNull();
  });
});

describe("what pressing a sub-heading picks", () => {
  it("picks a task or a bot it names, and nothing for one the person cannot open", () => {
    const list = listFor(TEAM_PICK, [
      skillOn(TEAM_OWNER, "release-checklist", [RELEASE_TASK]),
      skillOn(TEAM_OWNER, "review-steps", [RELEASE_BOT]),
      skillOn(TEAM_OWNER, "private-task", [
        { kind: "factory", taskId: "task-x", name: null },
      ]),
      skillOn(TEAM_OWNER, "private-bot", [
        { kind: "bot", taskId: "task-x", chatId: "chat-x", name: null },
      ]),
      // A server from before a bot named its task cannot say which one to pick.
      skillOn(TEAM_OWNER, "old-server-bot", [
        { kind: "bot", taskId: null, chatId: "chat-old", name: "Old bot" },
      ]),
    ]);

    expect(picksBy(list.inside)).toEqual({
      "Task · Release 2.1": RELEASE_TASK_PICK,
      "Bot · Release bot": RELEASE_BOT_PICK,
      "Task · A task": null,
      "Bot · A bot": null,
      "Bot · Old bot": null,
    });
  });

  it("carries a bot's saved look into the pick its sub-heading makes, and none where the server sent none", () => {
    const savedLook: ChatAppearance = {
      mark: { kind: "mascot", shape: "cat" },
      color: "#e5484d",
    };
    const list = listFor(TEAM_PICK, [
      skillOn(TEAM_OWNER, "styled-skill", [
        { ...RELEASE_BOT, appearance: savedLook },
      ]),
      skillOn(TEAM_OWNER, "plain-skill", [
        {
          kind: "bot",
          taskId: RELEASE_TASK_ID,
          chatId: "chat-docs",
          name: "Docs bot",
        },
      ]),
    ]);

    expect(picksBy(list.inside)).toEqual({
      "Bot · Docs bot": {
        kind: "bot",
        taskId: RELEASE_TASK_ID,
        chatId: "chat-docs",
        name: "Docs bot",
        appearance: null,
        taskName: null,
        environment: TEAM_ENVIRONMENT,
      },
      "Bot · Release bot": { ...RELEASE_BOT_PICK, appearance: savedLook },
    });
  });

  it("picks the task or environment a bot's outside group is named for, and nothing for Traycer's built-ins", () => {
    const list = listFor(RELEASE_BOT_PICK, teamSkills());

    expect(picksBy(list.outside)).toEqual({
      "From its task · Release 2.1": RELEASE_TASK_PICK,
      "From traycerai": TEAM_PICK,
      "From Traycer · built-in": null,
    });
  });
});

describe("where Traycer's built-ins are listed", () => {
  it("lists an untouched built-in and a customized one under Traycer, a following copy on one bot under that bot, and none that was removed here", () => {
    const shipped: readonly ShippedSkill[] = [
      ...SHIPPED,
      {
        id: "traycer-custom",
        name: "traycer-custom",
        description: "Shipped text.",
      },
      {
        id: "traycer-follow",
        name: "traycer-follow",
        description: "Shipped text.",
      },
      {
        id: "traycer-gone",
        name: "traycer-gone",
        description: "Shipped text.",
      },
    ];
    const customized = listedSkill({
      skillId: "copy-custom",
      owner: TEAM_OWNER,
      builtIn: { name: "traycer-custom", settled: "s1" },
      inUse: {
        version: "copy-custom-v1",
        name: "traycer-custom",
        description: "The team's text.",
        places: [WHOLE_ENVIRONMENT],
        changedAt: minutesAgo(10),
      },
    });
    // The owner's copy that still follows the app: nothing in use, but it applies to one bot.
    const following = listedSkill({
      skillId: "copy-follow",
      owner: TEAM_OWNER,
      builtIn: { name: "traycer-follow", settled: "s1", places: [RELEASE_BOT] },
      inUse: null,
    });
    const rows = listRows(
      TEAM_ENVIRONMENT,
      answered([customized, following]),
      shipped,
      answeredDeleted([
        { skillId: "copy-gone", name: "traycer-gone", builtIn: true },
      ]),
    );

    expect(namesIn(pickList(TEAM_PICK, rows, false))).toEqual({
      own: [],
      inside: [{ heading: "Bot · Release bot", rows: ["traycer-follow"] }],
      outside: [
        {
          heading: "From Traycer · built-in",
          rows: ["traycer-custom", "traycer-review"],
        },
      ],
    });
    expect(
      Object.fromEntries(
        rows.map((row) => [row.name, row.builtIn?.customized]),
      ),
    ).toEqual({
      "traycer-review": false,
      "traycer-custom": true,
      "traycer-follow": false,
    });
  });

  it("opens a following built-in's first waiting change as its fallback review, and a plain one as its detail", () => {
    const shipped: readonly ShippedSkill[] = [
      { id: "traycer-follow", name: "traycer-follow", description: "Shipped." },
      { id: "traycer-quiet", name: "traycer-quiet", description: "Shipped." },
    ];
    const following = withWaiting(
      listedSkill({
        skillId: "copy-follow",
        owner: TEAM_OWNER,
        builtIn: { name: "traycer-follow", settled: "s1" },
        inUse: null,
      }),
      "change-v1",
      5,
    );
    const rows = listRows(TEAM_ENVIRONMENT, answered([following]), shipped, []);

    expect(
      Object.fromEntries(rows.map((row) => [row.name, row.opens])),
    ).toEqual({
      "traycer-follow": {
        kind: "built-in",
        name: "traycer-follow",
        fallbackReview: {
          kind: "review",
          skillId: "copy-follow",
          version: "change-v1",
        },
      },
      "traycer-quiet": { kind: "built-in", name: "traycer-quiet" },
    });
  });

  it("omits fallbackReview for a Supervised built-in with a waiting update while keeping it for a following built-in", () => {
    const shipped: readonly ShippedSkill[] = [
      { id: "traycer-pinned", name: "traycer-pinned", description: "Shipped." },
      {
        id: "traycer-follows",
        name: "traycer-follows",
        description: "Shipped.",
      },
    ];
    const supervised = withWaiting(
      listedSkill({
        skillId: "copy-pinned",
        owner: TEAM_OWNER,
        builtIn: { name: "traycer-pinned", settled: "s1" },
        shared: "s1",
        mode: "supervised",
        inUse: null,
      }),
      "update-v2",
      5,
    );
    const followsWaiting = withWaiting(
      listedSkill({
        skillId: "copy-follows",
        owner: TEAM_OWNER,
        builtIn: { name: "traycer-follows", settled: "s1" },
        shared: "s1",
        mode: "auto_update",
        inUse: null,
      }),
      "change-v1",
      5,
    );
    const rows = listRows(
      TEAM_ENVIRONMENT,
      answered([supervised, followsWaiting]),
      shipped,
      [],
    );

    expect(
      Object.fromEntries(rows.map((row) => [row.name, row.opens])),
    ).toEqual({
      "traycer-pinned": { kind: "built-in", name: "traycer-pinned" },
      "traycer-follows": {
        kind: "built-in",
        name: "traycer-follows",
        fallbackReview: {
          kind: "review",
          skillId: "copy-follows",
          version: "change-v1",
        },
      },
    });
  });

  it("follows a built-in by its fixed id when the app renames it, keying a shipped row by that id", () => {
    const shipped: readonly ShippedSkill[] = [
      {
        id: "traycer-first-name",
        name: "traycer-renamed",
        description: "Shipped under a new name.",
      },
      {
        id: "traycer-dropped",
        name: "traycer-dropped-renamed",
        description: "Shipped under a new name.",
      },
      { id: "traycer-plain", name: "traycer-plain", description: "Shipped." },
    ];
    const customized = listedSkill({
      skillId: "copy-first-name",
      owner: TEAM_OWNER,
      builtIn: {
        id: "traycer-first-name",
        name: "traycer-first-name",
        settled: "s1",
      },
      inUse: {
        version: "copy-first-name-v1",
        name: "traycer-first-name",
        description: "The team's text.",
        places: [WHOLE_ENVIRONMENT],
        changedAt: minutesAgo(10),
      },
    });
    const rows = listRows(
      TEAM_ENVIRONMENT,
      answered([customized]),
      shipped,
      answeredDeleted([
        {
          skillId: "copy-dropped",
          name: "traycer-dropped",
          builtIn: true,
          builtInId: "traycer-dropped",
        },
      ]),
    );

    expect(rows.map((row) => [row.key, row.name, row.builtIn])).toEqual([
      [
        "copy-first-name",
        "traycer-first-name",
        { id: "traycer-first-name", customized: true },
      ],
      [
        "built-in:traycer-plain",
        "traycer-plain",
        { id: "traycer-plain", customized: false },
      ],
    ]);
  });

  it("marks a stock built-in not in use when a same-name skill reaches the whole environment, and leaves it active when scoped only to a task or bot", () => {
    const shipped: readonly ShippedSkill[] = [
      { id: "traycer-env", name: "traycer-env", description: "Shipped env." },
      {
        id: "traycer-everywhere",
        name: "traycer-everywhere",
        description: "Shipped everywhere.",
      },
      {
        id: "traycer-task",
        name: "traycer-task",
        description: "Shipped task.",
      },
      { id: "traycer-bot", name: "traycer-bot", description: "Shipped bot." },
    ];
    const rows = listRows(
      TEAM_ENVIRONMENT,
      answered([
        skillOn(TEAM_OWNER, "traycer-env", [WHOLE_ENVIRONMENT]),
        skillOn(TEAM_OWNER, "traycer-everywhere", [EVERYWHERE]),
        skillOn(TEAM_OWNER, "traycer-task", [RELEASE_TASK]),
        skillOn(TEAM_OWNER, "traycer-bot", [RELEASE_BOT]),
      ]),
      shipped,
      [],
    );

    const stockNotInUse = Object.fromEntries(
      rows
        .filter((row) => row.skill === null)
        .map((row) => [row.name, row.notInUse]),
    );
    expect(stockNotInUse).toEqual({
      "traycer-env": { usedInstead: null },
      "traycer-everywhere": { usedInstead: null },
      "traycer-task": null,
      "traycer-bot": null,
    });
  });

  it("keeps a stock built-in's notInUse generic in Personal when both a team Everywhere copy and a Personal copy share its name", () => {
    const rows = listRows(
      PERSONAL_ENVIRONMENT,
      answered([
        {
          ...skillWithCopy(TEAM_OWNER, "team-review", {
            name: "traycer-review",
            places: [EVERYWHERE],
          }),
          usedInstead: "personal-review",
        },
        skillWithCopy(PERSONAL_OWNER, "personal-review", {
          name: "traycer-review",
          places: [WHOLE_ENVIRONMENT],
        }),
      ]),
      SHIPPED,
      [],
    );

    const stock = rows.find((row) => row.skill === null);
    expect(stock?.notInUse).toEqual({ usedInstead: null });
  });

  it("keeps Traycer's own row beside a changed copy that covers only some bots", () => {
    const rows = listRows(
      TEAM_ENVIRONMENT,
      answered([changedCopyOn([RELEASE_BOT])]),
      SHIPPED,
      [],
    );

    expect(rows.map((row) => [row.key, row.notInUse])).toEqual([
      ["copy-review", null],
      ["built-in:traycer-review", null],
    ]);
  });

  it("lists no row of Traycer's own beside a changed copy that covers the whole environment", () => {
    const rows = listRows(
      TEAM_ENVIRONMENT,
      answered([changedCopyOn([WHOLE_ENVIRONMENT])]),
      SHIPPED,
      [],
    );

    expect(rows.map((row) => row.key)).toEqual(["copy-review"]);
  });

  it("starts an untouched shipped built-in as Follows Traycer, keeps a Frozen built-in even when no longer shipped, and preserves repo source metadata", () => {
    const retiredFrozen = listedSkill({
      skillId: "copy-retired-frozen",
      owner: TEAM_OWNER,
      builtIn: {
        name: "traycer-retired",
        settled: "s1",
        places: [WHOLE_ENVIRONMENT],
      },
      shared: "s1",
      mode: "frozen",
      inUse: null,
      waiting: [],
    });
    const repoSkill = {
      ...skillOn(TEAM_OWNER, "deploy-checks", [WHOLE_ENVIRONMENT]),
      mode: "supervised" as const,
      source: {
        kind: "repo" as const,
        label: "acme/skills",
        customized: true,
      },
    };
    const untouchedRepoSkill = {
      ...skillOn(TEAM_OWNER, "untouched-repo", [WHOLE_ENVIRONMENT]),
      mode: "supervised" as const,
      source: { kind: "repo" as const, label: "acme/skills" },
    };
    const rows = listRows(
      TEAM_ENVIRONMENT,
      answered([retiredFrozen, repoSkill, untouchedRepoSkill]),
      SHIPPED,
      [],
    );

    const byName = new Map(rows.map((row) => [row.name, row]));
    expect(byName.get("traycer-review")).toMatchObject({
      mode: "auto_update",
      source: { kind: "built_in" },
      customized: false,
    });
    expect(byName.get("traycer-retired")).toMatchObject({
      mode: "frozen",
      source: { kind: "built_in" },
      customized: false,
    });
    expect(byName.get("deploy-checks")).toMatchObject({
      mode: "supervised",
      source: { kind: "repo", label: "acme/skills" },
      customized: true,
    });
    expect(byName.get("untouched-repo")).toMatchObject({
      mode: "supervised",
      source: { kind: "repo", label: "acme/skills" },
      customized: false,
    });
  });

  it("treats a Supervised built-in at its stored environment level rather than app-folder level on a bot pick", () => {
    const everywhere = skillWithCopy(TEAM_OWNER, "everywhere-review", {
      name: "traycer-review",
      places: [EVERYWHERE],
    });
    const supervised = listedSkill({
      skillId: "copy-supervised",
      owner: TEAM_OWNER,
      builtIn: {
        name: "traycer-review",
        settled: "s1",
        places: [WHOLE_ENVIRONMENT],
      },
      shared: "s1",
      mode: "supervised",
      inUse: null,
    });
    const following = listedSkill({
      skillId: "copy-follows",
      owner: TEAM_OWNER,
      builtIn: {
        name: "traycer-review",
        settled: "s1",
        places: [WHOLE_ENVIRONMENT],
      },
      shared: "s1",
      mode: "auto_update",
      inUse: null,
    });

    const supervisedList = listFor(RELEASE_BOT_PICK, [supervised, everywhere]);
    const supervisedRows = listedRows(supervisedList);
    expect(
      supervisedRows.find((row) => row.skill?.skillId === "copy-supervised")
        ?.notInUse,
    ).toBeNull();
    expect(
      supervisedRows.find((row) => row.skill?.skillId === "everywhere-review")
        ?.notInUse?.usedInstead?.skillId,
    ).toBe("copy-supervised");

    const followingList = listFor(RELEASE_BOT_PICK, [following, everywhere]);
    const followingRows = listedRows(followingList);
    expect(
      followingRows.find((row) => row.skill?.skillId === "copy-follows")
        ?.notInUse?.usedInstead?.skillId,
    ).toBe("everywhere-review");
  });
});

describe("what Needs approval holds for a pick", () => {
  function waitingRows(
    pick: SkillsPick,
    skills: readonly ListedSkill[],
  ): readonly WaitingRow[] {
    const answeredSkills = answered(skills);
    const rows = listRows(pick.environment, answeredSkills, SHIPPED, []);
    const list = pickList(pick, rows, false);
    return waitingRowsFor(pick, rows, list, answeredSkills);
  }

  /** Each row as "skill:[v1,v2]", longest-waiting first. */
  function rowsSummary(
    pick: SkillsPick,
    skills: readonly ListedSkill[],
  ): string[] {
    return waitingRows(pick, skills).map(
      (row) =>
        `${skillName(row.skill)}:${row.changes.map((c) => c.version).join(",")}`,
    );
  }

  it("lists one row per skill for a bot's skills and a new skill that would apply to it", () => {
    expect(
      rowsSummary(RELEASE_BOT_PICK, [
        withWaiting(
          skillOn(TEAM_OWNER, "review-steps", [RELEASE_BOT]),
          "w-steps",
          50,
        ),
        withWaiting(
          skillOn(TEAM_OWNER, "triage", [HOTFIX_BOT]),
          "w-triage",
          45,
        ),
        withWaiting(
          skillOn(TEAM_OWNER, "style-guide", [WHOLE_ENVIRONMENT]),
          "w-style",
          40,
        ),
        newSkillWaiting("new-for-release-bot", [RELEASE_BOT], 30),
        newSkillWaiting("new-for-hotfix-bot", [HOTFIX_BOT], 20),
      ]),
    ).toEqual([
      "review-steps:w-steps",
      "style-guide:w-style",
      "new-for-release-bot:new-for-release-bot-w",
    ]);
  });

  it("collapses multiple waiting versions on one skill into one row ordered newest first and orders rows longest-waiting first then by skill id", () => {
    const sameMoment = minutesAgo(30);
    const waitingAt = (
      skill: ListedSkill,
      ...versions: readonly string[]
    ): ListedSkill => ({
      ...skill,
      waiting: versions.map((version) =>
        waitingChange({ version, at: sameMoment }),
      ),
    });

    expect(
      rowsSummary(TEAM_PICK, [
        waitingAt(skillOn(TEAM_OWNER, "beta", [WHOLE_ENVIRONMENT]), "b-w1"),
        waitingAt(
          skillOn(TEAM_OWNER, "alpha", [WHOLE_ENVIRONMENT]),
          "a-w2",
          "a-w1",
        ),
      ]),
    ).toEqual(["alpha:a-w1,a-w2", "beta:b-w1"]);
  });

  it("orders competing changes newest first, placing an agent proposal ahead of a source update on the same timestamp", () => {
    const sameMoment = minutesAgo(25);
    const earlier = minutesAgo(180);
    const [skill] = answered([
      {
        ...skillOn(TEAM_OWNER, "deploy-checklist", [WHOLE_ENVIRONMENT]),
        waiting: [
          waitingChange({
            version: "v-traycer-tie",
            by: BY_TRAYCER,
            at: sameMoment,
          }),
          waitingChange({
            version: "v-bot-tie",
            by: byBot("Release bot"),
            at: sameMoment,
          }),
          waitingChange({
            version: "v-older",
            by: byBot("Other bot"),
            at: earlier,
          }),
        ],
      },
    ]);

    expect(
      orderedWaitingChanges(skill.waiting).map((change) => change.version),
    ).toEqual(["v-bot-tie", "v-traycer-tie", "v-older"]);
  });

  it("carries a new skill's waiting description, collapses multiline descriptions, and tracks oldestAt vs latestAt", () => {
    const olderAt = minutesAgo(180);
    const newerAt = minutesAgo(25);
    const [rowNew, rowCompeting] = waitingRows(TEAM_PICK, [
      {
        ...listedSkill({ skillId: "brand-new", owner: TEAM_OWNER }),
        shared: null,
        inUse: null,
        waiting: [
          waitingChange({
            version: "w-new",
            name: "brand-new",
            description: "First line\nsecond line",
            places: [RELEASE_BOT],
            at: olderAt,
          }),
        ],
      },
      {
        ...changedCopyOn([WHOLE_ENVIRONMENT]),
        waiting: [
          waitingChange({
            version: "w-traycer",
            name: "traycer-review",
            by: BY_TRAYCER,
            at: olderAt + 1000,
          }),
          waitingChange({
            version: "w-bot",
            name: "traycer-review",
            by: byBot("Release bot"),
            at: newerAt,
          }),
        ],
      },
    ]);

    expect(rowNew.descriptionLine).toBe("First line second line");
    expect(rowNew.places).toEqual([{ ...RELEASE_BOT, appearance: null }]);
    expect(rowNew.customized).toBe(false);
    expect(rowCompeting.descriptionLine).toBe("The team's text.");
    expect(rowCompeting.customized).toBe(true);
    expect(rowCompeting.oldestAt).toBe(olderAt + 1000);
    expect(rowCompeting.latestAt).toBe(newerAt);
    expect(rowCompeting.changes.map((c) => c.version)).toEqual([
      "w-bot",
      "w-traycer",
    ]);
  });

  it("marks only sourced skills with an in-use copy as customized", () => {
    const [customBuiltIn, uncustomizedBuiltIn, derivedCopy, ordinary] =
      answered([
        changedCopyOn([WHOLE_ENVIRONMENT]),
        listedSkill({
          skillId: "follow-review",
          owner: TEAM_OWNER,
          builtIn: { name: "traycer-review", settled: "s1" },
          inUse: null,
        }),
        listedSkill({
          skillId: "derived-review",
          owner: TEAM_OWNER,
          builtIn: null,
          followsBuiltIn: "traycer-review",
        }),
        skillOn(TEAM_OWNER, "ordinary", [WHOLE_ENVIRONMENT]),
      ]);

    expect(isCustomizedSourcedSkill(customBuiltIn)).toBe(true);
    expect(isCustomizedSourcedSkill(uncustomizedBuiltIn)).toBe(false);
    expect(isCustomizedSourcedSkill(derivedCopy)).toBe(true);
    expect(isCustomizedSourcedSkill(ordinary)).toBe(false);
  });

  it("lists a waiting restore of a removed skill, which has no row, only where it would apply", () => {
    // A skill someone removed, restored by a member: nothing is in use, but it was shared before.
    const restoring = (
      name: string,
      places: readonly Place[],
    ): ListedSkill => ({
      ...newSkillWaiting(name, places, 20),
      shared: `${name}-v1`,
    });

    expect(
      rowsSummary(RELEASE_BOT_PICK, [
        restoring("restore-for-release-bot", [RELEASE_BOT]),
        restoring("restore-for-hotfix-bot", [HOTFIX_BOT]),
      ]),
    ).toEqual(["restore-for-release-bot:restore-for-release-bot-w"]);
  });

  it("leaves a change to a team's skill out of Personal, which the team decides", () => {
    expect(
      rowsSummary(PERSONAL_PICK, [
        withWaiting(
          skillOn(PERSONAL_OWNER, "my-notes", [WHOLE_ENVIRONMENT]),
          "w-mine",
          50,
        ),
        withWaiting(
          skillOn(TEAM_OWNER, "team-everywhere", [EVERYWHERE]),
          "w-team",
          40,
        ),
      ]),
    ).toEqual(["my-notes:w-mine"]);
  });

  it("picks the waiting change that reaches a task pick for a rowless multi-change skill", () => {
    const hotfixTaskPick: SkillsPick = {
      kind: "task",
      taskId: HOTFIX_TASK_ID,
      name: "Hotfix",
      environment: TEAM_ENVIRONMENT,
    };
    const rowlessCompeting: ListedSkill = {
      ...listedSkill({ skillId: "draft-gate", owner: TEAM_OWNER }),
      shared: null,
      inUse: null,
      waiting: [
        waitingChange({
          version: "draft-release",
          name: "draft-gate",
          places: [RELEASE_TASK],
          at: 100,
        }),
        waitingChange({
          version: "draft-hotfix",
          name: "draft-gate",
          places: [HOTFIX_TASK],
          at: 200,
        }),
      ],
    };

    const [forRelease] = waitingRows(RELEASE_TASK_PICK, [rowlessCompeting]);
    const [forHotfix] = waitingRows(hotfixTaskPick, [rowlessCompeting]);

    expect(forRelease.places).toEqual([RELEASE_TASK]);
    expect(forHotfix.places).toEqual([HOTFIX_TASK]);
  });
});
