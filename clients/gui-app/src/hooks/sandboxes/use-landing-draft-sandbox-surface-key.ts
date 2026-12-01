import { useEffect, useRef } from "react";
import { useComposerSurfaceHostKey } from "@/hooks/host/use-composer-surface-host-pin";
import {
  readStagedSandbox,
  useStagedSandbox,
  useStagedSandboxStore,
  type StagedSandbox,
} from "@/stores/composer/staged-sandbox-store";
import {
  landingDraftOwnSurfaceKey,
  landingDraftSurfaceKey,
} from "@/stores/host/surface-host-selection-store";
import {
  forgetSandboxSetupStage,
  useLandingDraftStore,
  type SandboxSetupDraftStage,
} from "@/stores/home/landing-draft-store";

function useSandboxSetupStageRecord(
  draftId: string | null,
): SandboxSetupDraftStage | null {
  return useLandingDraftStore((state) =>
    draftId === null
      ? null
      : (state.drafts.find((draft) => draft.id === draftId)
          ?.sandboxSetupStage ?? null),
  );
}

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
  const setupStage = useSandboxSetupStageRecord(draftId);
  return ownKey !== null && (hasOwnStage || setupStage !== null)
    ? ownKey
    : landingDraftSurfaceKey(windowKey, draftId, namedHostId);
}

/**
 * The one place a setup draft gets its stage back. While the composer shows
 * a draft the app opened staged for a new sandbox (`sandboxSetupStage`) and
 * nothing is staged under the draft's own key, it stages that sandbox again,
 * with a fresh create key, for whoever is signed in: after a reopen (its
 * stage was released as it closed), a reload or restart, a move from
 * another window, or an account change's teardown. A stage that leaves while
 * the draft is shown, other than by a teardown, was taken by the person's
 * pick, a send or a handoff: the draft forgets the sandbox it was opened for,
 * as a freshly opened one does.
 */
export function useSandboxSetupDraftStage(
  draftId: string | null,
  active: boolean,
): void {
  const setupStage = useSandboxSetupStageRecord(draftId);
  const surfaceKey =
    draftId === null || !active ? null : landingDraftOwnSurfaceKey(draftId);
  const stage = useStagedSandbox(surfaceKey ?? "");
  const teardowns = useStagedSandboxStore((state) => state.teardowns);
  const previousRef = useRef<{
    readonly surfaceKey: string | null;
    readonly stage: StagedSandbox | null;
    readonly teardowns: number;
  }>({ surfaceKey: null, stage: null, teardowns });
  useEffect(() => {
    const previous = previousRef.current;
    previousRef.current = { surfaceKey, stage, teardowns };
    if (
      draftId === null ||
      surfaceKey === null ||
      setupStage === null ||
      stage !== null
    )
      return;
    if (
      previous.surfaceKey === surfaceKey &&
      previous.stage !== null &&
      previous.teardowns === teardowns
    ) {
      forgetSandboxSetupStage(draftId);
      return;
    }
    // The live store: a returned sandbox may have been staged since render.
    if (readStagedSandbox(surfaceKey) !== null) return;
    useStagedSandboxStore.getState().stage(surfaceKey, setupStage);
  }, [draftId, setupStage, stage, surfaceKey, teardowns]);
}
