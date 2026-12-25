/**
 * The sites the person imported or used on this computer that a machine has
 * not been told of. Every capture to a machine names them until the machine
 * answers one that did. In memory only.
 */
export class BrowserSessionsOwedSites {
  /** By host id, each site under the mark of when it was last added. */
  private readonly byHost = new Map<string, Map<string, number>>();
  private mark = 0;

  add(hostId: string, site: string): void {
    const sites = this.byHost.get(hostId) ?? new Map<string, number>();
    this.mark += 1;
    sites.set(site, this.mark);
    this.byHost.set(hostId, sites);
  }

  /** What `hostId` is owed now. */
  owedTo(hostId: string): ReadonlyMap<string, number> {
    return new Map(this.byHost.get(hostId));
  }

  /**
   * `hostId` answered a capture that named `named`. A site added again since
   * stays owed: that capture may have read the jar before the later change.
   */
  answered(hostId: string, named: ReadonlyMap<string, number>): void {
    for (const [site, mark] of named) {
      if (this.byHost.get(hostId)?.get(site) === mark) this.drop(hostId, site);
    }
  }

  drop(hostId: string, site: string): void {
    this.byHost.get(hostId)?.delete(site);
  }

  dropSite(site: string): void {
    for (const sites of this.byHost.values()) sites.delete(site);
  }

  dropHost(hostId: string): void {
    this.byHost.delete(hostId);
  }

  clear(): void {
    this.byHost.clear();
  }
}
