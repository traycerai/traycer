import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { AppState } from "react-native";
import { creditShortfall, failureReason, refusalCode } from "./failure";
import {
  sandboxCardActions,
  type SandboxCardAction,
} from "@/components/hosts/sandbox-card-model";
import {
  configurationForPick,
  rowInConfiguration,
  sandboxFrozenOffersAddCredits,
  sandboxPodLabels,
  sandboxRowActions,
  sandboxRowAwake,
  sandboxRowCost,
  sandboxRowName,
  sandboxRowPurpose,
  sandboxRowStatus,
  sandboxSessionKinds,
  sandboxStateMoving,
  sortSandboxRows,
  type SandboxPageConfiguration,
  type SandboxRowAction,
  type SandboxRowActions,
  type SandboxRowCost,
  type SandboxRowOutcome,
  type SandboxRowPod,
  type SandboxRowPurpose,
  type SandboxRowStatus,
  type SandboxRowStatusInput,
  type SandboxSessionReport,
} from "@/lib/sandboxes/sandbox-row-lines";
import { createHostReadTurns } from "@/lib/sandboxes/host-read-turns";
import type { SettingsSectionId } from "@/lib/settings-sections";
import type { SettingsEnvironment } from "@traycer-clients/shared/environment/environment-list";
import { sandboxCapacityWait } from "@traycer-clients/shared/host-client/sandbox-control";
import {
  SANDBOX_REFUSAL_CODE_BUSY,
  SANDBOX_REFUSAL_CODE_FROZEN,
  SANDBOX_REFUSAL_CODE_TRANSITION_CONFLICT,
  sandboxSupportReference,
  type SandboxCost,
  type SandboxSummary,
} from "@traycer/protocol/host/sandbox-control";
import {
  sandboxSettingsEvidence,
  sandboxSettingsFailed,
} from "@traycer/protocol/host/sandbox-settings";
import { SandboxOperationError } from "@/hooks/sandboxes/sandbox-failure-copy";
import { useSettings } from "../../frame";
import { useCell, useHeld, type Cell, type CellState } from "../cell";
import {
  DestroySkipped,
  NO_ACTIVITY,
  REPAIR_METHOD,
  sandboxServiceOf,
  type Activity,
  type HostStatus,
  type SandboxService,
  type SettingsRetry,
} from "./service";
import { resumePending } from "./resume";

const PERSONAL: SandboxPageConfiguration = { kind: "personal" };
const MINUTE = 60_000;
/** A host's last answer counts as live for this long. */
const LIVE_MS = 60_000;

export function useSandboxService(): SandboxService {
  return sandboxServiceOf(useSettings().computer);
}

/** The time, once a minute while the app is in front. */
export function useMinute(): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const tick = () => {
      if (AppState.currentState === "active") setNow(Date.now());
    };
    const timer = setInterval(tick, MINUTE);
    const app = AppState.addEventListener("change", tick);
    return () => {
      clearInterval(timer);
      app.remove();
    };
  }, []);
  return now;
}

type TeamConfiguration = Extract<SandboxPageConfiguration, { kind: "team" }>;

export interface Configurations {
  readonly teams: readonly TeamConfiguration[];
  readonly teamEnvironmentIds: ReadonlySet<string>;
  readonly personalEnvironmentId: string | null;
  /** The teams whose credits this person may add. */
  readonly billing: ReadonlySet<string>;
  readonly environments: readonly SettingsEnvironment[];
}

export function useConfigurations(): Configurations {
  const { fleet } = useSandboxService();
  const { data } = useCell(fleet.environments);
  return useMemo(() => {
    const environments = data ?? [];
    const ofTeams = environments.filter((row) => row.kind === "team");
    return {
      environments,
      teams: ofTeams.map((row): TeamConfiguration => ({
        kind: "team",
        teamId: row.ownerId,
        teamName: row.providerHandle ?? row.label,
        environmentId: row.environmentId,
      })),
      teamEnvironmentIds: new Set(ofTeams.map((row) => row.environmentId)),
      personalEnvironmentId:
        environments.find((row) => row.kind === "personal")?.environmentId ??
        null,
      billing: new Set(
        ofTeams
          .filter((row) => row.effectiveRole === "admin")
          .map((row) => row.ownerId),
      ),
    };
  }, [data]);
}

