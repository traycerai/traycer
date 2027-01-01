import { useEffect, useSyncExternalStore } from "react";
import {
  queryOptions,
  skipToken,
  useQuery,
  useQueryClient,
  type QueryFunction,
} from "@tanstack/react-query";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import type { ArtifactRef } from "@traycer/protocol/host/epic/artifact-titles";
import { useHostMethodSupport } from "@/hooks/host/use-host-supports-method";
import { usePoolViewerClient } from "@/hooks/host/use-pool-viewer-client";
import {
  readOpenTaskArtifactTitle,
  useOpenTaskArtifactTitle,
} from "@/hooks/notifications/use-open-task-artifact-title";
import {
  isDocumentVisible,
  subscribeDocumentVisibility,
} from "@/lib/dom/document-visibility";
import type { HostRpcRegistry } from "@/lib/host";
import { cloudVerdictPreflight } from "@/lib/host/cloud-verdict-preflight";
import {
  HOST_METHOD_POLL_TABLE,
  stampHostRpcMethod,
} from "@/lib/host-rpc-policy/host-method-policy-table";
import {
  ARTIFACT_TITLES_METHOD,
  readArtifactTitle,
} from "@/lib/notifications/read-artifact-title";
import { artifactTitleQueryKeys } from "@/lib/query-keys/artifact-title-query-keys";

/** How long a title may be shown, from the moment its read was sent. */
const SHOWN_MS = 60_000;
/** Shorter, so that the next answer is there before the title has to go. */
const READ_AGAIN_MS =
  HOST_METHOD_POLL_TABLE[ARTIFACT_TITLES_METHOD].poll.intervalMs;

interface TitleAnswer {
  readonly title: string | null;
  readonly sentAt: number;
  /** What the open task said as the read was sent; it can be ahead of it. */
  readonly openTaskTitle: string | null | undefined;
}

/**
 * The artifact's present title while this is mounted, or null: not read in the
 * last minute, no title, gone, or in a task the viewer cannot open now.
 *
 * Who may open a task changes without the app hearing of it, so a title counts
 * for a minute and is read again while it is shown in a visible window. Only
 * the pool is asked, never a computer: a build without one shows no title.
 */
export function useArtifactTitle({
  epicId,
  artifactId,
}: ArtifactRef): string | null {
  // The ids alone: a caller's object can hold a person's name as well.
  const artifact: ArtifactRef = { epicId, artifactId };
  const { client, viewer } = usePoolViewerClient();
  const offered =
    useHostMethodSupport(POOL_HOST_ID, ARTIFACT_TITLES_METHOD) !== false;
  const windowVisible = useSyncExternalStore(
    subscribeDocumentVisibility,
    isDocumentVisible,
  );
  const openTaskTitle = useOpenTaskArtifactTitle(artifact);
  const gone = openTaskTitle === null;
  const canAsk = client !== null && offered && !gone;
  const query = queryOptions({
    queryKey: artifactTitleQueryKeys.artifact(viewer ?? "", artifact),
    meta: stampHostRpcMethod(undefined, ARTIFACT_TITLES_METHOD),
    queryFn: canAsk ? titleReadOf(client, artifact) : skipToken,
    // Without a subscriber Query reads nothing and cancels what is on its way.
    subscribed: windowVisible,
    gcTime: SHOWN_MS,
    staleTime: ({ state }) => {
      if (state.data === undefined) return 0;
      const { sentAt } = state.data;
      // Sent in the future: the clock was set back, so its age is unknown.
      return sentAt > Date.now()
        ? Number.NEGATIVE_INFINITY
        : sentAt + SHOWN_MS - state.dataUpdatedAt;
    },
    refetchInterval: READ_AGAIN_MS,
    refetchIntervalInBackground: false,
    // The interval starts anew, too late for a title that is not recent.
    refetchOnMount: ({ state }) =>
      state.data !== undefined &&
      Date.now() - state.data.sentAt > SHOWN_MS - READ_AGAIN_MS
        ? "always"
        : true,
  });
  const { data, dataUpdatedAt, isStale, refetch } = useQuery(query);
  const changedSince =
    data !== undefined &&
    openTaskTitle !== undefined &&
    openTaskTitle !== data.title &&
    openTaskTitle !== data.openTaskTitle;
  const readNow = changedSince && canAsk && windowVisible;
  // Once per answer: the other rows of the artifact join the read.
  useEffect(() => {
    if (readNow) void refetch({ cancelRefetch: false });
  }, [dataUpdatedAt, readNow, refetch]);
  const queryClient = useQueryClient();
  // The task can be closed before the next answer: what was read until now must
  // not show again then.
  useEffect(() => {
    if (!gone) return;
    void queryClient.resetQueries({
      queryKey: artifactTitleQueryKeys.artifact(viewer ?? "", {
        epicId,
        artifactId,
      }),
    });
  }, [artifactId, epicId, gone, queryClient, viewer]);
  // A query that may not read never counts as stale, so that is asked too.
  return canAsk && !isStale ? (data?.title ?? null) : null;
}

function titleReadOf(
  client: HostClient<HostRpcRegistry>,
  artifact: ArtifactRef,
): QueryFunction<TitleAnswer> {
  return async ({ client: queryClient, signal }) => {
    cloudVerdictPreflight(ARTIFACT_TITLES_METHOD)();
    const sentAt = Date.now();
    const openTaskTitle = readOpenTaskArtifactTitle(artifact);
    const title = await readArtifactTitle(
      queryClient,
      client,
      artifact,
      signal,
    );
    return { title, sentAt, openTaskTitle };
  };
}
