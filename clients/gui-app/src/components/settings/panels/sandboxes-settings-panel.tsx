import { useSetupSummary } from "@/hooks/sandboxes/use-sandbox-setup-summary";
import { sandboxCapacityWait } from "@traycer-clients/shared/host-client/sandbox-control";
import { SandboxSetupSettingsSection } from "@/components/sandbox-setup/sandbox-setup-settings";
import { useOpenSandboxSetupDraft } from "@/hooks/sandbox-setup/use-open-sandbox-setup-draft";
import {
  useSandboxSetupTab,
  type SandboxSetupTab,
} from "@/hooks/sandbox-setup/use-sandbox-setup-tab";
import { SandboxSessionNotice } from "@/components/hosts/sandbox-session-notice";
import { memo, useMemo, useState, type ReactNode } from "react";
import { useNavigate } from "@tanstack/react-router";
import { useStore } from "zustand";
import { replaceEqualDeep, type UseQueryResult } from "@tanstack/react-query";
import {
  HOST_FROZEN_WORD,
  hostSandboxStateWord,
  sandboxRowStateWord,
} from "@traycer/protocol/host/host-status";
import { openNewEpicIntent } from "@/lib/commands/actions/new-epic";
import { activateTabIntent } from "@/lib/tab-navigation";
import {
  Bot,
  Clock,
  ListFilter,
  Search,
  Server,
  Workflow,
  X,
} from "lucide-react";
import type {
  SandboxAutomationResponse,
  SandboxCatalogue,
  SandboxListResponse,
  SandboxCost,
  SandboxSummary,
  UserSandboxCost,
} from "@traycer/protocol/host/sandbox-control";
import { SettingsPanelShell } from "@/components/settings/settings-panel-shell";
import { SANDBOXES } from "@/components/settings/environment/sandboxes-page.definitions";
import { SandboxDestroyAllIdleDialog } from "@/components/hosts/sandbox-confirm-dialogs";
import { SandboxRowActions } from "@/components/settings/panels/sandbox-row-actions";
import { sandboxCreateTeams } from "@/components/hosts/sandbox-create-model";
import { useAuthUser } from "@/hooks/auth/use-auth-user-query";
import { useOpenAutomationTerminal } from "@/components/settings/panels/use-open-automation-terminal";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Pagination } from "@/components/ui/pagination";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  SettingsSegmentedControl,
  type SettingsSegmentedOption,
} from "@/components/settings/controls/settings-segmented-control";
import { SandboxesSummaryStrip } from "@/components/settings/panels/sandboxes-summary-strip";
import {
  SANDBOXES_PAGE_SIZE,
  useRevealSandboxRow,
  useSandboxesListPage,
} from "@/components/settings/panels/sandboxes-list-page";
import {
  SANDBOXES_TAB_GROUPS,
  useSandboxesTab,
} from "@/components/settings/panels/sandboxes-tab-state";
import { useSandboxAutomation } from "@/hooks/sandboxes/use-sandbox-automation-query";
import { useSandboxCatalogue } from "@/hooks/sandboxes/use-sandbox-catalogue-query";
import { useTeamBillingAdminOf } from "@/hooks/sandboxes/use-team-billing-admin";
import {
  sandboxConfigurationOf,
  sandboxWakeStringOf,
  useSandboxConfigurations,
  type SandboxConfigurations,
} from "@/hooks/sandboxes/use-sandbox-configurations";
import { useSandboxCosts } from "@/hooks/sandboxes/use-sandbox-costs-query";
import {
  useSandboxList,
  useSandboxReadsEnabled,
} from "@/hooks/sandboxes/use-sandbox-list-query";
import {
  filterSandboxesList,
  sandboxSettingsRowAnchor,
  selectSandboxesListPage,
  useSandboxesPageView,
} from "@/stores/sandboxes/sandboxes-page-store";
import {
  createSandboxRowFactsStore,
  usePublishSandboxRowReads,
  type SandboxRowFacts,
  type SandboxRowFactsStore,
} from "@/stores/sandboxes/sandbox-row-facts-store";
import type { EnvironmentPick } from "@/lib/settings-environment-pages";
import { useEnvironmentPick } from "@/stores/settings/settings-environment-pick-store";
import { useCanEditConfiguration } from "@/components/settings/environment/configuration-source";
import { useRefreshSandboxCosts } from "@/hooks/sandboxes/use-refresh-sandbox-costs";
import { useSandboxRowSessionReport } from "@/hooks/sandboxes/use-sandbox-session-report";
import { useSandboxSettingsStatus } from "@/hooks/sandboxes/use-sandbox-settings-status";
import {
  sandboxSettingsFailed,
  sandboxSettingsEvidence,
  sandboxSettingsStepsLine,
} from "@traycer/protocol/host/sandbox-settings";
import { useSandboxRowUnreachable } from "@/hooks/sandboxes/use-sandbox-row-unreachable";
import { useOpenLink } from "@/lib/links/open-link";
import { useSampledNow } from "@/lib/relative-time";
import {
  AUTOMATIONS_RELEASED_LINE,
  SANDBOX_KIND_FILTER_LABEL,
  SANDBOX_ROW_FILTER_NONE,
  SANDBOX_STARTER_FILTER_LABEL,
  automationsShapeLine,
  rowInConfiguration,
  sandboxClockLine,
  type SandboxClockInput,
  sandboxDestroyAllIdleOffered,
  sandboxDestroyAllIdleTarget,
  sandboxesAwakePrice,
  sandboxFilterCount,
  sandboxFrozenCause,
  sandboxFrozenClock,
  sandboxFrozenOffersAddCredits,
  sandboxKeptByLabel,
  sandboxStartedByLabel,
  sandboxSessionPills,
  sandboxSessionsLine,
  type SandboxSessionReport,
  sandboxPodLabels,
  sandboxPublicState,
  sandboxRowAwake,
  sandboxRowKind,
  sandboxRowMatches,
  sandboxRowName,
  type SandboxRowPod,
  sandboxRowShapeAndCostLine,
  sandboxTeamUsageUrl,
  sortSandboxRows,
  unstartedAutomationsMatches,
  type SandboxKindFilter,
  type SandboxPageConfiguration,
  type SandboxPublicState,
  type SandboxRowFilter,
  type SandboxSegment,
  type SandboxStarterFilter,
} from "@/lib/sandboxes/sandbox-row-lines";
import { sandboxWithdrawalLine } from "@/components/hosts/sandbox-card-model";
import {
  ONLY_TEAM_ADMINS_CAN_ADD_CREDITS,
  ONLY_TEAM_ADMINS_LINE,
  SANDBOX_LIST_FAILED,
  wakeString,
} from "@/lib/sandboxes/sandbox-strings";
import {
  configurationStageShape,
  stageProviderFor,
  type StageShape,
} from "@/lib/sandboxes/sandbox-stage-model";
import { useEffectiveHostId } from "@/hooks/host/use-effective-host-id";
import { useComposerSurfaceHostKey } from "@/hooks/host/use-composer-surface-host-pin";
import { useStagedSandboxStore } from "@/stores/composer/staged-sandbox-store";
import { useSandboxShapeMemoryStore } from "@/stores/composer/sandbox-shape-memory-store";
import { useConfigurationSandboxDefaults } from "@/hooks/sandboxes/use-sandbox-defaults";
import { SandboxDefaultsSection } from "@/components/settings/panels/sandbox-defaults-section";
import { useRunnerHost } from "@/providers/use-runner-host";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useSystemTabModalActions } from "@/stores/tabs/use-system-tab-modal";

