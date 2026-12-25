import { expect, it } from "vitest";
import type { WaitingRow } from "@/components/settings/skill-store/skill-list-model";
import {
  skillListSchema,
  type ListedSkill,
  type WaitingChange,
} from "@/lib/skill-store/skill-store-answers";
import { bulkQuestion, bulkSettlement, waitingSignature } from "../bulk";

const TEAM = { kind: "team", name: "Acme" };

const AGENT = {
  person: null,
  bot: { name: "Scribe", appearance: null },
  source: null,
};

interface SentChange {
  readonly version: string;
  readonly environment: typeof TEAM;
  readonly gone: boolean;
  readonly name: string;
  readonly by: {
    readonly person: null;
    readonly bot: typeof AGENT.bot | null;
    readonly source: string | null;
  };
  readonly reason: string;
  readonly at: number;
}

function change(version: string, source: string | null): SentChange {
  return {
    version,
    environment: TEAM,
    gone: false,
    name: "waiting",
    by: source === null ? AGENT : { person: null, bot: null, source },
    reason: "Tightened the steps.",
    at: 1,
  };
}

interface Fields {
  readonly customized: boolean;
  readonly isNew: boolean;
  readonly mode: "self_evolving" | "frozen";
}

const PLAIN: Fields = {
  customized: false,
  isNew: false,
  mode: "self_evolving",
};

function row(
  name: string,
  waiting: readonly SentChange[],
  fields: Fields,
): WaitingRow {
  const skill: ListedSkill = skillListSchema.shape.skills.element.parse({
    skillId: name,
    owner: TEAM,
    mode: fields.mode,
    reviewer: true,
    shared: fields.isNew ? null : `${name}-v1`,
    source: fields.customized
      ? { kind: "repo", label: "acme/skills", customized: true }
      : null,
    inUse: fields.isNew
      ? null
      : {
          version: `${name}-v1`,
          name,
          description: null,
          places: [{ kind: "environment" }],
          changedAt: 1,
        },
    waiting: waiting.map((each) => ({ ...each, name })),
  });
  const [first, ...rest]: readonly WaitingChange[] = skill.waiting;
  return {
    skill,
    changes: [first, ...rest],
    descriptionLine: "",
    places: [],
    oldestAt: 1,
    latestAt: 1,
  };
}

const triage = row("triage", [change("t1", null)], PLAIN);
const deploy = row("deploy", [change("d1", null)], { ...PLAIN, isNew: true });
const notes = row("notes", [change("n1", "acme/skills")], {
  ...PLAIN,
  customized: true,
});
const review = row(
  "review",
  [change("r1", null), change("r2", "acme/skills")],
  PLAIN,
);
const release = row(
  "release",
  [change("s1", null), change("s2", null), change("s3", null)],
  PLAIN,
);

const REPLACES_TEAM =
  "notes (Customized): Accepting replaces your team's edits with acme/skills's version.";
const BOTH_WAITING =
  "review: Both Scribe's change and acme/skills's update are waiting. Choose one before settling.";

it("accepts without asking when nothing competes and nobody's edits are replaced", () => {
  const editedByAgent = row("edited", [change("e1", null)], {
    ...PLAIN,
    customized: true,
  });
  const update = row("update", [change("u1", "acme/skills")], PLAIN);

  expect(
    bulkQuestion("accept", [triage, deploy, editedByAgent, update], false),
  ).toBeNull();
});

it("names whose edits a repository's update replaces", () => {
  expect(bulkQuestion("accept", [notes], true)).toEqual({
    title: "Accept 1 selected change?",
    message:
      "notes (Customized): Accepting replaces your edits with acme/skills's version.",
    action: "Replace & accept",
    targets: [notes],
  });
  expect(bulkQuestion("accept", [notes, triage], false)).toEqual({
    title: "Accept 2 selected changes?",
    message: `${REPLACES_TEAM}\n\nAlso accepting: triage (change).`,
    action: "Replace & accept all 2",
    targets: [notes, triage],
  });
});

it("accepts the single changes and skips the competing skill", () => {
  expect(bulkQuestion("accept", [deploy, review, triage], false)).toEqual({
    title: "Accept selected changes?",
    message: `${BOTH_WAITING}\n\nReady to accept now: deploy (new skill) and triage (change).`,
    action: "Accept 2, skip 1",
    targets: [deploy, triage],
  });
});

it("says it replaces edits while skipping a competing skill", () => {
  expect(bulkQuestion("accept", [review, notes], false)).toEqual({
    title: "Accept selected changes?",
    message: `${BOTH_WAITING}\n\n${REPLACES_TEAM}\n\nReady to accept now: notes (update from acme/skills).`,
    action: "Replace & accept 1, skip 1",
    targets: [notes],
  });
});

it("offers no accept when every picked skill has competing changes", () => {
  expect(bulkQuestion("accept", [review, release], false)).toEqual({
    title: "Accept selected changes?",
    message: `${BOTH_WAITING}\n\nrelease: 3 competing changes are waiting on this skill. Choose one before settling.`,
    action: null,
    targets: [],
  });
});

it("declines without asking when nothing competes", () => {
  expect(bulkQuestion("decline", [triage, deploy, notes], false)).toBeNull();
});

it("offers to decline both when two changes wait in total", () => {
  expect(bulkQuestion("decline", [review], false)).toEqual({
    title: "Decline selected changes?",
    message:
      "review: Declining drops both Scribe's change and acme/skills's update.",
    action: "Decline both",
    targets: [review],
  });
});

it("counts every waiting change a bulk decline drops", () => {
  expect(bulkQuestion("decline", [release, triage], false)).toEqual({
    title: "Decline selected changes?",
    message:
      "release: Declining drops all 3 waiting changes on this skill.\n\nAlso declining: triage (change).",
    action: "Decline all 4",
    targets: [release, triage],
  });
});

it("sends a mode only for a skill that is new", () => {
  const added = row("added", [change("a1", null)], {
    ...PLAIN,
    isNew: true,
    mode: "frozen",
  });

  expect(
    bulkSettlement("accept", [deploy, added, triage], "supervised"),
  ).toEqual({
    choice: "accept",
    targets: [
      { skill: deploy.skill, change: deploy.changes[0], mode: "supervised" },
      { skill: added.skill, change: added.changes[0], mode: "frozen" },
      { skill: triage.skill, change: triage.changes[0], mode: null },
    ],
  });
});

it("declines by skill", () => {
  expect(bulkSettlement("decline", [review, triage], "supervised")).toEqual({
    choice: "decline",
    skills: [review.skill, triage.skill],
  });
});

it("changes a row's signature when what waits on the skill changes", () => {
  const before = waitingSignature(triage);
  const another = row(
    "triage",
    [change("t1", null), change("t2", null)],
    PLAIN,
  );
  const movedOn: WaitingRow = {
    ...triage,
    skill: { ...triage.skill, shared: "triage-v2" },
  };

  expect(waitingSignature(another)).not.toBe(before);
  expect(waitingSignature(movedOn)).not.toBe(before);
});
