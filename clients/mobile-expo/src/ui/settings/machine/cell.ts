import { NavigationContext } from "@react-navigation/native";
import { replaceEqualDeep } from "@tanstack/react-query";
import {
  use,
  useCallback,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { AppState, type NativeEventSubscription } from "react-native";
import type { Reading } from "../controls";

export interface CellState<T> {
  readonly data: T | null;
  /** The newest read failed. `data` stays on the last answer. */
  readonly failed: boolean;
  readonly error: unknown;
  readonly loading: boolean;
  /** When `data` was read. */
  readonly at: number | null;
}

/** A fixed wait between reads, or one picked from the last answer. */
export type Every<T> = number | null | ((data: T | null) => number | null);

const empty = {
  data: null,
  failed: false,
  error: null,
  loading: false,
  at: null,
} as const;

/** A mounted page that opens within this long of the last answer reuses it. */
const FRESH_MS = 5_000;

/**
 * One read that any number of pages share. It reads when a page first watches
 * it, when the app returns to the front, and every `every` milliseconds while
 * watched; with nobody watching it holds its last answer and does nothing.
 */
export class Cell<T> {
  private state: CellState<T> = empty;
  private readonly listeners = new Set<() => void>();
  private readonly peeks = new Set<() => void>();
  private running: Promise<void> | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private app: NativeEventSubscription | null = null;
  // A write that sets the answer retires a read that began before it.
  private epoch = 0;

  constructor(
    private readonly load: () => Promise<T>,
    private readonly every: Every<T>,
  ) {}

  readonly getSnapshot = () => this.state;

  readonly subscribe = (listener: () => void) =>
    this.follow(listener, (at) => Date.now() - at > FRESH_MS);

  /** Watches again after a while without, and reads at once if a poll is due. */
  readonly resume = (listener: () => void) =>
    this.follow(listener, (at) => {
      const wait = this.wait();
      return wait !== null && Date.now() - at >= wait;
    });

  private follow(listener: () => void, old: (at: number) => boolean) {
    this.listeners.add(listener);
    if (this.listeners.size === 1) this.watch(old);
    return () => {
      this.listeners.delete(listener);
      if (this.listeners.size === 0) this.unwatch();
    };
  }

  /** Hears every answer without asking for one. */
  readonly peek = (listener: () => void) => {
    this.peeks.add(listener);
    return () => {
      this.peeks.delete(listener);
    };
  };

  readonly refresh = (): Promise<void> => {
    this.running ??= this.read().finally(() => {
      this.running = null;
      this.schedule(0);
    });
    return this.running;
  };

  /** Reads after `running`, for a caller whose own write came after it began. */
  readonly reread = async (): Promise<void> => {
    if (this.running !== null) await this.running;
    return this.refresh();
  };

  /** The held answer, reading it first when there is none. */
  async value(): Promise<T> {
    if (this.state.data === null) await this.refresh();
    const { data, error } = this.state;
    if (data === null) throw error;
    return data;
  }

  set(change: (data: T | null) => T) {
    this.epoch += 1;
    this.emit({
      ...this.state,
      data: change(this.state.data),
      failed: false,
      error: null,
      at: Date.now(),
    });
  }

  private emit(state: CellState<T>) {
    this.state = state;
    for (const listener of this.listeners) listener();
    for (const listener of this.peeks) listener();
  }

  private async read() {
    const epoch = this.epoch;
    this.emit({ ...this.state, loading: true });
    try {
      const answer = await this.load();
      if (epoch === this.epoch)
        this.emit({
          // What did not change stays the same object, so it draws nothing.
          data: replaceEqualDeep(this.state.data, answer),
          failed: false,
          error: null,
          loading: false,
          at: Date.now(),
        });
      else this.emit({ ...this.state, loading: false });
    } catch (error) {
      this.emit(
        epoch === this.epoch
          ? { ...this.state, failed: true, error, loading: false }
          : { ...this.state, loading: false },
      );
    }
  }

  private watch(old: (at: number) => boolean) {
    const { at } = this.state;
    if (at === null || old(at)) void this.refresh();
    else this.schedule(Date.now() - at);
    this.app = AppState.addEventListener("change", (next) => {
      if (next === "active") void this.refresh();
      else this.unschedule();
    });
  }

  private unwatch() {
    this.unschedule();
    this.app?.remove();
    this.app = null;
  }

  private wait() {
    return typeof this.every === "function"
      ? this.every(this.state.data)
      : this.every;
  }

  /** `gone` is how much of the wait has passed already. */
  private schedule(gone: number) {
    this.unschedule();
    if (this.listeners.size === 0 || AppState.currentState !== "active") return;
    const wait = this.wait();
    if (wait === null) return;
    this.timer = setTimeout(
      () => void this.refresh(),
      Math.max(0, wait - gone),
    );
  }

  private unschedule() {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
  }
}

/** Keeps the cells a keyed read has opened, one per key. */
export class Cells<T> {
  private readonly held = new Map<string, Cell<T>>();
  constructor(
    private readonly load: (key: string) => Promise<T>,
    private readonly every: Every<T>,
  ) {}
  of(key: string): Cell<T> {
    const held = this.held.get(key);
    if (held !== undefined) return held;
    const cell = new Cell(() => this.load(key), this.every);
    this.held.set(key, cell);
    return cell;
  }
}

export interface CellReading<T> extends Reading<T> {
  readonly error: unknown;
  /** When `data` was read. */
  readonly at: number | null;
}

/** The screen a page is drawn in, which others may cover. */
interface Screen {
  isFocused(): boolean;
  addListener(type: "focus" | "blur", listener: () => void): () => void;
}

/**
 * Watches `cells` while `screen` is in front. Under another screen the page
 * hears what others read and asks for nothing itself. A page outside any
 * screen counts as in front.
 */
export function watchInFront<T>(
  screen: Screen | undefined,
  cells: readonly Cell<T>[],
  listener: () => void,
): () => void {
  let front = screen?.isFocused() ?? true;
  // A page reads when it opens and when the app returns. A covered one owes it.
  let owed = true;
  let app: NativeEventSubscription | null = null;
  const join = () => {
    app?.remove();
    app = null;
    if (!front) {
      app = AppState.addEventListener("change", (next) => {
        owed ||= next === "active";
      });
      return cells.map((cell) => cell.peek(listener));
    }
    const watch = owed ? "subscribe" : "resume";
    owed = false;
    return cells.map((cell) => cell[watch](listener));
  };
  let stops = join();
  const turn = (next: boolean) => {
    if (next === front) return;
    front = next;
    const before = stops;
    stops = join();
    for (const stop of before) stop();
  };
  const ends = [
    screen?.addListener("focus", () => turn(true)),
    screen?.addListener("blur", () => turn(false)),
  ];
  return () => {
    app?.remove();
    for (const end of ends) end?.();
    for (const stop of stops) stop();
  };
}

function useWatch<T>(cells: readonly Cell<T>[]) {
  const screen = use(NavigationContext);
  return useCallback(
    (listener: () => void) => watchInFront(screen, cells, listener),
    [screen, cells],
  );
}

type Quiet = "error" | "loading" | "at";

/**
 * `null` watches nothing and reads as an answer that has not come. The
 * component draws again for new `data` and a change of `failed`, and for the
 * rest only where it reads it, so a poll that brings nothing new draws nothing.
 */
export function useCell<T>(cell: Cell<T> | null): CellReading<T> {
  const subscribe = useWatch(
    useMemo(() => (cell === null ? [] : [cell]), [cell]),
  );
  const [reads] = useState(() => new Set<Quiet>());
  const last = useRef<CellState<T>>(empty);
  const drawn = useCallback(() => {
    const next = cell?.getSnapshot() ?? empty;
    const { current } = last;
    if (
      next.data !== current.data ||
      next.failed !== current.failed ||
      [...reads].some((name) => next[name] !== current[name])
    )
      last.current = next;
    return last.current;
  }, [cell, reads]);
  const { data, failed } = useSyncExternalStore(subscribe, drawn);
  const refresh = useCallback(
    () => cell?.refresh() ?? Promise.resolve(),
    [cell],
  );
  const read = <Name extends Quiet>(name: Name): CellState<T>[Name] => {
    reads.add(name);
    return (cell?.getSnapshot() ?? empty)[name];
  };
  return {
    data,
    failed,
    get error() {
      return read("error");
    },
    get at() {
      return read("at");
    },
    get loading() {
      return read("loading");
    },
    refresh,
  };
}

/** The last answer of a cell another page reads, or null before it has one. */
export function usePeek<T>(cell: Cell<T>): T | null {
  return useSyncExternalStore(cell.peek, () => cell.getSnapshot().data);
}

/** A value the pages of one account share, with nothing to load. */
export class Held<T> {
  private readonly listeners = new Set<() => void>();
  constructor(private value: T) {}
  readonly get = () => this.value;
  readonly set = (value: T) => {
    this.value = value;
    for (const listener of this.listeners) listener();
  };
  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
}

export function useHeld<T>(held: Held<T>): T {
  return useSyncExternalStore(held.subscribe, held.get);
}

/** Several cells at once, in order. `cells` must be stable between renders. */
export function useCells<T>(
  cells: readonly Cell<T>[],
): readonly CellState<T>[] {
  const last = useRef<readonly CellState<T>[]>([]);
  const subscribe = useWatch(cells);
  const read = useCallback(() => {
    const next = cells.map((cell) => cell.getSnapshot());
    const same =
      next.length === last.current.length &&
      next.every((state, index) => state === last.current[index]);
    if (!same) last.current = next;
    return last.current;
  }, [cells]);
  return useSyncExternalStore(subscribe, read);
}
