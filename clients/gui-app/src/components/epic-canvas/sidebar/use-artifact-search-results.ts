/**
 * The artifact-search request, and everything that decides what a surface may
 * render from it.
 *
 * Kept apart from any one search UI because the subtleties here are not about
 * presentation and must not be re-derived per surface: which host is asked,
 * which filters compose into the request versus which are applied to the
 * response, when a previous result may still be shown, and how an unsupported
 * host is told apart from a failure. A second surface reimplementing this would
 * agree with the first only until one of them was edited.
 */
import { useCallback, useMemo, useState, useSyncExternalStore } from "react";
import { useShallow } from "zustand/react/shallow";
import type {
  SearchArtifactHit,
  SearchArtifactsResponse,
} from "@traycer/protocol/host/epic/unary-schemas";
import { useEpicSessionHostClient } from "@/hooks/epic/use-epic-session-host-client";
import { useEpicSessionHostId } from "@/hooks/epic/use-epic-session-host-id";
import { useEpicStore } from "@/hooks/use-epic-store";
import {
  isArtifactUnread,
  useArtifactReadStateStore,
} from "@/stores/epics/artifact-read-state-store";
import {
  ARTIFACT_READ,
  artifactStatusesMatching,
  useArtifactFilter,
  type ArtifactReadFilter,
} from "@/stores/epics/left-panel-store";
import { useEpicSearchArtifacts } from "@/hooks/epic/use-epic-search-artifacts-query";
import { redialHostForRetry } from "@/lib/host/session-connectivity";
import { isUnservedMethodCode } from "@traycer-clients/shared/host-client/host-rpc-routing";
import type { ArtifactProjection } from "@/stores/epics/open-epic/types";
import { useArtifactIndexSession } from "@/stores/epics/artifact-index/artifact-index-session-context";
import { useArtifactPins } from "@/stores/epics/artifact-index/use-artifact-pins";
import type { ArtifactPinView } from "@/stores/epics/artifact-index/use-artifact-pin";
import { READ_STATE_UNAVAILABLE_TITLE } from "./read-state-unavailable-copy";

const EMPTY_HITS: ReadonlyArray<SearchArtifactHit> = Object.freeze([]);

const NO_HIT_IDS: readonly string[] = Object.freeze([]);
const NO_ARTIFACTS: Readonly<Record<string, ArtifactProjection>> =
  Object.freeze({});

export interface ArtifactSearchResults {
  /** Whether a non-blank query is in flight or answered. */
  readonly searchActive: boolean;
  /** Hits after the renderer-only read filter. */
  readonly results: ReadonlyArray<SearchArtifactHit>;
  /** The response the results came from, for `truncated` / `outcome`. */
  readonly response: SearchArtifactsResponse | null;
  /**
   * The search needs a computer and Traycer cloud serves: the results area
   * shows the way to one, not a line about the host.
   */
  readonly computerNeeded: boolean;
  /** The computer cannot answer `epic.searchArtifacts` at all. */
  readonly isUnsupported: boolean;
  /** A failure that is neither of the above. */
  readonly isError: boolean;
  /**
   * The Read filter is set but the serving computer has no read state in
   * force, so no hit can be told read or unread.
   */
  readonly readFilterUnavailable: boolean;
  readonly isFetching: boolean;
  readonly refetch: () => void;
}

