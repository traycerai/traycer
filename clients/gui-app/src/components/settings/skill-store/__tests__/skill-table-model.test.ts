import { describe, expect, it } from "vitest";
import {
  skillListSchema,
  type SkillPlace,
  type TraycerSkill,
} from "@/lib/skill-store/skill-store-answers";
import type { SkillsPickEnvironment } from "@/lib/skill-store/skills-pick";
import { listRows, type ListRow } from "../skill-list-model";
import {
  ALL_FOLDED,
  ALL_OPEN,
  AS_GROUPED,
  type Folding,
  NEWEST_FIRST,
  NO_TICKS,
  OPENING_VIEW,
  type SkillSort,
  type SkillTicks,
  type ValueColumn,
} from "../skill-list-view";
import {
  groupedRows,
  isFolded,
  markedForBot,
  matchingRows,
  nextSort,
  offersSearch,
  placeValue,
  rowsWith,
  searchedValues,
  sortedRows,
  SORT_WORDS,
  tableContents,
  tickedNames,
  tickState,
  ticksInTable,
  viewForBot,
  withToggled,
  type TableContents,
  type TableValue,
} from "../skill-table-model";
import {
  EVERYWHERE,
  HOTFIX_BOT,
  HOTFIX_TASK,
  PERSONAL_ENVIRONMENT,
  PERSONAL_OWNER,
  RELEASE_BOT,
  RELEASE_BOT_PICK,
  RELEASE_TASK,
  RELEASE_TASK_ID,
  TEAM_ENVIRONMENT,
  TEAM_OWNER,
  TRAYCER_SKILLS,
  WHOLE_ENVIRONMENT,
  skillOn,
  skillWithCopy,
} from "./skill-list-world";
import {
  minutesAgo,
  traycerSkill,
  type ListedSkill,
  type Place,
} from "./skill-store-test-support";

/** The world's bots as the server sends them now, each naming its task. */
const releaseBot = { ...RELEASE_BOT, taskName: "Release 2.1" };
const docsBot: Place = {
  kind: "bot",
  taskId: RELEASE_TASK_ID,
  chatId: "chat-docs",
  name: "Docs bot",
  taskName: "Release 2.1",
};
const hotfixBot: Place = { ...HOTFIX_BOT, taskName: "Hotfix" };

/** The table of an environment whose list answers these, as the app reads and parses it. */
function tableIn(
  environment: SkillsPickEnvironment,
  skills: readonly ListedSkill[],
  traycerSkills: readonly TraycerSkill[],
): TableContents {
  const list = skillListSchema.parse({
    reviewer: true,
    newSkillsMode: "self_evolving",
    skills,
    traycerSkills,
  });
  return tableContents(environment, listRows(environment, list), null);
}

/** A team's table with none of Traycer's skills. */
function tableOf(skills: readonly ListedSkill[]): TableContents {
  return tableIn(TEAM_ENVIRONMENT, skills, []);
}

function names(rows: readonly ListRow[]): readonly string[] {
  return rows.map((row) => row.name);
}

/** The value of a column that reads `label`, a task's bot included. */
function valueOf(
  table: TableContents,
  column: ValueColumn,
  label: string,
): TableValue {
  const found = table.values[column]
    .flatMap((value) => [value, ...value.bots])
    .find((value) => value.label === label);
  if (found === undefined) throw new Error(`no value ${label}`);
  return found;
}

/** Ticks as pressing the box of each value in turn leaves them. */
function ticking(
  table: TableContents,
  column: ValueColumn,
  ...labels: readonly string[]
): ReadonlySet<string> {
  return labels.reduce<ReadonlySet<string>>(
    (ticked, label) => withToggled(valueOf(table, column, label), ticked),
    new Set(),
  );
}

function namesLeft(
  table: TableContents,
  search: string,
  ticks: Partial<SkillTicks>,
): readonly string[] {
  return names(
    matchingRows(table, search, { ...NO_TICKS, ...ticks }, null),
  ).toSorted();
}

const REPOSITORY = {
  kind: "repo",
  label: "acme/skills",
  home: "traycer",
} as const;

