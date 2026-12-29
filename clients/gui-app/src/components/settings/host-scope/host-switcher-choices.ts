import { hostChoice, type HostChoice } from "./host-choice-model";
import { sameChoice } from "./use-host-choice-gestures";
import { hostChoiceConsequence } from "./host-choice-consequence";
import {
  groupHostOptions,
  hostOptionPickerGroup,
  hostOptionStatusWord,
  pickableHostOptions,
  hostRowSurfaceState,
  isHostOptionSelectable,
  isSleepingSandboxPick,
  type HostPickIntent,
  type HostRowSurfaceState,
} from "./host-option-model";
import type { HostScopeOption } from "./host-scope-model";
import type {
  HostSwitcherAction,
  HostSwitcherComposerMode,
} from "./host-switcher";

interface SwitcherScope {
  readonly hosts: readonly HostScopeOption[];
  readonly composer: HostSwitcherComposerMode | null;
  readonly action: HostSwitcherAction | null;
  readonly intent: HostPickIntent;
  readonly refusalByHostId: ReadonlyMap<string, string>;
  readonly inertExceptHostId: string | null;
  readonly disabled: boolean;
}

export function selectedDestinationId(
  selected: HostScopeOption | null,
  composer: HostSwitcherComposerMode | null,
): string | null {
  if (composer !== null) {
    if (composer.stagedConfigurationKey !== null) return null;
    if (composer.stagedHostId) return composer.stagedHostId;
    if (composer.stagedLabel !== null) return null;
  }
  return selected?.hostId ?? null;
}

/** The host in use stays listed, whoever owns it. */
function offersHost(
  composer: HostSwitcherComposerMode | null,
  host: HostScopeOption,
  keptId: string | null,
): boolean {
  return host.hostId === keptId || composer?.offersHost?.(host) !== false;
}

function offeredHosts(
  scope: SwitcherScope,
  keptId: string | null,
): readonly HostScopeOption[] {
  const { composer } = scope;
  if (composer !== null) {
    return pickableHostOptions(scope.hosts, keptId).filter((host) =>
      offersHost(composer, host, keptId),
    );
  }
  const groups = groupHostOptions(
    scope.hosts,
    scope.action?.kind === "add-host",
    keptId,
  );
  return [
    ...groups.personal,
    ...groups.sandboxes,
    ...groups.agentSandboxes,
    ...groups.teams.flatMap((team) => [
      ...team.computers,
      ...team.sandboxes,
      ...team.agentSandboxes,
    ]),
  ];
}

interface SwitcherRow {
  readonly host: HostScopeOption;
  readonly surfaceState: HostRowSurfaceState;
  readonly choice: HostChoice;
}

function choiceMode(
  scope: SwitcherScope,
): "stage" | "transfer" | "view" | "wake" {
  if (scope.composer !== null) return scope.composer.pickMode ?? "stage";
  return scope.intent === "view" ? "view" : "wake";
}

function surfaceDetail(
  choice: HostChoice,
  host: HostScopeOption,
  state: HostRowSurfaceState,
  intent: HostPickIntent,
): string | null {
  if (state.kind === "refused") {
    return hostOptionStatusWord(host, state) === state.word ? null : state.word;
  }
  if (state.kind === "inert") return null;
  if (choice.disabled && hostOptionStatusWord(host, state) === null)
    return "Unavailable";
  if (choice.offline && !choice.disabled && intent !== "view")
    return "Picking it waits for it";
  return null;
}

