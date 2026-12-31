/**
 * The artifact index stores this process holds. A task read through the index
 * lane keeps no artifact list, only the levels and pins it shows, so its
 * artifacts are counted here rather than in its replica's projection counts.
 * Counted, not charged to a budget. The lane's per-connection budgets bound
 * only what a store's lane covers; the count also takes the ranges the store
 * keeps cached beside them.
 */
export interface ArtifactIndexRowBook {
  /** Counts what `rows` answers until the returned function is called. */
  attach(rows: () => number): () => void;
  /** The rows every attached store holds: its level rows plus its pins. */
  rowCount(): number;
}

export function createArtifactIndexRowBook(): ArtifactIndexRowBook {
  const sources = new Set<() => number>();
  return {
    attach(rows) {
      // Each attachment is its own entry, so one store attached twice counts
      // twice until both are removed.
      const entry = (): number => rows();
      sources.add(entry);
      return () => {
        sources.delete(entry);
      };
    },
    rowCount() {
      let total = 0;
      for (const rows of sources) total += rows();
      return total;
    },
  };
}
