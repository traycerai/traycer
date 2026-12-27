import { useEffect, useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { EpicArtifactKind } from "@traycer/protocol/common/registry";
import type { EpicIndexSearchTitlesResponse } from "@traycer/protocol/host/epic/index-questions";
import type { EpicIndexAncestor } from "@traycer/protocol/host/epic/index-subscribe";
import {
  useDrawnIndexAnswer,
  useIndexAuthorityEpoch,
} from "@/hooks/epic/use-drawn-index-answer";
import {
  useEpicIndexConfirmation,
  useEpicIndexQuestion,
  type UseEpicIndexQuestionArgs,
} from "@/hooks/epic/use-epic-index-question";
import { useEpicSessionHostClient } from "@/hooks/epic/use-epic-session-host-client";
import { useEpicSessionHostId } from "@/hooks/epic/use-epic-session-host-id";
import {
  useReactiveHostReadiness,
  type ReactiveHostReadiness,
} from "@/hooks/host/use-reactive-host-readiness";
import { useHostQueryEntryHash } from "@/hooks/host/use-host-query";
import { useMaybeEpicStore } from "@/hooks/use-epic-store";
import { displayTitle } from "@/lib/display-title";
import type { HostRpcRegistry } from "@/lib/host";
import { redialHostForRetry } from "@/lib/host/session-connectivity";
import { projectionDisplaysArtifactRecords } from "@/lib/registries/artifact-index-seam";
import {
  useArtifactIndexDisplaySession,
  useArtifactIndexSession,
} from "@/stores/epics/artifact-index/artifact-index-session-context";
import { useArtifactTypeFilter } from "@/stores/epics/left-panel-store";
import type {
  ArtifactProjection,
  ArtifactsSlice,
} from "@/stores/epics/open-epic/types";

const PAGE_SIZE = 50;
const MAX_PREVIOUS_CURSORS = 32;
const EMPTY_HITS: readonly ArtifactTypeHit[] = [];

export interface ArtifactTypeHit {
  readonly artifactId: string;
  readonly kind: EpicArtifactKind;
  readonly title: string;
  readonly createdAt: number;
  readonly breadcrumb: readonly string[];
  readonly ancestors: readonly EpicIndexAncestor[] | null;
  readonly status: number | null;
}

export interface ArtifactTypeResults {
  readonly state: "idle" | "loading" | "ready" | "unavailable" | "error";
  readonly results: readonly ArtifactTypeHit[];
  /** `false` while the results are only drawn, not answered by the present index. */
  readonly resultsAnswered: boolean;
  readonly isFetching: boolean;
  readonly hasPreviousPage: boolean;
  readonly previousPageLabel: "Previous" | "First page";
  readonly hasNextPage: boolean;
  /** `false` while the results are only drawn: no other page can be asked for. */
  readonly canTurnPage: boolean;
  readonly previousPage: () => void;
  readonly nextPage: () => void;
  readonly retry: () => void;
}

interface TypePage {
  readonly scope: object;
  readonly projectedPage: number;
  readonly cursor: string | null;
  readonly previous: readonly (string | null)[];
}

function firstPage(scope: object): TypePage {
  return { scope, projectedPage: 0, cursor: null, previous: [] };
}

function useTypePage(scope: object) {
  const [saved, setPage] = useState(() => firstPage(scope));
  const page = saved.scope === scope ? saved : firstPage(scope);
  if (page !== saved) setPage(page);
  return { page, setPage };
}

function displayedTypeHits(args: {
  readonly state: ArtifactTypeResults["state"];
  readonly indexed: boolean;
  readonly indexedHits: readonly ArtifactTypeHit[];
  readonly projectedHits: readonly ArtifactTypeHit[];
}): readonly ArtifactTypeHit[] {
  if (args.state !== "ready") return EMPTY_HITS;
  return args.indexed ? args.indexedHits : args.projectedHits;
}

/** Browse one bounded page of the selected types without a text search. */
export function useArtifactTypeResults({
  epicId,
  enabled,
}: {
  readonly epicId: string;
  readonly enabled: boolean;
}): ArtifactTypeResults {
  const kinds = useArtifactTypeFilter(epicId);
  const session = useArtifactIndexSession();
  const displaySession = useArtifactIndexDisplaySession();
  const authorityEpoch = useIndexAuthorityEpoch(displaySession);
  const client = useEpicSessionHostClient();
  const hostId = useEpicSessionHostId();
  const readiness = useReactiveHostReadiness(client);
  const confirmation = useEpicIndexConfirmation(session);
  const active = enabled && kinds.length > 0;
  const indexed = displaySession !== null;
  const { requestContextUserId } = readiness;
  const kindsKey = kinds.join(",");
  const scope = useMemo(
    () => ({
      active,
      epicId,
      kindsKey,
      displaySession,
      authorityEpoch,
      client,
      hostId,
      requestContextUserId,
    }),
    [
      active,
      epicId,
      kindsKey,
      displaySession,
      authorityEpoch,
      client,
      hostId,
      requestContextUserId,
    ],
  );
  const { page, setPage } = useTypePage(scope);

  const canShowIndexAnswer =
    active &&
    indexPageIsReadable({
      sameTask: session?.epicId === epicId,
      confirmation,
      readiness,
      hostId,
    });
  const queryInput: UseEpicIndexQuestionArgs<"epic.index.searchTitles"> = {
    session,
    client,
    method: "epic.index.searchTitles",
    params: {
      epicId,
      query: "",
      kinds: [...kinds],
      limit: PAGE_SIZE,
      cursor: page.cursor,
    },
    enabled: canShowIndexAnswer,
    keepPreviousAnswer: false,
  };
  const query = useEpicIndexQuestion(queryInput);
  const projection = useMaybeEpicStore(
    (state) =>
      active &&
      !indexed &&
      state.epicId === epicId &&
      projectionDisplaysArtifactRecords(state)
        ? state.artifacts
        : null,
    null,
  );
  const projected = useMemo(
    () =>
      projectPage(projection, new Set(kindsKey.split(",")), page.projectedPage),
    [projection, kindsKey, page.projectedPage],
  );
  const answer = canShowIndexAnswer ? query.data : undefined;
  const expired = answer?.kind === "cursorExpired" && page.cursor !== null;
  useRestartExpiredPage({
    page,
    setPage,
    queryInput,
    confirmation,
    expired: expired && !query.isFetching,
  });
  const scopeError = canShowIndexAnswer && query.isError;
  const drawn = useDrawnIndexAnswer({
    displaySession,
    client,
    hostId,
    question: [epicId, kindsKey, PAGE_SIZE, page.cursor],
    activeAnswer: settledPage(answer, scopeError),
  });
  const indexedHits = useMemo(
    (): readonly ArtifactTypeHit[] =>
      drawn === null
        ? EMPTY_HITS
        : drawn.hits.map(({ artifact, ancestors }) => ({
            artifactId: artifact.id,
            kind: artifact.kind,
            title: artifact.title,
            createdAt: artifact.createdAt,
            breadcrumb: ancestors.map((step) =>
              step.step === "folder"
                ? step.name
                : displayTitle(step.title, step.kind),
            ),
            ancestors,
            status: "status" in artifact ? artifact.status : null,
          })),
    [drawn],
  );
  const state = typeResultsState({
    active,
    indexed,
    projected: projection !== null,
    error: scopeError,
    answerKind: answer?.kind,
    drawn: drawn !== null,
    refreshing: expired,
  });

  const navigation = typePageNavigation({
    active,
    indexed,
    page,
    projected,
    nextCursor: drawn?.nextCursor ?? null,
    canTurnPage: !indexed || canShowIndexAnswer,
    state,
    setPage,
  });
  return {
    state,
    results: displayedTypeHits({
      state,
      indexed,
      indexedHits,
      projectedHits: projected.hits,
    }),
    resultsAnswered: !indexed || answer?.kind === "answer",
    isFetching: canShowIndexAnswer && query.isFetching,
    ...navigation,
    retry: () => {
      if (!canShowIndexAnswer) return;
      if (hostId !== null) redialHostForRetry(hostId);
      void query.refetch({ cancelRefetch: false });
    },
  };
}

function useRestartExpiredPage({
  page,
  setPage,
  queryInput,
  confirmation,
  expired,
}: {
  readonly page: TypePage;
  readonly setPage: (update: (current: TypePage) => TypePage) => void;
  readonly queryInput: UseEpicIndexQuestionArgs<"epic.index.searchTitles">;
  readonly confirmation: string | null;
  readonly expired: boolean;
}): void {
  const queryClient = useQueryClient();
  const key = {
    client: queryInput.client,
    method: queryInput.method,
    params: queryInput.params,
    cacheKeyIdentity: [confirmation],
  };
  const firstHash = useHostQueryEntryHash<
    HostRpcRegistry,
    "epic.index.searchTitles"
  >({
    ...key,
    params: { ...key.params, cursor: null },
  });
  const currentHash = useHostQueryEntryHash<
    HostRpcRegistry,
    "epic.index.searchTitles"
  >(key);
  useEffect(() => {
    if (!expired) return;
    const cache = queryClient.getQueryCache();
    const cursor = cache.get<EpicIndexSearchTitlesResponse>(currentHash);
    if (cursor?.state.data?.kind !== "cursorExpired") return;
    // A fresh first page may issue this same cursor again.
    cursor.invalidate();

    // Clear stale success before changing pages. Cancellation or remount can
    // then restore only an empty entry, and a recovery fetch can fill it.
    // An unavailable answer owns a separate, single recovery allowance.
    const first = cache.get<EpicIndexSearchTitlesResponse>(firstHash);
    const reset =
      first?.state.status === "success" && first.state.data?.kind === "answer"
        ? queryClient.resetQueries({ queryKey: first.queryKey, exact: true })
        : Promise.resolve();
    let current = true;
    void reset.then(() => {
      if (!current) return;
      setPage((latest) => (latest === page ? firstPage(page.scope) : latest));
    });
    return () => {
      current = false;
    };
  }, [currentHash, expired, firstHash, page, queryClient, setPage]);
}

/** What the active index settled a page with, or `undefined` before it has. */
function settledPage(
  answer: EpicIndexSearchTitlesResponse | undefined,
  failed: boolean,
):
  | Extract<EpicIndexSearchTitlesResponse, { kind: "answer" }>
  | null
  | undefined {
  if (failed) return null;
  return answer === undefined || answer.kind === "answer" ? answer : null;
}

function indexPageIsReadable(input: {
  readonly sameTask: boolean;
  readonly confirmation: string | null;
  readonly readiness: ReactiveHostReadiness;
  readonly hostId: string | null;
}): boolean {
  return (
    input.sameTask &&
    input.confirmation !== null &&
    input.readiness.canExecute &&
    input.readiness.hostId === input.hostId
  );
}

function typePageNavigation({
  active,
  indexed,
  page,
  projected,
  nextCursor,
  canTurnPage,
  state,
  setPage,
}: {
  readonly active: boolean;
  readonly indexed: boolean;
  readonly page: TypePage;
  readonly projected: { readonly page: number; readonly hasNext: boolean };
  readonly nextCursor: string | null;
  readonly canTurnPage: boolean;
  readonly state: ArtifactTypeResults["state"];
  readonly setPage: (update: (current: TypePage) => TypePage) => void;
}): Pick<
  ArtifactTypeResults,
  | "hasPreviousPage"
  | "previousPageLabel"
  | "hasNextPage"
  | "canTurnPage"
  | "previousPage"
  | "nextPage"
> {
  return {
    hasPreviousPage:
      active && (indexed ? page.cursor !== null : projected.page > 0),
    // Beyond the retained cursor history only the first page is addressable.
    previousPageLabel:
      indexed && page.cursor !== null && page.previous.length === 0
        ? "First page"
        : "Previous",
    hasNextPage:
      state === "ready" && (indexed ? nextCursor !== null : projected.hasNext),
    canTurnPage,
    previousPage: () => {
      if (!active || !canTurnPage) return;
      setPage((current) => {
        if (current !== page) return current;
        if (!indexed)
          return { ...page, projectedPage: Math.max(0, projected.page - 1) };
        if (page.cursor === null) return current;
        const cursor = page.previous.at(-1);
        return cursor === undefined
          ? firstPage(page.scope)
          : { ...page, cursor, previous: page.previous.slice(0, -1) };
      });
    },
    nextPage: () => {
      if (state !== "ready" || !canTurnPage) return;
      setPage((current) => {
        if (current !== page) return current;
        if (!indexed)
          return projected.hasNext
            ? { ...page, projectedPage: projected.page + 1 }
            : current;
        return nextCursor === null
          ? current
          : {
              ...page,
              cursor: nextCursor,
              previous: [...page.previous, page.cursor].slice(
                -MAX_PREVIOUS_CURSORS,
              ),
            };
      });
    },
  };
}

function typeResultsState(input: {
  readonly active: boolean;
  readonly indexed: boolean;
  readonly projected: boolean;
  readonly error: boolean;
  readonly answerKind: "answer" | "cursorExpired" | "unavailable" | undefined;
  readonly drawn: boolean;
  readonly refreshing: boolean;
}): ArtifactTypeResults["state"] {
  if (!input.active) return "idle";
  if (!input.indexed) return input.projected ? "ready" : "loading";
  if (input.refreshing) return "loading";
  // A failed recovery retains the unavailable answer and its spent allowance.
  if (input.answerKind === "unavailable") return "unavailable";
  if (input.error || input.answerKind === "cursorExpired") return "error";
  return input.drawn ? "ready" : "loading";
}

function projectPage(
  artifacts: ArtifactsSlice | null,
  kinds: ReadonlySet<string>,
  requestedPage: number,
) {
  if (artifacts === null) return { hits: EMPTY_HITS, page: 0, hasNext: false };
  const matches = artifacts.allIds.filter(
    (id) =>
      Object.hasOwn(artifacts.byId, id) && kinds.has(artifacts.byId[id].kind),
  );
  const page = Math.min(
    requestedPage,
    Math.max(0, Math.ceil(matches.length / PAGE_SIZE) - 1),
  );
  const start = page * PAGE_SIZE;
  const hits = matches
    .slice(start, start + PAGE_SIZE)
    .map((id): ArtifactTypeHit => {
      const artifact = artifacts.byId[id];
      return {
        artifactId: id,
        kind: artifact.kind,
        title: artifact.title,
        createdAt: artifact.createdAt,
        breadcrumb: projectedBreadcrumb(artifact, artifacts),
        ancestors: null,
        status: artifact.status,
      };
    });
  return { hits, page, hasNext: start + PAGE_SIZE < matches.length };
}

function projectedBreadcrumb(
  artifact: ArtifactProjection,
  artifacts: ArtifactsSlice,
): readonly string[] {
  const foldersOf = (row: ArtifactProjection): string[] =>
    row.relativePath?.split("/").slice(0, -1) ?? [];
  const seen = new Set([artifact.id]);
  const path = foldersOf(artifact);
  let ancestorId = artifact.parentId;
  while (ancestorId !== null && !seen.has(ancestorId)) {
    if (!Object.hasOwn(artifacts.byId, ancestorId)) break;
    const ancestor = artifacts.byId[ancestorId];
    seen.add(ancestorId);
    path.unshift(
      ...foldersOf(ancestor),
      displayTitle(ancestor.title, ancestor.kind),
    );
    ancestorId = ancestor.parentId;
  }
  return path;
}