/** Whose sandboxes the page shows: the picked environment's. */
export function usePageConfiguration(
  configurations: Configurations,
): SandboxPageConfiguration {
  const { environments } = useSettings();
  return useMemo(
    () =>
      configurationForPick(
        [PERSONAL, ...configurations.teams],
        environments.pick,
      ),
    [configurations.teams, environments.pick],
  );
}

/** The environment a configuration's sandboxes run, with this person's role. */
export function environmentOf(
  configurations: Configurations,
  configuration: SandboxPageConfiguration,
): SettingsEnvironment | null {
  const id =
    configuration.kind === "team"
      ? configuration.environmentId
      : configurations.personalEnvironmentId;
  return (
    configurations.environments.find((row) => row.environmentId === id) ?? null
  );
}

/** A role this app does not know changes nothing. */
export function mayChange(environment: SettingsEnvironment | null): boolean {
  if (environment === null) return false;
  if (environment.kind === "personal") return true;
  const role = environment.effectiveRole;
  return role === "owner" || role === "admin" || role === "editor";
}

/** Whose sandbox a row is, or null where nothing says. */
export function configurationOfRow(
  row: SandboxSummary,
  configurations: Configurations,
): SandboxPageConfiguration | null {
  const team = configurations.teams.find(
    (candidate) => candidate.environmentId === row.environmentId,
  );
  if (team !== undefined) return team;
  if (row.createdBy !== null || row.environmentId === null) return null;
  return row.environmentId === configurations.personalEnvironmentId ||
    configurations.environments.length > 0
    ? PERSONAL
    : null;
}

/**
 * Opens another section of Settings in the environment a sandbox belongs to.
 * Null for a team's sandbox whose environment is not known.
 */
export function useOpenSection(
  credits: SandboxPageConfiguration | null,
): ((section: SettingsSectionId) => void) | null {
  const { environments, open } = useSettings();
  const { personalEnvironmentId } = useConfigurations();
  const environmentId =
    credits?.kind === "team" ? credits.environmentId : personalEnvironmentId;
  if (credits?.kind === "team" && environmentId === null) return null;
  return (section) => {
    if (environmentId !== null && environmentId !== environments.selected?.id)
      environments.select(environmentId);
    open(section, null);
  };
}

export interface NamedRow {
  readonly row: SandboxSummary;
  readonly name: string;
  readonly pod: SandboxRowPod | null;
}

/** The sandboxes of one configuration in the page's order, named. */
export function useNamedRows(
  configuration: SandboxPageConfiguration,
  configurations: Configurations,
): readonly NamedRow[] {
  const service = useSandboxService();
  const sandboxes = useCell(service.fleet.sandboxes);
  const user = useCell(service.user);
  const team = configuration.kind === "team" ? configuration : null;
  const automation = useCell(
    team?.environmentId ? service.automation.of(team.environmentId) : null,
  );
  const mayActOnPods =
    team !== null &&
    !sandboxes.failed &&
    !user.failed &&
    (user.data?.teamSubscriptions.some(
      (subscription) => subscription.team.id === team.teamId,
    ) ??
      false);
  return useMemo(() => {
    const rows = sortSandboxRows(
      (sandboxes.data ?? []).filter((row) =>
        rowInConfiguration(
          row,
          configuration,
          configurations.teamEnvironmentIds,
        ),
      ),
    );
    // Pods last read may be gone, and a label numbered among them would be wrong.
    const pods = automation.failed ? null : (automation.data?.pods ?? null);
    const labels = team === null ? null : sandboxPodLabels(rows, pods);
    return rows.map((row) => {
      const label = labels?.get(row.id);
      const pod =
        label === undefined ? null : { name: label, lifecycle: mayActOnPods };
      return { row, pod, name: sandboxRowName(row, pod) };
    });
  }, [
    sandboxes.data,
    configuration,
    configurations.teamEnvironmentIds,
    team,
    automation.data,
    automation.failed,
    mayActOnPods,
  ]);
}

