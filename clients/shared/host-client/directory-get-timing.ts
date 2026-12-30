/** Main sends only times and a per-process sequence for matching completions.
 * Each renderer sees only the reads it asked main to make. */
export interface DirectoryGet {
  readonly sequence: number;
  readonly path: "directory" | "fleet";
  readonly start: number;
  readonly end?: number;
}

// Keep a bounded history through delivery. A read still open when the
// sandbox hands off counts even if its answer never comes back.
const recent = new Map<number, DirectoryGet>();
let evicted = -Infinity;

export function receiveDirectoryGet(get: DirectoryGet): void {
  if (get.end !== undefined && !recent.has(get.sequence)) return;
  recent.set(get.sequence, get);
  if (recent.size > 128) {
    const first = recent.values().next().value;
    if (first) {
      recent.delete(first.sequence);
      evicted = first.start;
    }
  }
}

export function directoryGetsSince(origin: number) {
  const gets: Array<{
    path: DirectoryGet["path"];
    ms: number;
    endMs?: number;
  }> = [];
  let directory = 0;
  let fleet = 0;
  let pending = 0;
  for (const get of recent.values()) {
    if (get.start < origin) continue;
    if (get.path === "fleet") fleet++;
    else directory++;
    if (get.end === undefined) pending++;
    if (gets.length < 20)
      gets.push({
        path: get.path,
        ms: get.start - origin,
        ...(get.end !== undefined && { endMs: get.end - origin }),
      });
  }
  return {
    gets,
    counts: {
      get: directory + fleet,
      directory,
      fleet,
      pending,
      ...(evicted >= origin && { truncated: 1 }),
    },
  };
}
