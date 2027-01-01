import { useNetworkBlocked } from "@/hooks/host/use-network-blocked";
import type { StagedWorkspaceGate } from "@/components/composer/use-staged-workspace-gate";
import type { SandboxCatalogue } from "@traycer/protocol/host/sandbox-control";
import type { HostScopeOption } from "@/components/settings/host-scope/host-scope-model";
import { landingDraftOwnSurfaceKey } from "@/stores/host/surface-host-selection-store";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import { useEffect, useLayoutEffect, useRef } from "react";
import { shallow } from "zustand/shallow";
import { useSandboxCatalogue } from "@/hooks/sandboxes/use-sandbox-catalogue-query";
import { useSandboxDefaultsLookup } from "@/hooks/sandboxes/use-sandbox-defaults";
import {
  type SandboxConfigurationDefaults,
  configurationStageShape,
  stageProviderForShape,
} from "@/lib/sandboxes/sandbox-stage-model";
import { wakeString } from "@/lib/sandboxes/sandbox-strings";
import { readTerminalRequest } from "@/lib/sandboxes/pending-stage-storage";
import { signedInUserId } from "@/lib/sandboxes/sandbox-account-fence";
import {
  holdForDraft,
  markSuggestion,
  suggestionIsEditable,
  yieldsToThisComputer,
} from "@/lib/sandboxes/sandbox-suggestions";
import { stagedSandboxName } from "@/lib/sandboxes/staged-sandbox-name";
import {
  readStagedSandbox,
  useStagedSandboxStore,
  type StagedSandboxTarget,
} from "@/stores/composer/staged-sandbox-store";

function nextSuggestion(
  catalogue: SandboxCatalogue,
  defaults: SandboxConfigurationDefaults | null,
  current: StagedSandboxTarget | null,
): StagedSandboxTarget | null {
  const shape = configurationStageShape(catalogue, defaults);
  if (shape === null) return null;
  const provider = stageProviderForShape(catalogue, shape);
  if (provider === null) return null;
  const wake = wakeString(provider.suspendFidelity);
  if (
    current?.kind === "new" &&
    shallow(current.shape, shape) &&
    current.wakeString === wake
  )
    return null;
  return {
    kind: "new",
    configuration: { kind: "personal" },
    shape,
    name: current?.name ?? stagedSandboxName(""),
    wakeString: wake,
  };
}

/** Until the account catalogue supplies a stage, the pool alone cannot take a send. */
export function composerDraftReadyToSend(input: {
  readonly canMutate: boolean;
  readonly isSubmitting: boolean;
  readonly attachmentPending: boolean;
  readonly workspaceGate: StagedWorkspaceGate;
  readonly poolUnavailable: boolean;
  readonly hasSubmittableContent: boolean;
}): boolean {
  return (
    input.canMutate &&
    !input.isSubmitting &&
    !input.attachmentPending &&
    input.workspaceGate.canStart &&
    (!input.poolUnavailable || input.workspaceGate.stagedAhead) &&
    input.hasSubmittableContent
  );
}

function useThisComputerServes(hosts: readonly HostScopeOption[]): boolean {
  return useSelectionAuthorityStore((state) => {
    const peer = state.servingPeer;
    return (
      peer?.kind === "computer" &&
      state.leases.some(
        (lease) => lease.hostId === peer.hostId && lease.status === "ready",
      ) &&
      hosts.some((host) => host.hostId === peer.hostId && host.isLocalMachine)
    );
  });
}

// A returned send may have been restored since render. Keep any such
// stage or explicit window pick ahead of a new draft-local suggestion.
function suggestionKey(surfaceKey: string, draftId: string | null): string {
  if (draftId === null) return surfaceKey;
  const current = readStagedSandbox(surfaceKey);
  return current === null || suggestionIsEditable(current)
    ? landingDraftOwnSurfaceKey(draftId)
    : surfaceKey;
}

