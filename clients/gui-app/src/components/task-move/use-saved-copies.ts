import { useState } from "react";
import type { MoveTree, MoveFacts } from "@/lib/task-move/task-move-facts";
import { listWords } from "@/lib/task-move/task-move-overview";
function copyOf(
  tree: MoveTree,
  computers: ReadonlyMap<string, MoveFacts["work"][number]>,
) {
  if (tree.fate.kind !== "saved" || tree.offline) return [];
  const hosts = [...new Set(tree.members.map((c) => c.hostId))].flatMap(
    (id) => computers.get(id) ?? [],
  );
  const sources = hosts.filter(
    (c) =>
      c.state === "off" || c.state === "outdated" || c.state === "unlisted",
  );
  return [
    {
      key: tree.copyKey,
      title: tree.root.title,
      date: tree.fate.publishedAt,
      sources: sources.map((source) =>
        source.state === "unlisted" &&
        !source.label &&
        tree.owner === "other" &&
        tree.ownerName
          ? { ...source, label: tree.ownerName + "'s computer" }
          : source,
      ),
      files: listWords(hosts.map((c) => c.label ?? "the original computer")),
    },
  ];
}

export function savedCopiesOf(facts: MoveFacts | null): readonly Copy[] {
  const computers = new Map(facts?.work.map((c) => [c.hostId, c]));
  return facts?.trees.flatMap((tree) => copyOf(tree, computers)) ?? [];
}

export function useSavedCopies(
  facts: MoveFacts | null,
  initial: ReadonlySet<string> | undefined,
) {
  const copies = savedCopiesOf(facts);
  const [checked, setChecked] = useState<ReadonlySet<string>>(
    () => initial ?? new Set(),
  );
  // Never revive a previous confirmation if a copy disappears and later returns.
  const present = new Set(copies.map((copy) => copy.key));
  if (facts && [...checked].some((key) => !present.has(key))) {
    setChecked(new Set([...checked].filter((key) => present.has(key))));
  }
  const toggle = (key: string) => {
    const next = new Set(checked);
    if (!next.delete(key)) next.add(key);
    setChecked(next);
  };
  return {
    copies,
    checked,
    toggle,
    confirmed: copies.every((copy) => checked.has(copy.key)),
  };
}

type Copy = {
  readonly key: string;
  readonly title: string;
  readonly date: number | null;
  readonly files: string;
  readonly sources: MoveFacts["work"];
};
export interface SavedCopies {
  readonly copies: readonly Copy[];
  readonly checked: ReadonlySet<string>;
  readonly toggle: (key: string) => void;
}
