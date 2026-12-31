import {
  landingDraftIsRetired,
  readLandingDraftRetirement,
} from "@/lib/drafts/landing-draft-retirement";
import { isWebApp } from "@/lib/mobile-app";
import { appLogger, describeLogError } from "@/lib/logger";
import {
  recordMapStorageKey,
  recordMapStoragePrefix,
} from "@/lib/persist/keys";
import { sameJsonContent } from "@/stores/home/landing-draft-content";
import type { LandingDraftTab } from "@/stores/home/landing-draft-store";
import type { ChatRunSettingsPreUltracode } from "@traycer/protocol/persistence/epic/foundation";

/**
 * One start-page draft as the website stores it: the JSON under
 * `landingDraftRowKey`. What belongs to one browser tab is not in it.
 * `lastTouchedAt` is the row's version: every change that is saved makes it
 * later, and a moved caret is not a change.
 */
export type LandingDraftRow = Omit<
  LandingDraftTab,
  "closedOnThisDevice" | "settings"
> & {
  /** Without the Ultracode request: a stored draft comes back with it off. */
  readonly settings: ChatRunSettingsPreUltracode | null;
};

/** What a deleted or sent draft leaves under its key. Its id never comes back. */
const DELETED_ROW = "null";

/**
 * Where drafts with a marker (`LandingDraftTab.intro`) are kept. The marker
 * stays on this device; the draft itself is saved elsewhere like any other.
 */
export function deviceOnlyDraftsKey(name: string): string {
  return `${name}:device-only`;
}

/** `name` is the account's `landingDraftKey`. */
export function landingDraftRowKey(
  name: string,
  id: string,
  deviceOnly: boolean,
): string {
  return recordMapStorageKey(deviceOnly ? deviceOnlyDraftsKey(name) : name, id);
}

/** The draft a storage key belongs to, or `null` when it is no draft row. */
export function landingDraftRowId(
  name: string,
  key: string | null,
): string | null {
  const prefix = [name, deviceOnlyDraftsKey(name)]
    .map(recordMapStoragePrefix)
    .find((candidate) => key?.startsWith(candidate) === true);
  return key === null || prefix === undefined
    ? null
    : decodeURIComponent(key.slice(prefix.length));
}

interface StoredRow {
  readonly text: string;
  readonly row: Pick<LandingDraftTab, "lastTouchedAt"> &
    Readonly<Record<string, unknown>>;
}

interface SeenRow {
  /** The draft in memory that `row` stands for. */
  readonly draft: LandingDraftTab;
  /** What this tab writes for the draft while nobody changes it. */
  readonly row: LandingDraftRow;
  /** The entry as this tab last wrote it or took it in. */
  readonly stored: string;
}

export type IncomingLandingRow =
  | { readonly kind: "none" }
  | { readonly kind: "deleted" }
  /** Removed without being deleted: a host no longer lists it. */
  | { readonly kind: "gone" }
  | ({ readonly kind: "row" } & StoredRow);

type ToRow = (draft: LandingDraftTab) => LandingDraftRow;

/** The later version; for the same moment every tab picks the same text. */
function isNewer(left: StoredRow, right: StoredRow): boolean {
  return left.row.lastTouchedAt === right.row.lastTouchedAt
    ? left.text > right.text
    : left.row.lastTouchedAt > right.row.lastTouchedAt;
}

function parseRow(text: string): StoredRow | null {
  try {
    const parsed: unknown = JSON.parse(text);
    if (typeof parsed !== "object" || parsed === null) return null;
    const row: Record<string, unknown> = { ...parsed };
    const { lastTouchedAt } = row;
    return {
      text,
      row: {
        ...row,
        lastTouchedAt: typeof lastTouchedAt === "number" ? lastTouchedAt : 0,
      },
    };
  } catch (error) {
    appLogger.warn("[landing-draft] a stored draft could not be read", {
      error: describeLogError(error),
    });
    return null;
  }
}

function readEntry(name: string, id: string): string | null {
  // A draft in both places (a write that stopped half way) is a marked one.
  return (
    window.localStorage.getItem(landingDraftRowKey(name, id, true)) ??
    window.localStorage.getItem(landingDraftRowKey(name, id, false))
  );
}

/** Writes the entry in its place, then clears the other. Throws when it did not stay. */
function writeEntry(
  name: string,
  id: string,
  deviceOnly: boolean,
  text: string,
): void {
  const key = landingDraftRowKey(name, id, deviceOnly);
  window.localStorage.setItem(key, text);
  if (window.localStorage.getItem(key) !== text)
    throw new Error("The draft was not saved.");
  window.localStorage.removeItem(landingDraftRowKey(name, id, !deviceOnly));
}

function storedIds(name: string): readonly string[] {
  const ids = new Set<string>();
  for (let index = 0; index < window.localStorage.length; index += 1) {
    const id = landingDraftRowId(name, window.localStorage.key(index));
    if (id !== null) ids.add(id);
  }
  return [...ids];
}

