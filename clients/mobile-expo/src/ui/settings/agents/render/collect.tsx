import {
  createContext,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useState,
  useSyncExternalStore,
} from "react";
import type { SFSymbol } from "expo-symbols";

export interface Entry {
  readonly kind: "item" | "label" | "separator";
  readonly title: string;
  readonly symbol: SFSymbol | undefined;
  readonly value: string | null;
  readonly selected: boolean;
  readonly destructive: boolean;
  readonly disabled: boolean;
  /** Its action is running. */
  readonly busy: boolean;
  /** The main action of the bar it is in. */
  readonly primary: boolean;
  readonly press: () => void;
  readonly children: Collector | null;
}

export const ENTRY: Entry = {
  kind: "item",
  title: "",
  symbol: undefined,
  value: null,
  selected: false,
  destructive: false,
  disabled: false,
  busy: false,
  primary: false,
  press: () => {},
  children: null,
};

function sameFace(a: Entry, b: Entry): boolean {
  return (
    a.kind === b.kind &&
    a.title === b.title &&
    a.symbol === b.symbol &&
    a.value === b.value &&
    a.selected === b.selected &&
    a.destructive === b.destructive &&
    a.disabled === b.disabled &&
    a.busy === b.busy &&
    a.primary === b.primary &&
    a.children === b.children
  );
}

/**
 * The items of a menu as its page declared them. A native menu is described
 * before it opens, so the page's own items are read here and never drawn. A
 * menu that holds anything else opens as a sheet instead.
 */
export class Collector {
  private readonly entries = new Map<string, Entry>();
  private readonly listeners = new Set<() => void>();
  private snapshot: readonly Entry[] = [];
  private rich = 0;

  put(id: string, entry: Entry): void {
    const held = this.entries.get(id);
    this.entries.set(id, entry);
    // A press closes over its page's latest state and shows nothing.
    if (held === undefined || !sameFace(held, entry)) this.changed();
  }
  drop(id: string): void {
    if (this.entries.delete(id)) this.changed();
  }
  enrich(): () => void {
    this.rich += 1;
    this.changed();
    return () => {
      this.rich -= 1;
      this.changed();
    };
  }
  private changed(): void {
    this.snapshot = [...this.entries.values()];
    for (const listener of this.listeners) listener();
  }
  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  readonly read = (): readonly Entry[] => this.snapshot;
  /** Presses the item as its page has it now. */
  press(shown: Entry): void {
    const index = this.snapshot.indexOf(shown);
    [...this.entries.values()][index]?.press();
  }
  readonly isRich = (): boolean => this.rich > 0;
}

export const CollectContext = createContext<Collector | null>(null);

export function useCollector() {
  const [collector] = useState(() => new Collector());
  const entries = useSyncExternalStore(collector.subscribe, collector.read);
  const rich = useSyncExternalStore(collector.subscribe, collector.isRich);
  return { collector, entries, rich };
}

/** Declares `entry` to `collector`; null declares nothing. */
export function useDeclared(
  collector: Collector | null,
  entry: Entry | null,
): void {
  const id = useId();
  useLayoutEffect(() => {
    if (entry === null) collector?.drop(id);
    else collector?.put(id, entry);
  });
  useEffect(() => () => collector?.drop(id), [collector, id]);
}

/** For a control no native menu can hold. */
export function useEnriches(): void {
  const collector = useContext(CollectContext);
  useEffect(() => collector?.enrich(), [collector]);
}
