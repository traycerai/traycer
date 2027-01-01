import type {
  MoveChoices,
  MoveFacts,
  MoveTree,
  OfflineAnswer,
} from "./task-move-facts";

export type ChangeChoices = (choices: MoveChoices) => MoveChoices;
export type OfflineBot = MoveTree & {
  readonly offline: NonNullable<MoveTree["offline"]>;
};
export interface OfflineComputer {
  readonly hostId: string;
  readonly name: string;
  readonly bots: readonly OfflineBot[];
}

export function pickCopies(
  bots: readonly OfflineBot[],
  pick: "sync" | "leave" | null,
): ChangeChoices {
  return (choices) => {
    const pendingOffline = { ...choices.offline, ...choices.pendingOffline };
    for (const bot of bots) {
      if (bot.offline.disabledBy) continue;
      const id = bot.root.chatId;
      if (pick === null) delete pendingOffline[id];
      else
        pendingOffline[id] = pick === "leave" ? pick : { copyKey: bot.copyKey };
    }
    return { ...choices, offline: {}, pendingOffline };
  };
}

function editOffline(choices: MoveChoices): MoveChoices {
  return { ...choices, pendingOffline: choices.offline, offline: {} };
}

export function moveSteps(facts: MoveFacts) {
  const bots = facts.trees.filter(
    (tree): tree is OfflineBot => tree.offline !== null,
  );
  if (bots.some((bot) => bot.offline.answer === null)) {
    const byHost = new Map<string, OfflineBot[]>();
    const off = facts.work.filter((computer) => computer.state === "off");
    const ids = new Set(off.map((computer) => computer.hostId));
    const answers: Record<string, OfflineAnswer> = {};
    let complete = true;
    for (const bot of bots) {
      // A worker may be on another offline computer. Both blocks edit one answer.
      for (const hostId of new Set(bot.members.map((chat) => chat.hostId))) {
        if (!ids.has(hostId)) continue;
        const group = byHost.get(hostId) ?? [];
        group.push(bot);
        byHost.set(hostId, group);
      }
      const { pick, disabledBy } = bot.offline;
      if (!disabledBy && !pick) complete = false;
      answers[bot.root.chatId] =
        !disabledBy && pick === "sync" ? { copyKey: bot.copyKey } : "leave";
    }
    const computers = off.flatMap(({ hostId, label }): OfflineComputer[] => {
      const group = byHost.get(hostId);
      if (!group) return [];
      return [
        {
          hostId,
          name:
            label ??
            (group[0].owner === "viewer" ? "Your computer" : "Their computer"),
          bots: group,
        },
      ];
    });
    const submit: ChangeChoices = (choices) => ({
      ...choices,
      offline: answers,
      pendingOffline: {},
    });
    return {
      kind: "offline",
      computers,
      next: complete ? submit : null,
      back: null,
      label: "Step 1",
    } as const;
  }
  return {
    kind: "review",
    back: bots.length ? editOffline : null,
    label: bots.length ? "Last step" : null,
  } as const;
}