/**
 * Whether an Automations host is offered that no shell has started yet, which
 * the list shows in place of the row it will have.
 */
export function useUnstartedAutomations(
  configuration: SandboxPageConfiguration,
  rows: readonly SandboxSummary[],
): boolean {
  const { automation } = useSandboxService();
  const team = configuration.kind === "team";
  const environmentId = team ? configuration.environmentId : "";
  const { data } = useCell(
    environmentId === null ? null : automation.of(environmentId),
  );
  return (
    data !== null &&
    data.available &&
    data.sandbox === null &&
    data.pods.length === 0 &&
    !rows.some((row) => row.kind === "automation")
  );
}

/** The last answers of several cells, without asking for any. */
export function usePeeks<T>(
  cells: readonly Cell<T>[],
): readonly CellState<T>[] {
  const subscribe = useCallback(
    (listener: () => void) => {
      const stops = cells.map((cell) => cell.peek(listener));
      return () => {
        for (const stop of stops) stop();
      };
    },
    [cells],
  );
  const read = useMemo(() => {
    let last: readonly CellState<T>[] = [];
    return () => {
      const next = cells.map((cell) => cell.getSnapshot());
      if (
        next.length !== last.length ||
        next.some((state, index) => state !== last[index])
      )
        last = next;
      return last;
    };
  }, [cells]);
  return useSyncExternalStore(subscribe, read);
}

/**
 * Asks the awake sandboxes' own hosts what runs on them, a few at a time and
 * each once every few minutes, while the list is on screen.
 */
export function useHostTurns(rows: readonly NamedRow[]) {
  const service = useSandboxService();
  const awake =
    service.account === null
      ? ""
      : rows
          .filter(({ row }) => sandboxRowAwake(row))
          .map(({ row }) => row.hostId)
          .join("\n");
  useEffect(() => {
    if (awake === "") return;
    const turns = createHostReadTurns();
    const places = awake.split("\n").map((hostId) => {
      const status = service.status.of(hostId);
      const settings = service.settings.of(hostId);
      const place = turns.join(status.getSnapshot().data !== null, {
        onStart: () => {
          void Promise.all([status.refresh(), settings.refresh()]).then(() =>
            place.answered(),
          );
        },
        onEnd: () => undefined,
      });
      return place;
    });
    const follow = () => turns.setRunning(AppState.currentState === "active");
    follow();
    const app = AppState.addEventListener("change", follow);
    return () => {
      app.remove();
      turns.setRunning(false);
      for (const place of places) place.leave();
    };
  }, [awake, service]);
}

/** What an awake sandbox's host last said of itself. */
export interface HostFacts {
  readonly report: SandboxSessionReport;
  readonly unreachable: boolean;
  /** Null until the host has answered since the sandbox woke. */
  readonly nothingRunning: boolean | null;
}

const SILENT: HostFacts = {
  report: { kind: "unknown" },
  unreachable: false,
  nothingRunning: null,
};

export function hostFacts(
  row: SandboxSummary,
  state: Pick<CellState<HostStatus>, "data" | "at" | "failed"> | null,
  now: number,
): HostFacts {
  if (!sandboxRowAwake(row) || state === null) return SILENT;
  const { data, at, failed } = state;
  const sessions = data?.sessions ?? null;
  const kinds = sandboxSessionKinds(sessions);
  if (data === null || at === null || sessions === null || kinds === null)
    return { ...SILENT, unreachable: failed };
  const count = kinds.agents + kinds.terminals;
  const sinceAwake = at >= row.lastTransitionAt;
  const live = sinceAwake && !failed && now - at < LIVE_MS;
  return {
    report: live
      ? {
          kind: "live",
          count,
          busy: data.busy,
          kinds,
          shells: data.busyBreakdown?.shells ?? null,
          sessions,
        }
      : { kind: "stale", count, at },
    unreachable: failed,
    nothingRunning: failed ? false : sinceAwake ? count === 0 : null,
  };
}

