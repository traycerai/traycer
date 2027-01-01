import { describe, expect, it } from "vitest";
import {
  buildMoveOverview,
  INITIAL_MOVE_CHOICES,
  type MoveInputs,
  type MoveChoices,
} from "../task-move-facts";
import { moveSteps, pickCopies } from "../task-move-questions";
import { INPUTS, LARGE_MOVE } from "./task-move-fixtures";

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

function continueOffline(
  inputs: MoveInputs,
  choices: MoveChoices,
): MoveChoices {
  const step = moveSteps(buildMoveOverview(inputs, choices));
  if (step.kind === "review") return choices;
  if (step.kind !== "offline" || !step.next)
    throw new Error("Expected Continue");
  return step.next(choices);
}

it.each(["offline", "online", "copy appears", "worker elsewhere"])(
  "keeps a shared tree %s",
  (state) => {
    const preview = INPUTS.preview;
    if (!preview) throw new Error("Expected preview");
    const root = INPUTS.chats[2];
    const worker = {
      ...root,
      chatId: "private-child",
      parentChatId: root.chatId,
      isPrivate: true,
      chatKind: "agent" as const,
    };
    const initial = { ...INPUTS, chats: [root, worker] };
    const step = moveSteps(buildMoveOverview(initial, INITIAL_MOVE_CHOICES));
    if (step.kind !== "offline") throw new Error("Expected question");
    const keep = pickCopies(
      step.computers[0].bots,
      "leave",
    )(INITIAL_MOVE_CHOICES);
    const updated: MoveInputs = {
      ...initial,
      sources: state === "online" ? [] : INPUTS.sources,
      chats: [
        root,
        {
          ...worker,
          hostId:
            state === "worker elsewhere"
              ? INPUTS.chats[0].hostId
              : worker.hostId,
        },
      ],
      preview:
        state === "copy appears"
          ? {
              ...preview,
              blockingChats: [
                { chatId: worker.chatId, reason: "no-synced-copy" },
              ],
            }
          : preview,
    };
    for (const when of [
      "before Continue",
      "after Continue",
      "after a later answer",
      "after Check again",
    ]) {
      let choices = continueOffline(
        when === "before Continue" ? updated : initial,
        keep,
      );
      let inputs = updated;
      if (when === "after a later answer" || when === "after Check again") {
        const later = { ...root, chatId: "later", title: "Another bot" };
        const before = when === "after Check again" ? updated : initial;
        inputs = {
          ...before,
          chats: [...before.chats, later],
          sources: INPUTS.sources,
        };
        const laterStep = moveSteps(buildMoveOverview(inputs, choices));
        if (laterStep.kind !== "offline")
          throw new Error("Expected later question");
        const bots = laterStep.computers
          .flatMap((group) => group.bots)
          .filter((bot) => bot.root.chatId === later.chatId);
        choices = continueOffline(inputs, pickCopies(bots, "sync")(choices));
        inputs = { ...updated, chats: [...updated.chats, later] };
      }
      const latest = { ...inputs, preview, sources: updated.sources };
      const facts = buildMoveOverview(latest, choices);
      expect(facts.ready.plan, when).toMatchObject({
        leaveChatIds: [root.chatId],
        privateChatIds: [],
        cloudCopyChatIds:
          latest.chats.length === 3 && state !== "online" ? ["later"] : [],
      });
    }
  },
);