/**
 * Settings › Sandboxes for one configuration, in three tabs: every sandbox on
 * its settings, whoever started it, with its cost; what a new one is set up
 * with; and its defaults. It manages and never creates: a sandbox starts from
 * a task's host picker, and the empty list's `New task` goes there.
 */
export function SandboxesSettingsPanel(): ReactNode {
  const sandboxConfigurations = useSandboxConfigurations();
  const { configurations, personalEnvironmentId } = sandboxConfigurations;
  // The configuration is the Environment group's pick; a caller that opens
  // the page on one moves that pick.
  const pick = useEnvironmentPick();
  const configuration = configurationForPick(configurations, pick);
  const listed = useConfigurationSandboxes(
    configuration,
    sandboxConfigurations,
  );
  const configurationKey = configurationKeyOf(configuration);
  const { tab, selectTab } = useSandboxesTab(configurationKey);
  return (
    <SettingsPanelShell
      title={SANDBOXES.page.label}
      description={
        configuration.kind === "team"
          ? "Cloud machines your team's agents and shells run on."
          : "Cloud machines your agents and shells run on."
      }
      bodyClassName="overflow-visible rounded-none border-0 bg-transparent"
    >
      <SandboxesTabs
        // A list's order and held rows, an unsaved script, and a defaults form
        // and its save outcome are one configuration's own.
        key={configurationKey}
        tab={tab}
        onSelectTab={selectTab}
        listLabel={
          configuration.kind === "team"
            ? `${configuration.teamName}'s sandboxes`
            : SANDBOXES_TAB_GROUPS.list.label
        }
        listCount={listed.total}
        list={
          <SandboxListSection
            configurationKey={configurationKey}
            configuration={configuration}
            configurations={sandboxConfigurations}
            listed={listed}
          />
        }
        setupEnvironmentId={
          configuration.kind === "team"
            ? configuration.environmentId
            : personalEnvironmentId
        }
        defaults={<SandboxDefaultsSection configuration={configuration} />}
      />
    </SettingsPanelShell>
  );
}

/**
 * The page's tabs for one configuration, with what is typed into Setup held
 * above them. The page draws the list and the defaults, so typing a script
 * renders neither again.
 */
function SandboxesTabs(props: {
  readonly tab: string;
  readonly onSelectTab: (value: string) => void;
  readonly listLabel: string;
  /** `null` until the list has answered. */
  readonly listCount: number | null;
  readonly list: ReactNode;
  /** `null` while the configuration's environment is unread. */
  readonly setupEnvironmentId: string | null;
  readonly defaults: ReactNode;
}): ReactNode {
  const { listCount, setupEnvironmentId } = props;
  const setup = useSandboxSetupTab(setupEnvironmentId);
  return (
    <Tabs value={props.tab} onValueChange={props.onSelectTab} className="gap-5">
      <TabsList variant="line" size="wrap" className="w-full">
        <TabsTrigger
          value="list"
          className="max-w-full"
          data-settings-anchor={SANDBOXES_TAB_GROUPS.list.anchor}
        >
          <span className="truncate">{props.listLabel}</span>
          {listCount === null ? null : (
            <Badge variant="muted" size="xs" data-testid="sandboxes-tab-count">
              {listCount}
            </Badge>
          )}
        </TabsTrigger>
        <TabsTrigger
          value="setup"
          data-settings-anchor={SANDBOXES_TAB_GROUPS.setup.anchor}
        >
          {SANDBOXES_TAB_GROUPS.setup.label}
          {setup.unsaved ? (
            <span
              role="img"
              aria-label="Unsaved"
              className="size-1.5 shrink-0 rounded-full bg-warning"
            />
          ) : null}
        </TabsTrigger>
        <TabsTrigger
          value="defaults"
          data-settings-anchor={SANDBOXES_TAB_GROUPS.defaults.anchor}
        >
          {SANDBOXES_TAB_GROUPS.defaults.label}
        </TabsTrigger>
      </TabsList>
      {/* Every tab is mounted while hidden, so a row's result and an unsaved
          edit survive a look at another tab. Radix leaves a force-mounted
          pane visible, hence the class. */}
      <TabsContent
        value="list"
        forceMount
        className="@container/sandboxes data-[state=inactive]:hidden"
      >
        {props.list}
      </TabsContent>
      <TabsContent
        value="setup"
        forceMount
        className="data-[state=inactive]:hidden"
      >
        {setupEnvironmentId === null ? null : (
          <EnvironmentSandboxSetup
            environmentId={setupEnvironmentId}
            setup={setup}
          />
        )}
      </TabsContent>
      <TabsContent
        value="defaults"
        forceMount
        className="data-[state=inactive]:hidden"
      >
        {props.defaults}
      </TabsContent>
    </Tabs>
  );
}

function EnvironmentSandboxSetup(props: {
  readonly environmentId: string;
  readonly setup: SandboxSetupTab;
}): ReactNode {
  const { environmentId } = props;
  const { close } = useSystemTabModalActions();
  const openFor = useOpenSandboxSetupDraft(environmentId, close);

  const linux = openFor("linux");
  const windows = openFor("windows");
  return (
    <SandboxSetupSettingsSection
      environmentId={environmentId}
      setup={props.setup}
      beforeFixOpen={close}
      onNewTask={{
        linux:
          linux === null
            ? null
            : () => linux("Set up this environment.", null, null),
        windows:
          windows === null
            ? null
            : () => windows("Set up this environment.", null, null),
      }}
    />
  );
}

function configurationKeyOf(configuration: SandboxPageConfiguration): string {
  return configuration.kind === "personal"
    ? "personal"
    : `team:${configuration.teamId}`;
}

/**
 * The Environment group's pick as this page's configuration: Personal, or the
 * team whose environment it names. Personal while that team is unresolved;
 * its list waits for the teams there.
 */
function configurationForPick(
  configurations: readonly SandboxPageConfiguration[],
  pick: EnvironmentPick,
): SandboxPageConfiguration {
  const team =
    pick.kind === "team"
      ? configurations.find(
          (candidate) =>
            candidate.kind === "team" &&
            candidate.environmentId === pick.environmentId,
        )
      : undefined;
  return team ?? configurations[0];
}