/**
 * The website's start-page drafts of one account, a `localStorage` entry each,
 * so that a tab saves only the drafts it changed and never writes over one it
 * has not heard of. `localStorage`, because a row must be saved while the page
 * is closing.
 */
export class LandingDraftRows {
  private readonly seen = new Map<string, SeenRow>();
  /** The latest row this tab knew of each draft it ended. */
  private readonly ended = new Map<string, StoredRow>();

  constructor(
    private readonly toRow: ToRow,
    /** Text of another tab, never shown in this one, is being written over. */
    private readonly onOverwrite: (row: StoredRow["row"]) => void,
  ) {}

  reset(): void {
    this.seen.clear();
    this.ended.clear();
  }

  /** Every saved row that is not deleted, oldest first. */
  read(name: string): readonly StoredRow[] {
    return storedIds(name)
      .flatMap((id) => {
        const text = readEntry(name, id);
        if (isWebApp() && text === DELETED_ROW) {
          const receipt = readLandingDraftRetirement(id);
          if (
            receipt?.confirmedAt !== undefined &&
            !receipt.pendingDelete &&
            Date.now() - receipt.confirmedAt > 30 * 24 * 60 * 60 * 1_000
          ) {
            for (const deviceOnly of [false, true]) {
              const key = landingDraftRowKey(name, id, deviceOnly);
              if (window.localStorage.getItem(key) === DELETED_ROW)
                window.localStorage.removeItem(key);
            }
          }
        }
        const stored =
          text === null || text === DELETED_ROW ? null : parseRow(text);
        return stored === null ? [] : [stored];
      })
      .sort((left, right) => (isNewer(left, right) ? 1 : -1));
  }

  ids(name: string): readonly string[] {
    return storedIds(name);
  }

  /** `draft` now stands for `stored`, so only its next change is written. */
  took(draft: LandingDraftTab, stored: StoredRow): void {
    this.seen.set(draft.id, {
      draft,
      row: {
        ...this.toRow(draft),
        lastTouchedAt: stored.row.lastTouchedAt,
      },
      stored: stored.text,
    });
  }

  /**
   * Saves the drafts this tab changed, and removes the ones it no longer has.
   * A full storage throws, after every other draft was tried; what did not fit
   * is tried again with the next change.
   */
  save(name: string, drafts: ReadonlyArray<LandingDraftTab>): void {
    const failures: unknown[] = [];
    const attempt = (run: () => void): void => {
      try {
        run();
      } catch (error) {
        failures.push(error);
      }
    };
    const held = new Set(drafts.map((draft) => draft.id));
    for (const draft of drafts) attempt(() => this.saveDraft(name, draft));
    for (const [id, seen] of this.seen) {
      if (!held.has(id)) attempt(() => this.remove(name, id, seen));
    }
    if (failures.length > 0) throw failures[0];
  }

  /**
   * A computer has the text of `draft` that storage refused. The older text in
   * the saved row is no unsent edit any more: after a reload it must give way
   * to the computer's, and not stand against it as a change made here.
   */
  giveWay(name: string, draft: LandingDraftTab): void {
    const { id, adoption, ownerHostId, origin, syncedGeneration } = draft;
    const seen = this.seen.get(id);
    if (
      adoption.state !== "adopted" ||
      seen === undefined ||
      seen.row.generation <= seen.row.syncedGeneration ||
      readEntry(name, id) !== seen.stored
    )
      return;
    const row: LandingDraftRow = {
      ...seen.row,
      adoption,
      ownerHostId,
      origin,
      generation: syncedGeneration,
      syncedGeneration,
      lastTouchedAt: seen.row.lastTouchedAt + 1,
    };
    const text = JSON.stringify(row);
    writeEntry(name, id, row.intro !== undefined, text);
    this.seen.set(id, { ...seen, row, stored: text });
  }

  /** `draft` as a row, when it holds text that no saved row has. */
  unsaved(draft: LandingDraftTab): StoredRow | null {
    const row = this.rowOf(draft);
    return this.changesText(row) ? { text: JSON.stringify(row), row } : null;
  }

  /** `draft` holds text that could not be saved and is later than `stored`. */
  unsavedWins(draft: LandingDraftTab, stored: StoredRow): boolean {
    const own = this.unsaved(draft);
    return own !== null && isNewer(own, stored);
  }

  /** Whose draft the saved row of `id` says it is, whichever tab wrote it. */
  savedOrigin(name: string, id: string): unknown {
    const text = readEntry(name, id);
    return text === null || text === DELETED_ROW
      ? null
      : parseRow(text)?.row.origin;
  }

  /** Another tab gave draft `id` other text, taken in here or not. */
  hasOtherText(name: string, id: string): boolean {
    const text = readEntry(name, id);
    const seen = this.seen.get(id);
    if (seen === undefined || text === null || text === DELETED_ROW)
      return false;
    return (
      text !== seen.stored &&
      JSON.stringify(parseRow(text)?.row.content) !==
        JSON.stringify(seen.row.content)
    );
  }

