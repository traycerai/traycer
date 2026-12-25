import { describe, expect, it } from "vitest";
import {
  appliesToOf,
  appliesToReason,
  appliesToWire,
  consequenceLine,
  createPlaces,
  isTicked,
  openablePart,
  placesByTask,
  sameAppliesTo,
  tick,
  type AppliesTo,
} from "../skill-applies-to";
import type { TaskOrBotPlace } from "../skill-store-words";

const RELEASE_BOT: TaskOrBotPlace = {
  kind: "bot",
  taskId: "task-release",
  taskName: null,
  taskKind: "task",
  taskAppearance: null,
  chatId: "chat-release",
  name: "Release bot",
  appearance: null,
};

const REVIEW_BOT: TaskOrBotPlace = {
  kind: "bot",
  taskId: "task-review",
  taskName: null,
  taskKind: "task",
  taskAppearance: null,
  chatId: "chat-review",
  name: "Review bot",
  appearance: null,
};

const ROADMAP_TASK: TaskOrBotPlace = {
  kind: "factory",
  taskId: "task-roadmap",
  name: "Roadmap",
  taskKind: "task",
  appearance: null,
};

const HIDDEN_BOT: TaskOrBotPlace = {
  kind: "bot",
  taskId: "task-secret",
  taskName: null,
  taskKind: "task",
  taskAppearance: null,
  chatId: "chat-secret",
  name: null,
  appearance: null,
};

const ENVIRONMENT: AppliesTo = { kind: "environment" };
const EVERYWHERE: AppliesTo = { kind: "all_users" };

describe("the tasks and bots a skill applies to, by task", () => {
  it("sets each bot under its task, by the task's name where the skill applies to the bot alone, and under a task where the person cannot open it", () => {
    const planner = {
      ...RELEASE_BOT,
      taskId: "task-roadmap",
      chatId: "chat-1",
    };
    const review = { ...REVIEW_BOT, taskName: "Code review" };

    expect(
      placesByTask({
        kind: "only",
        places: [planner, review, HIDDEN_BOT, ROADMAP_TASK],
      }),
    ).toEqual([
      { under: null, places: [ROADMAP_TASK, planner] },
      { under: "Code review", places: [review] },
      { under: "A task", places: [HIDDEN_BOT] },
    ]);
  });

  it("are none while it applies to more", () => {
    expect(placesByTask(ENVIRONMENT)).toEqual([]);
    expect(placesByTask(EVERYWHERE)).toEqual([]);
  });
});

describe("ticking Applies to boxes", () => {
  it("makes All of and Everywhere each stand alone and clears them when a task or bot is ticked", () => {
    const onlyRelease = tick(ENVIRONMENT, RELEASE_BOT, true);
    expect(onlyRelease).toEqual({ kind: "only", places: [RELEASE_BOT] });

    const twoPlaces = tick(onlyRelease, ROADMAP_TASK, true);
    expect(twoPlaces).toEqual({
      kind: "only",
      places: [RELEASE_BOT, ROADMAP_TASK],
    });
    expect(isTicked(twoPlaces, RELEASE_BOT)).toBe(true);
    expect(isTicked(twoPlaces, ENVIRONMENT)).toBe(false);

    const everywhere = tick(twoPlaces, EVERYWHERE, true);
    expect(everywhere).toEqual(EVERYWHERE);
    expect(isTicked(everywhere, EVERYWHERE)).toBe(true);
    expect(isTicked(everywhere, RELEASE_BOT)).toBe(false);

    expect(tick(everywhere, ENVIRONMENT, true)).toEqual(ENVIRONMENT);
    expect(tick(everywhere, REVIEW_BOT, true)).toEqual({
      kind: "only",
      places: [REVIEW_BOT],
    });
  });

  it("leaves nothing ticked when the last box is unticked", () => {
    expect(tick(ENVIRONMENT, ENVIRONMENT, false)).toBeNull();
    expect(tick(EVERYWHERE, EVERYWHERE, false)).toBeNull();
    expect(
      tick(
        { kind: "only", places: [RELEASE_BOT, REVIEW_BOT] },
        REVIEW_BOT,
        false,
      ),
    ).toEqual({ kind: "only", places: [RELEASE_BOT] });
    expect(
      tick({ kind: "only", places: [RELEASE_BOT] }, RELEASE_BOT, false),
    ).toBeNull();
  });
});

