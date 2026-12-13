import { useLayoutEffect, useRef } from "react";
import {
  type SandboxWakeQuote,
  sandboxWakeQuote,
  sameWakeRate,
} from "@/lib/sandboxes/sandbox-wake-quote";
import { stageConfigurationKey } from "@/lib/sandboxes/sandbox-stage-model";
import {
  AVAILABLE_HOST_ROW_SURFACE_STATE,
  hostOptionTeamOwner,
  hostOptionPickerGroup,
  sandboxPayerUnknown,
  isHostOptionSelectable,
} from "@/components/settings/host-scope/host-option-model";
import type {
  HostScopeOption,
  HostScopeSandbox,
} from "@/components/settings/host-scope/host-scope-model";
import { useHostOptions } from "@/components/settings/host-scope/use-host-options";
import { useEpicNodeHostIds } from "@/hooks/epic/use-epic-node-host-ids";
import { useTaskHostsView } from "@/hooks/epic/use-task-hosts-view";
import {
  readStagedSandbox,
  useStagedSandboxStore,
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
        hostOptionPickerGroup(host, false, null) === "sandbox" &&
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

type RestingTarget = Extract<StagedSandboxTarget, { kind: "existing" }> & {
  readonly wakeQuote: SandboxWakeQuote;
};

/** The target used whether a person picks a resting row or it is the task default. */
export function restingTargetFor(host: HostScopeOption): RestingTarget | null {
  const sandbox = host.sandbox;
  if (
    sandbox === null ||
    sandbox.frozen ||
    sandbox.summary === null ||
    sandboxPayerUnknown(host) ||
    hostOptionPickerGroup(host, false, null) !== "sandbox"
  )
    return null;
  const verb = restingVerb(sandbox.state);
  if (verb === null) return null;
  const owner = hostOptionTeamOwner(host);
  return {
    kind: "existing",
    hostId: host.hostId,
    sandboxId: sandbox.summary.id,
    wakeQuote: sandboxWakeQuote(sandbox.summary, owner?.teamId ?? null),
    name: host.name,
    configuration:
      owner === null
        ? { kind: "personal" }
        : { kind: "team", teamId: owner.teamId, teamName: owner.teamName },
    verb,
  };
}

/** A default stages the same first action as picking the row, with no wake on open. */
export function useStageTaskSandboxDefault(
  surfaceKey: string,
  host: HostScopeOption | null,
): void {
  const applied = useRef<RestingTarget | null>(null);
  useLayoutEffect(() => {
    const target = host === null ? null : restingTargetFor(host);
    const previous = applied.current;
    if (
      previous === target ||
      (previous !== null &&
        target !== null &&
        previous.hostId === target.hostId &&
        previous.sandboxId === target.sandboxId &&
        previous.verb === target.verb &&
        sameWakeRate(previous.wakeQuote, target.wakeQuote) &&
        stageConfigurationKey(previous.configuration) ===
          stageConfigurationKey(target.configuration))
    ) {
      return;
    }

    const stage = readStagedSandbox(surfaceKey);
    const store = useStagedSandboxStore.getState();
    if (stage?.phase === "staged" && stage.target === previous) {
      store.clear(surfaceKey);
    }
    applied.current = target;
    if (target !== null && readStagedSandbox(surfaceKey) === null) {
      store.stage(surfaceKey, target);
    }
  }, [host, surfaceKey]);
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
