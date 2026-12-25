import type { StagedWorkspaceGate } from "@/components/composer/use-staged-workspace-gate";
import type { SandboxCatalogue } from "@traycer/protocol/host/sandbox-control";
import type { HostScopeOption } from "@/components/settings/host-scope/host-scope-model";
import { landingDraftOwnSurfaceKey } from "@/stores/host/surface-host-selection-store";
import { useAuthStore } from "@/stores/auth/auth-store";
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
import { stagedSandboxName } from "@/lib/sandboxes/staged-sandbox-name";
import {
  readStagedSandbox,
  useStagedSandboxStore,
  type StagedSandbox,
  type StagedSandboxTarget,
} from "@/stores/composer/staged-sandbox-store";

// A re-pick of the same New row keeps the target, including its generated name.
const suggestions = new WeakSet<StagedSandboxTarget>();
// Suggestions a draft was typed on. They keep their size and price from then
// on, and still give way to this computer until the person picks or starts one.
const typedSuggestions = new WeakSet<StagedSandboxTarget>();

export function confirmSandboxPick(target: StagedSandboxTarget): void {
  suggestions.delete(target);
  typedSuggestions.delete(target);
}

function holdForDraft(target: StagedSandboxTarget): void {
  suggestions.delete(target);
  typedSuggestions.add(target);
}

function yieldsToThisComputer(stage: StagedSandbox): boolean {
  return (
    stage.phase === "staged" &&
    stage.clientRequestId === null &&
    stage.draftStart !== true &&
    !stage.openTerminal &&
    !stage.sendTaken &&
    typedSuggestions.has(stage.target)
  );
}

export function suggestionIsEditable(stage: StagedSandbox): boolean {
  return (
    stage.phase === "staged" &&
    stage.clientRequestId === null &&
    !stage.sendTaken &&
    suggestions.has(stage.target)
  );
}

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

// The app never moves itself to a sandbox, nor to a team's computer other
// than this one, so a connection held to either is no computer coming back.
function connectsOnItsOwn(host: HostScopeOption): boolean {
  return (
    host.kind !== "sandbox" &&
    (host.isLocalMachine ||
      (host.item?.owner?.kind ?? host.entry?.owner?.kind) !== "team")
  );
}

// The pool can serve before discovery finishes and while a returning
// computer proves it can stay connected. Neither warrants a paid default.
function useNoReadyComputer(hosts: readonly HostScopeOption[]): boolean {
  const accountId = useAuthStore(
    (state) => state.profile?.userId ?? state.contextMetadata?.userId ?? null,
  );
  return useSelectionAuthorityStore(
    (state) =>
      state.attached &&
      state.servingPeer?.kind === "pool" &&
      accountId !== null &&
      state.fleetMembership?.complete === true &&
      state.fleetMembership.accountId === accountId &&
      !state.leases.some(
        (lease) =>
          lease.status === "ready" &&
          !hosts.some(
            (host) => host.hostId === lease.hostId && !connectsOnItsOwn(host),
          ),
      ),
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

/** Only offer a paid draft start while discovery still supports the default. */
export function usePoolSandboxDefault(input: {
  readonly hosts: readonly HostScopeOption[];
  readonly surfaceKey: string | null;
  readonly landingDraftId: string | null;
  readonly active: boolean;
  readonly pinnedHostId: string | null;
  readonly unavailable: boolean;
  readonly hasDraft: boolean;
  /**
   * A task's composer: `unavailable` is then the whole answer of
   * `newBotHost`, and this machine takes a typed suggestion's place only if
   * it may take the task's bots. `null` on the Start page.
   */
  readonly task: { readonly thisComputerAllowed: boolean } | null;
}): boolean {
  const { hasDraft, task } = input;
  const surfaceKey = input.active ? input.surfaceKey : null;
  const claimDraftId = hasDraft ? input.landingDraftId : null;
  const noReadyComputer = useNoReadyComputer(input.hosts);
  const unavailable =
    (task !== null || noReadyComputer) &&
    input.unavailable &&
    input.pinnedHostId === null;
  const thisComputerServes =
    useThisComputerServes(input.hosts) && task?.thisComputerAllowed !== false;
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
    (hasDraft ? typedSuggestions : suggestions).add(target);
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
  return enabled;
}
