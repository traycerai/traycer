import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import {
  GET_ARTIFACT_TITLES_MAX,
  type ArtifactRef,
  type GetArtifactTitlesResponse,
} from "@traycer/protocol/host/epic/artifact-titles";
import type { HostRpcRegistry } from "@/lib/host";
import {
  cloudReadRefusedWithoutVerdict,
  cloudVerdictPreflight,
} from "@/lib/host/cloud-verdict-preflight";
import { withHostQueryErrorBoundary } from "@/lib/query/host-query-error-boundary";
import { useAuthStore } from "@/stores/auth/auth-store";

export const ARTIFACT_TITLES_METHOD = "epic.getArtifactTitles" as const;

/** Reads one artifact's title: null when the viewer gets none for it. */
export type ReadArtifactTitle = (
  artifact: ArtifactRef,
) => Promise<string | null>;

// How long the first artifact waits for the others drawn with it.
const BATCH_WINDOW_MS = 25;

interface WaitingRead {
  readonly artifact: ArtifactRef;
  readonly resolve: (title: string | null) => void;
  readonly reject: (error: unknown) => void;
}

const refKey = (artifact: ArtifactRef): string =>
  JSON.stringify([artifact.epicId, artifact.artifactId]);

/** Turns reads of single titles made together into as few calls as possible. */
export function batchArtifactTitleReads(
  requestTitles: (
    artifacts: readonly ArtifactRef[],
  ) => Promise<GetArtifactTitlesResponse>,
): ReadArtifactTitle {
  let waiting: WaitingRead[] = [];

  const sendChunk = async (chunk: readonly WaitingRead[]): Promise<void> => {
    try {
      const { titles } = await requestTitles(
        chunk.map(({ artifact }) => artifact),
      );
      const answers = new Map(
        titles.map((answer) => [refKey(answer), answer.title]),
      );
      for (const { artifact, resolve, reject } of chunk) {
        const title = answers.get(refKey(artifact));
        if (title === undefined) reject(titleNotRead());
        else resolve(title);
      }
    } catch (error) {
      for (const { reject } of chunk) reject(error);
    }
  };

  const send = (): void => {
    const batch = waiting;
    waiting = [];
    for (
      let start = 0;
      start < batch.length;
      start += GET_ARTIFACT_TITLES_MAX
    ) {
      void sendChunk(batch.slice(start, start + GET_ARTIFACT_TITLES_MAX));
    }
  };

  return (artifact) =>
    new Promise((resolve, reject) => {
      waiting.push({ artifact, resolve, reject });
      if (waiting.length === 1) window.setTimeout(send, BATCH_WINDOW_MS);
    });
}

/** {@link batchArtifactTitleReads} over `client`, for `viewerUserId` only. */
export function createArtifactTitleReader(
  client: HostClient<HostRpcRegistry>,
  viewerUserId: string,
): ReadArtifactTitle {
  const preflight = cloudVerdictPreflight(ARTIFACT_TITLES_METHOD);
  return batchArtifactTitleReads((artifacts) =>
    withHostQueryErrorBoundary(ARTIFACT_TITLES_METHOD, () => {
      preflight();
      // The batch waited: the account may have changed since it was asked for.
      if (useAuthStore.getState().contextMetadata?.userId !== viewerUserId) {
        throw cloudReadRefusedWithoutVerdict(ARTIFACT_TITLES_METHOD);
      }
      return client.request(ARTIFACT_TITLES_METHOD, {
        // The ids alone: a caller's object can hold a person's name as well.
        artifacts: artifacts.map(({ epicId, artifactId }) => ({
          epicId,
          artifactId,
        })),
      });
    }),
  );
}

function titleNotRead(): HostRpcError {
  return new HostRpcError({
    code: "RPC_ERROR",
    message: "This artifact's title could not be read this time.",
    requestId: "client-artifact-titles",
    method: ARTIFACT_TITLES_METHOD,
    fatalDetails: null,
  });
}
