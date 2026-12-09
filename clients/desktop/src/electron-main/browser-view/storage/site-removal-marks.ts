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

  mark(site: string): void {
    this.count += 1;
    this.latest.set(site, this.count);
  }

  generation(): number {
    return this.count;
  }

  removedSince(site: string, generation: number): boolean {
    return (this.latest.get(site) ?? 0) > generation;
  }
}