/** A team with skills on its environment, Everywhere, one task and bots of two tasks. */
function teamWorld(): ListedSkill[] {
  return [
    skillOn(TEAM_OWNER, "whole-env", [WHOLE_ENVIRONMENT]),
    {
      ...skillOn(TEAM_OWNER, "imported", [WHOLE_ENVIRONMENT]),
      source: REPOSITORY,
    },
    skillOn(TEAM_OWNER, "everywhere", [EVERYWHERE]),
    skillOn(TEAM_OWNER, "release-own", [RELEASE_TASK]),
    skillOn(TEAM_OWNER, "release-bot-steps", [releaseBot]),
    skillOn(TEAM_OWNER, "docs-and-release", [docsBot, releaseBot]),
    skillOn(TEAM_OWNER, "docs-only", [docsBot]),
    skillOn(TEAM_OWNER, "triage", [hotfixBot]),
  ];
}

describe("what the columns' filters offer", () => {
  it("offers the whole environment, Everywhere, then each task by name with its bots, one with no skill of its own included", () => {
    const table = tableIn(TEAM_ENVIRONMENT, teamWorld(), TRAYCER_SKILLS);

    expect(
      table.values.who.map(({ label, bots }) => [
        label,
        bots.map((bot) => bot.label),
      ]),
    ).toEqual([
      ["All of traycerai", []],
      ["Everywhere", []],
      ["Hotfix", ["Hotfix bot"]],
      ["Release 2.1", ["Docs bot", "Release bot"]],
    ]);
    expect(table.values.source.map((value) => value.label)).toEqual([
      "Made here",
      "acme/skills",
      "Traycer",
    ]);
  });
});

describe("ticking", () => {
  const releaseSkills = [
    "docs-and-release",
    "docs-only",
    "release-bot-steps",
    "release-own",
  ];

  it("ticks a task with all its bots, which counts as one, and leaves it partly ticked, its own skills in, when a bot is unticked", () => {
    const table = tableOf(teamWorld());
    const release = valueOf(table, "who", "Release 2.1");

    const whole = ticking(table, "who", "Release 2.1");
    expect(tickState(release, whole)).toBe(true);
    expect(namesLeft(table, "", { who: whole })).toEqual(releaseSkills);
    expect(tickedNames(table.values.who, whole)).toEqual(["Release 2.1"]);

    const oneBotOff = withToggled(valueOf(table, "who", "Docs bot"), whole);
    expect(tickState(release, oneBotOff)).toBe("mixed");
    expect(namesLeft(table, "", { who: oneBotOff })).toEqual([
      "docs-and-release",
      "release-bot-steps",
      "release-own",
    ]);
    expect(tickedNames(table.values.who, oneBotOff)).toEqual([
      "Release 2.1",
      "Release bot",
    ]);
    expect(tickState(release, withToggled(release, oneBotOff))).toBe(true);
    expect(withToggled(release, whole).size).toBe(0);
  });

  it("leaves a task's own skills out when only one of its bots is ticked", () => {
    const table = tableOf(teamWorld());

    const onlyBot = ticking(table, "who", "Release bot");

    expect(namesLeft(table, "", { who: onlyBot })).toEqual([
      "docs-and-release",
      "release-bot-steps",
    ]);
    expect(tickState(valueOf(table, "who", "Release 2.1"), onlyBot)).toBe(
      "mixed",
    );
    expect(tickedNames(table.values.who, onlyBot)).toEqual(["Release bot"]);
  });

  it("takes any ticked value of a column, and needs both columns and the search to match", () => {
    const table = tableOf(teamWorld());
    const who = ticking(table, "who", "All of traycerai", "Everywhere");

    expect(namesLeft(table, "", { who })).toEqual([
      "everywhere",
      "imported",
      "whole-env",
    ]);
    const source = ticking(table, "source", "Made here");
    expect(namesLeft(table, "", { who, source })).toEqual([
      "everywhere",
      "whole-env",
    ]);
    expect(namesLeft(table, "EVERY", { who, source })).toEqual(["everywhere"]);
  });

  it("counts what ticking a value would show: the search and the other column apply, the column's own ticks do not", () => {
    const table = tableOf(teamWorld());
    const ticks = {
      who: ticking(table, "who", "All of traycerai"),
      source: ticking(table, "source", "acme/skills"),
    };
    const count = (column: ValueColumn, label: string, search: string) =>
      rowsWith(
        table,
        column,
        valueOf(table, column, label),
        matchingRows(table, search, ticks, column),
      ).length;

    // Under the repository tick alone, then under the environment tick alone.
    expect(count("who", "All of traycerai", "")).toBe(1);
    expect(count("who", "Everywhere", "")).toBe(0);
    expect(count("source", "Made here", "")).toBe(1);
    expect(count("source", "acme/skills", "")).toBe(1);
    expect(count("source", "acme/skills", "whole")).toBe(0);
    // A skill on two bots of a task is one skill of that task.
    expect(
      rowsWith(table, "who", valueOf(table, "who", "Release 2.1"), table.rows),
    ).toHaveLength(4);
  });

  it("lets a tick whose value has left the list hide nothing, and keeps it for when a skill brings the value back", () => {
    const before = tableOf(teamWorld());
    const ticks = {
      who: ticking(before, "who", "Hotfix bot"),
      source: new Set<string>(),
    };

    const after = tableOf(
      teamWorld().filter((skill) => skill.skillId !== "triage"),
    );
    const kept = ticksInTable(after, ticks);

    expect(namesLeft(after, "", kept)).toHaveLength(after.rows.length);
    expect(namesLeft(before, "", ticksInTable(before, ticks))).toEqual([
      "triage",
    ]);
  });
});

