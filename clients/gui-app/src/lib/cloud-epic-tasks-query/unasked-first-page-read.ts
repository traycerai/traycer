import type { QueryClient, QueryKey } from "@tanstack/react-query";
import type { ListTasksResponse } from "@traycer/protocol/host/epic/unary-schemas";

/**
 * The first-page reads nobody asked for: those a list on screen makes of
 * itself, and the activity layer's. One either replaces the page with an
 * answer that is no less than it, or changes nothing: not the rows, and not
 * whether the page is stale.
 */

/**
 * Who made such a read. A list's own also gives way to a cursor read that
 * continues the page; the activity layer's brings in a task the person has
 * just worked in, and does not wait.
 */
export type UnaskedReader = "list" | "tick" | "activity";

// Row age and count freshness differ after an omitted response. Tie both
// the dispatch and last committed verdict to this exact cached query.
export interface FacetRead {
  readonly counts: ListTasksResponse["facets"];
  mode: "eligible" | "rows" | "full";
  carried: boolean;
}

const facetReads = new WeakMap<object, FacetRead>();

export function beginFacetRead(
  query: object,
  counts: ListTasksResponse["facets"],
): FacetRead {
  const read: FacetRead = {
    counts,
    mode: counts !== undefined ? "eligible" : "full",
    carried: facetReads.get(query)?.carried ?? false,
  };
  facetReads.set(query, read);
  return read;
}

/** Upgrade a waiting tick in place. Only supersede a request that actually
 * omitted counts. A full request, including a legacy one, can finish. */
export function needsFacetRead(query: object, idle: boolean): boolean {
  const read = facetReads.get(query);
  if (!read) return false;
  if (idle) return read.carried;
  if (read.mode === "eligible") read.mode = "full";
  return read.mode === "rows";
}

/** Set while {@link readFirstPageUnasked} starts its read. */
let startingFor: UnaskedReader | null = null;
/** The dispatches it started, each known by the signal its retries share. */
const unaskedDispatches = new WeakMap<AbortSignal, UnaskedReader>();

/**
 * An unasked read failed, or its answer was less than the page. Terminal for
 * the production QueryClient: the reader's own next read is its retry.
 */
export class UnaskedFirstPageReadError extends Error {
  /** Something else had already made the page stale. */
  readonly pageWasStale: boolean;

  constructor(cause: unknown, pageWasStale: boolean) {
    super(cause instanceof Error ? cause.message : String(cause), { cause });
    this.name = "UnaskedFirstPageReadError";
    this.pageWasStale = pageWasStale;
  }
}

/**
 * Runs `read`, a refetch of `queryKey`, as one nobody asked for. TanStack calls
 * the query function before `read` returns, so only that dispatch is marked,
 * and one that cancels it is not.
 */
export async function readFirstPageUnasked<Result>(
  page: { readonly queryClient: QueryClient; readonly queryKey: QueryKey },
  reader: UnaskedReader,
  read: () => Promise<Result>,
): Promise<Result> {
  startingFor = reader;
  let reading: Promise<Result>;
  try {
    reading = read();
  } finally {
    startingFor = null;
  }
  const result = await reading;
  const query = page.queryClient
    .getQueryCache()
    .find({ queryKey: page.queryKey, exact: true });
  const error = query?.state.error;
  // TanStack makes a page stale when a read of it fails. The next list to show
  // it would then read it as a first load does, and lose what this one kept.
  if (error instanceof UnaskedFirstPageReadError && !error.pageWasStale) {
    query?.setState({ isInvalidated: false });
  }
  return result;
}

/**
 * Who made this dispatch, `null` where somebody asked for it. Called by the
 * query function as it starts, with its own signal.
 */
export function unaskedReaderOf(signal: AbortSignal): UnaskedReader | null {
  if (startingFor !== null) unaskedDispatches.set(signal, startingFor);
  return unaskedDispatches.get(signal) ?? null;
}

/** `answer`, where it may take the place of `held`; otherwise it fails. */
export async function answerReplacing(
  held: ListTasksResponse,
  answer: Promise<ListTasksResponse>,
  page: {
    readonly signal: AbortSignal;
    /**
     * A cursor read that this one gives way to has started or ended since: the
     * pages after `held` may be ones the answer cannot be placed before.
     */
    readonly wasExtended: () => boolean;
    readonly isStale: () => boolean;
  },
): Promise<ListTasksResponse> {
  try {
    const next = await answer;
    if (page.wasExtended()) {
      throw new Error("More of this task list was loaded meanwhile.");
    }
    const cloudPage = next.completeness?.cloudPage ?? "settled";
    if (cloudPage !== "settled" && cloudPage !== held.completeness?.cloudPage) {
      throw new Error("The answer lacks the cloud tasks this list holds.");
    }
    return next;
  } catch (cause) {
    page.signal.throwIfAborted();
    throw new UnaskedFirstPageReadError(cause, page.isStale());
  }
}
