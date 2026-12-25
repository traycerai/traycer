import { PERSONAL_CONFIGURATION_ID } from "@/lib/settings-environment-pages";
import {
  skillActivitySchema,
  skillListSchema,
} from "@/lib/skill-store/skill-store-answers";
import { expect, it } from "vitest";
import {
  seenMoves,
  skillNotices,
  skillsWaiting,
  type SkillNotice,
  type SkillPlace,
} from "../derive";

const owner = { kind: "team", name: "Alpha", environmentId: "team" };
const by = { person: "Sam", bot: null };

function skill(skillId: string, at: number, reviewer: boolean) {
  return {
    skillId,
    owner,
    mode: "supervised",
    reviewer,
    shared: null,
    inUse: null,
    waiting: [
      {
        version: `${skillId}-v1`,
        environment: owner,
        gone: false,
        name: `Skill ${skillId}`,
        by,
        reason: "Tidied",
        at,
      },
    ],
  };
}

function changed(skillId: string, at: number) {
  return {
    skillId,
    name: `Skill ${skillId}`,
    owner,
    now: "v2",
    places: [],
    changes: [
      {
        before: "v1",
        at,
        change: { kind: "created" },
        by,
        mine: false,
        told: true,
      },
    ],
  };
}

function place(
  id: string,
  contents: {
    readonly waiting: readonly ReturnType<typeof skill>[];
    readonly changes: readonly ReturnType<typeof changed>[];
    readonly seenUpTo: number | null;
  },
): SkillPlace {
  return {
    configurationId: id,
    environmentId: id,
    environmentName: id,
    list: skillListSchema.parse({
      newSkillsMode: "supervised",
      skills: contents.waiting,
    }),
    activity: skillActivitySchema.parse({
      readAt: 1_000,
      seenUpTo: contents.seenUpTo,
      skills: contents.changes,
    }),
  };
}

const none = { waiting: [], changes: [], seenUpTo: null };

it("lists only the skills this person reviews", () => {
  const notices = skillNotices([
    place("team", {
      ...none,
      waiting: [skill("mine", 10, true), skill("theirs", 20, false)],
    }),
  ]);
  expect(notices.map((notice) => notice.title)).toEqual(["Skill mine"]);
});

it("lists a team's change once, as the team's, when Personal lists it too", () => {
  const waiting = [skill("a", 10, true)];
  const notices = skillNotices([
    place(PERSONAL_CONFIGURATION_ID, { ...none, waiting }),
    place("team", { ...none, waiting }),
  ]);
  expect(notices.map((notice) => notice.environmentId)).toEqual(["team"]);
});

it("counts each waiting skill once, in the team it belongs to", () => {
  const competing = skill("a", 10, true);
  const [first] = competing.waiting;
  const waiting = [
    { ...competing, waiting: [first, { ...first, version: "a-v2" }] },
    skill("b", 20, true),
    skill("theirs", 30, false),
  ];
  expect(
    skillsWaiting([
      place(PERSONAL_CONFIGURATION_ID, { ...none, waiting }),
      place("team", { ...none, waiting }),
      place("quiet", none),
    ]),
  ).toEqual(new Map([["team", 2]]));
});

it("gathers two waiting skills of one team into a row and leaves a single one its own", () => {
  const notices = skillNotices([
    place("team", {
      ...none,
      waiting: [skill("a", 10, true), skill("b", 20, true)],
    }),
    place("other", { ...none, waiting: [skill("c", 15, true)] }),
  ]);
  expect(
    notices.map(({ title, createdAt, opens }) => [title, createdAt, opens]),
  ).toEqual([
    ["2 skills waiting for approval", 20, { kind: "needs approval" }],
    ["Skill c", 15, { kind: "review", skillId: "c", version: "c-v1" }],
  ]);
});

it.each([
  [100, 100],
  [101, null],
])("reads a waiting row from %i against a seen moment of 100", (at, readAt) => {
  const [notice] = skillNotices([
    place("team", {
      ...none,
      waiting: [skill("a", at, true)],
      seenUpTo: 100,
    }),
  ]);
  expect(notice.readAt).toBe(readAt);
});

it("leaves everything unread where the person never looked", () => {
  const notices = skillNotices([
    place("team", {
      ...none,
      waiting: [skill("a", 10, true)],
      changes: [changed("b", 20)],
    }),
  ]);
  expect(notices.map((notice) => notice.readAt)).toEqual([null, null]);
});

it("never marks a change line read", () => {
  const [line] = skillNotices([
    place("team", { ...none, changes: [changed("a", 10)], seenUpTo: 500 }),
  ]);
  expect(line).toMatchObject({
    severity: "info",
    createdAt: 10,
    readAt: null,
  });
});

it("moves each place to its newest unread notice", () => {
  const notice = (
    environmentId: string,
    createdAt: number,
    readAt: number | null,
  ): SkillNotice => ({
    feedId: `${environmentId}:${createdAt}`,
    createdAt,
    readAt,
    severity: "info",
    category: "collaboration",
    environmentId,
    title: "Skill",
    detail: null,
    opens: { kind: "activity" },
  });
  expect(
    seenMoves([
      notice("team", 30, null),
      notice("team", 20, null),
      notice("team", 90, 100),
      notice("other", 5, null),
      notice("seen", 5, 6),
    ]),
  ).toEqual(
    new Map([
      ["team", 30],
      ["other", 5],
    ]),
  );
});
