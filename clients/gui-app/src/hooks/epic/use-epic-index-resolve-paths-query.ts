import { useCallback, useLayoutEffect, useMemo, useRef } from "react";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import {
  EPIC_INDEX_MAX_PATHS_PER_REQUEST,
  type EpicIndexResolvedPath,
  type EpicIndexResolvePathsRequest,
  type EpicIndexResolvePathsResponse,
} from "@traycer/protocol/host/epic/index-questions";
import type { HostRpcRegistry } from "@traycer/protocol/host/registry";
import { artifactManifestPathSchema } from "@traycer/protocol/persistence/epic/artifacts";
import { useDrawnIndexAnswer } from "@/hooks/epic/use-drawn-index-answer";
import {
  epicIndexConfirmationOf,
  useEpicIndexConfirmation,
  useEpicIndexQuestion,
} from "@/hooks/epic/use-epic-index-question";
import { readHostReadiness } from "@/hooks/host/use-reactive-host-readiness";
import type { ArtifactIndexSession } from "@/stores/epics/artifact-index/artifact-index-session";

const NO_PATHS: ReadonlyMap<string, EpicIndexResolvedPath> = new Map();

interface PathBatchInput {
  /** The active index: what is asked, and what an open is checked against. */
  readonly session: ArtifactIndexSession | null;
  /** `session`, kept while the index is held: for drawing alone. */
  readonly displaySession: ArtifactIndexSession | null;
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly epicId: string;
  readonly hostId: string | null;
  readonly paths: readonly string[];
}

export interface ArtifactPathBatchLookup {
  /**
   * What each path last resolved to, to name its row. It may be from before a
   * hold, so nothing opens from it.
   */
  readonly drawnPaths: ReadonlyMap<string, EpicIndexResolvedPath>;
  readonly pending: boolean;
  /** What the active index says of `path` now: the one answer to open from. */
  readonly readCurrent: (path: string) => EpicIndexResolvedPath | null;
}

function answeredPaths(
  requested: readonly string[],
  answer: EpicIndexResolvePathsResponse | undefined,
): ReadonlyMap<string, EpicIndexResolvedPath> | null {
  if (
    answer?.kind !== "answer" ||
    answer.paths.length !== requested.length ||
    !answer.paths.every((entry, index) => entry.path === requested[index])
  ) {
    return null;
  }
  return new Map(answer.paths.map((entry) => [entry.path, entry.resolved]));
}

function pathsFitOneAsk(paths: readonly string[]): boolean {
  return paths.length > 0 && paths.length <= EPIC_INDEX_MAX_PATHS_PER_REQUEST;
}

/** An ask is on its way, or waits for the index to be confirmed. */
function answerMayCome(
  query: { readonly isFetching: boolean; readonly isError: boolean },
  confirmation: string | null,
): boolean {
  return query.isFetching || (confirmation === null && !query.isError);
}

/** One result page's logical paths, scoped to the task's confirmed index. */
export function useEpicIndexResolvePaths({
  session,
  displaySession,
  client,
  epicId,
  hostId,
  paths,
}: PathBatchInput): ArtifactPathBatchLookup {
  const params = useMemo<EpicIndexResolvePathsRequest>(
    () => ({
      epicId,
      paths: [
        ...new Set(
          paths.filter(
            (path) => artifactManifestPathSchema.safeParse(path).success,
          ),
        ),
      ].sort(),
    }),
    [epicId, paths],
  );
  const confirmation = useEpicIndexConfirmation(session);
  const askable = hostId !== null && pathsFitOneAsk(params.paths);
  const enabled = askable && session?.epicId === epicId;
  const pass = useMemo(
    () => ({ params, confirmation, client, hostId, session }),
    [params, confirmation, client, hostId, session],
  );
  const active = useRef<typeof pass | null>(null);
  useLayoutEffect(() => {
    active.current = pass;
    return () => {
      active.current = null;
    };
  }, [pass]);
  const hasCurrentAuthority = useCallback(() => {
    const ready = readHostReadiness(client);
    return (
      session !== null &&
      session.epicId === epicId &&
      confirmation !== null &&
      epicIndexConfirmationOf(session) === confirmation &&
      ready.canExecute &&
      ready.hostId === hostId
    );
  }, [client, confirmation, epicId, hostId, session]);
  const passIsCurrent = useCallback(
    () => active.current === pass && hasCurrentAuthority(),
    [pass, hasCurrentAuthority],
  );
  const query = useEpicIndexQuestion({
    session,
    client: session === null ? null : client,
    method: "epic.index.resolvePaths",
    params,
    enabled,
    keepPreviousAnswer: false,
    // Equivalent pages share the canonical query. The active cache entry
    // controls dispatch while the page pass controls opening a result.
    passIsCurrent: hasCurrentAuthority,
  });
  const settled =
    enabled && query.isEnabled && !query.isPending && hasCurrentAuthority();
  const answer = settled && query.isSuccess ? query.data : undefined;
  const resolved = useMemo(
    () => answeredPaths(params.paths, answer),
    [answer, params.paths],
  );
  const drawnPaths =
    useDrawnIndexAnswer({
      displaySession,
      client,
      hostId,
      question: [epicId, params.paths],
      activeAnswer: settled ? resolved : undefined,
    }) ?? NO_PATHS;
  const available = resolved ?? NO_PATHS;
  const currentAnswer = useRef(available);
  useLayoutEffect(() => {
    currentAnswer.current = available;
  }, [available]);
  const pending = askable && answerMayCome(query, confirmation);
  return useMemo(
    () => ({
      drawnPaths,
      pending,
      readCurrent: (path: string): EpicIndexResolvedPath | null =>
        passIsCurrent() && currentAnswer.current === available
          ? (available.get(path) ?? null)
          : null,
    }),
    [available, drawnPaths, passIsCurrent, pending],
  );
}
