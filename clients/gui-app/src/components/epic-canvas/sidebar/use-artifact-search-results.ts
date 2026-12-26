/**
 * The artifact-search request, and everything that decides what a surface may
 * render from it.
 *
 * Kept apart from any one search UI because the subtleties here are not about
 * presentation and must not be re-derived per surface: which host is asked,
 * when a previous result may still
 * be shown, and how an unsupported host is told apart from a failure. A second
 * surface reimplementing this would agree with the first only until one of
 * them was edited.
 */
import { useId, useMemo, useState } from "react";
import type { EpicArtifactKind } from "@traycer/protocol/common/registry";
import type {
  SearchArtifactHit,
  SearchArtifactsResponse,
} from "@traycer/protocol/host/epic/unary-schemas";
import { useEpicSessionHostClient } from "@/hooks/epic/use-epic-session-host-client";
import { useEpicSessionHostId } from "@/hooks/epic/use-epic-session-host-id";
import { useEpicSearchArtifacts } from "@/hooks/epic/use-epic-search-artifacts-query";
import { useIndexAuthorityEpoch } from "@/hooks/epic/use-drawn-index-answer";
import { useEpicIndexConfirmation } from "@/hooks/epic/use-epic-index-question";
import { useHostNegotiatedMethodVersion } from "@/hooks/host/use-host-negotiated-method-version";
import {
  EPIC_NODE_LABELS,
  isMarkdownArtifactKind,
} from "@/lib/artifacts/node-display";
import { useReactiveHostReadiness } from "@/hooks/host/use-reactive-host-readiness";
import { useArtifactIndexDisplaySession } from "@/stores/epics/artifact-index/artifact-index-session-context";
import { useArtifactTypeFilter } from "@/stores/epics/left-panel-store";
import { redialHostForRetry } from "@/lib/host/session-connectivity";
import { isUnservedMethodCode } from "@traycer-clients/shared/host-client/host-rpc-routing";

const typeNames = new Intl.ListFormat("en", { type: "conjunction" });
const EMPTY_HITS: ReadonlyArray<SearchArtifactHit> = Object.freeze([]);

export interface ArtifactSearchResults {
  /** Whether a non-blank query is in flight or answered. */
  readonly searchActive: boolean;
  readonly scopeNotice: string | null;
  /** The response's hits; none before the first response. */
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
  const kinds = useArtifactTypeFilter(epicId);
  const {
    client,
    hostId: activeHostId,
    scopeSignature,
    askedUnder,
  } = useArtifactSearchScope(epicId, kinds.length > 0);

  const searchActive = debouncedQuery.trim().length > 0;
  const version = useHostNegotiatedMethodVersion(
    kinds.length === 0 ? null : client,
    "epic.searchArtifacts",
  );
  const wireKinds = useMemo(
    () =>
      version !== null &&
      version !== false &&
      version.major === 1 &&
      version.minor === 0
        ? kinds.filter(isMarkdownArtifactKind)
        : kinds,
    [kinds, version],
  );
  const kindFilter =
    kinds.length === 0
      ? null
      : {
          kinds: wireKinds,
          cacheKeyIdentity: [scopeSignature, version, askedUnder],
        };
  const selectionUnsupported =
    kindFilter !== null && (version === false || wireKinds.length === 0);
  const query = useEpicSearchArtifacts({
    client,
    epicId,
    query: debouncedQuery,
    subtreePath: null,
    enabled: searchActive && !selectionUnsupported,
    ...(kindFilter === null ? {} : { kindFilter }),
  });

  const retentionKey = JSON.stringify([scopeSignature, kinds, version]);
  const response = useRetainedArtifactSearchResponse({
    retentionKey,
    freshResponse: query.isSuccess ? query.data : null,
    enabled: !selectionUnsupported,
  });

  const { computerNeeded } = query;
  const isUnsupported =
    !computerNeeded &&
    (selectionUnsupported ||
      (query.error !== null && isUnservedMethodCode(query.error.code)));
  const isError = query.isError && !computerNeeded && !isUnsupported;

