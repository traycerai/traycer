import { SandboxPlacementProvider } from "./scoped-sandbox-create";
import { CLOUD_UNAVAILABLE_MESSAGE } from "@traycer-clients/shared/environment/environment-cloud";
import { SettingsPageLoading } from "../settings-page-loading";
import { environmentLabel } from "@/components/environments/environment-view";
import { useContext } from "react";
import { SettingsPickerContext } from "../environments/settings-picker-context";
import { useSpendScope } from "./use-spend-scope";
import { navigateToSettingsSection } from "@/lib/settings-navigation";
import { withListTrigger } from "@/lib/list-reads";
import { useSetupSummary } from "@/hooks/sandboxes/use-sandbox-setup-summary";
import { SandboxSetupSettingsSection } from "@/components/sandbox-setup/sandbox-setup-settings";
import { useOpenSandboxSetupDraft } from "@/hooks/sandbox-setup/use-open-sandbox-setup-draft";
import {
  useSandboxSetupTab,
  type SandboxSetupTab,
} from "@/hooks/sandbox-setup/use-sandbox-setup-tab";
import {
  memo,
  useCallback,
  useId,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { useNavigate } from "@tanstack/react-router";
import { useStore } from "zustand";
import {
  useQueryClient,
  replaceEqualDeep,
  type UseQueryResult,
} from "@tanstack/react-query";
import { openNewEpicIntent } from "@/lib/commands/actions/new-epic";
import { activateTabIntent } from "@/lib/tab-navigation";
import { ListFilter, Search, X } from "lucide-react";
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
import { SandboxDestroySelectedDialog } from "@/components/hosts/sandbox-destroy-selected-dialog";
import {
  SandboxRowActions,
  type SandboxRowUse,
} from "@/components/settings/panels/sandbox-row-actions";
import {
  SandboxRowItem,
  SandboxRowLayout,
  SandboxRowList,
} from "@/components/settings/panels/sandbox-row-layout";
import { SandboxRowMenu } from "@/components/settings/panels/sandbox-row-menu";
import { SandboxRowQuickLook } from "@/components/settings/panels/sandbox-row-quick-look";
import {
  useRedrawnRowFocus,
  useSandboxRowMenu,
} from "@/components/settings/panels/use-sandbox-row-menu";
import { sandboxCreateTeams } from "@/components/hosts/sandbox-create-model";
import { useAuthUser } from "@/hooks/auth/use-auth-user-query";
import { useOpenAutomationTerminal } from "@/components/settings/panels/use-open-automation-terminal";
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
import { SelectAllToggle } from "@/components/ui/select-all-toggle";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { TooltipsOnVisibleFocusContext } from "@/components/ui/tooltip-wrapper";
import {
  SettingsSegmentedControl,
  type SettingsSegmentedOption,
} from "@/components/settings/controls/settings-segmented-control";
import { SelectionActionBar } from "@/components/settings/controls/selection-action-bar";
import { SandboxesSummaryStrip } from "@/components/settings/panels/sandboxes-summary-strip";
import { SandboxesCostDashboard } from "@/components/settings/panels/sandboxes-cost-dashboard";
import { useSandboxesCostDashboard } from "@/hooks/sandboxes/use-sandboxes-cost-dashboard";
import {
  SANDBOXES_PAGE_SIZE,
  useReturnToOpenSandboxRow,
  useRevealSandboxRow,
  useSandboxesListPage,
} from "@/components/settings/panels/sandboxes-list-page";
import {
  toggleSandboxSelected,
  useSandboxesSelection,
  type SandboxesSelection,
  type SandboxRowTick,
} from "@/components/settings/panels/sandboxes-selection";
import {
  SANDBOXES_TAB_GROUPS,
  useSandboxesTab,
} from "@/components/settings/panels/sandboxes-tab-state";
import { useSandboxAutomation } from "@/hooks/sandboxes/use-sandbox-automation-query";
import { useSandboxCatalogue } from "@/hooks/sandboxes/use-sandbox-catalogue-query";
import { useTeamBillingAdminOf } from "@/hooks/sandboxes/use-team-billing-admin";
import { sandboxCreditsOf } from "@/hooks/sandboxes/sandbox-credits";
import { useSandboxPayerLost } from "@/hooks/sandboxes/use-account-credits";
import {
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
  toggleSandboxesListRow,
  useSandboxesPageView,
} from "@/stores/sandboxes/sandboxes-page-store";
import {
  createSandboxRowFactsStore,
  usePublishSandboxRowReads,
  type SandboxRowFacts,
  type SandboxRowFactsStore,
} from "@/stores/sandboxes/sandbox-row-facts-store";
import { useEnvironmentPick } from "@/stores/settings/settings-environment-pick-store";
import { scrollPaneUpTo } from "@/components/settings/use-settings-anchor-reveal";
import { useRefreshSandboxCosts } from "@/hooks/sandboxes/use-refresh-sandbox-costs";
import {
  useHostReadTurns,
  useSandboxRowHostRead,
} from "@/hooks/sandboxes/use-sandbox-row-host-read";
import { useSandboxSettingsStatus } from "@/hooks/sandboxes/use-sandbox-settings-status";
import {
  sandboxSettingsFailed,
  sandboxSettingsEvidence,
} from "@traycer/protocol/host/sandbox-settings";
import { useSandboxRowUnreachable } from "@/hooks/sandboxes/use-sandbox-row-unreachable";
import type { HostReadTurns } from "@/lib/sandboxes/host-read-turns";
import { useOpenLink } from "@/lib/links/open-link";
import { useSampledNow } from "@/lib/relative-time";
import { cn } from "@/lib/utils";
import {
  SANDBOX_KIND_FILTER_LABEL,
  SANDBOX_ROW_FILTER_NONE,
  SANDBOX_STARTER_FILTER_LABEL,
  UNSTARTED_AUTOMATIONS,
  automationsRowPurpose,
  configurationForPick,
  configurationKeyOf,
  rowInConfiguration,
  sandboxesAwakePrice,
  sandboxFilterCount,
  sandboxFrozenOffersAddCredits,
  sandboxPodLabels,
  sandboxPublicState,
  sandboxRowAwake,
  sandboxRowCost,
  sandboxRowMatches,
  sandboxRowName,
  sandboxRowPurpose,
  sandboxRowStatus,
  type SandboxPublicState,
  type SandboxRowStatusInput,
  type SandboxRowPod,
  sandboxTeamUsageUrl,
  sortSandboxRows,
  unstartedAutomationsMatches,
  type SandboxKindFilter,
  type SandboxPageConfiguration,
  type SandboxRowFilter,
  type SandboxSegment,
  type SandboxStarterFilter,
} from "@/lib/sandboxes/sandbox-row-lines";
import { sandboxRowNeed } from "@/lib/sandboxes/sandbox-row-need";
import {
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
  const { configurations } = sandboxConfigurations;
  // The configuration is the Environment group's pick; a caller that opens
  // the page on one moves that pick.
  const pick = useEnvironmentPick();
  const picker = useContext(SettingsPickerContext);
  const configuration = sandboxConfigurations.scoped
    ? configurations.find(
        (item) => item.scope && item.scope.id === picker?.selected.id,
      )
    : configurationForPick(configurations, pick);
  if (!configuration)
    return (
      <SettingsPageLoading>{CLOUD_UNAVAILABLE_MESSAGE}</SettingsPageLoading>
    );
  return (
    <ConfigurationPanel
      key={configurationKeyOf(configuration)}
      configuration={configuration}
      sandboxConfigurations={sandboxConfigurations}
    />
  );
}

function ConfigurationPanel({
  configuration,
  sandboxConfigurations,
}: {
  configuration: SandboxPageConfiguration;
  sandboxConfigurations: SandboxConfigurations;
}) {
  const { personalEnvironmentId } = sandboxConfigurations;
  const { scope } = configuration;
  const listed = useConfigurationSandboxes(
    configuration,
    sandboxConfigurations,
  );
  const configurationKey = configurationKeyOf(configuration);
  const { tab, selectTab } = useSandboxesTab(configurationKey);
  const listLabel =
    configuration.kind === "team"
      ? `${configuration.teamName}'s sandboxes`
      : SANDBOXES_TAB_GROUPS.list.label;
  const setupId =
    configuration.kind === "team"
      ? configuration.environmentId
      : personalEnvironmentId;
  if (scope && !scope.capabilities.includes("controlSandbox")) {
    return (
      <SettingsPanelShell title={SANDBOXES.page.label}>
        {listed.rows === null ? (
          <SettingsPageLoading />
        ) : (
          <SandboxRowList>
            {listed.rows.map((row) => (
              <SandboxRowItem key={row.id}>
                <span className="col-span-full truncate px-5 py-3">
                  {row.displayName}
                </span>
              </SandboxRowItem>
            ))}
          </SandboxRowList>
        )}
        {listed.rows?.length === 0 ? (
          <SandboxesEmpty configuration={configuration} />
        ) : null}
      </SettingsPanelShell>
    );
  }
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
        settings={
          scope === undefined || scope.capabilities.includes("readSettings")
        }
        // A list's order and held rows, an unsaved script, and a defaults form
        // and its save outcome are one configuration's own.
        key={configurationKey}
        tab={tab}
        onSelectTab={selectTab}
        listLabel={scope ? environmentLabel(scope) : listLabel}
        listCount={listed.total}
        list={
          <SandboxPlacementProvider
            home={scope}
            configurations={sandboxConfigurations}
          >
            <SandboxListSection
              configurationKey={configurationKey}
              configuration={configuration}
              configurations={sandboxConfigurations}
              listed={listed}
              tabSelected={tab === "list"}
            />
          </SandboxPlacementProvider>
        }
        setupEnvironmentId={scope?.id ?? setupId}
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
  readonly settings: boolean;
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
  const setup = useSandboxSetupTab(props.settings ? setupEnvironmentId : null);
  if (!props.settings) return props.list;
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
        {setupEnvironmentId === null && props.tab !== "setup" ? null : (
          <EnvironmentSandboxSetup
            shown={props.tab === "setup"}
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
  readonly shown: boolean;
  readonly environmentId: string | null;
  readonly setup: SandboxSetupTab;
}): ReactNode {
  const { environmentId } = props;
  const { close } = useSystemTabModalActions();
  const openFor = useOpenSandboxSetupDraft(environmentId, close, props.shown);

  if (environmentId === null) return null;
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
    configuration.scope?.id ?? configurationMemoryKey(configuration),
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
 * teams', and only the person's own share of it: a team can pay for a sandbox
 * of theirs. A server before those totals: the configuration's rows summed.
 */
function todayTotalMc(input: {
  readonly configuration: SandboxPageConfiguration;
  readonly rows: readonly SandboxSummary[] | null;
  readonly costs: UserSandboxCost | null;
  readonly teamEnvironmentIds: ReadonlySet<string>;
}): number | null {
  const { configuration, rows, costs } = input;
  if (rows === null || costs === null) return null;
  if (costs.todayByEnvironment.length > 0) {
    return configuration.kind === "team"
      ? costs.todayByEnvironment
          .filter((day) => day.environmentId === configuration.environmentId)
          .reduce((sum, day) => sum + day.todayMillicredits, 0)
      : costs.todayByEnvironment
          .filter((day) =>
            configuration.scope
              ? day.environmentId === configuration.scope.id
              : !input.teamEnvironmentIds.has(day.environmentId),
          )
          .reduce((sum, day) => sum + day.todayYoursMillicredits, 0);
  }
  const ids = new Set(rowsPaidHere(rows, configuration).map((row) => row.id));
  return costs.sandboxes
    .filter((cost) => ids.has(cost.sandboxId))
    .reduce((sum, cost) => sum + cost.todayMillicredits, 0);
}

/** The configuration's rows without those a team pays for on Personal. */
function rowsPaidHere(
  rows: readonly SandboxSummary[],
  configuration: SandboxPageConfiguration,
): readonly SandboxSummary[] {
  return configuration.kind === "team"
    ? rows
    : rows.filter((row) => !row.payerTeamId);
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
  /** Real sandbox rows in this configuration, excluding an unstarted Automations placeholder. */
  readonly rowCount: number | null;
  /** Every listed row, the unstarted Automations host's included. */
  readonly total: number | null;
}

function automationEnvironment(configuration: SandboxPageConfiguration) {
  return (
    configuration.scope?.id ??
    (configuration.kind === "team" ? configuration.environmentId : null)
  );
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
  const environmentId = automationEnvironment(configuration);
  const automation = useSandboxAutomation(environmentId);
  const unstartedAutomations =
    (!configuration.scope ||
      configuration.scope.capabilities.includes("openAutomations")) &&
    automationsUnstarted({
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
    rowCount: rows === null ? null : rows.length,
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
  /** The awake rows whose host last reported that nothing runs on it. */
  readonly nothingRunningIds: ReadonlySet<string>;
  /** The rows known to be among those or not. */
  readonly answeredIds: ReadonlySet<string>;
  /** The rows the person is acting on. */
  readonly heldIds: ReadonlySet<string>;
} {
  const published = useStore(store);
  return useMemo(
    () => ({
      nothingRunningIds: idsWhere(
        published,
        (facts) => facts.awake && facts.nothingRunning === true,
      ),
      answeredIds: idsWhere(
        published,
        (facts) => facts.nothingRunning !== null,
      ),
      heldIds: idsWhere(
        published,
        (facts) => facts.dialogOpen || facts.menuOpen || facts.inFlight,
      ),
    }),
    [published],
  );
}

/**
 * The rows not known to match the filter or not: their hosts have to answer.
 * A row the rest of the filter leaves out is decided whatever they say.
 */
function undecidedRowIds(
  filter: SandboxRowFilter,
  namedRows: readonly NamedSandboxRow[],
  answeredIds: ReadonlySet<string>,
  viewerUserId: string | null,
): ReadonlySet<string> {
  if (!filter.nothingRunning) return new Set();
  return new Set(
    namedRows
      .filter(
        (named) =>
          !answeredIds.has(named.row.id) &&
          namedRowMatches(named, true, filter, viewerUserId),
      )
      .map(({ row }) => row.id),
  );
}

interface SandboxListSectionProps {
  readonly configurationKey: string;
  readonly configuration: SandboxPageConfiguration;
  readonly configurations: SandboxConfigurations;
  readonly listed: ConfigurationSandboxes;
  /** The list's own tab is the one the page shows. */
  readonly tabSelected: boolean;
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

function SandboxSpendSummary({
  configuration,
  configurations,
  showSummary,
  children,
}: Pick<SandboxListSectionProps, "configuration" | "configurations"> & {
  showSummary: boolean;
  children: ReactNode;
}) {
  const spend = useSpendScope()?.detail?.selected;
  const spendId =
    configuration.scope?.id ??
    (configuration.kind === "team"
      ? configuration.environmentId
      : configurations.personalEnvironmentId);
  return (
    <>
      {showSummary ? children : null}
      {spend && spend.id === spendId ? (
        <p className="text-ui-sm text-muted-foreground">
          For all {spend.name} costs and the monthly limit,{" "}
          <Button
            variant="link"
            size="inline"
            onClick={() => navigateToSettingsSection("spend")}
          >
            open Spend
          </Button>
          .
        </p>
      ) : null}
    </>
  );
}

function SandboxListSection(props: SandboxListSectionProps): ReactNode {
  const queryClient = useQueryClient();
  const { configurationKey, configuration, configurations } = props;
  const { list, rows, unstartedAutomations, rowCount, total } = props.listed;
  // One reader of the minute clock for every row: a new reader wakes all.
  const now = useSampledNow();
  const rowFacts = useListRowFacts(configuration, configurations);
  useRefreshSandboxCosts();
  const costs = useSandboxCosts();
  const viewerUserId = useAuthStore((s) => s.contextMetadata?.userId ?? null);
  const [facts] = useState(createSandboxRowFactsStore);
  const { nothingRunningIds, answeredIds, heldIds } = usePublishedRowIds(facts);
  const turns = useHostReadTurns(props.tabSelected);
  const [destroying, setDestroying] = useState<
    readonly SandboxSummary[] | null
  >(null);
  const onOpenTeamUsage = useOpenTeamUsage(configuration);
  const listCard = useRef<HTMLDivElement>(null);
  const selectAll = useRef<HTMLButtonElement>(null);
  const search = useRef<HTMLInputElement>(null);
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
  const { filter, openRow } = useSandboxesPageView(configurationKey);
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
    heldIds: listedIds.filter((id) => heldIds.has(id) || id === openRow),
  });
  const { shownIds } = listPage;
  const undecidedIds = undecidedRowIds(
    filter,
    namedRows,
    answeredIds,
    viewerUserId,
  );
  useReturnToOpenSandboxRow({
    configurationKey,
    read: rows !== null,
    leading,
    shownIds,
    undecidedIds,
    listRef: listCard,
  });
  useRevealSandboxRow({
    configurationKey,
    filter,
    leading,
    shownIds,
    listedIds,
  });
  const selection = useSandboxesSelection({
    configurationKey,
    rows,
    shownIds,
    undecidedIds,
    onPage: (place) => listPage.onPage(leading + place),
  });
  const onTick = useCallback(
    (sandboxId: string) => toggleSandboxSelected(configurationKey, sandboxId),
    [configurationKey],
  );
  const listedNames = useMemo(
    () =>
      new Map(
        namedRows.map(({ row, pod }) => [row.id, sandboxRowName(row, pod)]),
      ),
    [namedRows],
  );
  const todayMc = todayTotalMc({
    configuration,
    rows,
    costs: costs.data ?? null,
    teamEnvironmentIds: configurations.teamEnvironmentIds,
  });
  const costDashboard = useSandboxesCostDashboard({
    configuration,
    listedNames,
    listedTotal: rowCount,
    todayMc,
  });

  if (rows === null || total === null) {
    return (
      <SandboxListPending
        failed={list.isError ? (list.data ?? null) === null : false}
        refetching={list.isFetching}
        onRetry={() =>
          void withListTrigger(queryClient, "sandbox-query:user-action", () =>
            list.refetch(),
          )
        }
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
  return (
    <section
      aria-label="Sandboxes"
      className="flex flex-col gap-5"
      data-testid="sandboxes-list"
    >
      <SandboxSpendSummary
        configuration={configuration}
        configurations={configurations}
        showSummary={stripHasContent(configuration, total, todayMc)}
      >
        <SandboxesSummaryStrip
          awake={awake}
          total={total}
          price={sandboxesAwakePrice(rowsPaidHere(rows, configuration))}
          todayMc={costDashboard.stripTodayMc}
          onOpenTeamUsage={onOpenTeamUsage}
          nothingRunning={nothingRunningIds.size}
          onReview={() =>
            setFilter({ ...SANDBOX_ROW_FILTER_NONE, nothingRunning: true })
          }
        />
      </SandboxSpendSummary>
      <SandboxesCostDashboard state={costDashboard} />
      {total === 0 ? (
        <SandboxesEmpty configuration={configuration} />
      ) : (
        <>
          <SandboxListToolbar
            filter={filter}
            onChange={setFilter}
            awake={awake}
            total={total}
            selection={selection}
            selectAllRef={selectAll}
            searchRef={search}
          />
          <div
            ref={listCard}
            className={cn(
              "rounded-xl border border-border/60 bg-card/40",
              selection.selected.length > 0 && CLEAR_OF_SELECTION_BAR,
            )}
          >
            {listPage.total === 0 ? (
              <p className="px-5 py-6 text-ui-sm text-muted-foreground">
                No sandboxes match.
              </p>
            ) : null}
            <SandboxRowList>
              {unstartedShown && listPage.onPage(0) ? (
                <UnstartedAutomationsRow
                  configuration={configuration}
                  teamEnvironmentId={automationEnvironment(configuration)}
                  tick={selection.tickOf(null)}
                />
              ) : null}
              {placedRows.map(({ row, pod }) => {
                const account = rowFacts(row);
                const place = placeOf.get(row.id);
                const shown =
                  place !== undefined && listPage.onPage(leading + place);
                const open = row.id === openRow;
                return (
                  <SandboxListRow
                    key={row.id}
                    summary={row}
                    shown={shown}
                    open={open}
                    inUse={
                      (shown && props.tabSelected) ||
                      open ||
                      heldIds.has(row.id)
                    }
                    facts={facts}
                    turns={turns}
                    podName={pod?.name ?? null}
                    podLifecycle={pod?.lifecycle ?? false}
                    listFailed={list.isError}
                    refetchList={list.refetch}
                    configuration={configuration}
                    credits={account.credits}
                    payerLost={account.payerLost}
                    teamBillingAdmin={account.teamBillingAdmin}
                    cost={costBySandboxId.get(row.id) ?? null}
                    viewerUserId={viewerUserId}
                    now={now}
                    tick={selection.tickOf(row.id)}
                    onTick={onTick}
                  />
                );
              })}
            </SandboxRowList>
            <SandboxSelectionBar
              selection={selection}
              onDestroy={setDestroying}
              onCleared={() =>
                focusAfterSelectionClear(selectAll.current, search.current)
              }
            />
          </div>
          <Pagination
            page={listPage.page}
            pageSize={SANDBOXES_PAGE_SIZE}
            total={listPage.total}
            noun="sandboxes"
            onPageChange={(page) => {
              selectSandboxesListPage(configurationKey, page);
              scrollPaneUpTo(listCard.current);
            }}
          />
        </>
      )}
      {destroying === null ? null : (
        <SandboxDestroySelectedDialog
          targets={destroying}
          onOpenChange={(open) => {
            if (!open) setDestroying(null);
          }}
        />
      )}
    </section>
  );
}

/** A page with nothing to tick disables Select all, so focus falls to Search. */
function focusAfterSelectionClear(
  selectAll: HTMLButtonElement | null,
  search: HTMLInputElement | null,
): void {
  const target = selectAll?.disabled === false ? selectAll : search;
  target?.focus({ preventScroll: true });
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
  readonly selection: SandboxesSelection;
  readonly selectAllRef: RefObject<HTMLButtonElement | null>;
  readonly searchRef: RefObject<HTMLInputElement | null>;
}): ReactNode {
  const { filter, onChange, awake, total, selection, selectAllRef, searchRef } =
    props;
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
      <div className="flex min-w-0 flex-1 items-center justify-end gap-2">
        {selection.offered ? (
          // Clear pressed with a mouse focuses the box, not its label.
          <TooltipsOnVisibleFocusContext value>
            <SelectAllToggle
              buttonRef={selectAllRef}
              accessibleLabel="Select all sandboxes on this page"
              selectableCount={selection.onPage.selectable}
              selectedCount={selection.onPage.selected}
              disabled={false}
              testId="sandboxes-select-all"
              onToggle={selection.togglePage}
            />
          </TooltipsOnVisibleFocusContext>
        ) : null}
        <div className="relative min-w-0 flex-1 @min-[40rem]/sandboxes:max-w-56">
          <Search
            className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-muted-foreground"
            aria-hidden
          />
          <Input
            ref={searchRef}
            value={filter.search}
            inputMode="search"
            placeholder="Search"
            aria-label="Search by name or task"
            className="pl-7"
            data-testid="sandboxes-search"
            onChange={(event) =>
              onChange({ ...filter, search: event.target.value })
            }
          />
        </div>
      </div>
      <SandboxFilterMenu filter={filter} onChange={onChange} />
    </div>
  );
}

/** What is scrolled to in a row stops above the bar, which is over the rows. */
const CLEAR_OF_SELECTION_BAR =
  "[&_li]:scroll-mb-[calc(var(--safe-area-gutter-bottom)+4rem)] [&_li_*]:scroll-mb-[calc(var(--safe-area-gutter-bottom)+4rem)]";

/** What the ticked rows, on every page, can be sent to; nothing ticked, no bar. */
function SandboxSelectionBar(props: {
  readonly selection: SandboxesSelection;
  readonly onDestroy: (targets: readonly SandboxSummary[]) => void;
  /** The bar goes with the ticks, and the focus with it unless it is moved. */
  readonly onCleared: () => void;
}): ReactNode {
  const { selected, clear } = props.selection;
  if (selected.length === 0) return null;
  return (
    <SelectionActionBar
      placement="sticky"
      barRef={null}
      testIdPrefix="sandboxes"
      count={selected.length}
      verb="Destroy"
      nouns={{ one: "sandbox", many: "sandboxes" }}
      blockedReason={null}
      onAction={() => props.onDestroy(selected)}
      onClear={() => {
        clear();
        props.onCleared();
      }}
    />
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
        ...(configuration.scope
          ? { environmentId: configuration.scope.id }
          : {}),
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
        disabled={
          !!configuration.scope &&
          (shape === null ||
            !configuration.scope.capabilities.includes("createWork") ||
            !configuration.scope.capabilities.includes("createSandbox") ||
            !configuration.scope.capabilities.includes("useComputer"))
        }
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

/**
 * The configuration's Automations host before its first shell creates it: its
 * `Open terminal` creates and starts it. Rename comes with the row once it
 * exists.
 */
function UnstartedAutomationsRow(props: {
  readonly configuration: SandboxPageConfiguration;
  readonly teamEnvironmentId: string | null;
  readonly tick: SandboxRowTick;
}): ReactNode {
  const menu = useSandboxRowMenu();
  const open = useOpenAutomationTerminal({
    existing: null,
    teamEnvironmentId: props.teamEnvironmentId,
  });
  return (
    <SandboxRowItem
      data-state="released"
      data-testid="sandboxes-row-automations-unstarted"
    >
      <SandboxRowLayout
        name="Automations"
        purpose={automationsRowPurpose(props.configuration)}
        status={UNSTARTED_AUTOMATIONS.status}
        cost={UNSTARTED_AUTOMATIONS.cost}
        menu={
          <SandboxRowMenu
            name="Automations"
            labelled={false}
            busy={open.starting}
            open={menu.open}
            onOpenChange={menu.setOpen}
            triggerRef={menu.triggerRef}
            groups={UNSTARTED_AUTOMATIONS.menu(open.run)}
          />
        }
        // It has no sandbox yet, so nothing to look at.
        fold={null}
        tick={props.tick}
        onTick={() => undefined}
      />
    </SandboxRowItem>
  );
}

const PERSONAL_CREDITS: SandboxPageConfiguration = { kind: "personal" };

/**
 * What each row needs from account-wide reads, read once for the list rather
 * than once per row: whose credits pay for it, whether the viewer is that
 * team's billing Admin, and whether it is no longer a team of theirs.
 */
function useListRowFacts(
  configuration: SandboxPageConfiguration,
  configurations: SandboxConfigurations,
): (summary: SandboxSummary) => {
  readonly credits: SandboxPageConfiguration | null;
  readonly payerLost: boolean;
  readonly teamBillingAdmin: boolean;
} {
  const payerLost = useSandboxPayerLost();
  const isTeamBillingAdmin = useTeamBillingAdminOf(
    useMemo(
      () =>
        configurations.configurations.flatMap((candidate) =>
          candidate.kind === "team" ? [candidate.teamId] : [],
        ),
      [configurations.configurations],
    ),
  );
  return (summary) => {
    const credits = rowCredits(summary, configuration, configurations);
    return {
      credits,
      payerLost: payerLost(summary),
      teamBillingAdmin:
        credits?.kind === "team" && isTeamBillingAdmin(credits.teamId),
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
  const credits = sandboxCreditsOf(summary, configurations);
  return credits?.kind === "personal" ? PERSONAL_CREDITS : credits;
}

interface SandboxListRowProps {
  readonly summary: SandboxSummary;
  /**
   * False where the filter or the page leaves the row out. It draws nothing
   * and keeps the rest: what its host last said, which the strip counts, the
   * result of what was sent from it, and a dialog that is open.
   */
  readonly shown: boolean;
  /** Folded out. */
  readonly open: boolean;
  /**
   * Drawn on the tab the page shows, or the person is acting on it: its host
   * is read live. The host of any other row takes `turns`.
   */
  readonly inUse: boolean;
  readonly facts: SandboxRowFactsStore;
  readonly turns: HostReadTurns;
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
  readonly payerLost: boolean;
  readonly teamBillingAdmin: boolean;
  readonly cost: SandboxCost | null;
  readonly viewerUserId: string | null;
  /** The list's minute clock: every row shows the same sample. */
  readonly now: number;
  readonly tick: SandboxRowTick;
  readonly onTick: (sandboxId: string) => void;
}

/** The row's setup, and what of its settings reached it where some did not. */
function useSandboxRowSetup(props: SandboxListRowProps) {
  const { summary, setup } = useSetupSummary(props.summary, props.listFailed);
  // Keep polling an awake host even when its setup evidence is withheld.
  const settings = useSandboxSettingsStatus(props.summary, props.inUse);
  const items = setup ? (settings.data?.items ?? []) : [];
  const settingsFailed = sandboxSettingsFailed(items);
  const evidence = sandboxSettingsEvidence(items, summary.guestConfigured);
  const applied = evidence.applied.length;
  return {
    summary,
    settingsFailed,
    setupFailed:
      settingsFailed || summary.guestConfigured === false
        ? {
            applied,
            // A host that reports no settings gives no count to state.
            total:
              items.length === 0 ? 0 : applied + evidence.notApplied.length,
          }
        : null,
  };
}

/** Memoised: a list read, a keystroke or another row's change leaves it be. */
const SandboxListRow = memo(function SandboxListRow(
  props: SandboxListRowProps,
): ReactNode {
  const { configuration, viewerUserId, credits, now } = props;
  const { summary, settingsFailed, setupFailed } = useSandboxRowSetup(props);
  const pod: SandboxRowPod | null =
    props.podName === null
      ? null
      : { name: props.podName, lifecycle: props.podLifecycle };
  const { sessions, nothingRunning } = useSandboxRowHostRead(
    summary,
    props.inUse,
    props.turns,
  );
  usePublishSandboxRowReads(props.facts, summary.id, {
    awake: sandboxRowAwake(summary),
    nothingRunning,
  });
  const unreachable = useSandboxRowUnreachable(
    summary,
    sessions.failed && sessions.report.kind !== "live",
    props.refetchList,
  );
  const quickLookId = useId();
  const rowElement = useRedrawnRowFocus();
  const drawRow = (use: SandboxRowUse): ReactNode => {
    if (!props.shown) return null;
    const status: SandboxRowStatusInput = {
      summary,
      outcome: use.outcome,
      sessions: sessions.report,
      unreachable,
      resumePending: sessions.resumePending,
      setupFailed,
      credits,
      payerLost: props.payerLost,
      viewerUserId,
      now,
    };
    return (
      <SandboxRowItem
        ref={rowElement}
        data-sandbox-row={summary.id}
        data-settings-anchor={sandboxSettingsRowAnchor(summary.id)}
        data-state={sandboxPublicState(summary)}
        data-testid="sandboxes-row"
      >
        <SandboxRowLayout
          name={sandboxRowName(summary, pod)}
          purpose={sandboxRowPurpose(summary, configuration, viewerUserId)}
          status={sandboxRowStatus(status)}
          cost={sandboxRowCost(summary, credits, props.cost)}
          menu={use.menu}
          fold={{
            open: props.open,
            onToggle: () =>
              toggleSandboxesListRow(
                configurationKeyOf(configuration),
                summary.id,
              ),
            buttonRef: use.rowRef,
            controls: quickLookId,
          }}
          tick={props.tick}
          onTick={() => props.onTick(summary.id)}
        />
        {props.open ? (
          <SandboxRowQuickLook
            id={quickLookId}
            sandboxId={summary.id}
            hostId={summary.hostId}
            need={sandboxRowNeed(status)}
            fix={use.fix}
            focusRow={use.focusRow}
            sessions={sessions.report}
          />
        ) : null}
      </SandboxRowItem>
    );
  };
  return (
    <SandboxRowActions
      summary={summary}
      pod={pod}
      configuration={configuration}
      credits={credits}
      payerLost={props.payerLost}
      unreachable={unreachable}
      // Never while whose credits it uses is unknown.
      frozenOffersAddCredits={
        credits !== null &&
        sandboxFrozenOffersAddCredits(credits, props.teamBillingAdmin)
      }
      settingsFailed={settingsFailed}
      listFailed={props.listFailed}
      facts={props.facts}
      now={now}
    >
      {drawRow}
    </SandboxRowActions>
  );
});
