import {
  useStagedSandboxStore,
  type StagedSandbox,
} from "@/stores/composer/staged-sandbox-store";
import { newConversationSurfaceKey } from "@/stores/host/surface-host-selection-store";

/**
 * Whether this tab's New bot box owns a staged sandbox's handoff that has not
 * settled yet. Phase 2 runs from the body, so the body is kept while this
 * holds; a failure, a cancel or a clear ends it.
 */
function modalHandoffPending(
  stage: StagedSandbox | undefined,
  tabId: string,
): boolean {
  return (
    stage !== undefined &&
    stage.sendTaken &&
    stage.ownerId === tabId &&
    stage.phase !== "staged" &&
    stage.failure === null
  );
}

/** Whether the box must stay mounted, seen or not, until its handoff settles. */
export function useNewBotHandoffPending(
  epicId: string,
  tabId: string,
): boolean {
  return useStagedSandboxStore((state) =>
    modalHandoffPending(
      state.bySurface[newConversationSurfaceKey(epicId)],
      tabId,
    ),
  );
}
