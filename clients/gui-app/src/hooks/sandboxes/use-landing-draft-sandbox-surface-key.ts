import { useComposerSurfaceHostKey } from "@/hooks/host/use-composer-surface-host-pin";
import { useStagedSandboxStore } from "@/stores/composer/staged-sandbox-store";
import {
  landingDraftOwnSurfaceKey,
  landingDraftSurfaceKey,
} from "@/stores/host/surface-host-selection-store";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";

/**
 * The staging surface a landing draft composes under: its own key while it
 * holds a stage there or is a setup draft (`sandboxSetupStage`), else the
 * window's, or a named draft's own.
 */
export function useLandingDraftSandboxSurfaceKey(
  draftId: string | null,
  namedHostId: string | null,
): string {
  const windowKey = useComposerSurfaceHostKey();
  const ownKey = draftId === null ? null : landingDraftOwnSurfaceKey(draftId);
  const hasOwnStage = useStagedSandboxStore(
    (state) => ownKey !== null && state.bySurface[ownKey] !== undefined,
  );
  const setupDraft = useLandingDraftStore(
    (state) =>
      draftId !== null &&
      state.drafts.find((draft) => draft.id === draftId)?.sandboxSetupStage !==
        undefined,
  );
  return ownKey !== null && (hasOwnStage || setupDraft)
    ? ownKey
    : landingDraftSurfaceKey(windowKey, draftId, namedHostId);
}
