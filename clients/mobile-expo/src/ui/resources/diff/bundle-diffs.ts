import type { Span } from "../../chat/markdown/highlight";
import { errorText } from "../files/load";
import { highlightDiff, lastNumber, longestLine, rowText } from "./DiffRows";
import { fillGaps, type DiffLine, type HunkLine } from "./lines";
import type { FileDiff } from "./read-diff";

export interface BundleEntry {
  /** What the file was when this was read. */
  readonly revision: string;
  readonly diff: FileDiff | null;
  readonly error: string | null;
  readonly rows: readonly DiffLine[];
  /** Characters in the longest of `rows`. */
  readonly longest: number;
  /** The highest line number in `rows`. */
  readonly last: number;
}
export type BundleSnapshot = ReadonlyMap<string, BundleEntry>;
/** Each file's coloured lines, in the order of its rows, once they are ready. */
export type BundleColours = ReadonlyMap<
  string,
  readonly (readonly Span[] | undefined)[]
>;

/** Where the diffs of a list of files come from. */
export interface DiffSource<F> {
  readonly keyOf: (file: F) => string;
  readonly pathOf: (file: F) => string;
  /** Moves when the file's diff would read differently. */
  readonly revisionOf: (file: F) => string;
  /** Files asked for in one read. */
  readonly pageSize: number;
  /** Answers in the order of `files`. `full` lifts the size limit. */
  readonly read: (
    files: readonly F[],
    full: boolean,
  ) => Promise<readonly FileDiff[]>;
  /** The whole file after the change. Null where it can't be read. */
  readonly readNewSide: ((file: F) => Promise<readonly string[]>) | null;
}

const NO_LINES = { rows: [], longest: 0, last: 0 };

interface Whole {
  readonly lines: readonly string[];
  readonly opened: ReadonlySet<number>;
}

/** The diffs of a list of files, read a page at a time as they come near. */
export class BundleDiffs<F> {
  private entries: BundleSnapshot = new Map();
  private spans: BundleColours = new Map();
  private readonly wholes = new Map<string, Whole>();
  private readonly highlights = new Map<string, () => void>();
  private readonly listeners = new Set<() => void>();
  private closed = false;

  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  readonly snapshot = () => this.entries;
  readonly colours = () => this.spans;

  private put(changes: readonly (readonly [string, BundleEntry])[]) {
    if (this.closed || changes.length === 0) return;
    this.entries = new Map([...this.entries, ...changes]);
    this.tell();
  }

  private tell() {
    for (const listener of this.listeners) listener();
  }

  /** Reads what is missing or out of date. Diffs shown before stay meanwhile. */
  want(files: readonly F[], source: DiffSource<F>) {
    const missing = files.filter(
      (file) =>
        this.entries.get(source.keyOf(file))?.revision !==
        source.revisionOf(file),
    );
    if (this.closed || missing.length === 0) return;
    this.put(
      missing.map((file) => {
        const known = this.entries.get(source.keyOf(file));
        return [
          source.keyOf(file),
          {
            revision: source.revisionOf(file),
            diff: known?.diff ?? null,
            error: null,
            rows: known?.rows ?? NO_LINES.rows,
            longest: known?.longest ?? 0,
            last: known?.last ?? 0,
          },
        ];
      }),
    );
    for (let from = 0; from < missing.length; from += source.pageSize)
      void this.readPage(
        missing.slice(from, from + source.pageSize),
        source,
        false,
      );
  }

  /** Reads one file again, without what is on screen for it now. */
  readOne(file: F, source: DiffSource<F>, full: boolean) {
    this.colour(source.keyOf(file), null);
    this.put([
      [
        source.keyOf(file),
        {
          revision: source.revisionOf(file),
          diff: null,
          error: null,
          ...NO_LINES,
        },
      ],
    ]);
    void this.readPage([file], source, full);
  }

  /** Failed files are read again the next time they are wanted. */
  forgetErrors() {
    this.put(
      [...this.entries].flatMap(([key, entry]) =>
        entry.error === null
          ? []
          : [[key, { ...entry, revision: "", error: null }] as const],
      ),
    );
  }

  private async readPage(
    files: readonly F[],
    source: DiffSource<F>,
    full: boolean,
  ) {
    const current = (file: F) =>
      this.entries.get(source.keyOf(file))?.revision ===
      source.revisionOf(file);
    try {
      const diffs = await source.read(files, full);
      files.forEach((file, index) => {
        const diff = diffs.at(index);
        if (this.closed || diff === undefined || !current(file)) return;
        this.wholes.delete(source.keyOf(file));
        this.show(file, source, source.revisionOf(file), diff, diff.rows);
      });
    } catch (error) {
      const message = errorText(error, "Your computer didn’t answer.");
      this.put(
        files.filter(current).flatMap((file) => {
          const key = source.keyOf(file);
          const entry = this.entries.get(key);
          return entry ? [[key, { ...entry, error: message }] as const] : [];
        }),
      );
    }
  }

  private show(
    file: F,
    source: DiffSource<F>,
    revision: string,
    diff: FileDiff,
    rows: readonly DiffLine[],
  ) {
    const key = source.keyOf(file);
    this.highlights.get(key)?.();
    this.colour(key, null);
    this.put([
      [
        key,
        {
          revision,
          diff,
          error: null,
          rows,
          longest: longestLine(rows.map(rowText)),
          last: lastNumber(rows),
        },
      ],
    ]);
    this.highlights.set(
      key,
      highlightDiff(rows, source.pathOf(file), (spans) => {
        if (this.closed || this.entries.get(key)?.rows !== rows) return;
        this.colour(key, spans);
        this.tell();
      }),
    );
  }

  private colour(
    key: string,
    spans: readonly (readonly Span[] | undefined)[] | null,
  ) {
    if (spans === null && !this.spans.has(key)) return;
    const next = new Map(this.spans);
    if (spans === null) next.delete(key);
    else next.set(key, spans);
    this.spans = next;
  }

  /** Rejects when the computer can't give the lines. */
  async openGap(file: F, source: DiffSource<F>, gap: HunkLine) {
    const key = source.keyOf(file);
    const before = this.entries.get(key);
    if (!source.readNewSide || !before?.diff) return;
    const known = this.wholes.get(key);
    const lines = known?.lines ?? (await source.readNewSide(file));
    const entry = this.entries.get(key);
    if (this.closed || !entry?.diff || entry.diff !== before.diff) return;
    const opened = new Set(this.wholes.get(key)?.opened).add(gap.after);
    this.wholes.set(key, { lines, opened });
    this.show(
      file,
      source,
      entry.revision,
      entry.diff,
      fillGaps(entry.diff.rows, lines, opened),
    );
  }

  close() {
    this.closed = true;
    for (const cancel of this.highlights.values()) cancel();
    this.listeners.clear();
  }
}
