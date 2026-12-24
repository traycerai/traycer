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
import {
  epicIndexConfirmationOf,
  useEpicIndexConfirmation,
  useEpicIndexQuestion,
} from "@/hooks/epic/use-epic-index-question";
import { readHostReadiness } from "@/hooks/host/use-reactive-host-readiness";
import type { ArtifactIndexSession } from "@/stores/epics/artifact-index/artifact-index-session";

const NO_PATHS: ReadonlyMap<string, EpicIndexResolvedPath> = new Map();

interface PathBatchInput {
  readonly session: ArtifactIndexSession | null;
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly epicId: string;
  readonly hostId: string | null;
  readonly paths: readonly string[];
}

export interface ArtifactPathBatchLookup {
  readonly paths: ReadonlyMap<string, EpicIndexResolvedPath>;
  readonly pending: boolean;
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

/** One result page's logical paths, scoped to the task's confirmed index. */
export function useEpicIndexResolvePaths({
  session,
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
  const enabled =
    session?.epicId === epicId &&
    hostId !== null &&
    params.paths.length > 0 &&
    params.paths.length <= EPIC_INDEX_MAX_PATHS_PER_REQUEST;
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
  const answer =
    enabled && query.isEnabled && query.isSuccess && hasCurrentAuthority()
      ? query.data
      : undefined;
  const resolved = useMemo(
    () => answeredPaths(params.paths, answer),
    [answer, params.paths],
  );
  const available = resolved ?? NO_PATHS;
  const currentAnswer = useRef(available);
  useLayoutEffect(() => {
    currentAnswer.current = available;
  }, [available]);
  const pending =
    enabled && (query.isFetching || (confirmation === null && !query.isError));
  return useMemo(
    () => ({
      paths: available,
      pending,
      readCurrent: (path: string): EpicIndexResolvedPath | null =>
        passIsCurrent() && currentAnswer.current === available
          ? (available.get(path) ?? null)
          : null,
    }),
    [available, passIsCurrent, pending],
  );
}