describe("consequenceLine", () => {
  it("names who loses the skill for each narrowing move", () => {
    expect(
      consequenceLine(
        ENVIRONMENT,
        { kind: "only", places: [RELEASE_BOT] },
        "Acme",
      ),
    ).toBe("Removed from every other agent in Acme.");

    expect(
      consequenceLine(
        EVERYWHERE,
        { kind: "only", places: [RELEASE_BOT] },
        "Acme",
      ),
    ).toBe("Removed from every other agent in Acme.");

    expect(consequenceLine(EVERYWHERE, ENVIRONMENT, "Acme")).toBe(
      "Removed from each member's Personal.",
    );

    expect(
      consequenceLine(
        { kind: "only", places: [RELEASE_BOT, REVIEW_BOT] },
        { kind: "only", places: [RELEASE_BOT] },
        "Acme",
      ),
    ).toBe("Removed from Review bot.");

    expect(
      consequenceLine(
        { kind: "only", places: [RELEASE_BOT, REVIEW_BOT, ROADMAP_TASK] },
        { kind: "only", places: [ROADMAP_TASK] },
        "Acme",
      ),
    ).toBe("Removed from Release bot, Review bot.");
  });

  it("gives no line for widenings", () => {
    expect(
      consequenceLine(
        { kind: "only", places: [RELEASE_BOT] },
        { kind: "only", places: [RELEASE_BOT, REVIEW_BOT] },
        "Acme",
      ),
    ).toBeNull();
    expect(
      consequenceLine(
        { kind: "only", places: [RELEASE_BOT] },
        ENVIRONMENT,
        "Acme",
      ),
    ).toBeNull();
    expect(consequenceLine(ENVIRONMENT, EVERYWHERE, "Acme")).toBeNull();
    expect(
      consequenceLine(
        { kind: "only", places: [RELEASE_BOT] },
        EVERYWHERE,
        "Acme",
      ),
    ).toBeNull();
  });

  it("never claims a bot the person cannot open is removed", () => {
    expect(
      consequenceLine(
        { kind: "only", places: [RELEASE_BOT, HIDDEN_BOT] },
        { kind: "only", places: [RELEASE_BOT] },
        "Acme",
      ),
    ).toBeNull();

    expect(
      consequenceLine(
        { kind: "only", places: [RELEASE_BOT, REVIEW_BOT, HIDDEN_BOT] },
        { kind: "only", places: [RELEASE_BOT] },
        "Acme",
      ),
    ).toBe("Removed from Review bot.");
  });
});

describe("no change and openable places", () => {
  it("treats the same openable reach as unchanged regardless of order or unnamed places", () => {
    expect(sameAppliesTo(ENVIRONMENT, ENVIRONMENT)).toBe(true);
    expect(sameAppliesTo(EVERYWHERE, EVERYWHERE)).toBe(true);
    expect(sameAppliesTo(ENVIRONMENT, EVERYWHERE)).toBe(false);
    expect(
      sameAppliesTo(
        { kind: "only", places: [RELEASE_BOT, REVIEW_BOT, HIDDEN_BOT] },
        { kind: "only", places: [REVIEW_BOT, RELEASE_BOT] },
      ),
    ).toBe(true);
    expect(
      sameAppliesTo(
        { kind: "only", places: [RELEASE_BOT] },
        { kind: "only", places: [REVIEW_BOT] },
      ),
    ).toBe(false);
  });

  it("strips unnamed places from the panel's starting boxes", () => {
    expect(
      openablePart({ kind: "only", places: [RELEASE_BOT, HIDDEN_BOT] }),
    ).toEqual({ kind: "only", places: [RELEASE_BOT] });
    expect(openablePart({ kind: "only", places: [HIDDEN_BOT] })).toBeNull();
    expect(openablePart(ENVIRONMENT)).toEqual(ENVIRONMENT);
  });
});

describe("wire shapes and reason", () => {
  it("sends bots with taskId and chatId, and omits unnamed places while keeping them in the reason", () => {
    const openedPlaces = [RELEASE_BOT, HIDDEN_BOT] as const;
    const current = appliesToOf([RELEASE_BOT, HIDDEN_BOT]);
    const openable = openablePart(current);
    expect(openable).toEqual({ kind: "only", places: [RELEASE_BOT] });

    const chosen: AppliesTo = {
      kind: "only",
      places: [RELEASE_BOT, ROADMAP_TASK],
    };
    expect(appliesToWire(chosen)).toEqual({
      kind: "only",
      places: [
        { kind: "bot", taskId: "task-release", chatId: "chat-release" },
        { kind: "factory", taskId: "task-roadmap" },
      ],
    });
    expect(appliesToWire(ENVIRONMENT)).toEqual(ENVIRONMENT);
    expect(appliesToWire(EVERYWHERE)).toEqual(EVERYWHERE);

    expect(
      appliesToReason(
        { kind: "only", places: [RELEASE_BOT] },
        [...openedPlaces],
        "Acme",
      ),
    ).toBe("Applies to: Only Release bot +1");
  });

  it("builds create places for an environment, Everywhere and a bot or task", () => {
    expect(createPlaces(ENVIRONMENT, "env-acme")).toEqual([
      { kind: "environment", environmentId: "env-acme" },
    ]);
    expect(createPlaces(EVERYWHERE, "env-acme")).toEqual([
      { kind: "all_users" },
    ]);
    expect(
      createPlaces(
        { kind: "only", places: [RELEASE_BOT, ROADMAP_TASK] },
        "env-acme",
      ),
    ).toEqual([
      { kind: "bot", taskId: "task-release", chatId: "chat-release" },
      { kind: "factory", taskId: "task-roadmap" },
    ]);
  });
});
