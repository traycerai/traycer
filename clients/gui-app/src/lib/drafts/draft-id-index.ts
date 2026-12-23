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
 * hands it to the record the write made. Where two rows carry one id, the
 * first in record order answers; a write that touches such an id, or brings
 * in an id a row already carries, has that one id looked up again in the new
 * record, and every other id keeps its entry.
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
    const relocate = new Set<string>();
    for (const draftId of change.moved) {
      if (this.shared.has(draftId)) relocate.add(draftId);
    }
    for (const draftId of change.left) {
      if (this.shared.has(draftId)) relocate.add(draftId);
      else this.locations.delete(draftId);
    }
    const arrived = change.arrived;
    if (arrived !== null) {
      if (relocate.has(arrived.draftId) || this.locations.has(arrived.draftId))
        relocate.add(arrived.draftId);
      else this.locations.set(arrived.draftId, arrived.location);
    }
    for (const draftId of relocate) this.relocate(next, draftId);
    this.owner = next;
  }

  /** Drop the index unless it describes `current`, the store's record now. */
  release(current: Source): void {
    if (this.owner !== null && this.owner !== current) this.drop();
  }

  /** Look up `draftId` alone in `source`: its first row, and whether shared. */
  private relocate(source: Source, draftId: string): void {
    const found: {
      first: { readonly location: Location } | null;
      rows: number;
    } = { first: null, rows: 0 };
    this.visit(source, (candidate, location) => {
      if (candidate !== draftId) return;
      found.rows += 1;
      found.first ??= { location };
    });
    if (found.first === null) this.locations.delete(draftId);
    else this.locations.set(draftId, found.first.location);
    if (found.rows > 1) this.shared.add(draftId);
    else this.shared.delete(draftId);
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
  /** Ids of rows the write moved in record order, past rows it left alone. */
  readonly moved: ReadonlyArray<string>;
}