describe("move chat limit", () => {
  it.each([1000, 1001])(
    "counts %i chats and keeps worker IDs out of the plan",
    (count) => {
      const inputs = {
        ...LARGE_MOVE,
        sources: INPUTS.sources.slice(0, 1),
        chats: LARGE_MOVE.chats.slice(0, count),
      };
      const facts = buildMoveOverview(inputs, INITIAL_MOVE_CHOICES);
      const step = moveSteps(facts);
      if (count === 1000) {
        expect(step).toMatchObject({ kind: "review", label: null, back: null });
        expect(facts.ready.plan).toMatchObject({
          leaveChatIds: [],
          privateChatIds: [],
          cloudCopyChatIds: [],
        });
        return;
      }
      expect(step).toMatchObject({
        kind: "size",
        next: null,
        label: "Step 1",
        selection: { count },
      });
      expect(facts.ready.plan).toBeNull();
      const smaller = buildMoveOverview(inputs, {
        ...INITIAL_MOVE_CHOICES,
        excluded: new Set(["c-api"]),
      });
      expect(smaller.ready.plan?.leaveChatIds).toEqual(["c-api"]);
      expect(smaller.setupSnapshot.movingBots.map((bot) => bot.chatId)).toEqual(
        ["c-pool"],
      );
      expect(moveSteps(smaller).back).not.toBeNull();
    },
  );

  it("never previews or sends more than 1,000 root IDs", () => {
    const inputs = {
      ...INPUTS,
      sources: INPUTS.sources.slice(0, 1),
      chats: Array.from({ length: 1001 }, (_, i) => ({
        ...INPUTS.chats[0],
        chatId: String(i),
      })),
    };
    const excluded = new Set(inputs.chats.map((chat) => chat.chatId));
    const facts = buildMoveOverview(inputs, {
      ...INITIAL_MOVE_CHOICES,
      excluded,
    });
    expect(facts.draftPlan).toBeNull();
    expect(facts.ready.plan).toBeNull();
    expect(
      moveSteps(
        buildMoveOverview(inputs, {
          ...INITIAL_MOVE_CHOICES,
          pendingExclusions: excluded,
        }),
      ),
    ).toMatchObject({ kind: "size", next: null });
  });

  it("asks about an offline source before counting and revisits past exclusions even when they fit", () => {
    const initial = moveSteps(
      buildMoveOverview(LARGE_MOVE, INITIAL_MOVE_CHOICES),
    );
    expect(initial.kind).toBe("offline");
    const kept = {
      ...INITIAL_MOVE_CHOICES,
      offline: { "c-pool": "leave" } as const,
    };
    const review = buildMoveOverview(LARGE_MOVE, kept);
    expect(moveSteps(review)).toMatchObject({
      kind: "review",
      label: "Last step",
    });
    expect(review.ready.plan).toMatchObject({
      leaveChatIds: ["c-pool"],
      cloudCopyChatIds: [],
    });
    const previous = { ...kept, pendingExclusions: new Set(["c-api"]) };
    const size = moveSteps(buildMoveOverview(LARGE_MOVE, previous));
    expect(size).toMatchObject({
      kind: "size",
      label: "Step 2",
      selection: { count: 0 },
    });
  });

  it("keeps the team’s own trees in every plan, even if they alone exceed the limit", () => {
    const inputs: MoveInputs = {
      ...LARGE_MOVE,
      direction: "team-to-team",
      sourceEnvironmentId: "env-source",
      chats: LARGE_MOVE.chats.map((chat) =>
        chat.chatId === "c-pool"
          ? chat
          : { ...chat, ownerUserId: "env-source" },
      ),
    };
    const choices = {
      ...INITIAL_MOVE_CHOICES,
      excluded: new Set(["c-api", "c-pool"]),
    };
    const fits = buildMoveOverview(inputs, choices);
    expect(fits.ready.plan).toMatchObject({
      leaveChatIds: ["c-pool"],
      cloudCopyChatIds: [],
    });
    expect(fits.selection?.count).toBe(1000);
    const blocked = buildMoveOverview(
      {
        ...inputs,
        chats: inputs.chats.map((chat) => ({
          ...chat,
          ownerUserId: "env-source",
        })),
      },
      choices,
    );
    expect(blocked.ready).toMatchObject({
      plan: null,
      missing: [{ kind: "refusal", code: "TOO_MANY_CHATS" }],
    });
    expect(moveSteps(blocked).kind).not.toBe("size");
  });
});