/** Suggest a target only while nothing can take the bot. */
export function usePoolSandboxDefault(input: {
  readonly hosts: readonly HostScopeOption[];
  readonly surfaceKey: string | null;
  readonly landingDraftId: string | null;
  readonly active: boolean;
  readonly pinnedHostId: string | null;
  /** `newBotHost` found nothing that can take the bot. */
  readonly unavailable: boolean;
  readonly hasDraft: boolean;
  /** This machine may take the bot, and then a typed suggestion's place. */
  readonly thisComputerAllowed: boolean;
}): void {
  const { hasDraft } = input;
  const surfaceKey = input.active ? input.surfaceKey : null;
  const claimDraftId = hasDraft ? input.landingDraftId : null;
  const blocked = useNetworkBlocked(null);
  const unavailable =
    input.unavailable && input.pinnedHostId === null && !blocked;
  const thisComputerServes =
    useThisComputerServes(input.hosts) && input.thisComputerAllowed;
  const enabled = surfaceKey !== null && unavailable;
  const catalogue = useSandboxCatalogue(enabled).data;
  const defaults = useSandboxDefaultsLookup(enabled);
  const teardowns = useStagedSandboxStore((state) => state.teardowns);
  const offered = useRef<{ key: string; teardowns: number } | null>(null);

  // A landing draft keeps the suggested target when another draft takes
  // over the window. The computer pin remains shared.
  useLayoutEffect(() => {
    if (!hasDraft || surfaceKey === null) return;
    const stage = readStagedSandbox(surfaceKey);
    if (stage === null || !suggestionIsEditable(stage)) return;
    // The draft's saved terminal request is staged again in its place.
    if (
      claimDraftId !== null &&
      readTerminalRequest(signedInUserId(), claimDraftId) !== null
    ) {
      useStagedSandboxStore.getState().clear(surfaceKey);
      return;
    }
    const claimKey = suggestionKey(surfaceKey, claimDraftId);
    if (claimKey !== surfaceKey) {
      if (readStagedSandbox(claimKey) !== null) return;
      const store = useStagedSandboxStore.getState();
      store.stage(claimKey, stage.target);
      store.clear(surfaceKey);
    }
    holdForDraft(stage.target);
  }, [claimDraftId, hasDraft, surfaceKey]);

  // An untouched suggestion is cleared below, as soon as the pool is not needed.
  useEffect(() => {
    if (surfaceKey === null || !thisComputerServes) return;
    const claimKey = suggestionKey(surfaceKey, claimDraftId);
    const stage = readStagedSandbox(claimKey);
    if (stage === null || !yieldsToThisComputer(stage)) return;
    offered.current = null;
    useStagedSandboxStore.getState().clear(claimKey);
  }, [claimDraftId, surfaceKey, thisComputerServes]);

  // Run after the draft's returned sandbox has had a chance to restore its key.
  useEffect(() => {
    if (surfaceKey === null) return;
    const claimKey = suggestionKey(surfaceKey, claimDraftId);
    const stage = readStagedSandbox(claimKey);
    if (stage !== null && !suggestionIsEditable(stage)) {
      offered.current = { key: claimKey, teardowns };
      return;
    }
    const store = useStagedSandboxStore.getState();
    if (!unavailable) {
      offered.current = null;
      if (stage !== null) store.clear(claimKey);
      return;
    }
    // Clearing the suggestion is itself a choice. A catalogue refresh must
    // not put it back under the person's cursor.
    if (
      stage === null &&
      offered.current?.key === claimKey &&
      offered.current.teardowns === teardowns
    )
      return;
    if (!catalogue) return;
    const target = nextSuggestion(
      catalogue,
      defaults("personal"),
      stage?.target ?? null,
    );
    if (target === null) return;
    offered.current = { key: claimKey, teardowns };
    markSuggestion(target, hasDraft);
    store.stage(claimKey, target);
  }, [
    catalogue,
    claimDraftId,
    defaults,
    hasDraft,
    surfaceKey,
    teardowns,
    unavailable,
  ]);
}