// ── Defaults ────────────────────────────────────────────────────────────────

/** The id a configuration's remembered picks and defaults are kept under. */
function configurationMemoryKey(
  configuration: SandboxPageConfiguration,
): string {
  return configuration.kind === "team" ? configuration.teamId : "personal";
}

/**
 * The shape a configuration's New row stages when nobody opens its gear: the
 * configuration's defaults, else the built-in defaults; `null` before the catalogue
 * answers. The person's remembered gear pick seeds only their gear.
 */
function useConfigurationStageShape(configuration: SandboxPageConfiguration): {
  readonly catalogue: SandboxCatalogue | null;
  readonly memoryHostId: string | null;
  readonly shape: StageShape | null;
} {
  const catalogue = useSandboxCatalogue(true).data ?? null;
  const memoryHostId = useEffectiveHostId();
  const { read } = useConfigurationSandboxDefaults(
    configurationMemoryKey(configuration),
  );
  const defaults =
    read !== null && read.kind === "ready" ? read.value.defaults : null;
  return {
    catalogue,
    memoryHostId,
    shape:
      catalogue === null ? null : configurationStageShape(catalogue, defaults),
  };
}

// ── The list ────────────────────────────────────────────────────────────────

/**
 * Today's total for the configuration, as the server totals each
 * configuration's day: sandboxes destroyed today count, which the listed rows
 * no longer carry. Personal is every environment that is none of the viewer's
 * teams'. A server before those totals: the configuration's rows summed.
 */
function todayTotalMc(input: {
  readonly configuration: SandboxPageConfiguration;
  readonly rows: readonly SandboxSummary[];
  readonly costs: UserSandboxCost | null;
  readonly teamEnvironmentIds: ReadonlySet<string>;
}): number | null {
  const { configuration, costs } = input;
  if (costs === null) return null;
  if (costs.todayByEnvironment.length > 0) {
    return costs.todayByEnvironment
      .filter((day) =>
        configuration.kind === "team"
          ? day.environmentId === configuration.environmentId
          : !input.teamEnvironmentIds.has(day.environmentId),
      )
      .reduce((sum, day) => sum + day.todayMillicredits, 0);
  }
  const ids = new Set(input.rows.map((row) => row.id));
  return costs.sandboxes
    .filter((cost) => ids.has(cost.sandboxId))
    .reduce((sum, cost) => sum + cost.todayMillicredits, 0);
}

/**
 * Whether the configuration's Automations host is listed before its first
 * shell creates it: offered, with no sandbox or pod yet, and no Automations
 * row among the configuration's own.
 */
function automationsUnstarted(input: {
  readonly rows: readonly SandboxSummary[] | null;
  readonly automation: SandboxAutomationResponse | null;
  readonly configuration: SandboxPageConfiguration;
  readonly environmentId: string | null;
}): boolean {
  const { rows, automation } = input;
  if (rows === null || automation === null) return false;
  return (
    automation.available &&
    automation.sandbox === null &&
    automation.pods.length === 0 &&
    (input.configuration.kind === "personal" || input.environmentId !== null) &&
    !rows.some((row) => row.kind === "automation")
  );
}

/**
 * Keep positions until membership, a public state or who is awake changes: a
 * wait for a machine ends without its public state moving. Only ids and
 * states are retained: reports, costs and sessions still render fresh data.
 * The configuration-keyed list owns this order for as long as it is open.
 */
function useOrderedSandboxRows(
  rows: readonly SandboxSummary[] | null,
): readonly SandboxSummary[] {
  const [order, setOrder] = useState<
    readonly {
      readonly id: string;
      readonly state: SandboxPublicState;
      readonly awake: boolean;
    }[]
  >([]);
  if (rows === null) return [];

  const rowsById = new Map(rows.map((row) => [row.id, row]));
  if (
    order.length !== rows.length ||
    order.some((entry) => {
      const row = rowsById.get(entry.id);
      return (
        row === undefined ||
        sandboxPublicState(row) !== entry.state ||
        sandboxRowAwake(row) !== entry.awake
      );
    })
  ) {
    const sorted = sortSandboxRows(rows);
    setOrder(
      sorted.map((row) => ({
        id: row.id,
        state: sandboxPublicState(row),
        awake: sandboxRowAwake(row),
      })),
    );
    return sorted;
  }

  return order.flatMap(({ id }) => {
    const row = rowsById.get(id);
    return row === undefined ? [] : [row];
  });
}

interface NamedSandboxRow {
  readonly row: SandboxSummary;
  readonly pod: SandboxRowPod | null;
}

/** A pod row is searched by the label it shows. */
function namedRowMatches(
  { row, pod }: NamedSandboxRow,
  nothingRunning: boolean,
  filter: SandboxRowFilter,
  viewerUserId: string | null,
): boolean {
  return sandboxRowMatches(
    { ...row, displayName: sandboxRowName(row, pod) },
    nothingRunning,
    filter,
    viewerUserId,
  );
}

/**
 * Each row with its pod label and the viewer's pod access. Labelled from the
 * whole list, so a filter never changes a pod's label.
 */
function namedSandboxRows(
  rows: readonly SandboxSummary[],
  configuration: SandboxPageConfiguration,
  automation: UseQueryResult<SandboxAutomationResponse | null>,
  podAccess: boolean,
): readonly NamedSandboxRow[] {
  if (configuration.kind !== "team") {
    return rows.map((row) => ({ row, pod: null }));
  }
  const labels = sandboxPodLabels(
    rows,
    automation.isError ? null : (automation.data?.pods ?? null),
  );
  return rows.map((row) => {
    const label = labels.get(row.id);
    return {
      row,
      pod: label === undefined ? null : { name: label, lifecycle: podAccess },
    };
  });
}

/**
 * The list's rows with each row kept as the object last shown while its
 * answer is equal: the list query shares no structure between reads, and an
 * unchanged row must not render again.
 */
function useEqualRowsKept(
  rows: readonly SandboxSummary[] | null,
): readonly SandboxSummary[] | null {
  const [kept, setKept] = useState({ input: rows, output: rows });
  if (kept.input === rows) return kept.output;
  const previous = kept.output;
  if (rows === null || previous === null) {
    setKept({ input: rows, output: rows });
    return rows;
  }
  // The response order can change independently of the visible list order.
  const byId = new Map(previous.map((row) => [row.id, row]));
  const next = rows.map((row) => {
    const prior = byId.get(row.id);
    return prior === undefined ? row : replaceEqualDeep(prior, row);
  });
  const output =
    next.length === previous.length &&
    next.every((row, index) => row === previous[index])
      ? previous
      : next;
  setKept({ input: rows, output });
  return output;
}