  /** This tab ends draft `id`: its row, if another tab gave it other text. */
  end(name: string, id: string): StoredRow["row"] | null {
    const text = readEntry(name, id);
    const stored =
      text === null || text === DELETED_ROW ? null : parseRow(text);
    if (stored === null) return null;
    this.ended.set(id, stored);
    return this.hasOtherText(name, id) ? stored.row : null;
  }

  /**
   * `text` as a row, when another tab saved it in a draft that this one was
   * ending at the same moment. Nothing orders the two: a save cannot wait for
   * a lock while its page closes.
   */
  savedAfterEnd(id: string, text: string | null): StoredRow["row"] | null {
    const known = this.ended.get(id);
    if (known === undefined || text === null || text === DELETED_ROW)
      return null;
    const stored = parseRow(text);
    if (
      stored === null ||
      !isNewer(stored, known) ||
      JSON.stringify(stored.row.content) === JSON.stringify(known.row.content)
    )
      return null;
    this.ended.set(id, stored);
    return stored.row;
  }

  /** Puts back the row of a draft this tab still uses, removed by another. */
  putBack(name: string, id: string): void {
    const seen = this.seen.get(id);
    if (seen !== undefined && readEntry(name, id) === null)
      writeEntry(name, id, seen.row.intro !== undefined, seen.stored);
  }

  /**
   * What the entry of `id` means for this tab after another one wrote it. An
   * entry older than what this tab holds comes from two tabs saving at once:
   * ours is written once more, and the other tab takes it in.
   */
  incoming(name: string, id: string): IncomingLandingRow {
    const text = readEntry(name, id);
    const seen = this.seen.get(id);
    if (text === null) return { kind: seen === undefined ? "none" : "gone" };
    if (text === DELETED_ROW) return { kind: "deleted" };
    if (text === seen?.stored) return { kind: "none" };
    const stored = parseRow(text);
    if (stored === null) return { kind: "none" };
    if (
      seen === undefined ||
      isNewer(stored, { text: seen.stored, row: { ...seen.row } })
    )
      return { kind: "row", ...stored };
    if (JSON.stringify(stored.row.content) !== JSON.stringify(seen.row.content))
      this.onOverwrite(stored.row);
    writeEntry(name, id, seen.row.intro !== undefined, seen.stored);
    return { kind: "none" };
  }

  private changesText(row: LandingDraftRow): boolean {
    const seen = this.seen.get(row.id);
    return (
      seen === undefined || !sameJsonContent(row.content, seen.row.content)
    );
  }

  /**
   * With the same text, the caret and its time are not a change. A time from
   * a device whose clock is ahead is cut to this one's, which every tab of the
   * browser shares, or later typing here would count as older.
   */
  private rowOf(draft: LandingDraftTab): LandingDraftRow {
    const row = this.toRow(draft);
    const seen = this.seen.get(draft.id);
    return seen === undefined || this.changesText(row)
      ? { ...row, lastTouchedAt: Math.min(row.lastTouchedAt, Date.now()) }
      : {
          ...row,
          selection: seen.row.selection,
          lastTouchedAt: seen.row.lastTouchedAt,
        };
  }

  private saveDraft(name: string, draft: LandingDraftTab): void {
    const { id } = draft;
    const seen = this.seen.get(id);
    if (seen?.draft === draft) return;
    const row = this.rowOf(draft);
    if (
      seen !== undefined &&
      JSON.stringify(row) === JSON.stringify(seen.row)
    ) {
      this.seen.set(id, { ...seen, draft });
      return;
    }
    if (landingDraftIsRetired(id)) return;
    const next = this.nextVersion(row, readEntry(name, id), seen);
    if (next === null) return;
    const text = JSON.stringify(next);
    writeEntry(name, id, next.intro !== undefined, text);
    this.seen.set(id, { draft, row: next, stored: text });
  }

  /** The row to write over `current`, or `null` when `current` stands. */
  private nextVersion(
    row: LandingDraftRow,
    current: string | null,
    seen: SeenRow | undefined,
  ): LandingDraftRow | null {
    if (current === DELETED_ROW) return null;
    // Nobody wrote since: this follows what it read, whatever the clocks say.
    if (seen !== undefined && current === seen.stored)
      return {
        ...row,
        lastTouchedAt: Math.max(row.lastTouchedAt, seen.row.lastTouchedAt + 1),
      };
    // Another tab changed or removed it first. Only later text wins over
    // that; its `storage` event brings the rest here.
    if (!this.changesText(row)) return null;
    const stored = current === null ? null : parseRow(current);
    if (stored === null) return row;
    if (!isNewer({ text: JSON.stringify(row), row }, stored)) return null;
    this.onOverwrite(stored.row);
    return row;
  }

  private remove(name: string, id: string, seen: SeenRow): void {
    const current = readEntry(name, id);
    if (landingDraftIsRetired(id)) {
      if (current !== DELETED_ROW)
        writeEntry(name, id, seen.row.intro !== undefined, DELETED_ROW);
    } else if (current === seen.stored) {
      for (const deviceOnly of [true, false])
        window.localStorage.removeItem(
          landingDraftRowKey(name, id, deviceOnly),
        );
    }
    this.seen.delete(id);
  }
}
