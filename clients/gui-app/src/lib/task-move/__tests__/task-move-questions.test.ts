import { describe, expect, it } from "vitest";
import {
  buildMoveOverview,
  INITIAL_MOVE_CHOICES,
  type MoveInputs,
  type MoveChoices,
  type MoveFacts,
  type MoveChat,
} from "../task-move-facts";
import { taskMoveReason } from "../task-move-reason";
import {
  changeBotChoice,
  reconcileCopies,
  moveSteps,
  pickCopies,
  selectBot,
} from "../task-move-questions";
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
        answers: { "c-api": "excluded" },
      });
      expect(smaller.ready.plan?.leaveChatIds).toEqual(["c-api"]);
      expect(smaller.setupSnapshot.movingBots.map((bot) => bot.chatId)).toEqual(
        ["c-pool"],
      );
      expect(moveSteps(smaller).back).not.toBeNull();
    },
  );

  it.each([false, true])(
    "keeps an excluded tree out of later offline questions (private %s)",
    (isPrivate) => {
      const id = "c-pool";
      const inputs = {
        ...LARGE_MOVE,
        chats: LARGE_MOVE.chats.map((chat) =>
          chat.chatId === id ? { ...chat, isPrivate } : chat,
        ),
      };
      const root = { ...INPUTS.chats[2], isPrivate };
      const facts = buildMoveOverview(inputs, {
        ...selectBot(root, false)(INITIAL_MOVE_CHOICES),
        editingSize: false,
      });
      expect(moveSteps(facts).kind).toBe("review");
      expect(facts.ready.plan).toMatchObject({
        privateChatIds: [],
        leaveChatIds: isPrivate ? [] : [id],
      });
    },
  );

  it("counts a previous Keep against the bot ID limit", () => {
    const extra = Array.from({ length: 1001 }, (_, i) => ({
      ...INPUTS.chats[0],
      chatId: String(i),
    }));
    const inputs = { ...INPUTS, chats: [INPUTS.chats[2], ...extra] };
    const facts = buildMoveOverview(inputs, {
      ...INITIAL_MOVE_CHOICES,
      answers: {
        "c-pool": "leave",
        ...Object.fromEntries(
          extra.slice(1).map((c) => [c.chatId, "excluded" as const]),
        ),
      },
      editingSize: true,
    });
    expect(moveSteps(facts)).toMatchObject({ kind: "size", next: null });
  });

  it("never previews or sends more than 1,000 root IDs", () => {
    const inputs = {
      ...INPUTS,
      sources: INPUTS.sources.slice(0, 1),
      chats: Array.from({ length: 1001 }, (_, i) => ({
        ...INPUTS.chats[0],
        chatId: String(i),
      })),
    };
    const answers = Object.fromEntries(
      inputs.chats.map((chat) => [chat.chatId, "excluded" as const]),
    );
    const facts = buildMoveOverview(inputs, {
      ...INITIAL_MOVE_CHOICES,
      answers,
    });
    expect(facts.draftPlan).toBeNull();
    expect(facts.ready.plan).toBeNull();
    expect(
      moveSteps(
        buildMoveOverview(inputs, {
          ...INITIAL_MOVE_CHOICES,
          answers,
          editingSize: true,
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
      answers: { "c-pool": "leave" } as const,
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
    const previous = selectBot(INPUTS.chats[0], false)(kept);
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
      answers: { "c-api": "excluded", "c-pool": "excluded" } as const,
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

function serverRoot(server: readonly MoveChat[], id: string) {
  const chat = server.find((row) => row.chatId === id);
  if (!chat?.parentChatId) return chat;
  return (
    server.find(
      (row) =>
        row.ownerUserId === chat.ownerUserId &&
        row.chatId === chat.parentChatId,
    ) ?? chat
  );
}

function checkBlockedRecovery(facts: MoveFacts) {
  const reason = taskMoveReason(facts, {
    viewerUserId: INPUTS.viewerUserId,
    names: INPUTS.names,
    sourceAdmin: false,
    targetCanEdit: true,
    planHandle: null,
    move: null,
    refusals: [],
    failed: false,
  });
  if (reason?.kind === "blocked") {
    expect(
      reason.retry ||
        reason.canChoose ||
        reason.ways.some((way) => way.action !== null),
    ).toBe(true);
    return true;
  }
  return false;
}

// The oracle remembers actions independently of which roots a refresh returns.
function checkSelection(
  facts: MoveFacts,
  server: readonly MoveChat[],
  kept: Set<string>,
  shared: Set<string>,
) {
  if (checkBlockedRecovery(facts)) return;
  const plan = facts.ready.plan;
  if (!plan) return;
  const left = new Set(plan.leaveChatIds.map((id) => serverRoot(server, id)));
  for (const root of server) {
    if (root.parentChatId !== null) continue;
    const id = root.chatId;
    const moving =
      !left.has(root) &&
      (!root.isPrivate ||
        (root.ownerUserId === INPUTS.viewerUserId &&
          plan.privateChatIds.includes(id)));
    if (left.has(root)) {
      const tree = facts.trees.find(
        (t) => t.root.ownerUserId === root.ownerUserId && t.root.chatId === id,
      );
      // An absent ID still goes on the wire. A visible worker must
      // never redirect that Leave to a tree shown as moving.
      if (tree?.members.some((row) => plan.leaveChatIds.includes(row.chatId)))
        expect(tree.fate.kind).toBe("stays");
    }
    if (kept.has(id)) {
      expect(moving).toBe(false);
      expect(plan.cloudCopyChatIds).not.toContain(id);
    }
    if (root.isPrivate && moving) expect(shared.has(id)).toBe(true);
  }
  expect(plan.leaveChatIds).not.toContain(INPUTS.chats[3].chatId);
}

function otherChoices(choices: MoveChoices, pressed: string) {
  return {
    answers: Object.entries(choices.answers).filter(([id]) => id !== pressed),
    ticks: [...choices.privateTicked].filter((id) => id !== pressed),
  };
}

it.each([107, 293, 571, 919])(
  "protects per-bot answers across changing inventories (seed %i)",
  (seed) => {
    let n = seed;
    function draw(length: number) {
      n = (n * 48271) % 2147483647;
      return n % length;
    }
    const kept = new Set<string>();
    const shared = new Set<string>();
    const roots = [
      { ...INPUTS.chats[0], ownerUserId: "user-second" },
      INPUTS.chats[2],
      { ...INPUTS.chats[3], hostId: INPUTS.chats[2].hostId },
    ];
    const hidden = new Set<string>();
    let off = true,
      copy = true,
      revision = 1,
      connected = true;
    let choices: MoveChoices = { ...INITIAL_MOVE_CHOICES, editingSize: true };
    function decide(id: string, include: boolean) {
      if (include) {
        kept.delete(id);
        shared.add(id);
      } else {
        kept.add(id);
        shared.delete(id);
      }
    }
    function press(
      id: string,
      apply: (current: MoveChoices) => MoveChoices,
      include: boolean,
    ) {
      const before = otherChoices(choices, id);
      choices = apply(choices);
      expect(otherChoices(choices, id)).toEqual(before);
      decide(id, include);
    }
    // An unrelated private tick must survive even the very first size edit.
    press(roots[2].chatId, selectBot(roots[2], true), true);
    press(roots[0].chatId, selectBot(roots[0], false), false);
    let twin: MoveChat | null = null;
    let replaced = false;
    const server = () => {
      if (!twin) return roots;
      return [...(replaced ? roots.slice(1) : roots), twin];
    };
    const inventory = (): MoveInputs => {
      const preview = INPUTS.preview;
      if (!preview) throw new Error("Missing preview");
      const chats = server()
        .filter((root) => !hidden.has(root.chatId))
        .map((root) => ({ ...root, publishedAt: revision }));
      return {
        ...INPUTS,
        chats,
        targets: connected ? INPUTS.targets : [],
        sources: off ? INPUTS.sources : INPUTS.sources.slice(0, 1),
        preview: {
          ...preview,
          blockingChats:
            off && !copy
              ? chats
                  .filter((chat) => chat.hostId === roots[1].hostId)
                  .map(({ chatId }) => ({
                    chatId,
                    reason: "no-synced-copy" as const,
                  }))
              : [],
        },
      };
    };
    for (let i = 0; i < 96; i++) {
      const inputs = inventory();
      const facts = buildMoveOverview(inputs, choices);
      choices = reconcileCopies(choices, facts.trees);
      checkSelection(facts, server(), kept, shared);
      const step = moveSteps(facts);
      const toggleVisibility = () => {
        const { chatId } = roots[draw(roots.length)];
        if (hidden.has(chatId)) hidden.delete(chatId);
        else hidden.add(chatId);
      };
      const events: Array<() => void> = [
        toggleVisibility,
        () => {
          replaced = !replaced;
        },
        () => {
          twin = twin
            ? null
            : { ...roots[1], chatId: roots[0].chatId, isPrivate: true };
        },
        () => {
          twin = twin
            ? null
            : {
                ...roots[1],
                chatId: roots[0].chatId,
                parentChatId: roots[1].chatId,
                chatKind: "agent",
              };
        },
        () => {
          off = !off;
        },
        () => {
          copy = !copy;
        },
        () => {
          revision++;
        },
        () => {
          connected = !connected;
        },
      ];
      if (step.back)
        events.push(() => {
          choices = step.back?.(choices) ?? choices;
        });
      if (step.kind !== "review" && step.next) {
        const submit = step.next;
        events.push(() => {
          choices = submit(choices);
        });
      }
      if (step.kind === "size")
        for (const { root, canExclude, excluded } of step.selection.bots)
          if (canExclude)
            events.push(() => {
              press(root.chatId, selectBot(root, excluded), excluded);
            });
      if (step.kind === "offline")
        for (const bot of step.computers.flatMap((group) => group.bots)) {
          if (bot.offline.disabledBy) continue;
          for (const pick of ["leave", "sync"] as const)
            events.push(() => {
              press(bot.root.chatId, pickCopies([bot], pick), pick === "sync");
            });
        }
      if (step.kind === "review") {
        events.push(() => {
          choices = { ...choices, editingSize: true };
        });
        const id = roots[2].chatId;
        if (!hidden.has(id))
          events.push(() => {
            const tick = !choices.privateTicked.has(id);
            press(
              id,
              (current) => changeBotChoice(current, id, "toggle"),
              tick,
            );
          });
      }
      events[draw(events.length)]();
    }
    checkSelection(
      buildMoveOverview(inventory(), choices),
      server(),
      kept,
      shared,
    );
  },
);
