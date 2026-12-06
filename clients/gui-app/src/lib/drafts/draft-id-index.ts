/**
 * Where each draft id sits in one draft store's current record, so a lookup
 * by id costs no pass over the stored drafts. A drafts listing looks up every
 * listed row and tombstone by id, and writes as it goes.
 *
 * The index describes exactly one record, its owner. A lookup on any other
 * record builds the index for that record first, so a write the index was not
 * told about leaves it unused, never wrong; the store releases it on such a
 * write (`release`), so it holds no record the store has left. A writer that
 * knows the ids it moves calls `carry`, which edits the index in place and
 * hands it to the record the write made. A change it cannot apply in place
 * drops the index for the next lookup to build: an id two rows carry, an
 * arriving id a row already carries, or rows reordered while an id is shared.
 * Where two rows carry one id, the first in record order answers.
 */
export class DraftIdIndex<Source extends object, Location> {
  private owner: Source | null = null;
  private readonly locations = new Map<string, Location>();
  /** Ids more than one row carries, whose answer depends on row order. */
  private readonly shared = new Set<string>();

  constructor(
    /** Calls `add` for every row's id and location, in record order. */
    private readonly visit: (
      source: Source,
      add: (draftId: string, location: Location) => void,
    ) => void,
  ) {}

  /** Where `source` holds `draftId`, or `undefined` when no row does. */
  find(source: Source, draftId: string): Location | undefined {
    if (this.owner !== source) this.build(source);
    return this.locations.get(draftId);
  }

  /** `next` is `source` with `change` applied and nothing else. */
  carry(source: Source, next: Source, change: DraftIdChange<Location>): void {
    if (this.owner !== source) return;
    if (change.reordered && this.shared.size > 0) {
      this.drop();
      return;
    }
    for (const draftId of change.left) {
      if (this.shared.has(draftId)) {
        this.drop();
        return;
      }
      this.locations.delete(draftId);
    }
    if (change.arrived !== null) {
      if (this.locations.has(change.arrived.draftId)) {
        this.drop();
        return;
      }
      this.locations.set(change.arrived.draftId, change.arrived.location);
    }
    this.owner = next;
  }

  /** Drop the index unless it describes `current`, the store's record now. */
  release(current: Source): void {
    if (this.owner !== null && this.owner !== current) this.drop();
  }

  private drop(): void {
    this.owner = null;
    this.locations.clear();
    this.shared.clear();
  }

  private build(source: Source): void {
    this.drop();
    this.visit(source, (draftId, location) => {
      if (this.locations.has(draftId)) this.shared.add(draftId);
      else this.locations.set(draftId, location);
    });
    this.owner = source;
  }
}

/** What one write did to a record's ids. */
export interface DraftIdChange<Location> {
  /** Ids no longer at the location they had: removed, re-keyed or replaced. */
  readonly left: ReadonlyArray<string>;
  /** An id now at `location`: a new row, a re-keyed row or a replaced row. */
  readonly arrived: {
    readonly draftId: string;
    readonly location: Location;
  } | null;
  /** Rows the write did not move changed order. */
  readonly reordered: boolean;
}
