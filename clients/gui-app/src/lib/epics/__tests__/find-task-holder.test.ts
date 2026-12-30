import { describe, expect, it } from "vitest";
import {
  findTaskHolder,
  type AskedComputer,
  type TaskHolderAnswer,
  type TaskHolderAnswers,
  type TaskHolderOutcome,
} from "@/lib/epics/find-task-holder";

function computer(
  hostId: string,
  answer: TaskHolderAnswer | null,
): AskedComputer {
  return { hostId, name: hostId, team: false, reachable: true, answer };
}

function cloud(answer: TaskHolderAnswer | null): TaskHolderAnswers["cloud"] {
  return { hostId: "pool", answer, refused: false };
}

function answers(patch: Partial<TaskHolderAnswers>): TaskHolderAnswers {
  return {
    cloud: cloud("absent"),
    computers: [],
    computersComplete: true,
    listed: [],
    over: true,
    ...patch,
  };
}

const noAccess: TaskHolderOutcome = { kind: "no-access", denied: false };
const denied: TaskHolderOutcome = { kind: "no-access", denied: true };
const open = (hostId: string): TaskHolderOutcome => ({ kind: "open", hostId });
const notFound = (...computers: string[]): TaskHolderOutcome => ({
  kind: "not-found",
  computers,
});

describe("findTaskHolder", () => {
  it.each<[string, Partial<TaskHolderAnswers>, TaskHolderOutcome | null]>([
    [
      "a computer that keeps it wins over the cloud's earlier denial",
      {
        cloud: cloud("denied"),
        computers: [computer("laptop", "lives-here")],
        over: false,
      },
      open("laptop"),
    ],
    ["the cloud has it", { cloud: cloud("found"), over: false }, open("pool")],
    [
      "the cloud has it and already refused to open it",
      { cloud: { hostId: "pool", answer: "found", refused: true } },
      notFound(),
    ],
    [
      "no cloud, and an own computer has it",
      { cloud: null, computers: [computer("desk", "found")], over: false },
      open("desk"),
    ],
    [
      "the cloud knows it and lists an own computer that is on",
      {
        cloud: { hostId: "pool", answer: "found", refused: true },
        computers: [computer("desk", "found")],
        listed: [{ hostId: "desk", name: "desk" }],
      },
      open("desk"),
    ],
    ["the cloud denies it", { cloud: cloud("denied") }, denied],
    [
      "a computer's cached cloud row cannot override a denial",
      { cloud: cloud("denied"), computers: [computer("desk", "found")] },
      denied,
    ],
    [
      "an own computer denies it",
      { computers: [computer("desk", "denied")] },
      denied,
    ],
    [
      "a team computer's denial says nothing about the person",
      {
        cloud: cloud("unanswered"),
        computers: [{ ...computer("shared", "denied"), team: true }],
      },
      notFound(),
    ],
    [
      "everyone was asked and nobody has it",
      { computers: [computer("desk", "absent")] },
      noAccess,
    ],
    ["no computers at all and the cloud does not know it", {}, noAccess],
    ["no cloud and no computers", { cloud: null }, notFound()],
    [
      "a computer that never answers is named",
      { computers: [computer("desk", null), computer("old", "absent")] },
      notFound("desk"),
    ],
    [
      "one 'not there' while another computer is still thinking",
      {
        computers: [computer("desk", null), computer("old", "absent")],
        over: false,
      },
      null,
    ],
    [
      "the computer list is still loading or failed",
      {
        computers: [computer("desk", "absent")],
        computersComplete: false,
      },
      notFound(),
    ],
  ])("%s", (_case, patch, outcome) => {
    expect(findTaskHolder(answers(patch))).toEqual(outcome);
  });
});