function switcherRow(
  scope: SwitcherScope,
  host: HostScopeOption,
  inTask: boolean,
  selectedOnly: boolean,
): SwitcherRow {
  const surfaceState = hostRowSurfaceState({
    surfaceRefusal:
      scope.refusalByHostId.get(host.hostId) ??
      scope.composer?.refusalFor?.(host) ??
      (selectedOnly ? "Current host only" : null),
    surfaceInert:
      scope.inertExceptHostId !== null &&
      scope.inertExceptHostId !== host.hostId,
  });
  const disabled =
    scope.disabled || !isHostOptionSelectable(host, scope.intent, surfaceState);
  const mode = choiceMode(scope);
  const choice = hostChoice(host, {
    inTask,
    disabled,
    surfaceState,
    mode,
    stageWakeHint: scope.composer?.stageWakeHint,
    immediate:
      mode === "transfer" || (mode === "wake" && isSleepingSandboxPick(host)),
    consequence: disabled ? null : hostChoiceConsequence(host, mode),
  });
  const reason = surfaceDetail(choice, host, surfaceState, scope.intent);
  return {
    host,
    surfaceState,
    choice:
      reason === null
        ? choice
        : {
            ...choice,
            detail: [choice.detail, reason].filter(Boolean).join(" · "),
          },
  };
}

/** Use the task's ordering and the current scoped data for each row. */
function taskRows(
  scope: SwitcherScope,
  keptId: string | null,
): Map<string, SwitcherRow> {
  const byId = new Map<string, SwitcherRow>();
  const scopedHosts = new Map(scope.hosts.map((host) => [host.hostId, host]));
  for (const taskHost of scope.composer?.inThisTask ?? []) {
    const host = scopedHosts.get(taskHost.hostId);
    if (
      host !== undefined &&
      !byId.has(host.hostId) &&
      offersHost(scope.composer, host, keptId) &&
      host.sandbox?.summary !== null &&
      hostOptionPickerGroup(host, true) !== "hidden"
    )
      byId.set(host.hostId, switcherRow(scope, host, true, false));
  }
  return byId;
}

/** An excluded destination can explain the current pin, but never accept a pick. */
function keptOnly(
  scope: SwitcherScope,
  host: HostScopeOption,
  keptId: string | null,
): boolean {
  return (
    host.hostId === keptId &&
    hostOptionPickerGroup(
      host,
      scope.composer === null && scope.action?.kind === "add-host",
    ) === "hidden"
  );
}

export function hostSwitcherChoices(
  scope: SwitcherScope,
  selectedId: string | null,
): {
  readonly rows: readonly HostChoice[];
  readonly byId: ReadonlyMap<string, SwitcherRow>;
} {
  const { composer } = scope;
  // Only a still-scoped, resolved destination gets the visibility exception. A
  // draft's old stage cannot bring back a sandbox that has left its audience.
  const keptId =
    composer === null || composer.stagedLabel === null ? selectedId : null;
  const byId = taskRows(scope, keptId);
  for (const host of offeredHosts(scope, keptId)) {
    if (
      byId.has(host.hostId) ||
      host.entry?.kind === "pool" ||
      host.sandbox?.summary?.kind === "automation"
    )
      continue;
    byId.set(
      host.hostId,
      switcherRow(scope, host, false, keptOnly(scope, host, keptId)),
    );
  }
  const stagedId = composer?.stagedHostId;
  if (stagedId && byId.get(stagedId)?.host.sandbox === null) {
    // An unresolved pin can supply a placeholder computer with the old ID.
    byId.delete(stagedId);
  }
  return { rows: Array.from(byId.values(), (row) => row.choice), byId };
}

/** Reapply the caller's admission rules to the exact identity that received the gesture. */
export function liveSwitcherHost(
  scope: SwitcherScope,
  row: SwitcherRow | undefined,
  selectedId: string | null,
  read: ((hostId: string) => HostScopeOption | null) | undefined,
): HostScopeOption | null {
  if (!row || row.choice.disabled) return null;
  if (read === undefined) return row.host;
  const live = read(row.host.hostId);
  if (live === null || live.hostId !== row.host.hostId) return null;
  if (row.choice.inTask && scope.composer?.isInTaskAtDispatch?.(live) === false)
    return null;
  const current = hostSwitcherChoices(
    { ...scope, hosts: [live] },
    selectedId,
  ).byId.get(live.hostId);
  return sameChoice(row.choice, current?.choice) ? live : null;
}