describe("sorting", () => {
  it("starts newest first, and takes a head through its own order, that order turned round, and newest first again", () => {
    expect(OPENING_VIEW.sort).toEqual({ column: "changed", reversed: false });
    const columns = ["name", "who", "source"] as const;
    for (const column of columns) {
      const first = nextSort(NEWEST_FIRST, column);
      const second = nextSort(first, column);
      expect([first, second, nextSort(second, column)]).toEqual([
        { column, reversed: false },
        { column, reversed: true },
        NEWEST_FIRST,
      ]);
    }
    // Last changed is already in its own order, so its first click turns it round.
    const oldest = nextSort(NEWEST_FIRST, "changed");
    expect(oldest).toEqual({ column: "changed", reversed: true });
    expect(nextSort(oldest, "changed")).toEqual(NEWEST_FIRST);
    // Another head starts on its own order, whatever the last one was on.
    expect(nextSort({ column: "name", reversed: true }, "who")).toEqual({
      column: "who",
      reversed: false,
    });
    expect([
      SORT_WORDS.name[0],
      SORT_WORDS.who[0],
      SORT_WORDS.source[0],
      SORT_WORDS.changed[1],
    ]).toEqual(["A → Z", "Widest first", "A → Z", "Oldest first"]);
  });

  function sorted(
    table: TableContents,
    column: SkillSort["column"],
    reversed: boolean,
  ): readonly string[] {
    return names(sortedRows(table, table.rows, { column, reversed }));
  }

  function changed(name: string, minutes: number): ListedSkill {
    return skillWithCopy(TEAM_OWNER, name, {
      places: [WHOLE_ENVIRONMENT],
      changedAt: minutesAgo(minutes),
    });
  }

  it("sorts by name, by source and by time both ways, equal rows newest first and Traycer's, with no time, as the oldest", () => {
    const table = tableIn(
      TEAM_ENVIRONMENT,
      [
        changed("alpha", 20),
        { ...changed("beta", 10), source: REPOSITORY },
        changed("gamma", 5),
        changed("ancient", 60 * 24 * 900),
      ],
      TRAYCER_SKILLS,
    );

    expect(sorted(table, "changed", false)).toEqual([
      "gamma",
      "beta",
      "alpha",
      "ancient",
      "traycer-review",
    ]);
    expect(sorted(table, "changed", true)).toEqual([
      "traycer-review",
      "ancient",
      "alpha",
      "beta",
      "gamma",
    ]);
    expect(sorted(table, "name", false)).toEqual([
      "alpha",
      "ancient",
      "beta",
      "gamma",
      "traycer-review",
    ]);
    expect(sorted(table, "name", true)).toEqual([
      "traycer-review",
      "gamma",
      "beta",
      "ancient",
      "alpha",
    ]);
    // "acme/skills", "Made here", "Traycer".
    expect(sorted(table, "source", false)).toEqual([
      "beta",
      "gamma",
      "alpha",
      "ancient",
      "traycer-review",
    ]);
    expect(sorted(table, "source", true)).toEqual([
      "traycer-review",
      "gamma",
      "alpha",
      "ancient",
      "beta",
    ]);
  });

  it("sorts who gets it by a skill's widest place: Everywhere, the whole environment, tasks, then bots", () => {
    const on = (name: string, minutes: number, places: readonly Place[]) =>
      skillWithCopy(TEAM_OWNER, name, {
        places,
        changedAt: minutesAgo(minutes),
      });
    const table = tableOf([
      on("on-a-bot", 1, [releaseBot]),
      on("on-a-task", 2, [RELEASE_TASK]),
      on("on-the-environment", 3, [WHOLE_ENVIRONMENT]),
      on("on-everywhere", 4, [EVERYWHERE]),
      on("bot-and-environment", 5, [docsBot, WHOLE_ENVIRONMENT]),
      on("bot-and-task", 6, [docsBot, HOTFIX_TASK]),
    ]);

    expect(sorted(table, "who", false)).toEqual([
      "on-everywhere",
      "on-the-environment",
      "bot-and-environment",
      // Tasks by name: Hotfix, then Release 2.1.
      "bot-and-task",
      "on-a-task",
      "on-a-bot",
    ]);
    expect(sorted(table, "who", true)).toEqual([
      "on-a-bot",
      "on-a-task",
      "bot-and-task",
      "on-the-environment",
      "bot-and-environment",
      "on-everywhere",
    ]);
  });
});