export function useArtifactSearchResults(args: {
  readonly epicId: string;
  readonly debouncedQuery: string;
}): ArtifactSearchResults {
  const { epicId, debouncedQuery } = args;
  // BOTH from the Epic session, and that is the point - these two were once read
  // from two different sources (the ambient client, and the app-wide addressable
  // id beside it) and then used together: the id keys the scope signature AND
  // binds every opened hit's tile for life. So during a re-point - when the
  // panel stays interactive while only the canvas goes inert - this searched one
  // machine and opened the results as tiles bound to another. One source makes
  // them incapable of disagreeing.
  const client = useEpicSessionHostClient();
  const activeHostId = useEpicSessionHostId();
  const filter = useArtifactFilter(epicId);

  const searchActive = debouncedQuery.trim().length > 0;

  // Compose the kind/status filters into the host request; `read` is
  // renderer-only state applied to the response below. Empty axes stay `null`.
  const kinds = filter.kinds.length > 0 ? filter.kinds : null;
  const statuses = useMemo(
    () =>
      filter.statuses.length > 0
        ? artifactStatusesMatching(filter.statuses)
        : null,
    [filter.statuses],
  );

  const query = useEpicSearchArtifacts({
    client,
    epicId,
    query: debouncedQuery,
    kinds,
    statuses,
    subtreePath: null,
    enabled: searchActive,
  });

  // A response must never render for a scope it wasn't fetched in. The query key
  // already isolates late async responses per scope; this signature additionally
  // gates the same-scope retention below so a prior Epic / host / filter result
  // can't linger on-screen after the scope changes (only the query string
  // changing keeps the retained results).
  // `JSON.stringify`, not a delimiter join: the parts are ids and free-form
  // filter values, and any separator they could themselves contain lets two
  // different scopes produce one signature - which is exactly the collision
  // this guard exists to prevent.
  const scopeSignature = JSON.stringify([
    epicId,
    activeHostId ?? "",
    kinds === null ? [] : kinds,
    statuses === null ? [] : statuses,
  ]);

  // `useEpicSearchArtifacts` intentionally omits `keepPreviousData`, so
  // `query.data` is only ever the current key's result. Retain the last
  // *same-scope* success so the list doesn't blank between keystrokes, but drop
  // it the instant the scope changes. The setState-during-render idiom keeps
  // the retained value in sync without an effect and never leaks a prior scope.
  const [retained, setRetained] = useState<{
    readonly signature: string;
    readonly response: SearchArtifactsResponse;
  } | null>(null);
  if (
    query.isSuccess &&
    (retained === null ||
      retained.response !== query.data ||
      retained.signature !== scopeSignature)
  ) {
    setRetained({ signature: scopeSignature, response: query.data });
  }
  const sameScopeRetained =
    retained !== null && retained.signature === scopeSignature
      ? retained.response
      : null;
  const response: SearchArtifactsResponse | null = query.isSuccess
    ? query.data
    : sameScopeRetained;

  const { computerNeeded } = query;
  const isUnsupported =
    !computerNeeded &&
    query.error !== null &&
    isUnservedMethodCode(query.error.code);
  const isError = query.isError && !computerNeeded && !isUnsupported;

  const readFiltered = useReadFilteredHits({
    epicId,
    readFilter: filter.read,
    response,
    searchActive,
  });

  return {
    searchActive,
    results: readFiltered.results,
    response: readFiltered.response,
    computerNeeded,
    isUnsupported,
    isError,
    readFilterUnavailable: readFiltered.readFilterUnavailable,
    isFetching: query.isFetching,
    refetch: () => {
      if (activeHostId !== null) redialHostForRetry(activeHostId);
      void query.refetch();
    },
  };
}

/**
 * Hits after the renderer-only read filter, and the response they answer.
 * Where the task is read through the index lane, each hit's pin, held while
 * the search is active, says whether it is unread for this device
 * (`readVerdictOf`). A hit whose pin says neither yet waits; while none can
 * show and one waits, the response reads as `null` (loading, not no
 * matches). With no read state in force, the filter is
 * unavailable and classifies nothing. Elsewhere a hit's authoritative
 * `updatedAt` comes from the open-Epic projection. A hit that is not live
 * (not in the projection, or a pin answered `deleted` or `unknownId`) drops
 * out whenever a read filter is active.
 */
