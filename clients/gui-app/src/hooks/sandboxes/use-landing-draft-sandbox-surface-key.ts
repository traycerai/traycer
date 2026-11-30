import { useComposerSurfaceHostKey } from "@/hooks/host/use-composer-surface-host-pin";
import { useStagedSandboxStore } from "@/stores/composer/staged-sandbox-store";
import {
  landingDraftOwnSurfaceKey,
  landingDraftSurfaceKey,
} from "@/stores/host/surface-host-selection-store";

export function useLandingDraftSandboxSurfaceKey(
  draftId: string | null,
  namedHostId: string | null,
): string {
  const windowKey = useComposerSurfaceHostKey();
  const ownKey = draftId === null ? null : landingDraftOwnSurfaceKey(draftId);
  const hasOwnStage = useStagedSandboxStore(
    (state) => ownKey !== null && state.bySurface[ownKey] !== undefined,
  );
  return ownKey !== null && hasOwnStage
    ? ownKey
    : landingDraftSurfaceKey(windowKey, draftId, namedHostId);
}