describe("a task or bot the person may not open", () => {
  const hiddenTask = (taskId: string): Place => ({
    kind: "factory",
    taskId,
    name: null,
  });

  it("is only A task or A bot, with the plain icon, whatever else its place says", () => {
    const task: SkillPlace = {
      kind: "factory",
      taskId: "task-x",
      name: null,
      taskKind: "factory",
      appearance: { color: "#e5484d" },
    };
    const bot: SkillPlace = {
      kind: "bot",
      taskId: "task-x",
      chatId: "chat-x",
      name: null,
      appearance: { mark: { kind: "mascot", shape: "cat" }, color: "#e5484d" },
      taskName: null,
      taskKind: "task",
      taskAppearance: null,
    };

    expect(placeValue(TEAM_ENVIRONMENT, task)).toMatchObject({
      label: "A task",
      title: "A task",
      mark: { kind: "task" },
    });
    expect(placeValue(TEAM_ENVIRONMENT, bot)).toMatchObject({
      label: "A bot",
      title: "A bot",
      mark: { kind: "hidden-bot" },
    });
  });

  it("marks a named bot with its chat, its saved look and the task its sheet icon is read from", () => {
    const look: SkillPlace = {
      kind: "bot",
      taskId: RELEASE_TASK_ID,
      chatId: "chat-docs",
      name: "Docs bot",
      appearance: { mark: { kind: "mascot", shape: "cat" }, color: "#e5484d" },
      taskName: "Release 2.1",
      taskKind: "task",
      taskAppearance: null,
    };

    expect(placeValue(TEAM_ENVIRONMENT, look).mark).toEqual({
      kind: "bot",
      chatId: "chat-docs",
      appearance: look.appearance,
      taskId: RELEASE_TASK_ID,
    });
  });

  it("is one value for all the hidden tasks, listed last, and a hidden bot of a task the person can open stays under that task", () => {
    const table = tableOf([
      skillOn(TEAM_OWNER, "on-one-hidden-task", [hiddenTask("task-x")]),
      skillOn(TEAM_OWNER, "on-another", [hiddenTask("task-y")]),
      skillOn(TEAM_OWNER, "on-a-hidden-bot", [
        {
          kind: "bot",
          taskId: RELEASE_TASK_ID,
          chatId: "chat-private",
          name: null,
          taskName: "Release 2.1",
        },
      ]),
    ]);

    expect(
      table.values.who.map(({ label, bots }) => [
        label,
        bots.map((bot) => bot.label),
      ]),
    ).toEqual([
      ["All of traycerai", []],
      ["Everywhere", []],
      ["Release 2.1", ["A bot"]],
      ["A task", []],
    ]);
    expect(
      namesLeft(table, "", { who: ticking(table, "who", "A task") }),
    ).toEqual(["on-another", "on-one-hidden-task"]);
  });
});

