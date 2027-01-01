import { describe, expect, it } from "vitest";
import {
  buildMoveOverview,
  INITIAL_MOVE_CHOICES,
  type MoveInputs,
} from "../task-move-facts";
import { moveSteps, pickCopies } from "../task-move-questions";
import { INPUTS } from "./task-move-fixtures";

describe("move questions", () => {
  it.each([
    ["all online", { sources: INPUTS.sources.slice(0, 1) }, [], []],
    ["team", { direction: "team-to-team" }, [], ["c-pool"]],
    [
      "two offline",
      {
        sources: INPUTS.sources.map(({ hostId, label }) => ({
          hostId,
          label,
          state: "off" as const,
        })),
      },
      ["MacBook Pro", "Mac mini"],
      ["c-api", "c-notes", "c-pool"],
    ],
    [
      "worker offline",
      {
        chats: INPUTS.chats.map((chat) =>
          chat.chatId === "c-pool" ? { ...chat, parentChatId: "c-api" } : chat,
        ),
      },
      ["Mac mini"],
      ["c-api"],
    ],
  ] as const)("builds the plan for %s", (_name, changes, computers, copies) => {
    const inputs: MoveInputs = { ...INPUTS, ...changes };
    const initial = moveSteps(buildMoveOverview(inputs, INITIAL_MOVE_CHOICES));
    expect(
      initial.kind === "offline"
        ? initial.computers.map((computer) => computer.name)
        : [],
    ).toEqual(computers);
    let choices = INITIAL_MOVE_CHOICES;
    if (initial.kind === "offline") {
      expect(initial.next).toBeNull();
      for (const { bots } of initial.computers)
        choices = pickCopies(bots, "sync")(choices);
      const picked = moveSteps(buildMoveOverview(inputs, choices));
      if (picked.kind !== "offline" || !picked.next)
        throw new Error("Expected Continue");
      choices = picked.next(choices);
    }
    const review = buildMoveOverview(inputs, choices);
    expect(moveSteps(review)).toMatchObject({
      kind: "review",
      label: computers.length ? "Last step" : null,
    });
    expect(review.ready.plan).toEqual({
      to: { kind: "team", environmentId: "env-acme" },
      targetHostId: "host-box",
      privateChatIds: [],
      leaveChatIds: [],
      cloudCopyChatIds: copies,
    });
  });
});

it.each([true, false])(
  "keeps a private bot private when its computer returns (Continue %s)",
  (submitted) => {
    const bot = INPUTS.chats[3];
    const inputs = {
      ...INPUTS,
      chats: [{ ...bot, hostId: INPUTS.chats[2].hostId }],
    };
    const choices = {
      ...INITIAL_MOVE_CHOICES,
      privateTicked: new Set([bot.chatId]),
    };
    const step = moveSteps(buildMoveOverview(inputs, choices));
    if (step.kind !== "offline")
      throw new Error("Expected the offline question");
    let picked = pickCopies(step.computers[0].bots, "leave")(choices);
    const pending = moveSteps(buildMoveOverview(inputs, picked));
    if (pending.kind !== "offline" || !pending.next)
      throw new Error("Expected Continue");
    if (submitted) {
      picked = pending.next(picked);
      expect(picked.privateTicked.has(bot.chatId)).toBe(false);
      expect(buildMoveOverview(inputs, picked).ready.plan).toMatchObject({
        privateChatIds: [],
        leaveChatIds: [],
      });
    }
    const online = buildMoveOverview({ ...inputs, sources: [] }, picked);
    expect(online.ready.plan).toMatchObject({
      privateChatIds: [],
      leaveChatIds: [],
    });
  },
);

it("asks afresh when the copy becomes available without going Back", () => {
  if (!INPUTS.preview) throw new Error("Expected preview");
  const inputs = { ...INPUTS, chats: [INPUTS.chats[2]] };
  const missing: MoveInputs = {
    ...inputs,
    preview: {
      ...INPUTS.preview,
      blockingChats: [{ chatId: "c-pool", reason: "no-synced-copy" }],
    },
  };
  const step = moveSteps(buildMoveOverview(missing, INITIAL_MOVE_CHOICES));
  if (step.kind !== "offline" || !step.next)
    throw new Error("Expected forced stay");
  const picked = step.next(INITIAL_MOVE_CHOICES);
  const facts = buildMoveOverview(missing, picked);
  expect(facts.ready.plan?.leaveChatIds).toEqual(["c-pool"]);
  const available = buildMoveOverview(inputs, picked);
  expect(available.trees[0].offline?.pick).toBeNull();
  const again = moveSteps(available);
  if (again.kind !== "offline") throw new Error("Expected another question");
  expect(again.next).toBeNull();
  const sync = pickCopies(again.computers[0].bots, "sync")(picked);
  const answered = moveSteps(buildMoveOverview(inputs, sync));
  if (answered.kind !== "offline" || !answered.next)
    throw new Error("Expected Continue");
  expect(
    buildMoveOverview(inputs, answered.next(sync)).ready.plan,
  ).toMatchObject({
    cloudCopyChatIds: ["c-pool"],
    leaveChatIds: [],
  });
});
