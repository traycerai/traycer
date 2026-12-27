import { describe, expect, it } from "vitest";
import type {
  SkillInUse,
  SkillPlace,
} from "@/lib/skill-store/skill-store-answers";
import { reachWords } from "@/lib/skill-store/skill-store-words";

function bot(name: string | null): SkillPlace {
  return {
    kind: "bot",
    chatId: `chat-${name ?? "hidden"}`,
    name,
    taskId: null,
    taskName: null,
    taskKind: "task",
    taskAppearance: null,
    appearance: null,
  };
}

function task(name: string | null): SkillPlace {
  return {
    kind: "factory",
    taskId: `task-${name ?? "hidden"}`,
    name,
    taskKind: "task",
    appearance: null,
  };
}

describe("who a skill is only for, named", () => {
  it.each<{
    readonly given: string;
    readonly places: SkillInUse["places"];
    readonly says: string;
  }>([
    {
      given: "one bot",
      places: [bot("Changelog")],
      says: "Used only by Changelog.",
    },
    {
      given: "two bots",
      places: [bot("Changelog"), bot("Support desk")],
      says: "Used only by Changelog and Support desk.",
    },
    {
      given: "a bot and a task, whichever comes first",
      places: [bot("Changelog"), task("Release week")],
      says: "Used only in the task Release week and by Changelog.",
    },
    {
      given: "two tasks",
      places: [task("Release week"), task("Hiring")],
      says: "Used only in the tasks Release week and Hiring.",
    },
    {
      given: "a bot this person can't open",
      places: [bot(null)],
      says: "Used only by a bot.",
    },
    {
      given: "some this person can't open among those they can",
      places: [
        bot(null),
        task("Release week"),
        bot("Changelog"),
        task(null),
        bot(null),
      ],
      says: "Used only in the task Release week and a task and by Changelog and 2 bots.",
    },
  ])("says of $given: $says", ({ places, says }) => {
    expect(reachWords(places, "Acme").tooltip).toBe(says);
  });
});
