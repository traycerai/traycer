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
