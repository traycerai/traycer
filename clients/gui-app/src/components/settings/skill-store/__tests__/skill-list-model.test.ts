import {
  QueryClient,
  queryOptions,
  type QueryState,
} from "@tanstack/react-query";
import { describe, expect, it } from "vitest";
import {
  deletedSkillsSchema,
  skillListSchema,
  skillName,
  type SkillList,
  type TraycerSkill,
} from "@/lib/skill-store/skill-store-answers";
import type { SkillsPickEnvironment } from "@/lib/skill-store/skills-pick";
import {
  listRows,
  orderedWaitingChanges,
  skillListsForActions,
  waitingRows,
  type WaitingRow,
} from "../skill-list-model";
import {
  EVERYWHERE,
  HOTFIX_BOT,
  PERSONAL_ENVIRONMENT,
  PERSONAL_OWNER,
  RELEASE_BOT,
  RELEASE_TASK,
  TEAM_ENVIRONMENT,
  TEAM_OWNER,
  TRAYCER_SKILLS,
  WHOLE_ENVIRONMENT,
  newSkillWaiting,
  skillOn,
  skillWithCopy,
  withWaiting,
} from "./skill-list-world";
import {
  byBot,
  bySource,
  deletedSkill,
  listedSkill,
  minutesAgo,
  traycerSkill,
  waitingChange,
  type ListedSkill,
} from "./skill-store-test-support";

/** The environment's list as the app reads it, once parsed. */
function answered(
  skills: readonly ListedSkill[],
  traycerSkills: readonly TraycerSkill[],
): SkillList {
  return skillListSchema.parse({
    reviewer: true,
    newSkillsMode: "self_evolving",
    skills,
    traycerSkills,
  });
}

describe("what the list's rows are", () => {
  it("are one for each skill in use, however many places it is on, and none for a skill that only waits", () => {
    const rows = listRows(
      TEAM_ENVIRONMENT,
      answered(
        [
          skillOn(TEAM_OWNER, "on-two-bots", [RELEASE_BOT, HOTFIX_BOT]),
          newSkillWaiting("not-yet", [WHOLE_ENVIRONMENT], 5),
        ],
        [],
      ),
    );

    expect(rows.map((row) => row.name)).toEqual(["on-two-bots"]);
  });

  it("lists Traycer's skills, those that are off too, each opening as Traycer's", () => {
    const rows = listRows(
      TEAM_ENVIRONMENT,
      answered(
        [],
        [
          traycerSkill({ name: "traycer-debate" }),
          traycerSkill({
            name: "traycer-execute",
            off: { by: "Dana", at: minutesAgo(10) },
          }),
        ],
      ),
    );

    expect(rows.map((row) => [row.name, row.off?.by, row.opens])).toEqual([
      [
        "traycer-debate",
        undefined,
        { kind: "traycer-skill", name: "traycer-debate" },
      ],
      [
        "traycer-execute",
        "Dana",
        { kind: "traycer-skill", name: "traycer-execute" },
      ],
    ]);
  });
});