describe("headings", () => {
  function headings(table: TableContents, column: ValueColumn) {
    return groupedRows(table, table.rows, column, NO_TICKS).map(
      ({ value, how, rows }) => [value.label, how, names(rows)],
    );
  }

  it("heads who gets it with Everywhere last, a task over its bots' skills, and a skill under each of its places", () => {
    const table = tableOf([
      skillOn(TEAM_OWNER, "everywhere", [EVERYWHERE]),
      skillOn(TEAM_OWNER, "whole-env", [WHOLE_ENVIRONMENT]),
      skillOn(TEAM_OWNER, "release-own", [RELEASE_TASK]),
      skillOn(TEAM_OWNER, "two-tasks", [releaseBot, hotfixBot]),
    ]);

    expect(headings(table, "who")).toEqual([
      ["All of traycerai", null, ["whole-env"]],
      ["Hotfix", null, ["two-tasks"]],
      ["Release 2.1", null, ["release-own", "two-tasks"]],
      ["Everywhere", null, ["everywhere"]],
    ]);
  });

  const spread = (): TableContents =>
    tableOf([
      skillOn(TEAM_OWNER, "whole-env", [WHOLE_ENVIRONMENT]),
      skillOn(TEAM_OWNER, "release-own", [RELEASE_TASK]),
      skillOn(TEAM_OWNER, "two-tasks", [releaseBot, hotfixBot]),
    ]);

  it("heads only the ticked places while who gets it has ticks, a task also when only a bot of it is ticked, and every place under no tick there", () => {
    const table = spread();
    const headed = (ticks: Partial<SkillTicks>) => {
      const all = { ...NO_TICKS, ...ticks };
      return groupedRows(
        table,
        matchingRows(table, "", all, null),
        "who",
        all,
      ).map((group) => group.value.label);
    };

    expect(headed({ who: ticking(table, "who", "Release bot") })).toEqual([
      "Release 2.1",
    ]);
    // A skill on a ticked and an unticked place is headed by the ticked one.
    expect(headed({ who: ticking(table, "who", "Hotfix") })).toEqual([
      "Hotfix",
    ]);
    expect(headed({ source: ticking(table, "source", "Made here") })).toEqual([
      "All of traycerai",
      "Hotfix",
      "Release 2.1",
    ]);
  });

  it("lists a skill only under the bots that are ticked, not under a task for another bot of it", () => {
    const table = tableOf([
      skillOn(TEAM_OWNER, "release-bots-own", [releaseBot]),
      skillOn(TEAM_OWNER, "docs-and-hotfix", [docsBot, hotfixBot]),
    ]);
    const who = ticking(table, "who", "Release bot", "Hotfix bot");

    expect(
      groupedRows(table, table.rows, "who", { ...NO_TICKS, who }).map(
        ({ value, rows }) => [value.label, names(rows)],
      ),
    ).toEqual([
      ["Hotfix", ["docs-and-hotfix"]],
      ["Release 2.1", ["release-bots-own"]],
    ]);
  });

  const followed = { kind: "repo", label: "acme/skills", home: "git" } as const;
  const bySourceWorld = (): TableContents =>
    tableIn(
      TEAM_ENVIRONMENT,
      [
        skillOn(TEAM_OWNER, "made-here", [WHOLE_ENVIRONMENT]),
        {
          ...skillOn(TEAM_OWNER, "imported", [WHOLE_ENVIRONMENT]),
          source: REPOSITORY,
        },
        {
          ...skillOn(TEAM_OWNER, "followed", [WHOLE_ENVIRONMENT]),
          source: followed,
        },
        {
          ...skillOn(TEAM_OWNER, "copied", [WHOLE_ENVIRONMENT]),
          source: { kind: "repo", label: "zeta/skills", home: "traycer" },
        },
      ],
      TRAYCER_SKILLS,
    );

  it("heads source by Made here, each repository and Traycer, a repository both followed and imported reading Followed", () => {
    expect(headings(bySourceWorld(), "source")).toEqual([
      ["Made here", null, ["made-here"]],
      ["acme/skills", "Followed", ["imported", "followed"]],
      ["zeta/skills", "Imported", ["copied"]],
      ["Traycer", null, ["traycer-review"]],
    ]);
  });

  it("still calls a repository Followed when a search leaves only its imported skills", () => {
    const table = bySourceWorld();
    const imported = matchingRows(table, "imported", NO_TICKS, null);

    expect(
      groupedRows(table, imported, "source", NO_TICKS).map(({ value, how }) => [
        value.label,
        how,
      ]),
    ).toEqual([["acme/skills", "Followed"]]);
  });

  it("starts a repository's heading folded unless it is ticked, and keeps what Fold all, Open all or a press set", () => {
    const table = bySourceWorld();
    const groups = groupedRows(table, table.rows, "source", NO_TICKS);
    const folded = (folding: Folding, ticks: SkillTicks) =>
      groups
        .filter((group) => isFolded(group, { folding, ticks }))
        .map((group) => group.value.label);

    expect(folded(AS_GROUPED, NO_TICKS)).toEqual([
      "acme/skills",
      "zeta/skills",
    ]);
    expect(
      folded(AS_GROUPED, {
        ...NO_TICKS,
        source: ticking(table, "source", "acme/skills"),
      }),
    ).toEqual(["zeta/skills"]);
    expect(folded(ALL_OPEN, NO_TICKS)).toEqual([]);
    expect(folded(ALL_FOLDED, NO_TICKS)).toHaveLength(groups.length);
    const onePressed: Folding = {
      every: "folded",
      pressed: new Map([[valueOf(table, "source", "zeta/skills").key, "open"]]),
    };
    expect(folded(onePressed, NO_TICKS)).toEqual([
      "Made here",
      "acme/skills",
      "Traycer",
    ]);
  });
});

