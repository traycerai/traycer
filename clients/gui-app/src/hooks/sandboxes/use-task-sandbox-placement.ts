import { suggestionIsEditable } from "@/components/composer/use-pool-sandbox-default";
import { useLayoutEffect, useRef } from "react";
import {
  AVAILABLE_HOST_ROW_SURFACE_STATE,
  isHostOptionSelectable,
} from "@/components/settings/host-scope/host-option-model";
import { hostChoiceOwner } from "@/components/settings/host-scope/host-choice-consequence";
import type {
  HostScopeOption,
  HostScopeSandbox,
} from "@/components/settings/host-scope/host-scope-model";
import { useHostOptions } from "@/components/settings/host-scope/use-host-options";
import { useEpicNodeHostIds } from "@/hooks/epic/use-epic-node-host-ids";
import { useTaskHostsView } from "@/hooks/epic/use-task-hosts-view";
import { useHostLease } from "@/hooks/host/use-host-lease";
import type { StageConfiguration } from "@/lib/sandboxes/sandbox-stage-model";
import { readTerminalRequest } from "@/lib/sandboxes/pending-stage-storage";
import { fleetMembershipMatchesAccount } from "@traycer-clients/shared/host-selection/selection-authority-contract";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import {
  isTaskTerminalSurface,
  surfacePinFleetMissing,
  useSurfaceHostSelectionStore,
} from "@/stores/host/surface-host-selection-store";
import {
  readStagedSandbox,
  useStagedSandbox,
  useStagedSandboxStore,
  type StagedSandbox,
  type StagedSandboxTarget,
} from "@/stores/composer/staged-sandbox-store";

/** Both the local projection and the published task hosts can name its agents. */
export function useTaskSandboxHost(epicId: string): HostScopeOption | null {
  const projected = useEpicNodeHostIds();
  const published = useTaskHostsView(epicId);
  const options = useHostOptions();
  const hosts = new Set(projected);
  if (published.kind === "hosts") {
    for (const row of published.hosts) hosts.add(row.hostId);
  }
  if (hosts.size !== 1) return null;
  return (
    options.hosts.find(
      (host) =>
        hosts.has(host.hostId) &&
        host.sandbox !== null &&
        isHostOptionSelectable(host, "pin", AVAILABLE_HOST_ROW_SURFACE_STATE),
    ) ?? null
  );
}

/**
 * The verb a resting sandbox's first action runs, or `null` when awake. One
 * still on its way to rest takes the same verb; a wake the server answers
 * with a conflict ends on the setup line's failure, with Retry.
 */
export function restingVerb(
  state: HostScopeSandbox["state"],
): "resume" | "start" | null {
  if (state === "suspended" || state === "suspending") return "resume";
  if (state === "stopped" || state === "stopping") return "start";
  return null;
}

/** The target used whether a person picks a resting row or it is the task default. */
export function restingTargetFor(
  host: HostScopeOption,
): Extract<StagedSandboxTarget, { kind: "existing" }> | null {
  const sandbox = host.sandbox;
  if (
    host.health.state === "removed" ||
    sandbox === null ||
    sandbox.frozen ||
    sandbox.summary === null
  )
    return null;
  const verb = restingVerb(sandbox.state);
  if (verb === null) return null;
  const configuration = restingConfiguration(host);
  if (configuration === null) return null;
  return {
    kind: "existing",
    hostId: host.hostId,
    sandboxId: sandbox.summary.id,
    name: host.name,
    configuration,
    verb,
  };
}

/** The stage needs both the billing principal and a name it can disclose. */
function restingConfiguration(
  host: HostScopeOption,
): StageConfiguration | null {
  const owner = hostChoiceOwner(host);
  if (owner.kind === "user") return { kind: "personal" };
  if (owner.kind === "team" && owner.id?.trim() && owner.name !== null) {
    return { kind: "team", teamId: owner.id, teamName: owner.name };
  }
  return null;
}

/** The resting sandbox `surfaceKey` stages by default: none while a task tab's saved terminal request takes its place. */
function taskDefaultTarget(
  surfaceKey: string,
  host: HostScopeOption | null,
  userId: string | null,
): Extract<StagedSandboxTarget, { kind: "existing" }> | null {
  if (host === null) return null;
  if (
    isTaskTerminalSurface(surfaceKey) &&
    readTerminalRequest(userId, surfaceKey) !== null
  )
    return null;
  return restingTargetFor(host);
}

