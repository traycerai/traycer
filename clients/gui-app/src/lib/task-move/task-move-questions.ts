import { listWords } from "./task-move-overview";
import { TASK_MOVE_MAX_ITEMS } from "@traycer/protocol/host/epic/task-move-cloud";
import { moveChatKey } from "./task-move-facts";
import type { MoveChoices, MoveFacts, MoveTree } from "./task-move-facts";

export type ChangeChoices = (choices: MoveChoices) => MoveChoices;
export type OfflineBot = MoveTree & {
  readonly offline: NonNullable<MoveTree["offline"]>;
};
export interface OfflineComputer {
  readonly hostId: string;
  readonly name: string;
  readonly multiple: boolean;
  readonly locations: string;
  readonly split: boolean;
  readonly losses: ReadonlySet<string> | null;
  readonly bots: readonly OfflineBot[];
}

export function pickCopies(
  bots: readonly OfflineBot[],
  pick: "sync" | "leave" | null,
): ChangeChoices {
  return (choices) => {
    const answers = { ...choices.answers };
    const privateTicked = new Set(choices.privateTicked);
    for (const bot of bots) {
      if (bot.offline.disabledBy) continue;
      const id = bot.root.chatId;
      if (bot.root.isPrivate) {
        if (pick === "sync") privateTicked.add(id);
        else privateTicked.delete(id);
      }
      if (pick === "leave" && bot.root.isPrivate)
        answers[id] = { private: "leave" };
      else answers[id] = pick === "sync" ? { copyKey: bot.copyKey } : pick;
    }
    return { ...choices, privateTicked, answers, editingCopies: true };
  };
}

export function changeBotChoice(
  current: MoveChoices,
  chatId: string,
  action: "toggle" | "undo",
): MoveChoices {
  const key = moveChatKey(chatId);
  const other = (id: string) => moveChatKey(id) !== key;
  const privateTicked = new Set([...current.privateTicked].filter(other));
  if (action === "toggle" && privateTicked.size === current.privateTicked.size)
    privateTicked.add(chatId);
  const answers = Object.fromEntries(
    Object.entries(current.answers).filter(([id]) => other(id)),
  );
  return { ...current, answers, privateTicked };
}

/** Only an observed change to a copy can invalidate its answer. The list
 * can temporarily omit a whole bot while its computer is being rechecked. */
export function reconcileCopies(
  choices: MoveChoices,
  trees: readonly MoveTree[],
): MoveChoices {
  const answers = { ...choices.answers };
  let changed = false;
  for (const tree of trees) {
    const id = tree.root.chatId;
    const answer = answers[id];
    if (answer !== null && (typeof answer !== "object" || "private" in answer))
      continue;
    if (
      answer === null
        ? tree.offline?.disabledBy || choices.editingCopies
        : tree.offline &&
          !tree.offline.disabledBy &&
          tree.copyKey === answer.copyKey
    )
      continue;
    delete answers[id];
    changed = true;
  }
  return changed ? { ...choices, answers } : choices;
}

export function selectBot(
  root: MoveTree["root"],
  include: boolean,
): ChangeChoices {
  return (choices) => {
    const answers = { ...choices.answers };
    const privateTicked = new Set(choices.privateTicked);
    if (include) {
      delete answers[root.chatId];
      if (root.isPrivate) privateTicked.add(root.chatId);
    } else {
      answers[root.chatId] = root.isPrivate
        ? { private: "excluded" }
        : "excluded";
      privateTicked.delete(root.chatId);
    }
    return { ...choices, answers, privateTicked, editingSize: true };
  };
}

function editOffline(choices: MoveChoices): MoveChoices {
  return { ...choices, editingCopies: true };
}

function computersFor(
  facts: MoveFacts,
  bots: readonly OfflineBot[],
): OfflineComputer[] {
  const off = facts.work.filter((computer) => computer.state === "off");
  const ids = new Set(off.map((host) => host.hostId));
  const losses =
    facts.access.losses === null
      ? null
      : new Set(
          facts.access.losses.flatMap((l) =>
            l.kind === "person" ? [l.userId] : [],
          ),
        );
  // One answer controls the whole tree, including workers on other computers.
  const byHost = Map.groupBy(bots, (bot) =>
    ids.has(bot.root.hostId) ? bot.root.hostId : bot.offline.hostId,
  );
  return off.flatMap(({ hostId }): OfflineComputer[] => {
    const group = byHost.get(hostId);
    if (!group) return [];
    const used = new Set(
      group.flatMap((bot) => bot.members.map((chat) => chat.hostId)),
    );
    const fallback =
      group[0].owner === "viewer" ? "Your computer" : "Their computer";
    const moving = new Set(
      group.flatMap((bot) =>
        bot.offline.disabledBy ? [] : bot.members.map((chat) => chat.hostId),
      ),
    );
    const locations = facts.work
      .filter((host) => moving.has(host.hostId))
      .map((host) => host.label ?? fallback);
    const names = off
      .filter((host) => used.has(host.hostId))
      .map((host) => host.label ?? fallback);
    return [
      {
        hostId,
        bots: group,
        name: listWords(names),
        multiple: names.length > 1,
        locations: listWords(locations),
        split: locations.length > 1,
        losses,
      },
    ];
  });
}

function offlineQuestion(facts: MoveFacts, bots: readonly OfflineBot[]) {
  const complete = bots.every(
    ({ offline }) => offline.disabledBy || offline.pick,
  );
  const computers = computersFor(facts, bots);
  const submit: ChangeChoices = (choices) => {
    const answers = { ...choices.answers };
    const privateTicked = new Set(choices.privateTicked);
    for (const { root, offline } of bots) {
      if (!offline.disabledBy || answers[root.chatId] === "leave") continue;
      answers[root.chatId] = null;
      privateTicked.delete(root.chatId);
    }
    return { ...choices, answers, privateTicked, editingCopies: false };
  };
  return {
    kind: "offline",
    computers,
    next: complete ? submit : null,
    back: null,
    label: "Step 1",
  } as const;
}

export function moveSteps(facts: MoveFacts) {
  const bots = facts.trees.filter(
    (tree): tree is OfflineBot =>
      tree.offline !== null && tree.offline.hostId !== null,
  );
  if (bots.some((bot) => bot.offline.answer === null))
    return offlineQuestion(facts, bots);
  const selection = facts.selection;
  const back = bots.length ? editOffline : null;
  if (selection && selection.fixed <= TASK_MOVE_MAX_ITEMS) {
    const edit: ChangeChoices = (current) => ({
      ...current,
      editingSize: true,
    });
    if (!selection.editing)
      return { kind: "review", back: edit, label: "Last step" } as const;
    const submit: ChangeChoices = (current) => ({
      ...current,
      editingSize: false,
    });
    return {
      kind: "size",
      label: back ? "Step 2" : "Step 1",
      selection,
      next:
        Math.max(selection.count, selection.leaveCount) <= TASK_MOVE_MAX_ITEMS
          ? submit
          : null,
      back,
    } as const;
  }
  return { kind: "review", back, label: back ? "Last step" : null } as const;
}