/** The configuration's rows as read, and whether its Automations host is still to be created. */
interface ConfigurationSandboxes {
  readonly list: UseQueryResult<SandboxListResponse | null>;
  readonly automation: UseQueryResult<SandboxAutomationResponse | null>;
  /** `null` until they can be told from another configuration's. */
  readonly rows: readonly SandboxSummary[] | null;
  readonly unstartedAutomations: boolean;
  /** Every listed row, the unstarted Automations host's included. */
  readonly total: number | null;
}

function useConfigurationSandboxes(
  configuration: SandboxPageConfiguration,
  configurations: SandboxConfigurations,
): ConfigurationSandboxes {
  const list = useSandboxList();
  const allRows = useEqualRowsKept(list.data?.sandboxes ?? null);
  const rows = useMemo(() => {
    if (allRows === null) return null;
    // Personal's rows are told apart from a team's only once every team's
    // environment is read.
    if (configuration.kind === "personal" && !configurations.complete) {
      return null;
    }
    return allRows.filter((row) =>
      rowInConfiguration(row, configuration, configurations.teamEnvironmentIds),
    );
  }, [allRows, configuration, configurations]);
  // The configuration's Automations host before its first shell creates it:
  // listed all the same, released, so it can be opened from here.
  const environmentId =
    configuration.kind === "team" ? configuration.environmentId : null;
  const automation = useSandboxAutomation(environmentId);
  const unstartedAutomations = automationsUnstarted({
    rows,
    automation: automation.data ?? null,
    configuration,
    environmentId,
  });
  return {
    list,
    automation,
    rows,
    unstartedAutomations,
    total: rows === null ? null : rows.length + (unstartedAutomations ? 1 : 0),
  };
}

function idsWhere(
  published: ReadonlyMap<string, SandboxRowFacts>,
  holds: (facts: SandboxRowFacts) => boolean,
): ReadonlySet<string> {
  return new Set(
    [...published].flatMap(([id, facts]) => (holds(facts) ? [id] : [])),
  );
}

/** What the page takes from the facts its rows publish. */
function usePublishedRowIds(store: SandboxRowFactsStore): {
  /** The awake rows whose host reports, live, that nothing runs on it. */
  readonly nothingRunningIds: ReadonlySet<string>;
  /** The rows the person is acting on. */
  readonly heldIds: ReadonlySet<string>;
} {
  const published = useStore(store);
  return useMemo(
    () => ({
      nothingRunningIds: idsWhere(
        published,
        (facts) => facts.awake && facts.nothingRunning,
      ),
      heldIds: idsWhere(
        published,
        (facts) => facts.dialogOpen || facts.inFlight,
      ),
    }),
    [published],
  );
}

interface SandboxListSectionProps {
  readonly configurationKey: string;
  readonly configuration: SandboxPageConfiguration;
  readonly configurations: SandboxConfigurations;
  readonly listed: ConfigurationSandboxes;
}

/**
 * Whether the viewer may stop, start and destroy this team's pods: signed in,
 * a membership read that answered for this viewer and names the team, and a
 * list read with no error. The server still checks every action.
 */
function useTeamPodAccess(
  configuration: SandboxPageConfiguration,
  listFailed: boolean,
): boolean {
  const signedIn = useSandboxReadsEnabled();
  const viewerUserId = useAuthStore((s) => s.contextMetadata?.userId ?? null);
  const userRead = useAuthUser();
  const user = userRead.data ?? null;
  return (
    signedIn &&
    !listFailed &&
    configuration.kind === "team" &&
    configuration.environmentId !== null &&
    !userRead.isPending &&
    !userRead.isError &&
    user !== null &&
    user.user.id === viewerUserId &&
    sandboxCreateTeams(user).some(
      (team) => team.teamId === configuration.teamId,
    )
  );
}

function SandboxListSection(props: SandboxListSectionProps): ReactNode {
  const { configurationKey, configuration, configurations } = props;
  const { list, rows, unstartedAutomations, total } = props.listed;
  const canEdit = useCanEditConfiguration();
  // One reader of the minute clock for every row: a new reader wakes all.
  const now = useSampledNow();
  const rowFacts = useListRowFacts(configuration, configurations);
  useRefreshSandboxCosts();
  const costs = useSandboxCosts();
  const viewerUserId = useAuthStore((s) => s.contextMetadata?.userId ?? null);
  const [facts] = useState(createSandboxRowFactsStore);
  const { nothingRunningIds, heldIds } = usePublishedRowIds(facts);
  const [destroyAllTargets, setDestroyAllTargets] = useState<
    readonly SandboxSummary[] | null
  >(null);
  const onOpenTeamUsage = useOpenTeamUsage(configuration);
  const costBySandboxId = useMemo(
    () =>
      new Map(
        (costs.data?.sandboxes ?? []).map((cost) => [cost.sandboxId, cost]),
      ),
    [costs.data],
  );
  const podAccess = useTeamPodAccess(configuration, list.isError);
  const orderedRows = useOrderedSandboxRows(rows);
  const namedRows = namedSandboxRows(
    orderedRows,
    configuration,
    props.listed.automation,
    podAccess,
  );
  const { filter } = useSandboxesPageView(configurationKey);
  const setFilter = (next: SandboxRowFilter): void =>
    filterSandboxesList(configurationKey, next);
  const unstartedShown =
    unstartedAutomations && unstartedAutomationsMatches(filter);
  const leading = unstartedShown ? 1 : 0;
  const listedIds = orderedRows.map((row) => row.id);
  const listPage = useSandboxesListPage({
    configurationKey,
    read: rows !== null,
    leading,
    matchingIds: namedRows
      .filter((named) =>
        namedRowMatches(
          named,
          nothingRunningIds.has(named.row.id),
          filter,
          viewerUserId,
        ),
      )
      .map(({ row }) => row.id),
    heldIds: listedIds.filter((id) => heldIds.has(id)),
  });
  const { shownIds } = listPage;
  useRevealSandboxRow({
    configurationKey,
    filter,
    leading,
    shownIds,
    listedIds,
  });

  if (rows === null || total === null) {
    return (
      <SandboxListPending
        failed={list.isError ? (list.data ?? null) === null : false}
        refetching={list.isFetching}
        onRetry={() => void list.refetch()}
      />
    );
  }
  const placeOf = new Map(shownIds.map((id, index) => [id, index]));
  // Every row, so none unmounts: those the filter leaves out come last and
  // draw nothing.
  const placedRows = [...namedRows].sort(
    (a, b) =>
      (placeOf.get(a.row.id) ?? shownIds.length) -
      (placeOf.get(b.row.id) ?? shownIds.length),
  );
  const awake = rows.filter(sandboxRowAwake).length;
  const todayMc = todayTotalMc({
    configuration,
    rows,
    costs: costs.data ?? null,
    teamEnvironmentIds: configurations.teamEnvironmentIds,
  });
  return (
    <section
      aria-label="Sandboxes"
      className="flex flex-col gap-5"
      data-testid="sandboxes-list"
    >
      {stripHasContent(configuration, total, todayMc) ? (
        <SandboxesSummaryStrip
          awake={awake}
          total={total}
          price={sandboxesAwakePrice(rows)}
          todayMc={todayMc}
          onOpenTeamUsage={onOpenTeamUsage}
          nothingRunning={nothingRunningIds.size}
          onReview={() =>
            setFilter({ ...SANDBOX_ROW_FILTER_NONE, nothingRunning: true })
          }
        />
      ) : null}
      {total === 0 ? (
        <SandboxesEmpty configuration={configuration} />
      ) : (
        <>
          <SandboxListToolbar
            filter={filter}
            onChange={setFilter}
            awake={awake}
            total={total}
            idleTargets={
              canEdit
                ? orderedRows.filter(
                    (row) =>
                      placeOf.has(row.id) && sandboxDestroyAllIdleTarget(row),
                  )
                : []
            }
            onDestroyAllIdle={setDestroyAllTargets}
          />
          <div className="rounded-xl border border-border/60 bg-card/40">
            {listPage.total === 0 ? (
              <p className="px-5 py-6 text-ui-sm text-muted-foreground">
                No sandboxes match.
              </p>
            ) : null}
            <ul className="divide-y divide-border/60">
              {unstartedShown && listPage.onPage(0) ? (
                <UnstartedAutomationsRow
                  configuration={configuration}
                  teamEnvironmentId={
                    configuration.kind === "team"
                      ? configuration.environmentId
                      : null
                  }
                />
              ) : null}
              {placedRows.map(({ row, pod }) => {
                const account = rowFacts(row);
                const place = placeOf.get(row.id);
                return (
                  <SandboxListRow
                    key={row.id}
                    summary={row}
                    shown={
                      place !== undefined && listPage.onPage(leading + place)
                    }
                    facts={facts}
                    podName={pod?.name ?? null}
                    podLifecycle={pod?.lifecycle ?? false}
                    listFailed={list.isError}
                    refetchList={list.refetch}
                    configuration={configuration}
                    credits={account.credits}
                    teamBillingAdmin={account.teamBillingAdmin}
                    wake={account.wake}
                    cost={costBySandboxId.get(row.id) ?? null}
                    viewerUserId={viewerUserId}
                    now={now}
                  />
                );
              })}
            </ul>
          </div>
          <Pagination
            page={listPage.page}
            pageSize={SANDBOXES_PAGE_SIZE}
            total={listPage.total}
            noun="sandboxes"
            onPageChange={(page) =>
              selectSandboxesListPage(configurationKey, page)
            }
          />
        </>
      )}
      <SandboxDestroyAllIdleDialog
        targets={destroyAllTargets ?? []}
        open={destroyAllTargets !== null}
        onOpenChange={(open) => {
          if (!open) setDestroyAllTargets(null);
        }}
      />
    </section>
  );
}

