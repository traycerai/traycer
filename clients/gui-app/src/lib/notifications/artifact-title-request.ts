import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostRpcRegistry } from "@/lib/host";
import {
  cloudReadRefusedWithoutVerdict,
  cloudVerdictPreflight,
} from "@/lib/host/cloud-verdict-preflight";
import type { RequestArtifactTitles } from "@/lib/notifications/artifact-titles";
import { withHostQueryErrorBoundary } from "@/lib/query/host-query-error-boundary";
import { useAuthStore } from "@/stores/auth/auth-store";

export const ARTIFACT_TITLES_METHOD = "epic.getArtifactTitles" as const;

/** Asks `client` for titles, for `viewerUserId` only. */
export function createArtifactTitleRequest(
  client: HostClient<HostRpcRegistry>,
  viewerUserId: string,
): RequestArtifactTitles {
  const preflight = cloudVerdictPreflight(ARTIFACT_TITLES_METHOD);
  const requireViewer = (): void => {
    preflight();
    if (useAuthStore.getState().contextMetadata?.userId !== viewerUserId) {
      throw cloudReadRefusedWithoutVerdict(ARTIFACT_TITLES_METHOD);
    }
  };
  return (artifacts) =>
    withHostQueryErrorBoundary(ARTIFACT_TITLES_METHOD, async () => {
      requireViewer();
      const answer = await client.request(ARTIFACT_TITLES_METHOD, {
        artifacts: [...artifacts],
      });
      // The session can end while the answer is on its way.
      requireViewer();
      return answer;
    });
}