/** What a host last said runs on it, however long ago; nothing is asked. */
export function lastReport(
  state: Pick<CellState<HostStatus>, "data" | "at"> | null,
): SandboxSessionReport {
  const kinds = sandboxSessionKinds(state?.data?.sessions ?? null);
  return kinds === null || state === null || state.at === null
    ? SILENT.report
    : { kind: "stale", count: kinds.agents + kinds.terminals, at: state.at };
}

/** One sandbox's host facts, asked for again and again while `watch` is set. */
export function useHostFacts(
  row: SandboxSummary | null,
  watch: boolean,
  now: number,
): HostFacts {
  const service = useSandboxService();
  const cell =
    row !== null && service.account !== null && sandboxRowAwake(row)
      ? service.status.of(row.hostId)
      : null;
  const [state] = usePeeks(
    useMemo(() => (cell === null ? [] : [cell]), [cell]),
  );
  useCell(watch ? cell : null);
  return row === null ? SILENT : hostFacts(row, state ?? null, now);
}

/** Listed awake after a Resume, while its host has yet to answer. */
export function useResumePending(row: SandboxSummary): boolean {
  const { resumes } = useSandboxService();
  return useSyncExternalStore(resumes.subscribe, () =>
    resumePending(row, resumes.get().get(row.id) ?? null),
  );
}

/**
 * What the list says of a sandbox's setup is out of date once its host has
 * been away, so the list is read again when that host is back.
 */
export function useListedAgainOnReturn(hostId: string) {
  const { connections, sandboxes } = useSandboxService().fleet;
  const connection = useSyncExternalStore(
    connections.subscribe,
    connections.getSnapshot,
  ).get(hostId);
  const remote = connection?.phase === "ready" ? connection.remote : null;
  const reached = useRef(false);
  useEffect(() => {
    if (remote === null) return;
    const again = () => void sandboxes.refresh();
    if (reached.current) again();
    reached.current = true;
    let away = false;
    return remote.connection.subscribe(() => {
      const back = remote.connection.get().state === "connected";
      if (back && away) again();
      away = !back;
    });
  }, [remote, sandboxes]);
}

interface SettingsFacts {
  readonly failed: boolean;
  readonly setupFailed: SandboxRowStatusInput["setupFailed"];
  /** Which repair the sandbox's host knows; null where it knows neither. */
  readonly retry: SettingsRetry | null;
  /** Its host can repair the sandbox's own setup. */
  readonly repairs: boolean;
}

/** Which of the environment's settings did not reach an awake sandbox. */
export function useSettingsFacts(
  row: SandboxSummary | null,
  watch: boolean,
): SettingsFacts {
  const service = useSandboxService();
  const { connections } = service.fleet;
  const cell =
    row !== null && service.account !== null && sandboxRowAwake(row)
      ? service.settings.of(row.hostId)
      : null;
  const [state] = usePeeks(
    useMemo(() => (cell === null ? [] : [cell]), [cell]),
  );
  useCell(watch ? cell : null);
  const held = useSyncExternalStore(
    connections.subscribe,
    connections.getSnapshot,
  );
  const items = state?.data?.items ?? [];
  const failed = sandboxSettingsFailed(items);
  const guestConfigured = row?.guestConfigured ?? null;
  const evidence = sandboxSettingsEvidence(items, guestConfigured);
  const connection = row === null ? undefined : held.get(row.hostId);
  const version =
    connection?.phase === "ready"
      ? connection.remote.unaryVersion(REPAIR_METHOD)
      : null;
  const minor = version?.major === 1 ? version.minor : null;
  return {
    failed,
    setupFailed:
      failed || guestConfigured === false
        ? {
            applied: evidence.applied.length,
            total:
              items.length === 0
                ? 0
                : evidence.applied.length + evidence.notApplied.length,
          }
        : null,
    repairs: version !== null,
    retry:
      minor === null
        ? null
        : minor > 0
          ? "retry-applying"
          : guestConfigured === false
            ? "repair-setup"
            : null,
  };
}

