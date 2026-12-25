import { useCallback, useMemo, type ReactNode } from "react";
import { create } from "zustand";
import { confirmSandboxPick } from "@/lib/sandboxes/sandbox-suggestions";
import { usePoolComputerUnavailable } from "@/hooks/host/use-pool-computer-unavailable";
import { useQueryClient } from "@tanstack/react-query";
import type { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";
import { hostQueryEntryKey } from "@/hooks/host/use-host-query";
import { readEffectiveHostIdSnapshot } from "@/stores/host/selection-authority-store";
import { readAppServingDecision } from "@/lib/host/app-serving-decision";
import { letGoOfPickedSandbox } from "@/lib/composer/composer-host-snapshot";
import {
  letGoOfStagedNewBotHost,
  releaseNewBotHost,
} from "@/lib/composer/new-bot-pick";
import { newBotTaskOfStage } from "@/stores/host/surface-host-selection-store";
import { cloudChatListCacheKeyIdentity } from "@/lib/chats/cloud-chat-list-cache";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";
import type { AuthenticatedUser } from "@traycer/protocol/auth";
import type { EnvironmentStatusResponseV12 } from "@traycer/protocol/host/environment-schemas";
import type {
  SandboxCatalogue,
  SandboxSummary,
  UserSandboxCost,
} from "@traycer/protocol/host/sandbox-control";
import type {
  ListTaskHostsResponse,
  TaskHostPrincipal,
  TaskHostRow,
} from "@traycer/protocol/host/task-host-summary";
import type { TaskHostGroup } from "@/components/epic-canvas/sidebar/task-host-groups-model";
import { mirrorLineOtherHostName } from "@/components/home/composer/composer-mirror-line-model";
import { SandboxShapeSheet } from "@/components/hosts/sandbox-shape-sheet";
import { taskHasReadersOutsideTeam } from "@/components/hosts/team-host-disclosure-model";
import { isEnvironmentComputer } from "@/components/settings/environment/environment-picker-model";
import { localRowCohort } from "@/components/settings/environment/local-row-cohort";
import {
  hostOptionPickerGroup,
  isSleepingSandboxPick,
  hostOptionTeamOwner,
} from "@/components/settings/host-scope/host-option-model";
import type {
  HostScopeOption,
  HostScopeSandbox,
} from "@/components/settings/host-scope/host-scope-model";
import {
  hostChoiceOwner,
  hostChoiceWakeCost,
} from "@/components/settings/host-scope/host-choice-consequence";
import type { HostSwitcherComposerMode } from "@/components/settings/host-scope/host-switcher";
import {
  newRowFacts,
  newRowPresentation,
  useNewSandboxRowInputs,
  type NewRowFacts,
} from "@/components/composer/new-sandbox-rows";
import { useTeamBundleBalances } from "@/hooks/sandboxes/use-team-bundle-balances";
import { useRegisteredHostEnvironmentStatuses } from "@/hooks/environment/use-registered-host-environment-statuses";
import {
  useCloudChatHasCloudAuthorization,
  useCloudChatViewerId,
} from "@/hooks/chats/use-cloud-chat-queries";
import { useEpicSessionHostClient } from "@/hooks/epic/use-epic-session-host-client";
import { useTaskHostGroups } from "@/hooks/epic/use-task-host-groups";
import { useTaskHostsView } from "@/hooks/epic/use-task-hosts-view";
import {
  useEpicCollaboratorsQuery,
  type EpicCollaboratorsView,
} from "@/hooks/epics/use-epic-collaborators-query";
import {
  restingTargetFor,
  restingVerb,
} from "@/hooks/sandboxes/use-task-sandbox-placement";
import { stageFallbackHostLineIn } from "@/hooks/sandboxes/use-stage-fallback-host-line";
import { useSandboxCosts } from "@/hooks/sandboxes/use-sandbox-costs-query";
import { useMaybeEpicStore } from "@/hooks/use-epic-store";
import { useSampledNowForDisplay } from "@/lib/relative-time";
import { stagedSandboxName } from "@/lib/sandboxes/staged-sandbox-name";
import { supersedeReturnedSandbox } from "@/lib/sandboxes/returned-sandbox";
import { wakeSandboxOnPick } from "@/lib/sandboxes/sandbox-wake";
import {
  SANDBOX_DEFAULT_IDLE_MINUTES,
  sandboxAwakeTodayMs,
  sandboxIdleKind,
  sandboxPublicState,
  sandboxShapeAndCostLine,
  sandboxShapeLine,
  sandboxTodayCost,
} from "@/lib/sandboxes/sandbox-row-lines";
import {
  stageBalanceMc,
  stageConfigurationCopy,
  stageConfigurationKey,
  stageCreditShortfallMc,
  stageGrowth,
  stageNeedsCredits,
  stagePrice,
  stageProviderForShape,
  type ConsequencesInput,
  type TeamBalanceMc,
  type StageAudience,
  type StageConfiguration,
  type StagePrice,
} from "@/lib/sandboxes/sandbox-stage-model";
import {
  AGENT_SANDBOX,
  agentSandboxCreatedByLine,
  burstIdleShortLine,
  idleClause,
  LOCAL_SUB_LINE,
  SETUP_BUILD_REMOVAL_CLAUSE,
  reachRemedyLine,
  reachSentence,
  stagedChipLabel,
  stoppedPickLabel,
  suspendedPickLabel,
  awakePickLabel,
  wakeString,
} from "@/lib/sandboxes/sandbox-strings";
import { sandboxIdleClockRuns } from "@/lib/sandboxes/sandbox-status-row";
import {
  rememberedSandboxShape,
  useSandboxShapeMemoryStore,
} from "@/stores/composer/sandbox-shape-memory-store";
import {
  readStagedSandbox,
  useStagedSandbox,
  useStagedSandboxStore,
  type StagedSandbox,
  type StagedSandboxTarget,
} from "@/stores/composer/staged-sandbox-store";
import {
  requestSandboxesPageConfiguration,
  type SandboxesPageConfigurationId,
} from "@/stores/sandboxes/sandboxes-page-store";
import { useSystemTabModalActions } from "@/stores/tabs/use-system-tab-modal";
import type { OpenEpicState } from "@/stores/epics/open-epic/store";

/**
 * What an in-task picker knows about its task: the hosts it already uses,
 * grouped as the Agents panel names them, and who can read it. `null`
 * collaborators is a list this person could not read, counted as readers.
 */
export { restingVerb } from "@/hooks/sandboxes/use-task-sandbox-placement";

export interface SandboxStagingTask {
  readonly epicId: string;
  readonly hosts: readonly TaskHostRow[] | null;
  readonly groups: readonly TaskHostGroup[];
  readonly hasHostAtDispatch?: (hostId: string) => boolean;
  readonly collaborators: EpicCollaboratorsView | null;
}

export function useSandboxStagingTask(epicId: string): SandboxStagingTask {
  const queryClient = useQueryClient();
  const view = useTaskHostsView(epicId);
  const hosts = view.kind === "hosts" ? view.hosts : null;
  const groups = useTaskHostGroups(epicId, hosts);
  const client = useEpicSessionHostClient();
  const cloudAuthorized = useCloudChatHasCloudAuthorization();
  const collaborators = useEpicCollaboratorsQuery(epicId, {
    client,
    enabled: cloudAuthorized,
    poll: false,
    staleTime: undefined,
  }).data;
  return useMemo(
    () => ({
      epicId,
      hosts,
      groups,
      collaborators: collaborators ?? null,
      hasHostAtDispatch: (hostId: string) => {
        const auth = useAuthStore.getState();
        const viewer = auth.contextMetadata?.userId;
        if (!viewer || !authorizesCloudCapability(auth.status)) return false;
        const serving = readAppServingDecision();
        const requester = client?.getActiveHostId() ?? null;
        const key = hostQueryEntryKey<HostRpcRegistry, "epic.listTaskHosts">({
          hostId: requester,
          effectiveHostId: readEffectiveHostIdSnapshot(),
          serving,
          method: "epic.listTaskHosts",
          params: { taskId: epicId },
          cacheKeyIdentity: cloudChatListCacheKeyIdentity(viewer),
        });
        const state = queryClient.getQueryState<
          ListTaskHostsResponse,
          HostRpcError
        >(key);
        if (
          state?.error?.code === "FORBIDDEN" ||
          state?.error?.code === "UNAUTHORIZED"
        )
          return false;
        return (
          state?.data?.hosts.some((host) => host.hostId === hostId) === true
        );
      },
    }),
    [client, collaborators, epicId, groups, hosts, queryClient],
  );
}

/** The shape sheet open per surface: the configuration it edits. */
const useShapeSheetStore = create<{
  readonly openFor: Readonly<Partial<Record<string, string>>>;
}>(() => ({ openFor: {} }));

function setShapeSheet(
  surfaceKey: string,
  configurationKey: string | null,
): void {
  useShapeSheetStore.setState((state) => {
    const openFor = { ...state.openFor };
    if (configurationKey === null) delete openFor[surfaceKey];
    else openFor[surfaceKey] = configurationKey;
    return { openFor };
  });
}

/**
 * Opens the shape sheet on the staged configuration: the setup line's
 * `Change shape or region` and `Choose a smaller shape`.
 */
export function openStagedShapeSheet(surfaceKey: string): void {
  const stage = useStagedSandboxStore.getState().bySurface[surfaceKey];
  if (stage === undefined || stage.target.kind !== "new") return;
  setShapeSheet(surfaceKey, stageConfigurationKey(stage.target.configuration));
}

/** The surfaces whose picker is to show its list, which nobody pressed there. */
const useAskedHostListStore = create<{
  readonly surfaceKeys: ReadonlySet<string>;
}>(() => ({ surfaceKeys: new Set() }));

function setHostListAsked(surfaceKey: string, asked: boolean): void {
  useAskedHostListStore.setState((state) => {
    if (state.surfaceKeys.has(surfaceKey) === asked) return state;
    const surfaceKeys = new Set(state.surfaceKeys);
    if (asked) surfaceKeys.add(surfaceKey);
    else surfaceKeys.delete(surfaceKey);
    return { surfaceKeys };
  });
}

/** Opens the surface's host list: a returned message's `Use another host`. */
export function openHostList(surfaceKey: string): void {
  setHostListAsked(surfaceKey, true);
}

/** For a box that went with its list open: the next one opens without it. */
export function closeHostList(surfaceKey: string): void {
  setHostListAsked(surfaceKey, false);
}

/** The surface a picker stages for: its pin key, and its task once one exists. */
export interface SandboxStagingSurface {
  readonly surfaceKey: string;
  readonly task: SandboxStagingTask | null;
  /**
   * The staged block's `Open terminal instead`, beside Send: a terminal on
   * the same staged sandbox, with the same credit checks and no agent
   * sign-in. Terminal and fork surfaces have no such alternative.
   */
  readonly openTerminalInstead: (() => void) | null;
  readonly stageAction?: "terminal" | "fork";
}

function stageWakeHint(surface: SandboxStagingSurface | null): string | null {
  if (surface?.stageAction === "fork")
    return "Choosing Fork wakes this sandbox.";
  if (surface?.stageAction === "terminal")
    return "Opening the terminal wakes this sandbox.";
  if (surface?.openTerminalInstead)
    return "Sending the draft wakes this sandbox.";
  return null;
}

/**
 * An in-task picker's staging surface, keyed by its pin. `null` when the
 * request named its host: naming the machine is the request, so nothing is
 * staged.
 */
export function useInTaskSandboxStagingSurface(
  epicId: string,
  surfaceKey: string,
  namedHostId: string | null,
  openTerminalInstead: (() => void) | null,
): SandboxStagingSurface | null {
  const task = useSandboxStagingTask(epicId);
  return useMemo(
    () =>
      namedHostId !== null ? null : { surfaceKey, task, openTerminalInstead },
    [namedHostId, openTerminalInstead, surfaceKey, task],
  );
}

/** The pin key a staging surface stages under, or `null` for none. */
export function stagingSurfaceKey(
  surface: SandboxStagingSurface | null,
): string | null {
  return surface === null ? null : surface.surfaceKey;
}

/** A composer surface's staging, as the picker, the block and the sheet read it. */
export interface SandboxStaging {
  readonly composer: HostSwitcherComposerMode;
  readonly stage: StagedSandbox | null;
  /** The block under the staged host; `null` when nothing is staged. */
  readonly consequences: ConsequencesInput | null;
  /** The block's `Open terminal instead`; `null` when nothing is staged. */
  readonly openTerminalInstead: (() => void) | null;
  readonly chooseAnotherHost?: () => void;
  readonly chooseAnotherHostLabel: string;
  /** The shape sheet, mounted beside the picker. */
  readonly sheet: ReactNode;
}

/** A New row's target: what a pick stages. */
export type NewStagedSandboxTarget = Extract<
  StagedSandboxTarget,
  { readonly kind: "new" }
>;

/**
 * The composer and new-terminal pickers' staging (the sandboxes redesign): the
 * New rows, what a pick stages, the staged chip's label, the consequences
 * block's input and the shape sheet. A pick only stages; the surface's first
 * action runs the create or wake.
 *
 * A New row stages its configuration's defaults (Settings › Sandboxes); the
 * person's remembered pick only seeds their gear. `memoryHostId` buckets
 * those picks, as every composer memory is bucketed by the composer's host.
 * A `null` surface stages nothing (a picker that is not a composer's) and
 * returns `null`.
 *
 * Transfers use existing hosts only and never stage a new sandbox.
 */
export function useSandboxStaging(input: {
  readonly surface: SandboxStagingSurface | null;
  readonly memoryHostId: string | null;
  readonly hosts: readonly HostScopeOption[];
  readonly transfer?: boolean;
}): SandboxStaging | null {
  const transfer = input.transfer === true;
  const { memoryHostId } = input;
  const chooseAnotherHostLabel = stageFallbackHostLineIn(
    input.hosts,
    memoryHostId,
  );
  const poolUnavailable = usePoolComputerUnavailable(memoryHostId);
  const { surface } = input;
  const surfaceKey = surface === null ? "" : surface.surfaceKey;
  const task = surface === null ? null : surface.task;
  const viewerUserId = useCloudChatViewerId();
  const teamBalanceMc = useTeamBundleBalances();
  // Neither read without a surface: nothing prices or shapes a stage.
  const reads = surface !== null;
  const {
    user,
    catalogue,
    catalogueState,
    defaults: defaultsFor,
  } = useNewSandboxRowInputs(reads);
  const computers = useMemo(
    () => (reads ? input.hosts.filter(isEnvironmentComputer) : []),
    [input.hosts, reads],
  );
  const computerStatuses =
    useRegisteredHostEnvironmentStatuses(computers).statuses;
  const remembered = useSandboxShapeMemoryStore((s) => s.byHost);
  const lastConfigurationByHost = useSandboxShapeMemoryStore(
    (s) => s.lastConfigurationByHost,
  );
  const stage = useStagedSandbox(surfaceKey);
  const { openSettings } = useSystemTabModalActions();
  const sheetKey = useShapeSheetStore((s) => s.openFor[surfaceKey] ?? null);
  const listAsked = useAskedHostListStore((s) => s.surfaceKeys.has(surfaceKey));
  const setSheetKey = useCallback(
    (configurationKey: string | null): void => {
      setShapeSheet(surfaceKey, configurationKey);
    },
    [surfaceKey],
  );

  const rows = useMemo(
    () =>
      newRowFacts({ user, teamBalanceMc, catalogue, defaults: defaultsFor }),
    [catalogue, defaultsFor, teamBalanceMc, user],
  );
  const audienceFor = useCallback(
    (configuration: StageConfiguration): StageAudience =>
      stageAudience(task, configuration, viewerUserId),
    [task, viewerUserId],
  );
  const reachFor = useCallback(
    (startHostId: string, principal: TaskHostPrincipal): string | null => {
      if (task === null || task.hosts === null) return null;
      return mirrorLineOtherHostName({
        groups: task.groups,
        hosts: task.hosts,
        startHostId,
        startPrincipalFallback: principal,
      });
    },
    [task],
  );

  const stagedFacts = useMemo(
    () =>
      stage === null || stage.target.kind !== "new" || catalogue === null
        ? null
        : stagedNewFacts(user, teamBalanceMc, catalogue, stage.target),
    [catalogue, stage, teamBalanceMc, user],
  );
  const consequences = useMemo<ConsequencesInput | null>(() => {
    if (stage === null) return null;
    const stagedConfiguration = stage.target.configuration;
    const principal = configurationPrincipal(stagedConfiguration, viewerUserId);
    const price = stagedTargetPrice(stage.target, input.hosts, stagedFacts);
    const balance = stageBalanceMc(user, stagedConfiguration, teamBalanceMc);
    const existingHostId =
      stage.target.kind === "existing" ? stage.target.hostId : null;
    const existingHost = input.hosts.find(
      (host) => host.hostId === existingHostId,
    );
    const stagedHost = input.hosts.find(
      (host) => host.hostId === (stage.createdHostId ?? existingHostId),
    );
    const existingSummary = existingHost?.sandbox?.summary;
    return {
      configuration: stagedConfiguration,
      os:
        stage.target.kind === "new"
          ? stage.target.shape.os
          : existingSummary?.os,
      price,
      needsCredits: stagedFacts !== null && stagedFacts.needsCredits,
      billingStarted: stagedSandboxBillingStarted(
        stage,
        stagedHost === undefined ? null : stagedHost.sandbox,
      ),
      shortfallMc: stageCreditShortfallMc(balance, price),
      // Waking a team's sandbox uses the team's credits whoever woke it last.
      wakingName: stage.target.kind === "existing" ? stage.target.name : null,
      audience: audienceFor(stagedConfiguration),
      reachHost: reachFor(
        stage.target.kind === "existing" ? stage.target.hostId : "",
        principal,
      ),
      // No source carries a computer's unmoved settings yet.
      unmovedComputer: null,
    };
  }, [
    audienceFor,
    input.hosts,
    reachFor,
    stage,
    stagedFacts,
    teamBalanceMc,
    user,
    viewerUserId,
  ]);

  const placeNew = useCallback(
    (target: NewStagedSandboxTarget): void => {
      const namedTarget = { ...target, name: stagedSandboxName(target.name) };
      supersedeReturnedSandbox(surfaceKey);
      releaseStagedTaskHost(surfaceKey);
      void useStagedSandboxStore.getState().pick(surfaceKey, namedTarget, null);
    },
    [surfaceKey],
  );

  const created = listedCreatedSandbox(stage, input.hosts);

  const stageNew = useCallback(
    (facts: NewRowFacts): boolean => {
      if (facts.shape === null || catalogue === null) {
        if (catalogueState === "error") {
          setSheetKey(stageConfigurationKey(facts.configuration));
        }
        return false;
      }
      const current = readStagedSandbox(surfaceKey);
      // Reselecting the picked row keeps the name and shape already edited.
      if (
        current?.target.kind === "new" &&
        created === null &&
        stageConfigurationKey(current.target.configuration) ===
          stageConfigurationKey(facts.configuration)
      ) {
        confirmSandboxPick(current.target);
        releaseStagedTaskHost(surfaceKey);
        return true;
      }
      const provider = stageProviderForShape(catalogue, facts.shape);
      placeNew({
        kind: "new",
        configuration: facts.configuration,
        shape: facts.shape,
        name: "",
        wakeString:
          provider === null ? null : wakeString(provider.suspendFidelity),
      });
      useSandboxShapeMemoryStore
        .getState()
        .rememberConfiguration(
          memoryHostId,
          stageConfigurationKey(facts.configuration),
        );
      return true;
    },
    [
      catalogue,
      catalogueState,
      created,
      memoryHostId,
      placeNew,
      setSheetKey,
      surfaceKey,
    ],
  );

  // In this task: every host the task already uses, and every agent sandbox
  // created for it: the task's hosts list only hosts that own a chat on it,
  // so one an agent created and has not used yet is the row's own fact.
  // Automations is never offered, and a sandbox whose row has not answered
  // is not either (it fails closed).
  const inThisTask = useMemo(() => {
    if (task === null) return null;
    const order = new Map(
      (task.hosts ?? []).map((host, index) => [host.hostId, index]),
    );
    return input.hosts
      .filter((host) => {
        const summary = host.sandbox?.summary;
        const createdHere =
          summary?.createdByTaskId === task.epicId &&
          summary.createdByAgentId !== null;
        return (
          (order.has(host.hostId) || createdHere) &&
          hostOptionPickerGroup(host, true) !== "hidden" &&
          summary !== null
        );
      })
      .sort(
        (a, b) =>
          (order.get(a.hostId) ?? Number.MAX_SAFE_INTEGER) -
            (order.get(b.hostId) ?? Number.MAX_SAFE_INTEGER) ||
          a.name.localeCompare(b.name) ||
          a.hostId.localeCompare(b.hostId),
      );
  }, [input.hosts, task]);
  const epicId = task === null ? null : task.epicId;
  const creatorIds = useMemo(
    () => agentSandboxCreatorIds(inThisTask ?? [], epicId),
    [epicId, inThisTask],
  );
  // One line per creator, in `creatorIds`' order: a joined string, so the
  // store read stays a primitive.
  const creatorTitles = useMaybeEpicStore(
    (state) => creatorIds.map((id) => agentTitleIn(state, id)).join("\n"),
    "",
  );
  const costs = useSandboxCosts().data ?? null;
  // Only an awake, non-burst sandbox can accrue a local estimate.
  const now = useSampledNowForDisplay(
    reads &&
      input.hosts.some((host) => {
        const summary = host.sandbox?.summary;
        return (
          summary?.burst === false && sandboxPublicState(summary) === "awake"
        );
      }),
  );

  const wakeHint = stageWakeHint(surface);
  const composer = useMemo<HostSwitcherComposerMode>(() => {
    const titles = creatorTitles.split("\n");
    const creatorName = (agentId: string): string | null => {
      const title = titles[creatorIds.indexOf(agentId)] ?? "";
      return title.length === 0 ? null : title;
    };
    return {
      showConnectComputer:
        poolUnavailable &&
        surface !== null &&
        surface.openTerminalInstead !== null,
      inThisTask,
      refusalFor: restingStageRefusal,
      isInTaskAtDispatch: (host) => {
        if (task === null) return false;
        const summary = host.sandbox?.summary;
        if (
          summary?.createdByTaskId === task.epicId &&
          summary.createdByAgentId !== null
        )
          return true;
        return (
          task.hasHostAtDispatch?.(host.hostId) ??
          task.hosts?.some((member) => member.hostId === host.hostId) ??
          false
        );
      },
      subLinesFor: (hostId) => {
        const host = input.hosts.find((option) => option.hostId === hostId);
        if (host === undefined) return [];
        const sandboxLines = sandboxRowLines(host, {
          costs,
          now,
          epicId,
          creatorName,
          wakesOnPick: transfer,
        });
        const localLine = computerSettingsLine(
          host,
          computerStatuses.get(hostId) ?? null,
        );
        const lines =
          localLine === null ? sandboxLines : [localLine, ...sandboxLines];
        if (task === null) return lines;
        const owner = hostOptionTeamOwner(host);
        const principal: TaskHostPrincipal =
          owner === null
            ? { kind: "user", id: viewerUserId }
            : { kind: "team", id: owner.teamId };
        const other = reachFor(hostId, principal);
        if (other === null) return lines;
        const remedyTeam =
          host.isLocalMachine && owner === null ? taskTeamTitle(task) : null;
        return remedyTeam === null
          ? [...lines, reachSentence(other)]
          : [...lines, reachSentence(other), reachRemedyLine(remedyTeam)];
      },
      tagFor: (hostId) => {
        const host = input.hosts.find((option) => option.hostId === hostId);
        if (host === undefined || host.sandbox === null) return null;
        const summary = host.sandbox.summary;
        if (summary === null || !summary.burst) return null;
        return hostConfigurationLabel(host);
      },
      newRows: transfer
        ? []
        : rows.map((row) => newRowPresentation(row, catalogueState)),
      rememberedConfigurationKey:
        memoryHostId === null
          ? null
          : (lastConfigurationByHost[memoryHostId] ?? null),
      ...stagedPickerSelection(stage, created, stagedFacts, input.hosts),
      pickMode: transfer ? "transfer" : "stage",
      stageWakeHint: wakeHint,
      // Running, not settled: a refusal or a failure ends the wait.
      stagedBusy:
        stage !== null && stage.phase !== "staged" && stage.failure === null,
      onPickHost: (host) => {
        if (restingStageRefusal(host) !== null) return false;
        if (transfer) {
          wakeSandboxOnPick(host, null);
          return;
        }
        // The person's pick: a message's returned sandbox no longer applies.
        supersedeReturnedSandbox(surfaceKey);
        const target = restingTargetFor(host);
        void useStagedSandboxStore
          .getState()
          .pick(surfaceKey, target, host.hostId);
        const staged = readStagedSandbox(surfaceKey)?.target;
        if (
          target !== null &&
          staged?.kind === "existing" &&
          staged.hostId === host.hostId
        )
          return true;
      },
      onPickNew: (configurationKey) => {
        const facts = rows.find(
          (row) =>
            stageConfigurationKey(row.configuration) === configurationKey,
        );
        return facts !== undefined && stageNew(facts);
      },
      onOpenShape: setSheetKey,
      listAsked,
      onListClosed: () => closeHostList(surfaceKey),
      onManage: () => {
        requestSandboxesPageConfiguration(
          managedConfiguration(stage, input.hosts, memoryHostId),
        );
        openSettings({
          section: "sandboxes",
          resetToGeneral: false,
          tab: null,
          draft: null,
          hostId: null,
        });
      },
    };
  }, [
    catalogueState,
    computerStatuses,
    costs,
    creatorIds,
    creatorTitles,
    created,
    epicId,
    transfer,
    inThisTask,
    input.hosts,
    lastConfigurationByHost,
    listAsked,
    memoryHostId,
    now,
    openSettings,
    poolUnavailable,
    surface,
    reachFor,
    rows,
    setSheetKey,
    stage,
    stagedFacts,
    stageNew,
    surfaceKey,
    task,
    viewerUserId,
    wakeHint,
  ]);

  const sheetFacts = newRowOf(rows, sheetKey);
  const stagedNewTarget =
    sheetFacts === null ? null : stagedNewTargetOf(stage, sheetKey);
  const sheet =
    sheetFacts === null ? null : (
      <SandboxShapeSheet
        open
        onOpenChange={(open) => {
          if (!open) setSheetKey(null);
        }}
        configuration={sheetFacts.configuration}
        defaults={defaultsFor(stageConfigurationKey(sheetFacts.configuration))}
        initialShape={
          stagedNewTarget === null
            ? rememberedSandboxShape(
                remembered,
                memoryHostId,
                stageConfigurationKey(sheetFacts.configuration),
              )
            : stagedNewTarget.shape
        }
        initialName={stagedNewTarget === null ? "" : stagedNewTarget.name}
        context={{
          audience: audienceFor(sheetFacts.configuration),
          reachHost: reachFor(
            "",
            configurationPrincipal(sheetFacts.configuration, viewerUserId),
          ),
          unmovedComputer: null,
        }}
        onUseShape={(shape, name, wake) => {
          placeNew({
            kind: "new",
            configuration: sheetFacts.configuration,
            shape,
            name,
            wakeString: wake,
          });
          const key = stageConfigurationKey(sheetFacts.configuration);
          const memory = useSandboxShapeMemoryStore.getState();
          memory.remember(memoryHostId, key, shape);
          memory.rememberConfiguration(memoryHostId, key);
          setSheetKey(null);
        }}
      />
    );

  if (surface === null) return null;
  const openTerminalInstead =
    stage === null || stage.phase === "handoff"
      ? null
      : surface.openTerminalInstead;
  return {
    composer,
    stage,
    consequences,
    openTerminalInstead,
    sheet,
    chooseAnotherHost: () => {
      supersedeReturnedSandbox(surfaceKey);
      letGoOfPickedSandbox(surfaceKey, null);
      letGoOfStagedNewBotHost(surfaceKey);
      void useStagedSandboxStore
        .getState()
        .pick(surfaceKey, null, memoryHostId);
    },
    chooseAnotherHostLabel,
  };
}

/** A new sandbox takes the place of any host chosen for the task's next bot. */
function releaseStagedTaskHost(surfaceKey: string): void {
  const epicId = newBotTaskOfStage(surfaceKey);
  if (epicId !== null) releaseNewBotHost(epicId);
}

/** A resting row needs an identifiable payer before staging or transferring. */
function restingStageRefusal(host: HostScopeOption): string | null {
  const sandbox = host.sandbox;
  if (
    !sandbox ||
    !sandbox.summary ||
    sandbox.frozen ||
    restingVerb(sandbox.state) === null
  )
    return null;
  return restingTargetFor(host) === null ? "Sandbox payer unavailable" : null;
}

function computerSettingsLine(
  host: HostScopeOption,
  status: EnvironmentStatusResponseV12 | null,
): string | null {
  if (
    host.sandbox !== null ||
    hostOptionTeamOwner(host) !== null ||
    status === null ||
    status.principal?.kind === "team"
  ) {
    return null;
  }
  const cohort = localRowCohort(status);
  return cohort.kind === "local" && cohort.defaultsToLocal
    ? LOCAL_SUB_LINE
    : null;
}

function stagedNewFacts(
  user: AuthenticatedUser | null,
  teamBalanceMc: TeamBalanceMc,
  catalogue: SandboxCatalogue,
  target: Extract<StagedSandboxTarget, { kind: "new" }>,
): NewRowFacts {
  const price = stagePrice(catalogue, target.shape);
  return {
    configuration: target.configuration,
    shape: target.shape,
    grows: stageGrowth(catalogue, target.shape),
    uncreatable: false,
    price,
    needsCredits: stageNeedsCredits(
      stageBalanceMc(user, target.configuration, teamBalanceMc),
      price,
    ),
  };
}

// The create can be listed before handoff. Match only a row the picker
// offers. Selecting it through onPickHost would retire the pending send.
export function listedCreatedSandbox(
  stage: StagedSandbox | null,
  hosts: readonly HostScopeOption[],
): HostScopeOption | null {
  if (
    stage?.target.kind !== "new" ||
    stage.createdHostId === null ||
    stage.createdSandboxId === null
  )
    return null;
  return (
    hosts.find(
      (host) =>
        host.hostId === stage.createdHostId &&
        host.sandbox?.summary?.id === stage.createdSandboxId &&
        hostOptionPickerGroup(host, false) === "sandbox",
    ) ?? null
  );
}

function stagedPickerSelection(
  stage: StagedSandbox | null,
  created: HostScopeOption | null,
  facts: NewRowFacts | null,
  hosts: readonly HostScopeOption[],
) {
  if (created !== null)
    return {
      stagedConfigurationKey: null,
      stagedHostId: created.hostId,
      stagedLabel: created.name,
    };
  return {
    stagedConfigurationKey:
      stage?.target.kind === "new"
        ? stageConfigurationKey(stage.target.configuration)
        : null,
    stagedHostId:
      stage?.target.kind === "existing" ? stage.target.hostId : null,
    stagedLabel: stage === null ? null : stagedLabel(stage, facts, hosts),
  };
}

function stagedLabel(
  stage: StagedSandbox,
  facts: NewRowFacts | null,
  hosts: readonly HostScopeOption[],
): string {
  const { target } = stage;
  if (target.kind === "existing") {
    // Its wake is ticked once the line is past it: the sandbox is awake now.
    if (
      stage.phase === "handoff" ||
      (stage.phase === "creating" &&
        (stage.step === "applying" || stage.step === "delivering"))
    ) {
      return awakePickLabel(target.name);
    }
    // The row says what the sandbox is now. A draft's returned sandbox keeps
    // the verb its give-back knew; only an unlisted one goes by it.
    const row = hosts.find((host) => host.hostId === target.hostId)?.sandbox;
    const verb =
      row === undefined || row === null ? target.verb : restingVerb(row.state);
    if (verb === null) return awakePickLabel(target.name);
    return verb === "resume"
      ? suspendedPickLabel(target.name)
      : stoppedPickLabel(target.name);
  }
  const price = facts === null ? null : facts.price;
  return stagedChipLabel({
    configuration: stageConfigurationCopy(target.configuration),
    cpus: target.shape.cpus,
    memoryMb: target.shape.memoryMb,
    grows: facts === null ? null : facts.grows,
    priceMcPerHour: price === null ? null : price.awakeMcPerHour,
    offer: price === null ? null : price.offer,
    priceIsFrom: price !== null && !price.exact,
  });
}

/**
 * The configuration `Manage sandboxes in Settings` opens on: the staged
 * one, else the team of the sandbox the surface is on, else Personal.
 */
function managedConfiguration(
  stage: StagedSandbox | null,
  hosts: readonly HostScopeOption[],
  activeHostId: string | null,
): SandboxesPageConfigurationId {
  const configuration =
    stage === null
      ? activeHostConfiguration(hosts, activeHostId)
      : stage.target.configuration;
  return configuration.kind === "team"
    ? { kind: "team", teamId: configuration.teamId }
    : { kind: "personal" };
}

function activeHostConfiguration(
  hosts: readonly HostScopeOption[],
  activeHostId: string | null,
): StageConfiguration {
  const host = hosts.find((option) => option.hostId === activeHostId);
  const owner = host === undefined ? null : hostOptionTeamOwner(host);
  return owner === null
    ? { kind: "personal" }
    : { kind: "team", teamId: owner.teamId, teamName: owner.teamName };
}

function configurationPrincipal(
  configuration: StageConfiguration,
  viewerUserId: string,
): TaskHostPrincipal {
  return configuration.kind === "personal"
    ? { kind: "user", id: viewerUserId }
    : { kind: "team", id: configuration.teamId };
}

/**
 * The landing composer's task does not exist yet and may gain readers: a
 * team's sandbox is told as shared, a personal one as private. In a task, a
 * list this person could not read counts as readers.
 */
function stageAudience(
  task: SandboxStagingTask | null,
  configuration: StageConfiguration,
  viewerUserId: string,
): StageAudience {
  if (task === null) {
    return configuration.kind === "team" ? "shared" : "private";
  }
  const collaborators = task.collaborators;
  if (collaborators === null) return "shared";
  if (configuration.kind === "team") {
    return taskHasReadersOutsideTeam({
      viewerUserId,
      teamId: configuration.teamId,
      collaborators,
    })
      ? "shared"
      : "private";
  }
  const others =
    collaborators.ownerTeam !== null ||
    collaborators.teams.length > 0 ||
    collaborators.flatRows.some(
      (row) => row.userId !== null && row.userId !== viewerUserId,
    );
  return others ? "shared" : "private";
}

/** The first team host group's title, for the reach remedy. */
function taskTeamTitle(task: SandboxStagingTask): string | null {
  return (
    task.groups.find((group) => group.key.startsWith("team:"))?.title ?? null
  );
}

/** `Personal`, or the team that owns the sandbox. */
function hostConfigurationLabel(host: HostScopeOption): string {
  const owner = hostChoiceOwner(host);
  if (owner.kind === "team") return owner.name ?? "Team";
  return owner.kind === "user" ? "Personal" : "Owner unknown";
}

/** The agents in this task that created an in-task agent sandbox. */
function agentSandboxCreatorIds(
  hosts: readonly HostScopeOption[],
  epicId: string | null,
): readonly string[] {
  if (epicId === null) return [];
  const ids = hosts.flatMap((host) => {
    const summary = host.sandbox === null ? null : host.sandbox.summary;
    if (summary === null) return [];
    const id = summary.createdByAgentId;
    return id === null || summary.createdByTaskId !== epicId ? [] : [id];
  });
  return [...new Set(ids)].sort();
}

function agentTitleIn(state: OpenEpicState, agentId: string): string {
  if (Object.hasOwn(state.chats.byId, agentId)) {
    return state.chats.byId[agentId].title;
  }
  return "";
}

/** The picker already discloses the immediate wake rate and payer beside the row. */
function teamSandboxTerms(
  host: HostScopeOption,
  wakesOnPick: boolean,
): string | null {
  const owner = hostChoiceOwner(host);
  const sandbox = host.sandbox;
  if (owner.kind !== "team" || !sandbox || !sandbox.summary) return null;
  const { summary } = sandbox;
  if (wakesOnPick && isSleepingSandboxPick(host)) {
    return summary.burst ? null : sandboxShapeLine(summary);
  }
  const name = owner.name ?? "your team";
  if (!summary.burst && owner.id !== null && summary.priceMcPerHour !== null) {
    return sandboxShapeAndCostLine(summary, {
      kind: "team",
      teamId: owner.id,
      teamName: name,
      environmentId: summary.environmentId,
    });
  }
  return hostChoiceWakeCost(host, sandbox);
}

/** What idling does to an agent's sandbox, inside its picker line. */
function agentSandboxIdleClause(
  summary: SandboxSummary,
  state: HostScopeSandbox["state"],
): string | null {
  // A build's lifetime is independent of an unknown host state.
  if (state === null)
    return summary.setupBuild === true ? SETUP_BUILD_REMOVAL_CLAUSE : null;
  const current = state === summary.state ? summary : { ...summary, state };
  if (!sandboxIdleClockRuns(current)) return null;
  const minutes = summary.idleMinutes ?? SANDBOX_DEFAULT_IDLE_MINUTES;
  switch (sandboxIdleKind(current)) {
    case "destroys":
      return burstIdleShortLine(minutes);
    case "setup-build":
      return SETUP_BUILD_REMOVAL_CLAUSE;
    case "suspends":
      return idleClause(minutes);
  }
}

/**
 * A sandbox row's own line: an agent sandbox says who created it and, while
 * its idle clock runs, what idling does (`Agent sandbox · created by Planner ·
 * suspends after 10 idle min`); any other sandbox says whose it is
 * and what it cost today (`Personal · $0.03 today`). A computer has none
 * here.
 */
function sandboxRowLines(
  host: HostScopeOption,
  context: {
    readonly costs: UserSandboxCost | null;
    readonly now: number;
    readonly epicId: string | null;
    readonly creatorName: (agentId: string) => string | null;
    readonly wakesOnPick: boolean;
  },
): readonly string[] {
  const { sandbox } = host;
  if (sandbox === null || sandbox.summary === null) return [];
  const { summary } = sandbox;
  const terms = teamSandboxTerms(host, context.wakesOnPick);
  if (summary.burst) {
    const creator =
      summary.createdByAgentId === null ||
      summary.createdByTaskId !== context.epicId
        ? null
        : context.creatorName(summary.createdByAgentId);
    const made =
      creator === null ? AGENT_SANDBOX : agentSandboxCreatedByLine(creator);
    const idle = agentSandboxIdleClause(
      summary,
      sandbox.cachedListOnly === true ? null : sandbox.state,
    );
    const description = idle === null ? made : `${made} · ${idle}`;
    return terms === null ? [description] : [description, terms];
  }
  const cost =
    context.costs?.sandboxes.find((row) => row.sandboxId === summary.id) ??
    null;
  const today = sandboxTodayCost(
    summary,
    cost,
    sandboxAwakeTodayMs(summary, context.now),
  );
  const configuration = hostConfigurationLabel(host);
  const todayLine =
    today === null ? configuration : `${configuration} · ${today}`;
  return terms === null ? [todayLine] : [terms, todayLine];
}

/**
 * The staged target's price: an existing sandbox's from its row, a New
 * one's from the catalogue (`null` until it answers).
 */
function stagedTargetPrice(
  target: StagedSandboxTarget,
  hosts: readonly HostScopeOption[],
  stagedFacts: NewRowFacts | null,
): StagePrice | null {
  if (target.kind === "existing") {
    return existingTargetPrice(hosts, target.hostId);
  }
  return stagedFacts === null ? null : stagedFacts.price;
}

/** Current lifecycle facts override a stage's last proof that it was awake. */
function stagedSandboxBillingStarted(
  stage: StagedSandbox,
  sandbox: HostScopeSandbox | null,
): boolean {
  if (sandbox !== null) {
    if (sandbox.frozen) return false;
    if (sandbox.state !== null) return sandbox.state === "awake";
  }
  switch (stage.failure?.kind) {
    case "settings":
    case "no-provider":
    case "traycer-off":
    case "agent-setup-failed":
    case "not-sent":
      return true;
    case undefined:
    case "timed-out":
      return (
        stage.phase === "handoff" ||
        stage.step === "applying" ||
        stage.step === "delivering"
      );
    default:
      return false;
  }
}

/** The New row of `configurationKey`; `null` for none, or no key. */
function newRowOf(
  rows: readonly NewRowFacts[],
  configurationKey: string | null,
): NewRowFacts | null {
  if (configurationKey === null) return null;
  return (
    rows.find(
      (row) => stageConfigurationKey(row.configuration) === configurationKey,
    ) ?? null
  );
}

/** The staged New target, when it is the one of `configurationKey`. */
function stagedNewTargetOf(
  stage: StagedSandbox | null,
  configurationKey: string | null,
): NewStagedSandboxTarget | null {
  if (stage === null || stage.target.kind !== "new") return null;
  return stageConfigurationKey(stage.target.configuration) === configurationKey
    ? stage.target
    : null;
}

function existingTargetPrice(
  hosts: readonly HostScopeOption[],
  hostId: string,
): StagePrice | null {
  const host = hosts.find((option) => option.hostId === hostId);
  const summary =
    host === undefined || host.sandbox === null ? null : host.sandbox.summary;
  if (summary === null || summary.priceMcPerHour === null) return null;
  return {
    awakeMcPerHour: summary.priceMcPerHour.awakeMc,
    suspendedMcPerHour: summary.priceMcPerHour.suspendedMc,
    stoppedMcPerHour: summary.priceMcPerHour.stoppedMc,
    exact: true,
    offer: summary.priceMcPerHour.offer ?? null,
  };
}
