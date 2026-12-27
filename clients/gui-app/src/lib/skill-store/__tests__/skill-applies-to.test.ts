import { describe, expect, it } from "vitest";
import {
  consequenceLine,
  createPlaces,
  type AppliesTo,
} from "../skill-applies-to";
import type { TaskOrBotPlace } from "../skill-store-words";

// The picker's page tests press the moves a person makes. Here are the other
// moves, and the places of a new skill that no page test sends.

function bot(
  taskId: string,
  chatId: string,
  name: string | null,
): TaskOrBotPlace {
  return {
    kind: "bot",
    taskId,
    taskName: null,
    taskKind: "task",
    taskAppearance: null,
    chatId,
    name,
    appearance: null,
  };
}

function task(taskId: string, name: string | null): TaskOrBotPlace {
  return {
    kind: "factory",
    taskId,
    name,
    taskKind: "task",
    appearance: null,
  };
}

const ROADMAP = task("task-roadmap", "Roadmap");
const PLANNER = bot("task-roadmap", "chat-planner", "Planner");
const BUILDER = bot("task-roadmap", "chat-builder", "Builder");
const RELEASE_BOT = bot("task-release", "chat-release", "Release bot");
const REVIEW_BOT = bot("task-review", "chat-review", "Review bot");
const HIDDEN_BOT = bot("task-secret", "chat-secret", null);
const HIDDEN_TASK = task("task-plans", null);

const ENVIRONMENT: AppliesTo = { kind: "environment" };
const EVERYONE: AppliesTo = { kind: "all_users" };

function only(places: [TaskOrBotPlace, ...TaskOrBotPlace[]]): AppliesTo {
  return { kind: "only", places };
}

describe("who loses a skill that moves", () => {
  it.each([
    {
      move: "names each lost one, a task's rest too",
      from: only([ROADMAP, REVIEW_BOT, RELEASE_BOT]),
      to: only([PLANNER, RELEASE_BOT]),
      line: "Removed from the rest of Roadmap, Review bot.",
    },
    {
      move: "names a task once for two bots that stay",
      from: only([ROADMAP]),
      to: only([PLANNER, BUILDER]),
      line: "Removed from the rest of Roadmap.",
    },
    {
      move: "spares a bot that keeps it by its task",
      from: only([PLANNER, REVIEW_BOT]),
      to: only([ROADMAP]),
      line: "Removed from Review bot.",
    },
  ])("$move", ({ from, to, line }) => {
    expect(consequenceLine(from, to, "Acme")).toBe(line);
  });

  it.each([
    {
      move: "the environment to everyone",
      from: ENVIRONMENT,
      to: EVERYONE,
    },
    { move: "a bot to everyone", from: only([PLANNER]), to: EVERYONE },
    {
      move: "a bot to that bot and another",
      from: only([PLANNER]),
      to: only([PLANNER, REVIEW_BOT]),
    },
    {
      move: "places the person cannot open",
      from: only([RELEASE_BOT, HIDDEN_BOT, HIDDEN_TASK]),
      to: only([RELEASE_BOT]),
    },
  ])("is nobody from $move", ({ from, to }) => {
    expect(consequenceLine(from, to, "Acme")).toBeNull();
  });
});

describe("the places of a new skill", () => {
  it("name everyone alone, and a task by its id", () => {
    expect(createPlaces(EVERYONE, "env-acme")).toEqual([{ kind: "all_users" }]);
    expect(createPlaces(only([ROADMAP]), "env-acme")).toEqual([
      { kind: "factory", taskId: "task-roadmap" },
    ]);
  });
});