/** Everything one row or page says about a sandbox. */
export interface RowView {
  readonly status: SandboxRowStatus;
  readonly input: SandboxRowStatusInput;
  readonly purpose: SandboxRowPurpose;
  readonly cost: SandboxRowCost;
  readonly actions: SandboxRowActions;
  /** The refused action the row still speaks of. */
  readonly refused: Activity["operation"];
  readonly addCredits: "before-retry" | "after-retry" | null;
  /** The wake waiting for room, which can be cancelled. */
  readonly wait: string | null;
  /** This person may add the credits the sandbox runs on. */
  readonly offersCredits: boolean;
  readonly busy: boolean;
}

function offers(actions: SandboxRowActions, action: SandboxRowAction) {
  return actions.primary === action || actions.menu.includes(action);
}

function actionsOf(
  row: SandboxSummary,
  pod: SandboxRowPod | null,
  host: HostFacts,
  settings: SettingsFacts,
  offersCredits: boolean,
): SandboxRowActions {
  const matrix = sandboxRowActions({
    summary: row,
    unreachable: host.unreachable,
    frozenOffersAddCredits: offersCredits,
    settingsFailed: settings.failed,
  });
  const actions =
    matrix.primary === "retry-applying"
      ? { primary: settings.retry, menu: matrix.menu }
      : matrix;
  if (pod === null || !pod.lifecycle) return actions;
  const lifecycle = sandboxCardActions(
    row.state,
    row.frozen,
    row.kind,
    true,
  ).filter(
    (action: SandboxCardAction) =>
      action === "destroy" ||
      action === "stop" ||
      (action === "start" && row.state === "released"),
  );
  return { primary: actions.primary, menu: [...actions.menu, ...lifecycle] };
}

/** A Suspend refused because the sandbox is in use, which may be sent anyway. */
export function refusedInUse(operation: Activity["operation"]): boolean {
  if (operation?.verb !== "suspend") return false;
  const { error } = operation;
  if (!(error instanceof SandboxOperationError)) return false;
  const { failure } = error;
  return (
    failure.kind === "refused" &&
    failure.status === 409 &&
    failure.code === SANDBOX_REFUSAL_CODE_BUSY &&
    failure.forceSuspendSupported === true
  );
}

/** Whether a Suspend may be asked about by its sessions, or sent anyway. */
export function maySuspendAnyway(row: SandboxSummary): boolean {
  return (
    row.state === "awake" &&
    !row.frozen &&
    !row.updating &&
    row.os === "linux" &&
    row.kind !== "automation"
  );
}

/** A refusal is dropped once the action it is about is no longer offered. */
function shownRefusal(
  row: SandboxSummary,
  activity: Activity,
  actions: SandboxRowActions,
): Activity["operation"] {
  const { operation } = activity;
  if (operation === null || operation.error === null) return null;
  if (operation.error instanceof DestroySkipped) return operation;
  if (row.updating || sandboxStateMoving(row.state)) return null;
  const { error, verb } = operation;
  const failure = error instanceof SandboxOperationError ? error.failure : null;
  const conflict =
    failure?.kind === "refused" &&
    failure.code === SANDBOX_REFUSAL_CODE_TRANSITION_CONFLICT;
  const strict =
    row.kind === "automation" ||
    verb === "destroy" ||
    conflict ||
    refusedInUse(operation);
  return strict && !offers(actions, verb) ? null : operation;
}