/** An empty list still has today's cost to show, and a team its usage link. */
function stripHasContent(
  configuration: SandboxPageConfiguration,
  total: number,
  todayMc: number | null,
): boolean {
  if (total > 0 || configuration.kind === "team") return true;
  return todayMc !== null && todayMc > 0;
}

/** Opens the team's usage on the platform; `null` on Personal. */
function useOpenTeamUsage(
  configuration: SandboxPageConfiguration,
): (() => void) | null {
  const runnerHost = useRunnerHost();
  const openLink = useOpenLink();
  if (configuration.kind !== "team") return null;
  return () =>
    void openLink(
      sandboxTeamUsageUrl(runnerHost.signInUrl, configuration.teamName),
      "account",
      null,
    );
}

/** The segments, the search and the filter above the list. */
function SandboxListToolbar(props: {
  readonly filter: SandboxRowFilter;
  readonly onChange: (filter: SandboxRowFilter) => void;
  /** Counted over the whole list, whatever the filter hides. */
  readonly awake: number;
  readonly total: number;
  readonly idleTargets: readonly SandboxSummary[];
  readonly onDestroyAllIdle: (targets: readonly SandboxSummary[]) => void;
}): ReactNode {
  const { filter, onChange, awake, total, idleTargets } = props;
  const segments: readonly SettingsSegmentedOption<SandboxSegment>[] = [
    { value: "all", label: "All", count: total },
    { value: "awake", label: "Awake", count: awake },
    { value: "asleep", label: "Asleep", count: total - awake },
  ];
  return (
    <div className="flex flex-wrap items-center gap-2">
      <div className="w-full @min-[40rem]/sandboxes:w-auto">
        <SettingsSegmentedControl
          ariaLabel="Show"
          value={filter.segment}
          options={segments}
          onChange={(segment) =>
            onChange({
              ...filter,
              segment,
              // Those rows are all awake: with Asleep it would match nothing.
              nothingRunning: segment !== "asleep" && filter.nothingRunning,
            })
          }
          disabled={false}
          fill
        />
      </div>
      {filter.nothingRunning ? (
        <Button
          type="button"
          variant="muted"
          size="sm"
          aria-label="Remove filter: Nothing running"
          onClick={() => onChange({ ...filter, nothingRunning: false })}
        >
          Nothing running
          <X data-icon="inline-end" aria-hidden />
        </Button>
      ) : null}
      <div className="relative min-w-0 flex-1 @min-[40rem]/sandboxes:ml-auto @min-[40rem]/sandboxes:max-w-56">
        <Search
          className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-muted-foreground"
          aria-hidden
        />
        <Input
          value={filter.search}
          placeholder="Search"
          aria-label="Search by name or task"
          className="pl-7"
          data-testid="sandboxes-search"
          onChange={(event) =>
            onChange({ ...filter, search: event.target.value })
          }
        />
      </div>
      <SandboxFilterMenu filter={filter} onChange={onChange} />
      {sandboxDestroyAllIdleOffered(filter) ? (
        <Button
          type="button"
          variant="destructive"
          size="sm"
          data-testid="sandboxes-destroy-all-idle"
          disabled={idleTargets.length === 0}
          onClick={() => props.onDestroyAllIdle(idleTargets)}
        >
          Destroy all idle
        </Button>
      ) : null}
    </div>
  );
}

/** What the list says before its rows are read: the read failed, or it is still loading. */
function SandboxListPending(props: {
  readonly failed: boolean;
  readonly refetching: boolean;
  readonly onRetry: () => void;
}): ReactNode {
  if (props.failed) {
    return (
      <div className="flex flex-wrap items-center gap-2 px-5 py-6">
        <p className="text-ui-sm text-muted-foreground">
          {SANDBOX_LIST_FAILED}
        </p>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={props.refetching}
          onClick={props.onRetry}
        >
          Retry
        </Button>
      </div>
    );
  }
  return (
    <div className="space-y-3 px-5 py-5" data-testid="sandboxes-loading">
      <Skeleton className="h-6 w-full max-w-96" />
      <Skeleton className="h-16 w-full" />
    </div>
  );
}

