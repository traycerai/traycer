import { listWords } from "./task-move-overview";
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
  readonly multiple: boolean;
  readonly losses: ReadonlySet<string>;
  readonly bots: readonly OfflineBot[];
}

export function pickCopies(
  bots: readonly OfflineBot[],
  pick: "sync" | "leave" | null,
): ChangeChoices {
  return (choices) => {
    const pendingOffline = { ...choices.offline, ...choices.pendingOffline };
    const privateTicked = new Set(choices.privateTicked);
    for (const bot of bots) {
      if (bot.offline.disabledBy) continue;
      const id = bot.root.chatId;
      if (bot.root.isPrivate) {
        if (pick === "leave") privateTicked.delete(id);
        else privateTicked.add(id);
      }
      if (pick === null) delete pendingOffline[id];
      else
        pendingOffline[id] = pick === "leave" ? pick : { copyKey: bot.copyKey };
    }
    return { ...choices, privateTicked, offline: {}, pendingOffline };
  };
}

function editOffline(choices: MoveChoices): MoveChoices {
  return {
    ...choices,
    pendingOffline: choices.offline,
    offline: {},
    forced: new Set(),
  };
}

function computersFor(
  facts: MoveFacts,
  bots: readonly OfflineBot[],
): OfflineComputer[] {
  const off = facts.work.filter((computer) => computer.state === "off");
  const ids = new Set(off.map((host) => host.hostId));
  const losses = new Set(
    facts.access.losses?.flatMap((l) =>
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
    const names = off
      .filter((host) => used.has(host.hostId))
      .map((host) => host.label ?? fallback);
    return [
      {
        hostId,
        bots: group,
        name: listWords(names),
        multiple: names.length > 1,
        losses,
      },
    ];
  });
}

export function moveSteps(facts: MoveFacts) {
  const bots = facts.trees.filter(
    (tree): tree is OfflineBot => tree.offline !== null,
  );
  if (bots.some((bot) => bot.offline.answer === null)) {
    const forced = new Set<string>();
    const answers: Record<string, OfflineAnswer> = {};
    let complete = true;
    for (const bot of bots) {
      const { pick, disabledBy } = bot.offline;
      const id = bot.root.chatId;
      if (disabledBy) forced.add(id);
      else if (!pick) complete = false;
      else answers[id] = pick === "sync" ? { copyKey: bot.copyKey } : "leave";
    }
    const computers = computersFor(facts, bots);
    const submit: ChangeChoices = (choices) => ({
      ...choices,
      offline: answers,
      forced,
      pendingOffline: {},
      privateTicked: new Set(
        [...choices.privateTicked].filter(
          (id) => !forced.has(id) && answers[id] !== "leave",
        ),
      ),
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