describe("what Needs approval holds", () => {
  function rowsOf(
    environment: SkillsPickEnvironment,
    skills: readonly ListedSkill[],
  ): readonly WaitingRow[] {
    return waitingRows(environment, answered(skills, TRAYCER_SKILLS).skills);
  }

  /** Each row as "skill:[v1,v2]", the newest first. */
  function rowsSummary(
    environment: SkillsPickEnvironment,
    skills: readonly ListedSkill[],
  ): string[] {
    return rowsOf(environment, skills).map(
      (row) =>
        `${skillName(row.skill)}:${row.changes.map((c) => c.version).join(",")}`,
    );
  }

  it("lists every skill of the environment with a change waiting, a new one and a removed one whose restore waits included, whichever tasks and bots they are for", () => {
    expect(
      rowsSummary(TEAM_ENVIRONMENT, [
        withWaiting(
          skillOn(TEAM_OWNER, "review-steps", [RELEASE_BOT]),
          "w-steps",
          20,
        ),
        withWaiting(
          skillOn(TEAM_OWNER, "triage", [HOTFIX_BOT]),
          "w-triage",
          30,
        ),
        withWaiting(
          skillOn(TEAM_OWNER, "style-guide", [WHOLE_ENVIRONMENT]),
          "w-style",
          40,
        ),
        skillOn(TEAM_OWNER, "nothing-waits", [WHOLE_ENVIRONMENT]),
        newSkillWaiting("new-for-hotfix-bot", [HOTFIX_BOT], 45),
        // A removed skill a member restored: nothing in use, shared before.
        {
          ...newSkillWaiting("restored", [RELEASE_TASK], 50),
          shared: "restored-v1",
        },
      ]),
    ).toEqual([
      "review-steps:w-steps",
      "triage:w-triage",
      "style-guide:w-style",
      "new-for-hotfix-bot:new-for-hotfix-bot-w",
      "restored:restored-w",
    ]);
  });

  it("collapses multiple waiting versions on one skill into one row ordered newest first and orders rows of the same moment by skill id", () => {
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
      rowsSummary(TEAM_ENVIRONMENT, [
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
    const [skill] = answered(
      [
        {
          ...skillOn(TEAM_OWNER, "deploy-checklist", [WHOLE_ENVIRONMENT]),
          waiting: [
            waitingChange({
              version: "v-source-tie",
              by: bySource("acme/skills"),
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
      ],
      [],
    ).skills;

    expect(
      orderedWaitingChanges(skill.waiting).map((change) => change.version),
    ).toEqual(["v-bot-tie", "v-source-tie", "v-older"]);
  });

  it("carries a new skill's waiting description, collapses multiline descriptions, and is as old as the newest change", () => {
    const olderAt = minutesAgo(180);
    const newerAt = minutesAgo(25);
    const [rowCompeting, rowNew] = rowsOf(TEAM_ENVIRONMENT, [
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
        ...skillWithCopy(TEAM_OWNER, "deploy-checks", {
          places: [WHOLE_ENVIRONMENT],
          description: "The team's text.",
        }),
        waiting: [
          waitingChange({
            version: "w-source",
            name: "deploy-checks",
            by: bySource("acme/skills"),
            at: olderAt + 1000,
          }),
          waitingChange({
            version: "w-bot",
            name: "deploy-checks",
            by: byBot("Release bot"),
            at: newerAt,
          }),
        ],
      },
    ]);

    expect(rowNew.descriptionLine).toBe("First line second line");
    expect(rowNew.places).toEqual([
      {
        ...RELEASE_BOT,
        taskName: null,
        taskKind: "task",
        taskAppearance: null,
        appearance: null,
      },
    ]);
    expect(rowCompeting.descriptionLine).toBe("The team's text.");
    expect(rowCompeting.latestAt).toBe(newerAt);
    expect(rowCompeting.changes.map((c) => c.version)).toEqual([
      "w-bot",
      "w-source",
    ]);
  });

  it("leaves a change to a team's skill out of Personal, which the team decides", () => {
    expect(
      rowsSummary(PERSONAL_ENVIRONMENT, [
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
});

describe("who a deleted skill's Restore is for", () => {
  /** A read of `answer` in the query cache: `state` is how that holds it now, and `ended` when it is over. */
  function startRead<T>(answer: Promise<T>): {
    readonly state: () => QueryState<T> | undefined;
    readonly ended: Promise<void>;
  } {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const read = queryOptions({ queryKey: ["read"], queryFn: () => answer });
    return {
      ended: client.prefetchQuery(read),
      state: () => client.getQueryState(read.queryKey),
    };
  }

  async function readOf<T>(
    answer: Promise<T>,
  ): Promise<QueryState<T> | undefined> {
    const { state, ended } = startRead(answer);
    await ended;
    return state();
  }

  it("is nobody's until the list has answered, an admin's while the list can't be read, and then what the list says", async () => {
    const deleted = await readOf(
      Promise.resolve(
        deletedSkillsSchema.parse({
          skills: [deletedSkill({ skillId: "gone" })],
        }).skills,
      ),
    );
    const listed = (reviewer: boolean): Promise<SkillList> =>
      Promise.resolve({ ...answered([], []), reviewer });
    const lists = [
      startRead(new Promise<SkillList>(() => undefined)).state(),
      await readOf(Promise.reject<SkillList>(new Error("unreachable"))),
      await readOf(listed(true)),
      await readOf(listed(false)),
    ];

    expect(
      lists.map((list) =>
        skillListsForActions(list, deleted).deletedRows?.map(
          (row) => row.admin,
        ),
      ),
    ).toEqual([[null], [true], [true], [false]]);
  });
});