/**
 * `New task`: the landing composer with this configuration's New sandbox row
 * staged in the configuration's default shape. Nothing is created until the
 * send.
 */
function SandboxesEmpty(props: {
  readonly configuration: SandboxPageConfiguration;
}): ReactNode {
  const { configuration } = props;
  const { close } = useSystemTabModalActions();
  const navigate = useNavigate();
  const surfaceKey = useComposerSurfaceHostKey();
  const { catalogue, memoryHostId, shape } =
    useConfigurationStageShape(configuration);
  const stageNewRow = (): void => {
    if (catalogue === null || shape === null) return;
    const provider = stageProviderFor(catalogue, shape.os);
    void useStagedSandboxStore.getState().pick(
      surfaceKey,
      {
        kind: "new",
        configuration:
          configuration.kind === "team"
            ? {
                kind: "team",
                teamId: configuration.teamId,
                teamName: configuration.teamName,
              }
            : { kind: "personal" },
        shape,
        name: "",
        wakeString:
          provider === null ? null : wakeString(provider.suspendFidelity),
      },
      null,
    );
    useSandboxShapeMemoryStore
      .getState()
      .rememberConfiguration(
        memoryHostId,
        configurationMemoryKey(configuration),
      );
  };
  return (
    <div
      className="flex flex-col items-start gap-3 px-5 py-6"
      data-testid="sandboxes-empty"
    >
      <p className="text-ui-sm text-muted-foreground">No sandboxes yet.</p>
      <Button
        type="button"
        variant="outline"
        size="sm"
        onClick={() => {
          stageNewRow();
          close();
          // A new task's tab, not only its route: Settings may be a tab of its own.
          activateTabIntent(navigate, openNewEpicIntent(), undefined);
        }}
      >
        New task
      </Button>
    </div>
  );
}

const KIND_FILTERS: readonly SandboxKindFilter[] = [
  "all",
  "sandbox",
  "agent",
  "automation",
];
const STARTER_FILTERS: readonly SandboxStarterFilter[] = [
  "anyone",
  "you",
  "agent",
  "others",
];