describe("Personal", () => {
  it("says All of Personal for its own, and names the team of a skill that reaches it as its source, also one from a repository", () => {
    const table = tableIn(
      PERSONAL_ENVIRONMENT,
      [
        skillOn(PERSONAL_OWNER, "my-notes", [WHOLE_ENVIRONMENT]),
        {
          ...skillOn(TEAM_OWNER, "from-the-team", [EVERYWHERE]),
          source: REPOSITORY,
        },
      ],
      TRAYCER_SKILLS,
    );

    expect(table.values.who.map((value) => value.label)).toEqual([
      "All of Personal",
      "Everywhere",
    ]);
    expect(table.values.source.map((value) => value.label)).toEqual([
      "Made here",
      "traycerai",
      "Traycer",
    ]);
    expect(
      namesLeft(table, "", {
        source: ticking(table, "source", "traycerai"),
      }),
    ).toEqual(["from-the-team"]);
  });
});

describe("the list opened from a bot's Browse", () => {
  it("ticks what reaches the bot, also a task and a bot no skill is set on, with no search or grouping", () => {
    const view = viewForBot(RELEASE_BOT_PICK);
    const skills = [
      skillOn(TEAM_OWNER, "whole-env", [WHOLE_ENVIRONMENT]),
      skillOn(TEAM_OWNER, "everywhere", [EVERYWHERE]),
      skillOn(TEAM_OWNER, "docs-only", [docsBot]),
      skillOn(TEAM_OWNER, "triage", [hotfixBot]),
    ];
    const { rows, environment } = tableOf(skills);
    const table = tableContents(environment, rows, view.openedFor?.bot ?? null);
    const ticks = ticksInTable(table, view.ticks);

    expect(namesLeft(table, view.search, ticks)).toEqual([
      "everywhere",
      "whole-env",
    ]);
    expect(tickedNames(table.values.who, ticks.who)).toEqual([
      "All of traycerai",
      "Everywhere",
      "Release 2.1",
      "Release bot",
    ]);
    // The task's other bot stays unticked, so the task reads partly ticked.
    expect(tickState(valueOf(table, "who", "Release 2.1"), ticks.who)).toBe(
      "mixed",
    );
    expect([view.search, view.groupBy]).toEqual(["", null]);
  });

  it("leaves the task's own skills in and another bot's out", () => {
    const view = viewForBot(RELEASE_BOT_PICK);
    const { rows, environment } = tableOf([
      skillOn(TEAM_OWNER, "release-own", [RELEASE_TASK]),
      skillOn(TEAM_OWNER, "bots-own", [releaseBot]),
      skillOn(TEAM_OWNER, "docs-only", [docsBot]),
    ]);
    const table = tableContents(environment, rows, view.openedFor?.bot ?? null);

    expect(namesLeft(table, "", view.ticks)).toEqual([
      "bots-own",
      "release-own",
    ]);
  });
});