function useReadFilteredHits(args: {
  readonly epicId: string;
  readonly readFilter: ArtifactReadFilter;
  readonly response: SearchArtifactsResponse | null;
  readonly searchActive: boolean;
}): {
  readonly results: ReadonlyArray<SearchArtifactHit>;
  readonly response: SearchArtifactsResponse | null;
  readonly readFilterUnavailable: boolean;
} {
  const { epicId, readFilter, response, searchActive } = args;
  const indexSession = useArtifactIndexSession();
  const subscribeStanding = useCallback(
    (listener: () => void) =>
      indexSession === null
        ? () => undefined
        : indexSession.store.subscribe(listener),
    [indexSession],
  );
  const readStateWithheld = useSyncExternalStore(
    subscribeStanding,
    () => indexSession?.store.getState().standing?.state === "withheld",
  );
  const hitPins = useArtifactPins(
    indexSession,
    indexSession !== null &&
      searchActive &&
      !readStateWithheld &&
      readFilter !== ARTIFACT_READ.All &&
      response !== null
      ? response.results.map((hit) => hit.artifactId)
      : NO_HIT_IDS,
    "row",
  );
  const artifactsById = useEpicStore((s) =>
    indexSession === null ? s.artifacts.byId : NO_ARTIFACTS,
  );
  const readState = useArtifactReadStateStore(
    useShallow((s) => ({
      seedAtByEpic: s.seedAtByEpic,
      lastSeenByArtifact: s.lastSeenByArtifact,
    })),
  );
  return useMemo(() => {
    const unfiltered = { readFilterUnavailable: false, response };
    if (response === null) return { ...unfiltered, results: EMPTY_HITS };
    if (readFilter === ARTIFACT_READ.All) {
      return { ...unfiltered, results: response.results };
    }
    if (indexSession !== null) {
      if (readStateWithheld) {
        return { readFilterUnavailable: true, response, results: EMPTY_HITS };
      }
      const verdicts = response.results.map((hit) =>
        readVerdictOf(hitPins.get(hit.artifactId) ?? null),
      );
      const wanted = readFilter === ARTIFACT_READ.Unread ? "unread" : "read";
      const results = response.results.filter(
        (_hit, index) => verdicts[index] === wanted,
      );
      // Answered hits show while others wait; with none to show yet, a hit
      // still waiting keeps the search loading rather than empty.
      const waiting =
        results.length === 0 &&
        verdicts.some((verdict) => verdict === "waiting");
      return {
        readFilterUnavailable: false,
        response: waiting ? null : response,
        results,
      };
    }
    const results = response.results.filter((hit) => {
      if (!Object.hasOwn(artifactsById, hit.artifactId)) return false;
      const unread = isArtifactUnread({
        epicId,
        artifactId: hit.artifactId,
        updatedAt: artifactsById[hit.artifactId].updatedAt,
        seedAtByEpic: readState.seedAtByEpic,
        lastSeenByArtifact: readState.lastSeenByArtifact,
      });
      return readFilter === ARTIFACT_READ.Unread ? unread : !unread;
    });
    return { ...unfiltered, results };
  }, [
    response,
    readFilter,
    indexSession,
    readStateWithheld,
    hitPins,
    artifactsById,
    readState,
    epicId,
  ]);
}

/**
 * What a hit's pin says for the read filter. Only a current live answer given
 * while read state was in force says read or unread: one given while it was
 * withheld reads every row as read, and so does the last answer heard, which
 * may have been. A row with no activity has nothing to read either way. A
 * hit whose pin says neither waits; one not live drops out.
 */
function readVerdictOf(
  view: ArtifactPinView | null,
): "unread" | "read" | "waiting" | "gone" {
  if (view === null || view.state === "pending") return "waiting";
  if (view.state !== "live") return "gone";
  if (view.readToken === null && view.row.activity !== null) return "waiting";
  return view.row.unread === "self" ? "unread" : "read";
}

/**
 * The screen-reader status line for an artifact search, in one place so every
 * surface announces the same outcome. Silence while no query is active is
 * deliberate: an empty live region must not narrate a search nobody started.
 */
export function deriveArtifactSearchStatusMessage(args: {
  readonly searchActive: boolean;
  readonly computerNeeded: boolean;
  readonly isUnsupported: boolean;
  readonly isError: boolean;
  readonly readFilterUnavailable: boolean;
  readonly response: SearchArtifactsResponse | null;
  readonly resultCount: number;
  readonly staleActive: boolean;
}): string {
  if (!args.searchActive) return "";
  if (args.computerNeeded) return "Connect a computer.";
  if (args.isUnsupported)
    return "Artifact search isn't available on this host.";
  if (args.isError) return "Artifact search failed.";
  if (args.readFilterUnavailable) return READ_STATE_UNAVAILABLE_TITLE;
  if (args.staleActive) return "That artifact no longer exists.";
  if (args.response === null) return "Searching artifacts…";
  if (args.response.outcome === "mirror-unavailable") {
    return "Artifact search isn't ready yet.";
  }
  if (args.resultCount === 0) {
    return args.response.truncated
      ? "No matches shown; more results exist beyond the search limit."
      : "No artifacts match your search.";
  }
  const base = `${args.resultCount} artifact ${
    args.resultCount === 1 ? "result" : "results"
  }.`;
  return args.response.truncated
    ? `${base} More are available; refine your search.`
    : base;
}
