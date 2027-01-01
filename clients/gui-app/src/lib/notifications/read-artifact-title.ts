import type { QueryClient } from "@tanstack/react-query";
import {
  GET_ARTIFACT_TITLES_MAX,
  type ArtifactRef,
} from "@traycer/protocol/host/epic/artifact-titles";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostRpcRegistry } from "@/lib/host";
import { withHostQueryErrorBoundary } from "@/lib/query/host-query-error-boundary";

export const ARTIFACT_TITLES_METHOD = "epic.getArtifactTitles" as const;

// How long the first read waits for the others drawn with it.
const COLLECT_MS = 25;

interface TitleRead {
  readonly artifact: ArtifactRef;
  readonly signal: AbortSignal;
  readonly answer: PromiseWithResolvers<string | null>;
}

const collecting = new WeakMap<QueryClient, TitleRead[]>();

/**
 * One artifact's title for a query of `queryClient`, asked in one call with the
 * others read at the same time. The call is cancelled, also while it is queued,
 * once every query it is for has been.
 */
export function readArtifactTitle(
  queryClient: QueryClient,
  client: HostClient<HostRpcRegistry>,
  artifact: ArtifactRef,
  signal: AbortSignal,
): Promise<string | null> {
  const read: TitleRead = {
    artifact,
    signal,
    answer: Promise.withResolvers<string | null>(),
  };
  const others = collecting.get(queryClient);
  if (others !== undefined) {
    others.push(read);
    return read.answer.promise;
  }
  const reads = [read];
  collecting.set(queryClient, reads);
  window.setTimeout(() => {
    collecting.delete(queryClient);
    const wanted = reads.filter((each) => !each.signal.aborted);
    for (let at = 0; at < wanted.length; at += GET_ARTIFACT_TITLES_MAX) {
      void send(client, wanted.slice(at, at + GET_ARTIFACT_TITLES_MAX));
    }
  }, COLLECT_MS);
  return read.answer.promise;
}

async function send(
  client: HostClient<HostRpcRegistry>,
  reads: readonly TitleRead[],
): Promise<void> {
  const call = new AbortController();
  for (const { signal } of reads) {
    signal.addEventListener("abort", () => {
      if (reads.every((read) => read.signal.aborted)) call.abort();
    });
  }
  try {
    const { titles } = await withHostQueryErrorBoundary(
      ARTIFACT_TITLES_METHOD,
      () =>
        client.requestWithSignal(
          ARTIFACT_TITLES_METHOD,
          { artifacts: reads.map(({ artifact }) => artifact) },
          call.signal,
        ),
    );
    for (const { artifact, answer } of reads) {
      const found = titles.find(
        ({ epicId, artifactId }) =>
          epicId === artifact.epicId && artifactId === artifact.artifactId,
      );
      answer.resolve(found?.title ?? null);
    }
  } catch (error) {
    for (const { answer } of reads) answer.reject(error);
  }
}
