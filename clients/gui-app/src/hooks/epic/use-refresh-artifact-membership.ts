import { useEffect } from "react";
import { useEpicStore } from "@/hooks/use-epic-store";
import { projectionHasArtifactRecords } from "@/lib/registries/artifact-index-seam";

export function useRefreshArtifactMembership(active: boolean): void {
  const needsSnapshot = useEpicStore(
    (state) =>
      state.artifactMembershipNeedsSnapshot &&
      projectionHasArtifactRecords(state),
  );
  const refresh = useEpicStore((state) => state.refreshArtifactMembership);
  useEffect(() => {
    if (active && needsSnapshot) void refresh();
  }, [active, needsSnapshot, refresh]);
}
