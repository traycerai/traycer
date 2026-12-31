import { useMemo } from "react";
import { useEpicSessionHostClient } from "@/hooks/epic/use-epic-session-host-client";
import { useEpicSessionHostId } from "@/hooks/epic/use-epic-session-host-id";
import type { IndexArtifactPathSource } from "@/lib/host/resolve-index-artifact-path";
import { useArtifactIndexSession } from "@/stores/epics/artifact-index/artifact-index-session-context";

/** Destination reads follow the task session, even inside a host-bound tile. */
export function useIndexArtifactPathSource(): IndexArtifactPathSource | null {
  const session = useArtifactIndexSession();
  const client = useEpicSessionHostClient();
  const hostId = useEpicSessionHostId();
  return useMemo(
    () => (session === null ? null : { session, client, hostId }),
    [session, client, hostId],
  );
}