export function rowView(input: {
  readonly row: SandboxSummary;
  readonly pod: SandboxRowPod | null;
  readonly activity: Activity;
  /** Its Automations host is being started for a terminal or a Retry. */
  readonly starting: boolean;
  readonly configuration: SandboxPageConfiguration;
  readonly configurations: Configurations;
  readonly host: HostFacts;
  readonly resuming: boolean;
  readonly settings: SettingsFacts;
  readonly cost: SandboxCost | null;
  readonly viewerUserId: string | null;
  readonly now: number;
}): RowView {
  const { row, activity, configuration, configurations, host, settings } =
    input;
  const credits =
    configuration.kind === "team"
      ? configuration
      : configurationOfRow(row, configurations);
  const offersCredits =
    credits !== null &&
    sandboxFrozenOffersAddCredits(
      credits,
      credits.kind === "team" && configurations.billing.has(credits.teamId),
    );
  const actions = actionsOf(row, input.pod, host, settings, offersCredits);
  const wait = sandboxCapacityWait(row)?.operationId ?? null;
  const { operation } = activity;
  const pressed =
    operation !== null && operation.error === null ? operation.verb : null;
  // A Resume whose sandbox is already waking has its state to say so.
  const pending =
    pressed !== null && (pressed !== "resume" || offers(actions, "resume"))
      ? pressed
      : activity.recreating || (input.starting && row.state === "failed")
        ? "retry"
        : input.starting
          ? "start"
          : activity.settings !== "failed"
            ? activity.settings
            : null;
  const refused = wait === null ? shownRefusal(row, activity, actions) : null;
  const outcome = ((): SandboxRowOutcome | null => {
    if (wait !== null) {
      if (activity.cancelling)
        return { kind: "pending", action: "cancel-wait" };
      return activity.cancelFailed === wait ? { kind: "cancel-failed" } : null;
    }
    if (pending !== null) return { kind: "pending", action: pending };
    if (refused !== null && refused.error !== null) {
      const { error, verb } = refused;
      if (error instanceof DestroySkipped)
        return { kind: "destroy-skipped", reason: error.message };
      return {
        kind: "failed",
        verb,
        reference:
          sandboxSupportReference(refusalCode(error)) ??
          sandboxSupportReference(verb) ??
          "",
        reason: failureReason(error, credits, offersCredits),
      };
    }
    return settings.setupFailed !== null && activity.settings === "failed"
      ? { kind: "applying-failed" }
      : null;
  })();
  const statusInput: SandboxRowStatusInput = {
    summary: row,
    outcome,
    sessions: host.report,
    unreachable: host.unreachable,
    resumePending: input.resuming,
    setupFailed: settings.setupFailed,
    credits,
    viewerUserId: input.viewerUserId,
    now: input.now,
  };
  return {
    status: sandboxRowStatus(statusInput),
    input: statusInput,
    purpose: sandboxRowPurpose(row, configuration, input.viewerUserId),
    cost: sandboxRowCost(row, credits, input.cost),
    actions,
    refused,
    addCredits: offersCredits ? creditsPlace(refused, activity) : null,
    wait,
    offersCredits,
    busy: pressed !== null || pending !== null || activity.saving,
  };
}

/**
 * Where Add credits stands by Retry. A Retry is refused again until there are
 * credits, so Add credits leads until it was opened for this refusal.
 */
function creditsPlace(
  refused: Activity["operation"],
  activity: Activity,
): RowView["addCredits"] {
  const error = refused?.error;
  if (!(error instanceof SandboxOperationError)) return null;
  const { failure } = error;
  const frozen =
    failure.kind === "refused" && failure.code === SANDBOX_REFUSAL_CODE_FROZEN;
  const shortfall = creditShortfall(failure);
  if (frozen || shortfall === "credits")
    return activity.creditsOpenedFor === refused?.id
      ? "after-retry"
      : "before-retry";
  return shortfall === null ? null : "after-retry";
}

export function useStarting(id: string): boolean {
  const { opening } = useSandboxService();
  return useHeld(opening).has(id);
}

export function useActivity(id: string): Activity {
  const { activity } = useSandboxService();
  return useSyncExternalStore(
    activity.subscribe,
    () => activity.get().get(id) ?? NO_ACTIVITY,
  );
}
