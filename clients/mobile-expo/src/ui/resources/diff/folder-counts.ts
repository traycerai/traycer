/** Changed files by folder. Null where the computer can't read it with Git. */
export type Counts = ReadonlyMap<string, number | null>;

/** The counts a list of folders shows, asked for once the list opens. */
export interface CountSource {
  get(): Counts;
  subscribe(listener: () => void): () => void;
  ask(paths: readonly string[]): void;
}

const NO_COUNTS: Counts = new Map();
/** For a list that shows none. */
export const noCounts: CountSource = {
  get: () => NO_COUNTS,
  subscribe: () => () => undefined,
  ask: () => undefined,
};

const AT_ONCE = 2;

/**
 * Asks for each folder once, a few at a time: for the computer, each is a run
 * of Git over the whole folder.
 */
export class FolderCounts implements CountSource {
  private counts: Counts = NO_COUNTS;
  /** Every folder asked for, whether or not the computer answered. */
  private readonly settled = new Set<string>();
  private readonly running = new Set<string>();
  private waiting: string[] = [];
  private readonly listeners = new Set<() => void>();
  private lifetime = new AbortController();

  /** `read` gives undefined when the computer didn't answer. */
  constructor(
    private readonly read: (
      path: string,
      signal: AbortSignal,
    ) => Promise<number | null | undefined>,
  ) {}

  readonly get = () => this.counts;
  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  readonly ask = (paths: readonly string[]) => {
    for (const path of paths)
      if (
        !this.settled.has(path) &&
        !this.running.has(path) &&
        !this.waiting.includes(path)
      )
        this.waiting.push(path);
    this.next();
  };

  /**
   * The counts of `paths` once all are in, or what is known after `within`
   * milliseconds. The folders not reached by then are not asked for.
   */
  within(paths: readonly string[], within: number): Promise<Counts> {
    this.ask(paths);
    const known = () => paths.every((path) => this.settled.has(path));
    if (known()) return Promise.resolve(this.counts);
    return new Promise((resolve) => {
      const end = () => {
        clearTimeout(timer);
        stop();
        this.waiting = this.waiting.filter((path) => !paths.includes(path));
        resolve(this.counts);
      };
      const timer = setTimeout(end, within);
      const stop = this.subscribe(() => {
        if (known()) end();
      });
    });
  }

  close() {
    this.lifetime.abort();
    this.lifetime = new AbortController();
    this.waiting = [];
    this.running.clear();
  }

  private next() {
    const { signal } = this.lifetime;
    while (this.running.size < AT_ONCE) {
      const path = this.waiting.shift();
      if (path === undefined) return;
      this.running.add(path);
      const settle = (count: number | null | undefined) => {
        if (signal.aborted) return;
        this.running.delete(path);
        this.settled.add(path);
        if (count !== undefined)
          this.counts = new Map(this.counts).set(path, count);
        for (const listener of this.listeners) listener();
        this.next();
      };
      this.read(path, signal).then(settle, () => settle(undefined));
    }
  }
}