describe("a skill the bot does not use", () => {
  const bot = viewForBot(RELEASE_BOT_PICK).openedFor?.bot;

  /** Each row's skill as "id" or "id, not in use for <the id used>". */
  function marked(
    skills: readonly ListedSkill[],
    traycerSkills: readonly TraycerSkill[],
  ): readonly string[] {
    if (bot === undefined) throw new Error("the view names no bot");
    const { rows } = tableIn(TEAM_ENVIRONMENT, skills, traycerSkills);
    return markedForBot(bot, rows)
      .map((row) =>
        row.notInUse === null
          ? row.key
          : `${row.key}, not in use for ${row.notInUse.usedInstead?.skillId ?? "Traycer's"}`,
      )
      .toSorted();
  }

  /** Skills that share one name, so that the bot gets only one. */
  const named = (id: string, places: readonly Place[]) =>
    skillWithCopy(TEAM_OWNER, id, { name: "review", places });

  it("is every one of a name but the nearest: its own, then its task's, the environment's, Everywhere's and last Traycer's, as the store decides it", () => {
    const own = named("own", [releaseBot]);
    const tasks = named("tasks", [RELEASE_TASK]);
    const environments = named("environments", [WHOLE_ENVIRONMENT]);
    const everywhere = named("everywhere", [EVERYWHERE]);

    expect(marked([everywhere, environments, tasks, own], [])).toEqual([
      "environments, not in use for own",
      "everywhere, not in use for own",
      "own",
      "tasks, not in use for own",
    ]);
    expect(marked([everywhere, environments, tasks], [])).toEqual([
      "environments, not in use for tasks",
      "everywhere, not in use for tasks",
      "tasks",
    ]);
    const traycers = [traycerSkill({ name: "review" })];
    expect(marked([everywhere, environments], traycers)).toEqual([
      "environments",
      "everywhere, not in use for environments",
      "traycer:review, not in use for environments",
    ]);
    expect(marked([everywhere], traycers)).toEqual([
      "everywhere",
      "traycer:review, not in use for everywhere",
    ]);
    // A bot's own copy of one of Traycer's replaces it.
    expect(marked([own], traycers)).toEqual([
      "own",
      "traycer:review, not in use for own",
    ]);
  });

  it("is the higher id of two equally near, and never one that does not reach the bot", () => {
    expect(
      marked(
        [
          named("b-second", [WHOLE_ENVIRONMENT]),
          named("a-first", [WHOLE_ENVIRONMENT]),
          named("docs-bots", [docsBot]),
        ],
        [],
      ),
    ).toEqual(["a-first", "b-second, not in use for a-first", "docs-bots"]);
  });
});

describe("the search of the who gets it list", () => {
  function withTasksAndBots(count: number): TableContents {
    return tableOf(
      Array.from({ length: count }, (_, index) =>
        skillOn(TEAM_OWNER, `skill-${index}`, [
          {
            kind: "factory",
            taskId: `task-${index}`,
            name: `Task ${index}`,
          },
        ]),
      ),
    );
  }

  it("is offered only past ten tasks and bots together", () => {
    expect(offersSearch(withTasksAndBots(10).values.who)).toBe(false);
    expect(offersSearch(withTasksAndBots(11).values.who)).toBe(true);
  });

  it("keeps a task open for a bot of it that matches, and finds nothing for words nothing has", () => {
    const { values } = tableOf([
      skillOn(TEAM_OWNER, "steps", [releaseBot, docsBot, hotfixBot]),
    ]);
    const found = (search: string) =>
      searchedValues(values.who, search).map(({ value, bots, opened }) => [
        value.label,
        bots.map((bot) => bot.label),
        opened,
      ]);

    expect(found("DOCS")).toEqual([["Release 2.1", ["Docs bot"], true]]);
    expect(found("hotfix")).toEqual([["Hotfix", ["Hotfix bot"], true]]);
    expect(found("release 2")).toEqual([
      ["Release 2.1", ["Docs bot", "Release bot"], false],
    ]);
    expect(found("no such")).toEqual([]);
  });
});