  const status = { searchActive, computerNeeded, isUnsupported, isError };
  return {
    ...status,
    scopeNotice: describePartialSearch(status, kinds.length, wireKinds),
    results: response === null ? EMPTY_HITS : response.results,
    response,
    isFetching: query.isFetching,
    refetch: () => {
      if (selectionUnsupported) return;
      if (activeHostId !== null) redialHostForRetry(activeHostId);
      void query.refetch();
    },
  };
}

function describePartialSearch(
  status: Pick<
    ArtifactSearchResults,
    "searchActive" | "computerNeeded" | "isUnsupported" | "isError"
  >,
  selectedCount: number,
  wireKinds: readonly EpicArtifactKind[],
): string | null {
  if (
    !status.searchActive ||
    status.computerNeeded ||
    status.isUnsupported ||
    status.isError ||
    wireKinds.length >= selectedCount
  )
    return null;
  const labels = wireKinds.map((kind) => EPIC_NODE_LABELS[kind]);
  return `Searching only ${typeNames.format(labels)} on this computer.`;
}

/**
 * Keep the last success across text edits in the same scope, and while the
 * task's index is held. A kind, negotiated version, or authority change
 * cannot retain that answer.
 */
function useRetainedArtifactSearchResponse({
  retentionKey,
  freshResponse,
  enabled,
}: {
  readonly retentionKey: string;
  readonly freshResponse: SearchArtifactsResponse | null;
  readonly enabled: boolean;
}): SearchArtifactsResponse | null {
  const [retained, setRetained] = useState<{
    readonly signature: string;
    readonly response: SearchArtifactsResponse;
  } | null>(null);
  const sameScope = retained?.signature === retentionKey;
  if (enabled && freshResponse !== null) {
    if (!sameScope || retained.response !== freshResponse) {
      setRetained({ signature: retentionKey, response: freshResponse });
    }
    return freshResponse;
  }
  if (!enabled || !sameScope) {
    if (retained !== null) setRetained(null);
    return null;
  }
  return retained.response;
}

function useArtifactSearchScope(epicId: string, filtered: boolean) {
  const client = useEpicSessionHostClient();
  const hostId = useEpicSessionHostId();
  const displaySession = useArtifactIndexDisplaySession();
  const authorityEpoch = useIndexAuthorityEpoch(displaySession);
  const confirmation = useEpicIndexConfirmation(displaySession);
  const { requestContextUserId } = useReactiveHostReadiness(client);
  const viewId = useId();
  const binding = useMemo(
    () => ({
      epicId,
      client,
      hostId,
      displaySession,
      authorityEpoch,
      requestContextUserId,
    }),
    [
      epicId,
      client,
      hostId,
      displaySession,
      authorityEpoch,
      requestContextUserId,
    ],
  );
  const [scope, setScope] = useState({ binding, revision: 0 });
  const current =
    scope.binding === binding
      ? scope
      : { binding, revision: scope.revision + 1 };
  if (current !== scope) setScope(current);
  // A hold has no confirmation of its own: it asks nothing afresh, and the
  // index asks once more when it stands again.
  const [lastConfirmation, setLastConfirmation] = useState(confirmation);
  if (confirmation !== null && confirmation !== lastConfirmation) {
    setLastConfirmation(confirmation);
  }
  return {
    client,
    hostId,
    askedUnder: confirmation ?? lastConfirmation,
    scopeSignature: filtered
      ? `${viewId}:${current.revision}`
      : JSON.stringify([epicId, hostId]),
  };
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
  readonly response: SearchArtifactsResponse | null;
  readonly resultCount: number;
  readonly staleActive: boolean;
}): string {
  if (!args.searchActive) return "";
  if (args.computerNeeded) return "Connect a computer.";
  if (args.isUnsupported)
    return "Artifact search isn't available on this host.";
  if (args.isError) return "Artifact search failed.";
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