/** One filter button with a count, two radio groups behind it. */
function SandboxFilterMenu(props: {
  readonly filter: SandboxRowFilter;
  readonly onChange: (filter: SandboxRowFilter) => void;
}): ReactNode {
  const { filter } = props;
  const count = sandboxFilterCount(filter);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="muted"
          size="icon-sm"
          aria-label="Filter sandboxes"
          data-testid="sandboxes-filter"
          className="relative shrink-0"
        >
          <ListFilter className="size-3.5" aria-hidden />
          {count === 0 ? null : (
            <span
              data-testid="sandboxes-filter-count"
              className="absolute -top-1.5 -right-1.5 flex size-4 items-center justify-center rounded-full bg-primary text-ui-xs text-primary-foreground"
            >
              {count}
            </span>
          )}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        className="w-52"
        data-testid="sandboxes-filter-menu"
      >
        <DropdownMenuLabel>Kind</DropdownMenuLabel>
        <DropdownMenuRadioGroup
          value={filter.kind}
          onValueChange={(value) => {
            const kind = KIND_FILTERS.find((candidate) => candidate === value);
            if (kind !== undefined) props.onChange({ ...filter, kind });
          }}
        >
          {KIND_FILTERS.map((kind) => (
            <DropdownMenuRadioItem
              key={kind}
              value={kind}
              onSelect={(event) => event.preventDefault()}
              data-testid={`sandboxes-filter-kind-${kind}`}
            >
              {SANDBOX_KIND_FILTER_LABEL[kind]}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
        <DropdownMenuSeparator />
        <DropdownMenuLabel>Started by</DropdownMenuLabel>
        <DropdownMenuRadioGroup
          value={filter.startedBy}
          onValueChange={(value) => {
            const startedBy = STARTER_FILTERS.find(
              (candidate) => candidate === value,
            );
            if (startedBy !== undefined) {
              props.onChange({ ...filter, startedBy });
            }
          }}
        >
          {STARTER_FILTERS.map((starter) => (
            <DropdownMenuRadioItem
              key={starter}
              value={starter}
              onSelect={(event) => event.preventDefault()}
              data-testid={`sandboxes-filter-started-${starter}`}
            >
              {SANDBOX_STARTER_FILTER_LABEL[starter]}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
        {count === 0 ? null : (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              data-testid="sandboxes-filter-clear"
              onSelect={() =>
                props.onChange({
                  ...filter,
                  kind: SANDBOX_ROW_FILTER_NONE.kind,
                  startedBy: SANDBOX_ROW_FILTER_NONE.startedBy,
                })
              }
            >
              Clear filters
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

// ── A row ───────────────────────────────────────────────────────────────────

const STATE_BADGE: Record<
  SandboxPublicState,
  "success" | "info" | "warning" | "destructive" | "muted"
> = {
  creating: "info",
  awake: "success",
  suspended: "muted",
  stopped: "muted",
  destroying: "info",
  frozen: "warning",
  failed: "destructive",
};

function KindTile(props: { readonly summary: SandboxSummary }): ReactNode {
  switch (sandboxRowKind(props.summary)) {
    case "agent":
      return <Bot className="size-4" aria-hidden />;
    case "automation":
      return <Workflow className="size-4" aria-hidden />;
    case "sandbox":
      return <Server className="size-4" aria-hidden />;
  }
}

/**
 * The configuration's Automations host before its first shell creates it:
 * a released row whose `Open terminal` creates and starts it. Rename and
 * Details come with the row once it exists.
 */
function UnstartedAutomationsRow(props: {
  readonly configuration: SandboxPageConfiguration;
  readonly teamEnvironmentId: string | null;
}): ReactNode {
  const open = useOpenAutomationTerminal({
    existing: null,
    teamEnvironmentId: props.teamEnvironmentId,
  });
  return (
    <li
      data-state="released"
      data-testid="sandboxes-row-automations-unstarted"
      className="flex flex-col gap-4 px-5 py-4 sm:flex-row sm:items-center sm:justify-between"
    >
      <div className="flex min-w-0 flex-1 gap-3">
        <div className="flex size-9 shrink-0 items-center justify-center rounded-md bg-foreground/8 text-muted-foreground">
          <Workflow className="size-4" aria-hidden />
        </div>
        <div className="min-w-0 space-y-1">
          <div className="space-y-1">
            <div
              className="text-ui-sm font-medium text-foreground wrap-anywhere"
              data-testid="sandboxes-row-name"
            >
              Automations
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Badge variant="muted" data-testid="sandboxes-row-state">
                {hostSandboxStateWord("released")}
              </Badge>
              <Badge variant="muted" wrap>
                Automations
              </Badge>
            </div>
          </div>
          <p className="text-ui-sm text-muted-foreground wrap-anywhere">
            {automationsShapeLine(props.configuration, null)}
          </p>
          <p
            className="flex items-start gap-1.5 text-ui-xs text-muted-foreground wrap-anywhere"
            data-testid="sandboxes-row-clock"
          >
            <Clock className="mt-0.5 size-3.5 shrink-0" aria-hidden />
            <span>{AUTOMATIONS_RELEASED_LINE}</span>
          </p>
        </div>
      </div>
      <div className="flex shrink-0 flex-wrap items-center gap-2">
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={open.starting}
          data-testid="sandbox-row-open-terminal"
          onClick={open.run}
        >
          {open.starting ? (
            <AgentSpinningDots
              className={undefined}
              testId={undefined}
              variant={undefined}
            />
          ) : null}
          Open terminal
        </Button>
      </div>
    </li>
  );
}

const PERSONAL_CREDITS: SandboxPageConfiguration = { kind: "personal" };

/**
 * What each row needs from account-wide reads, read once for the list rather
 * than once per row: whose credits pay for it, whether the viewer is that
 * team's billing Admin, and how its shape wakes.
 */
function useListRowFacts(
  configuration: SandboxPageConfiguration,
  configurations: SandboxConfigurations,
): (summary: SandboxSummary) => {
  readonly credits: SandboxPageConfiguration | null;
  readonly teamBillingAdmin: boolean;
  readonly wake: string | null;
} {
  const isTeamBillingAdmin = useTeamBillingAdminOf(
    useMemo(
      () =>
        configurations.configurations.flatMap((candidate) =>
          candidate.kind === "team" ? [candidate.teamId] : [],
        ),
      [configurations.configurations],
    ),
  );
  const catalogue = useSandboxCatalogue(true).data ?? null;
  return (summary) => {
    const credits = rowCredits(summary, configuration, configurations);
    return {
      credits,
      teamBillingAdmin:
        credits?.kind === "team" && isTeamBillingAdmin(credits.teamId),
      wake: sandboxWakeStringOf(catalogue, summary),
    };
  };
}

/**
 * Whose credits a row's sandbox uses. A row with no creator and no
 * environment id is listed on Personal, but its payer is unknown (`null`).
 * Personal is one object, so an unchanged row keeps equal props.
 */
function rowCredits(
  summary: SandboxSummary,
  configuration: SandboxPageConfiguration,
  configurations: SandboxConfigurations,
): SandboxPageConfiguration | null {
  if (configuration.kind === "team") return configuration;
  const credits = sandboxConfigurationOf(summary, configurations);
  return credits?.kind === "personal" ? PERSONAL_CREDITS : credits;
}

/** Add credits: Personal always, a team's only to its Admin; neither while ownership is unknown. */
function frozenRowFacts(
  summary: SandboxSummary,
  credits: SandboxPageConfiguration | null,
  teamBillingAdmin: boolean,
): { readonly cause: string | null; readonly offersAddCredits: boolean } {
  if (credits === null) return { cause: null, offersAddCredits: false };
  const offersAddCredits = sandboxFrozenOffersAddCredits(
    credits,
    teamBillingAdmin,
  );
  if (!summary.frozen) return { cause: null, offersAddCredits };
  const cause = sandboxFrozenCause(credits);
  return {
    cause:
      offersAddCredits || !ONLY_TEAM_ADMINS_LINE.shown
        ? cause
        : `${cause} ${ONLY_TEAM_ADMINS_CAN_ADD_CREDITS}`,
    offersAddCredits,
  };
}

function rowClock(input: SandboxClockInput): string | null {
  const { summary } = input;
  if (summary.frozen) return sandboxFrozenClock(summary.frozenAt);
  if (sandboxCapacityWait(summary) !== null) return null;
  return sandboxClockLine(input);
}

interface SandboxListRowProps {
  readonly summary: SandboxSummary;
  /**
   * False where the filter or the page leaves the row out. It draws nothing
   * and keeps the rest: its host's report, which the strip counts, the result
   * of what was sent from it, and a dialog that is open.
   */
  readonly shown: boolean;
  readonly facts: SandboxRowFactsStore;
  /**
   * A team pod's label and whether the viewer may stop, start and destroy
   * it; `null` on every other row. Plain values, so an unchanged row keeps
   * equal props.
   */
  readonly podName: string | null;
  readonly podLifecycle: boolean;
  readonly listFailed: boolean;
  readonly refetchList: UseQueryResult<SandboxListResponse | null>["refetch"];
  readonly configuration: SandboxPageConfiguration;
  readonly credits: SandboxPageConfiguration | null;
  readonly teamBillingAdmin: boolean;
  readonly wake: string | null;
  readonly cost: SandboxCost | null;
  readonly viewerUserId: string | null;
  /** The list's minute clock: every row shows the same sample. */
  readonly now: number;
}

function useSandboxRowSetup(props: SandboxListRowProps) {
  const { summary, setup } = useSetupSummary(props.summary, props.listFailed);
  // Keep polling an awake host even when its setup evidence is withheld.
  const settings = useSandboxSettingsStatus(props.summary);
  const settingsItems = setup ? (settings.data?.items ?? []) : [];
  return {
    summary,
    settingsItems,
    settingsFailed: sandboxSettingsFailed(settingsItems),
  };
}

/** Memoised: a list read, a keystroke or another row's change leaves it be. */
const SandboxListRow = memo(function SandboxListRow(
  props: SandboxListRowProps,
): ReactNode {
  const { configuration, viewerUserId, credits, now } = props;
  const { summary, settingsItems, settingsFailed } = useSandboxRowSetup(props);
  const pod: SandboxRowPod | null =
    props.podName === null
      ? null
      : { name: props.podName, lifecycle: props.podLifecycle };
  const publicState = sandboxPublicState(summary);
  const state = summary.state;
  const awake = sandboxRowAwake(summary);
  const sessions = useSandboxRowSessionReport(summary);
  usePublishSandboxRowReads(props.facts, summary.id, {
    awake,
    nothingRunning:
      sessions.report.kind === "live" && sessions.report.count === 0,
  });
  const unreachable = useSandboxRowUnreachable(
    summary,
    sessions.failed && sessions.report.kind !== "live",
    props.refetchList,
  );
  const frozen = frozenRowFacts(summary, credits, props.teamBillingAdmin);
  const drawRow = (actions: ReactNode): ReactNode => {
    if (!props.shown) return null;
    const resumePending =
      sessions.resumePending && !settingsFailed && !unreachable;
    const reachability = {
      unreachable,
      lastContactAt: summary.lastActivityAt,
    };
    const setupFailed =
      awake && (settingsFailed || summary.guestConfigured === false);
    const frozenCause = frozen.cause;
    const clock = rowClock({
      // A setting the host reports failed is a setup failure too, so its
      // clock reads the same as a guest that was never configured.
      summary: settingsFailed
        ? { ...summary, guestConfigured: false }
        : summary,
      configuration,
      credits,
      cost: props.cost,
      wakeString: props.wake,
      viewerUserId,
      reachability,
      resumePending,
      now,
    });

    return (
      <li
        data-sandbox-row={summary.id}
        data-settings-anchor={sandboxSettingsRowAnchor(summary.id)}
        data-state={publicState}
        data-testid="sandboxes-row"
        className="flex flex-col gap-4 px-5 py-4 sm:flex-row sm:items-center sm:justify-between"
      >
        <div className="flex min-w-0 flex-1 gap-3 sm:shrink-0 sm:basis-80">
          <div className="flex size-9 shrink-0 items-center justify-center rounded-md bg-foreground/8 text-muted-foreground">
            <KindTile summary={summary} />
          </div>
          <div className="min-w-0 space-y-1">
            <div
              className="text-ui-sm font-medium text-foreground wrap-anywhere"
              data-testid="sandboxes-row-name"
            >
              {sandboxRowName(summary, pod)}
            </div>
            <SandboxRowIdentityBadges
              summary={summary}
              publicState={publicState}
              viewerUserId={viewerUserId}
            />
            <p className="text-ui-sm text-muted-foreground wrap-anywhere">
              {sandboxRowShapeAndCostLine(summary, credits)}
            </p>
            {clock === null ? null : (
              <p
                className="flex items-start gap-1.5 text-ui-xs text-muted-foreground wrap-anywhere"
                data-testid="sandboxes-row-clock"
              >
                <Clock className="mt-0.5 size-3.5 shrink-0" aria-hidden />
                <span className="min-w-0">{clock}</span>
              </p>
            )}
            <SandboxRowSetupEvidence
              visible={setupFailed}
              credits={credits}
              steps={sandboxSettingsStepsLine(
                sandboxSettingsEvidence(settingsItems, summary.guestConfigured),
              )}
            />
            {awake && !unreachable && !resumePending ? (
              <SandboxRowSessions report={sessions.report} now={now} />
            ) : null}
            <SandboxSessionNotice
              summary={summary}
              state={state}
              filesOutcomeStated={false}
              now={now}
              testId="sandboxes-row-session-notice"
            />
            <SandboxRowWithdrawal summary={summary} />
            {frozenCause === null ? null : (
              <p
                className="text-ui-xs text-muted-foreground wrap-anywhere"
                data-testid="sandboxes-row-payer-consequence"
              >
                {frozenCause}
              </p>
            )}
          </div>
        </div>
        {actions}
      </li>
    );
  };
  return (
    <SandboxRowActions
      summary={summary}
      pod={pod}
      configuration={configuration}
      credits={credits}
      unreachable={unreachable}
      frozenOffersAddCredits={frozen.offersAddCredits}
      settingsFailed={settingsFailed}
      listFailed={props.listFailed}
      facts={props.facts}
      now={now}
    >
      {drawRow}
    </SandboxRowActions>
  );
});

function SandboxRowIdentityBadges(props: {
  readonly summary: SandboxSummary;
  readonly publicState: SandboxPublicState;
  readonly viewerUserId: string | null;
}): ReactNode {
  const startedBy = sandboxStartedByLabel(props.summary, props.viewerUserId);
  const keptBy = sandboxKeptByLabel(props.summary, props.viewerUserId);
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Badge
        variant={
          props.summary.updating ? "info" : STATE_BADGE[props.publicState]
        }
        data-testid="sandboxes-row-state"
      >
        {sandboxRowStateWord(props.summary)}
      </Badge>
      {props.summary.frozen ? (
        <Badge variant="warning">{HOST_FROZEN_WORD}</Badge>
      ) : null}
      {startedBy === null ? null : (
        <Badge variant="muted" wrap>
          <span className="wrap-anywhere">{startedBy}</span>
        </Badge>
      )}
      {keptBy === null ? null : (
        <Badge variant="muted" wrap>
          <span className="wrap-anywhere">{keptBy}</span>
        </Badge>
      )}
    </div>
  );
}

function SandboxRowSetupEvidence(props: {
  readonly visible: boolean;
  readonly credits: SandboxPageConfiguration | null;
  readonly steps: string;
}): ReactNode {
  if (!props.visible) return null;
  return (
    <div className="text-ui-xs text-muted-foreground wrap-anywhere">
      {props.credits?.kind === "personal" ? (
        <p>You pay while it is awake.</p>
      ) : null}
      <p>{props.steps}</p>
    </div>
  );
}

/**
 * When this sandbox stops running, on a row whose kind the control plane is
 * withdrawing. It sits under the clock line because it replaces what that
 * line would say: an unfrozen withdrawn row carries no resting deadline while
 * this date stands. A frozen one that carries its own day-30 deadline states
 * it through the clock line, so both lines show — and this one drops its date
 * then, rather than contradict the day the clock line names.
 */
function SandboxRowWithdrawal(props: {
  readonly summary: SandboxSummary;
}): ReactNode {
  const line = sandboxWithdrawalLine(
    props.summary.withdrawalEndsAt,
    props.summary.destroyAt,
  );
  if (line === null) return null;
  return (
    <p
      className="rounded-md border border-warning/30 bg-warning/10 px-2 py-1.5 text-ui-xs leading-snug wrap-anywhere text-warning-foreground"
      data-testid="sandboxes-row-withdrawal"
    >
      {line}
    </p>
  );
}

function SandboxRowSessions(props: {
  readonly report: SandboxSessionReport;
  readonly now: number;
}): ReactNode {
  return (
    <div
      className="flex min-w-0 flex-wrap items-center gap-1.5 text-ui-xs text-muted-foreground"
      data-testid="sandboxes-row-sessions"
    >
      {props.report.kind === "live" && props.report.busy ? (
        <span
          aria-hidden
          className="size-1.5 shrink-0 rounded-full bg-success"
        />
      ) : null}
      <span className="min-w-0 wrap-anywhere">
        {sandboxSessionsLine(props.report, props.now)}
      </span>
      {sandboxSessionPills(props.report).map((pill) => (
        <Badge
          key={pill.key}
          size="xs"
          variant="muted"
          wrap
          data-testid="sandboxes-row-session-pill"
        >
          {pill.working ? (
            <span
              aria-hidden
              className="size-1.5 shrink-0 rounded-full bg-success"
            />
          ) : null}
          <span className="min-w-0 wrap-anywhere">{pill.label}</span>
        </Badge>
      ))}
    </div>
  );
}