const restingPicks = new WeakSet<StagedSandboxTarget>();

/** Whether `stage` is a picked sandbox {@link useStageRestingHost} staged, not a pick of a resting row. */
export function stageIsRestingPick(stage: StagedSandbox): boolean {
  return stage.phase === "staged" && restingPicks.has(stage.target);
}

/** {@link useStageRestingHost} for the Start page's picked sandbox. */
export function useStageRestingPick(input: {
  readonly surfaceKey: string;
  readonly hosts: readonly HostScopeOption[];
  readonly active: boolean;
}): void {
  const { surfaceKey } = input;
  const pickedHostId = useSurfaceHostSelectionStore(
    (state) => state.selections[surfaceKey] ?? null,
  );
  useStageRestingHost({ ...input, pickedHostId });
}

/**
 * A composer's own sandbox stays its host when it falls asleep: it is staged
 * as picking its resting row stages it, so Send wakes it. A stage already
 * there wins. Once the sandbox serves again or has left the account, or the
 * composer is on another host, the stage put here goes.
 */
export function useStageRestingHost(input: {
  readonly surfaceKey: string;
  readonly pickedHostId: string | null;
  readonly hosts: readonly HostScopeOption[];
  readonly active: boolean;
}): void {
  const { surfaceKey, pickedHostId, hosts, active } = input;
  const picked = hosts.find((host) => host.hostId === pickedHostId) ?? null;
  const serves = useHostLease(pickedHostId)?.status === "ready";
  const accountId = useAuthStore((state) => state.profile?.userId ?? null);
  const gone = useSelectionAuthorityStore(
    (state) =>
      pickedHostId !== null &&
      surfacePinFleetMissing(
        {
          authorityAttached:
            state.attached &&
            fleetMembershipMatchesAccount(state.fleetMembership, accountId),
          leases: state.leases,
          membership: state.fleetMembership,
        },
        pickedHostId,
      ),
  );
  const stage = useStagedSandbox(surfaceKey);
  useLayoutEffect(() => {
    if (!active) return;
    const target = picked === null || gone ? null : restingTargetFor(picked);
    const store = useStagedSandboxStore.getState();
    if (stage === null) {
      if (target === null) return;
      restingPicks.add(target);
      store.stage(surfaceKey, target);
      return;
    }
    if (!stageIsRestingPick(stage) || stage.target.kind !== "existing") return;
    if (
      stage.target.hostId !== pickedHostId ||
      gone ||
      (target === null && serves)
    )
      store.clear(surfaceKey);
  }, [active, gone, picked, pickedHostId, serves, stage, surfaceKey]);
}

/**
 * A default stages the same first action as picking the row, with no wake on
 * open. A task tab's saved terminal request takes its place: the picker
 * stages that request again (`useTaskTerminalRequest`).
 */
export function useStageTaskSandboxDefault(
  surfaceKey: string,
  host: HostScopeOption | null,
): void {
  const applied = useRef<Extract<
    StagedSandboxTarget,
    { kind: "existing" }
  > | null>(null);
  const userId = useAuthStore((state) => state.contextMetadata?.userId ?? null);
  useLayoutEffect(() => {
    const target = taskDefaultTarget(surfaceKey, host, userId);
    const previous = applied.current;
    if (
      previous?.sandboxId === target?.sandboxId &&
      previous?.verb === target?.verb
    ) {
      return;
    }

    const stage = readStagedSandbox(surfaceKey);
    const store = useStagedSandboxStore.getState();
    const ownsStage = stage?.phase === "staged" && stage.target === previous;
    applied.current = target;
    if (target === null) {
      if (ownsStage) store.clear(surfaceKey);
    } else if (stage === null || ownsStage || suggestionIsEditable(stage)) {
      store.stage(surfaceKey, target);
    }
  }, [host, surfaceKey, userId]);
  useLayoutEffect(
    () => () => {
      const stage = readStagedSandbox(surfaceKey);
      if (stage?.phase === "staged" && stage.target === applied.current) {
        useStagedSandboxStore.getState().clear(surfaceKey);
      }
      applied.current = null;
    },
    [surfaceKey],
  );
}
