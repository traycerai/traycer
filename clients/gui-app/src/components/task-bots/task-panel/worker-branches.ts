const RADIX = 32;

export interface WorkerCounts {
  failed: number;
  asking: number;
  working: number;
}

interface Branch {
  /** Includes work under archived threads without duplicating disclosure counts. */
  retained: number | undefined;
  counts: WorkerCounts | undefined;
  ordered: readonly string[] | undefined;
  listed: number;
}

// The same index can serve multiple panels. Copy only the path to a changed
// branch, even when an unrelated deep chain has counts at every row.
export interface BranchPage {
  readonly pages?: readonly (BranchPage | undefined)[];
  readonly entries?: readonly (Branch | undefined)[];
}

export function readBranch(
  page: BranchPage | undefined,
  slot: number,
): Branch | undefined {
  while (slot >= RADIX && page) {
    page = page.pages?.[slot % RADIX];
    slot = Math.floor(slot / RADIX);
  }
  return page?.entries?.[slot];
}

export function writeBranch(
  page: BranchPage,
  slot: number,
  value: Branch,
): BranchPage {
  if (slot < RADIX) {
    const entries = page.entries?.slice() ?? [];
    entries[slot] = value;
    return { ...page, entries };
  }
  const pages = page.pages?.slice() ?? [];
  const i = slot % RADIX;
  pages[i] = writeBranch(pages[i] ?? {}, Math.floor(slot / RADIX), value);
  return { ...page, pages };
}
