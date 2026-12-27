import type { ChatAppearance } from "@traycer/protocol/host/epic/chat-appearance";
import type { TaskAppearance } from "@traycer/protocol/host/epic/task-kind";
import type { ProviderId } from "@traycer/protocol/host/provider-schemas";

/** What a bot's own picture is drawn from. */
export interface PicturedBot {
  readonly chatId: string;
  /** Its task, whose sheet of icons its look can name; null where nobody said. */
  readonly taskId: string | null;
  readonly appearance: ChatAppearance | null;
}

/**
 * The picture before a value: who gets a skill, or where it is from. A bot this
 * person cannot open has none of its own, which would tell two of them apart.
 */
export type ValueMark =
  | { readonly kind: "environment"; readonly personal: boolean }
  /** A whole team and each member's Personal. */
  | { readonly kind: "everyone" }
  | { readonly kind: "task" }
  | { readonly kind: "factory"; readonly appearance: TaskAppearance | null }
  | { readonly kind: "bot"; readonly bot: PicturedBot | null }
  | { readonly kind: "person" }
  | { readonly kind: "made_here" }
  | { readonly kind: "repository" }
  | { readonly kind: "team" }
  | { readonly kind: "traycer" }
  /** One, or all that read the same skills. */
  | { readonly kind: "providers"; readonly providerIds: readonly ProviderId[] };

/** One value of a column, as its cell, its filter and its heading name it. */
export interface ColumnValue {
  readonly key: string;
  readonly label: string;
  /** Null for a value that is only words. */
  readonly mark: ValueMark | null;
}

/** A value a filter offers and a grouping makes a heading of. */
export interface TableValue extends ColumnValue {
  /** What ticking it ticks: its own key, and a task's bots'. */
  readonly keys: readonly string[];
  /** A task's bots, which it opens to. */
  readonly bots: readonly TableValue[];
}

/** A value with nothing under it. */
export function plainValue(value: ColumnValue): TableValue {
  return { ...value, keys: [value.key], bots: [] };
}

/** Changes the ticks from how they stand, which can be newer than what the filter shows. */
export type ChangeTicks = (
  change: (ticked: ReadonlySet<string>) => ReadonlySet<string>,
) => void;

/** One of the columns a table's filter offers. */
export interface FilterColumn<Id extends string> {
  readonly id: Id;
  readonly label: string;
  readonly values: readonly TableValue[];
  readonly ticked: ReadonlySet<string>;
  /** How many of the rows that the search and the other columns leave have the value. */
  readonly countOf: (value: TableValue) => number;
  readonly onTicks: ChangeTicks;
}

/** "mixed" for a task with some, not all, of it and its bots ticked. */
export function tickState(
  value: TableValue,
  ticked: ReadonlySet<string>,
): boolean | "mixed" {
  const count = value.keys.filter((key) => ticked.has(key)).length;
  if (count === 0) return false;
  return count === value.keys.length ? true : "mixed";
}

/** Ticks all of a value, or unticks it when all of it was. */
export function withToggled(
  value: TableValue,
  ticked: ReadonlySet<string>,
): ReadonlySet<string> {
  const others = [...ticked].filter((key) => !value.keys.includes(key));
  return new Set(
    tickState(value, ticked) === true ? others : [...others, ...value.keys],
  );
}

/** `value` with only its ticked keys, for what a value with a part unticked stands for. */
export function tickedPart(
  value: TableValue,
  ticked: ReadonlySet<string>,
): TableValue {
  return { ...value, keys: value.keys.filter((key) => ticked.has(key)) };
}

/** What is ticked, a chip each: a task is one with its bots, also where some of them were unticked again. */
export function tickedValues(
  values: readonly TableValue[],
  ticked: ReadonlySet<string>,
): readonly TableValue[] {
  return values.flatMap((value) => {
    if (tickState(value, ticked) === true) return [value];
    if (!ticked.has(value.key)) return tickedValues(value.bots, ticked);
    const left = value.bots.filter(({ key }) => !ticked.has(key));
    const without =
      left.length === 1 ? left[0].label : `${String(left.length)} bots`;
    return [
      {
        ...tickedPart(value, ticked),
        label: `${value.label} without ${without}`,
      },
    ];
  });
}

/**
 * Which headings are folded: `pressed` holds the ones the person set since
 * `every`, which is what Fold all or Open all set. All start open.
 */
export interface Folding {
  readonly every: "folded" | "open";
  readonly pressed: ReadonlyMap<string, "folded" | "open">;
}

export const ALL_FOLDED: Folding = { every: "folded", pressed: new Map() };
export const ALL_OPEN: Folding = { every: "open", pressed: new Map() };

export function isFolded(folding: Folding, key: string): boolean {
  return (folding.pressed.get(key) ?? folding.every) === "folded";
}

/** Typing in the search opens every heading: what it finds must not end up under a folded one. */
export function foldingOnSearch(folding: Folding, search: string): Folding {
  return search.trim() === "" ? folding : ALL_OPEN;
}

export function withFold(
  folding: Folding,
  key: string,
  folded: boolean,
): Folding {
  const pressed = new Map(folding.pressed);
  pressed.set(key, folded ? "folded" : "open");
  return { ...folding, pressed };
}
