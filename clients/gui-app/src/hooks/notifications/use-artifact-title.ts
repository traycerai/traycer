import { queryOptions, skipToken, useQuery } from "@tanstack/react-query";
import type { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import type { ArtifactRef } from "@traycer/protocol/host/epic/artifact-titles";
import { artifactTitleQueryKeys } from "@/lib/query-keys/artifact-title-query-keys";
import { useArtifactTitleReaderStore } from "@/stores/notifications/artifact-title-reader-store";

/**
 * The artifact's present title, or null: not read yet, no title, gone, or in a
 * task the viewer cannot open now. Kept in memory only.
 */
export function useArtifactTitle(artifact: ArtifactRef): string | null {
  const viewerUserId = useArtifactTitleReaderStore(
    (state) => state.viewerUserId,
  );
  const read = useArtifactTitleReaderStore((state) => state.read);
  const { data } = useQuery(
    queryOptions<string | null, HostRpcError>({
      queryKey: artifactTitleQueryKeys.title(viewerUserId, artifact),
      queryFn: read === null ? skipToken : () => read(artifact),
    }),
  );
  return data ?? null;
}
