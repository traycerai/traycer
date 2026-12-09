/**
 * The removals one jar has performed, by site, in the order it performed
 * them. A host's write takes {@link generation} as it arrives, and lands
 * nothing for a site {@link removedSince} then: the host built it from a copy
 * older than that removal.
 */
export class SiteRemovalMarks {
  private count = 0;
  /** The {@link count} at each site's latest removal. */
  private readonly latest = new Map<string, number>();
  private readonly listeners = new Set<() => void>();

  mark(site: string): void {
    this.count += 1;
    this.latest.set(site, this.count);
    for (const listener of [...this.listeners]) listener();
  }

  /** Calls `listener` after each removal is marked, until the returned stop. */
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  generation(): number {
    return this.count;
  }

  removedSince(site: string, generation: number): boolean {
    return (this.latest.get(site) ?? 0) > generation;
  }
}
