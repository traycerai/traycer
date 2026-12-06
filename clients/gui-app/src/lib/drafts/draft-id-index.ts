/**
 * Where each draft id sits in one draft store's current record, so a lookup
 * by id costs no pass over the stored drafts. A drafts listing looks up every
 * listed row and tombstone by id, and writes as it goes.
 *
 * The index describes exactly one record, its owner. A lookup on any other
 * record builds the index for that record first, so a write the index was not
 * told about leaves it unused, never wrong. A writer that knows the one id it
 * moves calls `carry`, which edits the index in place and hands it to the
 * record the write made; a change it cannot apply in place (an id two rows
 * carry, or an id arriving that a row already carries) drops the index for
 * the next lookup to build. Where two rows carry one id, the first in record
 * order answers.
 */
export class DraftIdIndex<Source extends object, Location> {
  private owner: Source | null = null;
  private readonly locations = new Map<string, Location>();
  /** Ids more than one row carries; a change to one of them drops the index. */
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

  /**
   * `next` is `source` with at most one id moved: `left` no longer at the
   * location it had, `arrived` now at its location. A write that moves no id
   * passes `null` for both; a row whose location object changes (a landing
   * row) passes its id as both.
   */
  carry(
    source: Source,
    next: Source,
    left: string | null,
    arrived: { readonly draftId: string; readonly location: Location } | null,
  ): void {
    if (this.owner !== source) return;
    this.owner = null;
    if (left !== null) {
      if (this.shared.has(left)) return;
      this.locations.delete(left);
    }
    if (arrived !== null) {
      if (this.locations.has(arrived.draftId)) return;
      this.locations.set(arrived.draftId, arrived.location);
    }
    this.owner = next;
  }

  private build(source: Source): void {
    this.locations.clear();
    this.shared.clear();
    this.visit(source, (draftId, location) => {
      if (this.locations.has(draftId)) this.shared.add(draftId);
      else this.locations.set(draftId, location);
    });
    this.owner = source;
  }
}
