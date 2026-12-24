import { useSetupSummary } from "@/hooks/sandboxes/use-sandbox-setup-summary";
import { sandboxCapacityWait } from "@traycer-clients/shared/host-client/sandbox-control";
import { SandboxSessionNotice } from "@/components/hosts/sandbox-session-notice";
import { useEffect, useEffectEvent, useState, type ReactNode } from "react";
import type { SandboxPolicyTarget } from "@traycer/protocol/host/sandbox-egress";
import type { UseQueryResult } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import {
  sandboxConfigurationOf,
  useSandboxConfigurations,
} from "@/hooks/sandboxes/use-sandbox-configurations";
import { toast } from "sonner";
import type { SandboxGrantsSummary } from "@traycer/protocol/host/sandbox-secrets";
import type { HostSandboxState } from "@traycer/protocol/host/host-status";
import {
  sandboxSupportReference,
  type SandboxCost,
  type SandboxMember,
  type SandboxSummary,
} from "@traycer/protocol/host/sandbox-control";
import {
  sandboxSettingsFailed,
  sandboxSettingsStepsLine,
} from "@traycer/protocol/host/sandbox-settings";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { SandboxRunwayWarningLine } from "@/components/hosts/sandbox-balance-banner";
import {
  SandboxDestroyDialog,
  SandboxIdleSettingsDialog,
  SandboxKeepDialog,
  SandboxStopDialog,
} from "@/components/hosts/sandbox-confirm-dialogs";
import { SandboxOperationFailure } from "@/components/hosts/sandbox-operation-failure";
import { SandboxCapacityWait } from "@/components/hosts/sandbox-capacity-wait";
import { toastSandboxVerbOutcome } from "@/components/hosts/sandbox-confirm-model";
import {
  formatSandboxDay,
  SANDBOX_CARD_ACTION_LABEL,
  sandboxBilledPriceField,
  sandboxCardActions,
  sandboxHeaderPrimaryAction,
  sandboxCardShowsCostView,
  sandboxGuestConfigFailure,
  sandboxGuestConfigFailureReason,
  sandboxLowDiskLine,
  sandboxHostVouches,
  sandboxAsleepLine,
  sandboxCardIdleSettingsOffered,
  sandboxCardKeepOffered,
  sandboxSettingsProgress,
  sandboxIdleLine,
  sandboxCardIdleKind,
  sandboxOperationalLine,
  sandboxPodRoomLine,
  sandboxSecretsReadiness,
  sandboxHeaderCreditsLine,
  sandboxHeaderNeedsRepair,
  sandboxHeaderFailureLine,
  sandboxSuspendKeepsLine,
  sandboxWithdrawalLine,
  type SandboxCardAction,
  type SandboxHeaderOwnership,
  type SandboxSecretsReadiness,
} from "@/components/hosts/sandbox-card-model";
import type { HostHealthState } from "@/components/settings/host-scope/host-health";
import type { HostScopeSandbox } from "@/components/settings/host-scope/host-scope-model";
import { useAuthUser } from "@/hooks/auth/use-auth-user-query";
import { useRefreshSandboxCosts } from "@/hooks/sandboxes/use-refresh-sandbox-costs";
import { useSandboxAutomation } from "@/hooks/sandboxes/use-sandbox-automation-query";
import { useSandboxCatalogue } from "@/hooks/sandboxes/use-sandbox-catalogue-query";
import { useSandboxCosts } from "@/hooks/sandboxes/use-sandbox-costs-query";
import { useSandboxDestroy } from "@/hooks/sandboxes/use-sandbox-destroy-mutation";
import { useSandboxList } from "@/hooks/sandboxes/use-sandbox-list-query";
import { useSandboxDetails } from "@/hooks/sandboxes/use-sandbox-details";
import { useSandboxRunwayWarning } from "@/hooks/sandboxes/use-sandbox-runway-warning";
import { useSandboxSettingsStatus } from "@/hooks/sandboxes/use-sandbox-settings-status";
import { useSandboxVerb } from "@/hooks/sandboxes/use-sandbox-verb-mutation";
import {
  sandboxOperationShown,
  sandboxRetryConfirmation,
  suspendTarget,
  type SandboxRowVerb,
  useSandboxOperation,
} from "@/hooks/sandboxes/use-sandbox-operation";
import { useClipboardCopy } from "@/hooks/ui/use-clipboard-copy";
import { displayTitle } from "@/lib/display-title";
import { formatRelativeTimestamp, useSampledNow } from "@/lib/relative-time";
import {
  sandboxDestroyedOn,
  sandboxStarter,
} from "@/lib/sandboxes/sandbox-details-provider";
import {
  sandboxMemberName,
  sandboxRegionLabel,
  sandboxSupportReferenceLine,
  type SandboxPageConfiguration,
} from "@/lib/sandboxes/sandbox-row-lines";
import {
  formatRunway,
  sandboxBalanceMc,
  sandboxCostTodayMc,
  sandboxKeptFilesMc,
  sandboxRunwayMinutes,
} from "@/lib/sandboxes/sandbox-balance";
import { formatMemory } from "@/lib/sandboxes/sandbox-pricing";
import {
  awakeHourlyRate,
  formatSandboxChargeRoundedUp,
  formatSandboxCost,
  formatSandboxDollars,
  hourlyRate,
  KEEP_THIS_SANDBOX,
  SANDBOX_KEPT_FILES_LABEL,
  sandboxSizeLabel,
  sandboxVerbPendingLine,
  sentenceCase,
  WINDOWS_SANDBOX_LIMITATION,
} from "@/lib/sandboxes/sandbox-strings";
import { useHostSupportsMethod } from "@/hooks/host/use-host-supports-method";
import {
  useSandboxEgressEvents,
  type SandboxPolicyObservation,
} from "@/hooks/sandboxes/use-sandbox-egress-events";
import { useSandboxGrants } from "@/hooks/sandboxes/use-sandbox-grants-query";
import {
  sandboxRouteAddresses,
  SANDBOX_STAND_IN_CLAUSE,
  sandboxHasBrokeredGrant,
  sandboxGrantViews,
  sandboxGitHubReadLines,
  type SandboxGrantView,
} from "@/lib/sandboxes/sandbox-grants-view";
import { useSandboxRepairGuestConfiguration } from "@/hooks/sandboxes/use-sandbox-repair-guest-configuration-mutation";
import {
  sandboxCardEgressEventLines,
  type SandboxEgressEventLine,
} from "@/lib/sandboxes/sandbox-egress-event-line";
import {
  navigateToTabIntent,
  openOrFocusEpicIntent,
} from "@/lib/tab-navigation";
import { cn } from "@/lib/utils";
import { MoreHorizontal } from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { openEnvironmentPage } from "@/components/settings/environment/open-environment-page";
import { PERSONAL_CONFIGURATION_ID } from "@/lib/settings-environment-pages";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useLiveFlag } from "@/components/settings/environment/configuration-source";
import { useMayChangeSandbox } from "@/hooks/sandboxes/use-may-change-sandbox";

/**
 * Who and what the sandbox is for, its size and region, its idle rules, its
 * settings and its support reference, then the room line. A missing summary is
 * the same missing state the secrets panel shows.
 */
export function SandboxInstallationGroup(props: {
  readonly sandbox: HostScopeSandbox;
}): ReactNode {
  const { summary, state, frozen, teamOwned } = props.sandbox;
  const operationalLine = sandboxOperationalLine(state, frozen);
  return (
    <>
      {operationalLine === null ? null : (
        <p
          className="text-ui-xs text-muted-foreground"
          data-testid="sandbox-card-operational-line"
        >
          {operationalLine}
        </p>
      )}
      {summary === null ? (
        <SandboxDetailsMissing state={state} />
      ) : (
        <>
          <SandboxFacts
            summary={summary}
            frozen={frozen}
            idleKnown={
              !summary.burst ||
              summary.setupBuild === true ||
              (state !== null && props.sandbox.cachedListOnly !== true)
            }
            summaryStale={
              props.sandbox.lifecycleFromRegistry === true ||
              props.sandbox.cachedListOnly === true
            }
            state={state}
            ownerKind={props.sandbox.ownerKind}
          />
          {summary.os === "windows" ? (
            <p className="text-ui-xs text-muted-foreground">
              {WINDOWS_SANDBOX_LIMITATION}
            </p>
          ) : null}
          <SandboxPodRoom summary={summary} teamOwned={teamOwned} />
        </>
      )}
    </>
  );
}

/** Grants and network events, or the missing-summary state. */
export function SandboxSecretsPanel(props: {
  readonly hostState: HostHealthState;
  readonly sandbox: HostScopeSandbox;
}): ReactNode {
  const { summary, state, frozen, teamOwned } = props.sandbox;
  if (summary === null) return <SandboxDetailsMissing state={state} />;
  return (
    <SandboxSecretsSection
      summary={summary}
      state={state}
      frozen={frozen}
      hostState={props.hostState}
      teamOwned={teamOwned}
    />
  );
}

/** Rates belong beside the state; a team's sandbox has no personal ledger. */
export function SandboxHeaderCost(props: {
  readonly sandbox: HostScopeSandbox;
}): ReactNode {
  const { summary, state, frozen, teamOwned, ownerKind } = props.sandbox;
  if (summary === null) return null;
  return teamOwned ||
    (summary.kind === "automation" && ownerKind !== "user") ? (
    <SandboxHeaderRate
      summary={summary}
      state={state}
      frozen={frozen}
      cost={null}
      teamOwned={teamOwned}
      ownerKind={ownerKind}
    />
  ) : (
    <SandboxPersonalHeaderCost
      summary={summary}
      state={state}
      frozen={frozen}
    />
  );
}

interface SandboxHeaderRateProps {
  readonly summary: SandboxSummary;
  readonly state: HostSandboxState | null;
  readonly frozen: boolean;
  readonly cost: SandboxCost | null;
  readonly ownerKind: HostScopeSandbox["ownerKind"];
  readonly teamOwned: boolean;
}

function SandboxHeaderRate(props: SandboxHeaderRateProps): ReactNode {
  const rate = formatHeaderRate(props);
  if (rate === null) return null;
  return (
    <>
      <span aria-hidden>·</span>
      <span>{rate}</span>
    </>
  );
}

function sandboxRateNeedsLedger(state: HostSandboxState): boolean {
  return (
    state === "suspending" ||
    state === "resuming" ||
    state === "stopping" ||
    state === "starting" ||
    state === "destroying"
  );
}

/**
 * A person's own Automations host is free while the server leaves it
 * unpriced, which it does only for a pod it does not meter. A priced one
 * reads like any personal sandbox.
 */
function sandboxIsFreePersonalPod(
  summary: SandboxSummary,
  teamOwned: boolean,
  ownerKind: HostScopeSandbox["ownerKind"],
): boolean {
  return (
    summary.kind === "automation" &&
    !teamOwned &&
    ownerKind === "user" &&
    summary.priceMcPerHour === null
  );
}

function formatHeaderRate(props: SandboxHeaderRateProps): string | null {
  const { summary, state, frozen, cost, teamOwned } = props;
  if (sandboxIsFreePersonalPod(summary, teamOwned, props.ownerKind))
    return "Free";
  if (cost !== null) {
    if (cost.currentRateMillicreditsPerHour !== 0)
      return hourlyRate(cost.currentRateMillicreditsPerHour);
    if (
      !frozen &&
      summary.priceMcPerHour === null &&
      (state ?? summary.state) !== "creating"
    )
      return null;
    return "Not billing";
  }
  if (frozen) return "Not billing";
  const currentState = state ?? summary.state;
  // Transitional billing depends on the entry state, absent from the summary.
  if (sandboxRateNeedsLedger(currentState)) return null;
  const field = sandboxBilledPriceField(currentState);
  if (field === null) return "Not billing";
  const price = summary.priceMcPerHour;
  if (price === null) return null;
  return hourlyRate(price[field]);
}

function SandboxPersonalHeaderCost(props: {
  readonly summary: SandboxSummary;
  readonly state: HostSandboxState | null;
  readonly frozen: boolean;
}): ReactNode {
  useRefreshSandboxCosts();
  const costs = useSandboxCosts();
  const now = useSampledNow();
  const cost =
    costs.data?.sandboxes.find((item) => item.sandboxId === props.summary.id) ??
    null;
  return (
    <>
      <SandboxHeaderRate
        summary={props.summary}
        state={props.state}
        frozen={props.frozen}
        cost={cost}
        teamOwned={false}
        ownerKind="user"
      />
      {cost === null ? null : (
        <>
          <span aria-hidden>·</span>
          <span data-testid="sandbox-card-cost-today">
            {sandboxIsFreePersonalPod(props.summary, false, "user")
              ? "Free today"
              : `${formatSandboxCost(sandboxCostTodayMc(cost, now))} today`}
          </span>
        </>
      )}
    </>
  );
}

function headerOwnership(
  teamOwned: boolean,
  ownerKind: HostScopeSandbox["ownerKind"],
  listed: SandboxPageConfiguration | null,
): SandboxHeaderOwnership {
  if (teamOwned || ownerKind === "team" || listed?.kind === "team") {
    return "team";
  }
  if (ownerKind === "user" || listed?.kind === "personal") return "personal";
  return "unknown";
}

export function SandboxHeaderNotices(props: {
  readonly sandbox: HostScopeSandbox;
  readonly teamName: string | null;
}): ReactNode {
  const { summary, state, frozen, teamOwned, ownerKind } = props.sandbox;
  const configurations = useSandboxConfigurations();
  // A row known only from the sandbox list has no host owner; its environment names
  // the team once the person's teams have answered.
  const listed =
    summary === null ? null : sandboxConfigurationOf(summary, configurations);
  const teamName =
    props.teamName ?? (listed?.kind === "team" ? listed.teamName : null);
  const credits = sandboxHeaderCreditsLine(
    summary,
    headerOwnership(teamOwned, ownerKind, listed),
    teamName,
    configurations.complete,
  );
  const failure = sandboxHeaderFailureLine(props.sandbox);
  const now = useSampledNow();
  return (
    <div className="flex shrink-0 flex-col gap-2 px-5 text-ui-xs">
      {frozen && credits !== null ? (
        <p
          className="pb-3 text-warning-foreground"
          data-testid="sandbox-card-state-line"
        >
          {credits}
        </p>
      ) : null}
      {failure === null ? null : (
        <p
          className="pb-3 text-warning-foreground"
          data-testid="sandbox-card-state-line"
        >
          {failure}
        </p>
      )}
      {summary === null ? null : (
        <>
          <SandboxSessionNotice
            summary={summary}
            state={state}
            filesOutcomeStated={state === "stopped" && !frozen}
            now={now}
            testId="sandbox-card-session-notice"
          />
          <SandboxWithdrawalNotice summary={summary} />
          <SandboxLowDiskNotice summary={summary} />
          <SandboxGuestConfigFailure summary={summary} />
        </>
      )}
    </div>
  );
}

/**
 * What the card says when the sandbox list has no row for it, from the list
 * read's own status: still being read, failed (with Retry), or answered
 * without this sandbox. The last is how a destroyed sandbox looks (the list
 * leaves destroyed rows out while the host list keeps them); any other state
 * missing from an answered list is a list that has not caught up, so it
 * offers Refresh.
 */
function SandboxDetailsMissing(props: {
  readonly state: HostSandboxState | null;
}): ReactNode {
  const list = useSandboxList();
  const listed = list.data !== undefined && list.data !== null;
  if (!listed && !list.isError) {
    return (
      <p className="text-ui-xs text-muted-foreground">
        Loading this sandbox&apos;s details…
      </p>
    );
  }
  if (listed && props.state === "destroyed") {
    return (
      <p
        className="text-ui-xs text-muted-foreground"
        data-testid="sandbox-card-details-destroyed"
      >
        This sandbox was destroyed.
      </p>
    );
  }
  return (
    <div
      className="flex flex-wrap items-center gap-2"
      data-testid={
        listed ? "sandbox-card-details-absent" : "sandbox-card-details-failed"
      }
    >
      <p className="text-ui-xs text-muted-foreground">
        {listed
          ? "Not in your sandbox list."
          : "Couldn't load this sandbox's details."}
      </p>
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={list.isFetching}
        data-testid="sandbox-card-details-reload"
        onClick={() => void list.refetch()}
      >
        {list.isFetching ? (
          <AgentSpinningDots
            className={undefined}
            testId={undefined}
            variant={undefined}
          />
        ) : null}
        {listed ? "Refresh" : "Retry"}
      </Button>
    </div>
  );
}

/** One fact, with what the person can do about it beside its value. */
function SandboxFact(props: {
  readonly label: string;
  readonly testId: string;
  readonly action: ReactNode;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <>
      <dt className="text-muted-foreground">{props.label}</dt>
      <dd className="flex min-w-0 flex-wrap items-baseline justify-between gap-x-3">
        <span className="min-w-0 wrap-anywhere" data-testid={props.testId}>
          {props.children}
        </span>
        {props.action}
      </dd>
    </>
  );
}

function SandboxFactAction(props: {
  readonly label: string;
  /** The visible label and what it acts on, where the label alone is ambiguous. */
  readonly ariaLabel: string | undefined;
  readonly disabled: boolean;
  readonly onClick: () => void;
}): ReactNode {
  return (
    <Button
      type="button"
      variant="link"
      size="inline-xs"
      aria-label={props.ariaLabel}
      disabled={props.disabled}
      onClick={props.onClick}
    >
      {props.label}
    </Button>
  );
}

function SandboxFacts(props: {
  readonly summary: SandboxSummary;
  readonly frozen: boolean;
  readonly idleKnown: boolean;
  readonly summaryStale: boolean;
  readonly state: HostSandboxState | null;
  readonly ownerKind: HostScopeSandbox["ownerKind"];
}): ReactNode {
  const { summary, state } = props;
  const now = useSampledNow();
  const regionLabel = sandboxRegionLabel(summary);
  return (
    <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-ui-xs">
      <SandboxProvenance summary={summary} />
      <SandboxFact label="Size" testId="sandbox-card-shape" action={null}>
        {formatShape(summary)}
      </SandboxFact>
      {regionLabel === null ? null : (
        <SandboxFact label="Region" testId="sandbox-card-region" action={null}>
          {regionLabel}
        </SandboxFact>
      )}
      <SandboxOtherRate summary={summary} state={state} />
      {props.idleKnown ? (
        <SandboxIdleFacts
          summary={summary}
          state={state}
          frozen={props.frozen}
          summaryStale={props.summaryStale}
          ownerKind={props.ownerKind}
        />
      ) : null}
      <SandboxFact
        label="Last active"
        testId="sandbox-card-last-active"
        action={null}
      >
        {summary.lastActivityAt === null
          ? "No activity reported yet"
          : formatRelativeTimestamp(summary.lastActivityAt, now)}
      </SandboxFact>
      <SandboxSettingsFact summary={summary} state={state} />
      <SandboxSupportReference summary={summary} />
    </dl>
  );
}

/** What the sandbox does when idle and how long it is kept asleep, both changed in one dialog. */
function SandboxIdleFacts(props: {
  readonly summary: SandboxSummary;
  readonly state: HostSandboxState | null;
  readonly frozen: boolean;
  readonly summaryStale: boolean;
  readonly ownerKind: HostScopeSandbox["ownerKind"];
}): ReactNode {
  const { summary, state } = props;
  const canEdit = useMayChangeSandbox(props.ownerKind);
  const offered = sandboxCardIdleSettingsOffered(summary, state, props.frozen);
  const [changing, setChanging] = useState(false);
  // Closed once Change is gone, as the header's dialogs are with their actions.
  if (changing && !(canEdit && offered)) setChanging(false);
  const catalogue = useSandboxCatalogue(true).data ?? null;
  const provider =
    catalogue?.providers.find(
      (p) => p.provider === summary.provider && p.os.includes(summary.os),
    ) ?? null;
  // What a suspend keeps, on every sandbox that suspends when idle: an
  // Automations row is never suspended, a failed agent's sandbox is destroyed,
  // and a setup build's goes with its build.
  const keeps =
    provider === null ||
    summary.kind === "automation" ||
    sandboxCardIdleKind(summary, state) !== "suspends"
      ? null
      : sandboxSuspendKeepsLine(provider.suspendFidelity);
  const asleep = sandboxAsleepLine(summary, state, props.frozen);
  // After a failed refresh the cached day may belong to an earlier rest.
  const destroyedOn = props.summaryStale ? null : sandboxDestroyedOn(summary);
  const change = (when: string): ReactNode =>
    offered ? (
      <SandboxFactAction
        label="Change"
        ariaLabel={`Change ${when}`}
        disabled={!canEdit}
        onClick={() => setChanging(true)}
      />
    ) : null;
  return (
    <>
      <SandboxFact
        label="When idle"
        testId="sandbox-card-idle"
        action={change("when idle")}
      >
        {sandboxIdleLine(summary, state)}
        {keeps === null ? null : ` · ${keeps}`}
      </SandboxFact>
      {asleep === null ? null : (
        <SandboxFact
          label="When asleep"
          testId="sandbox-card-asleep"
          action={change("when asleep")}
        >
          {asleep}
        </SandboxFact>
      )}
      {destroyedOn === null ? null : (
        <SandboxFact
          label="Destroyed on"
          testId="sandbox-card-destroyed-on"
          action={null}
        >
          {destroyedOn}
        </SandboxFact>
      )}
      {changing ? (
        <SandboxIdleSettingsDialog
          sandbox={summary}
          open
          onOpenChange={setChanging}
        />
      ) : null}
    </>
  );
}

/**
 * How many of its settings the sandbox applied, and which, as its own host
 * reports them. Read only while it is awake; at rest only a failed setup is
 * known, from the list.
 */
function SandboxSettingsFact(props: {
  readonly summary: SandboxSummary;
  readonly state: HostSandboxState | null;
}): ReactNode {
  const { summary, setup } = useSetupSummary(
    props.summary,
    useSandboxList(false).isError,
  );
  const awake = props.state === "awake" && setup?.state === "awake";
  const status = useSandboxSettingsStatus(awake ? setup : null, true).data;
  if (!awake) {
    return summary.guestConfigured === false ? (
      <SandboxFact
        label="Settings"
        testId="sandbox-card-settings"
        action={null}
      >
        Didn&apos;t apply
      </SandboxFact>
    ) : null;
  }
  const items = status?.items ?? [];
  const { steps, total } = sandboxSettingsProgress(
    items,
    summary.guestConfigured,
  );
  if (total === 0) return null;
  // The support reference below names a code only for a mapped failure; a
  // settings failure without one is SBX-0520.
  const unnamedFailure =
    (summary.guestConfigured === false || sandboxSettingsFailed(items)) &&
    sandboxSupportReference(summary.failureCode) === null;
  return (
    <SandboxFact label="Settings" testId="sandbox-card-settings" action={null}>
      {`${steps.applied.length} of ${total} applied`}
      <span className="block text-muted-foreground">
        {sandboxSettingsStepsLine(steps)}
        {unnamedFailure ? " Support reference: SBX-0520" : null}
      </span>
    </SandboxFact>
  );
}

function SandboxSupportReference(props: {
  readonly summary: SandboxSummary;
}): ReactNode {
  const reference = sandboxSupportReferenceLine(
    props.summary.failureCode,
    props.summary.id,
  );
  const clipboard = useClipboardCopy({
    resetMs: 2000,
    onSuccess: null,
    onError: () => toast.error("Couldn't copy the support reference."),
  });
  return (
    <SandboxFact
      label="Support reference"
      testId="sandbox-card-support-reference"
      action={
        <SandboxFactAction
          label={clipboard.copied ? "Copied" : "Copy"}
          ariaLabel={undefined}
          disabled={false}
          onClick={() => clipboard.copy(reference)}
        />
      }
    >
      {reference}
    </SandboxFact>
  );
}

/** The header states the current rate; these facts retain the other rate. */
function SandboxOtherRate(props: {
  readonly summary: SandboxSummary;
  readonly state: HostSandboxState | null;
}): ReactNode {
  const price = props.summary.priceMcPerHour;
  if (price === null) return null;
  const state = props.state ?? props.summary.state;
  if (sandboxRateNeedsLedger(state) || state === "destroyed") return null;
  const field = sandboxBilledPriceField(state);
  const resting = field === "suspendedMc" || field === "stoppedMc";
  return (
    <SandboxFact
      label={resting ? "Awake rate" : "Storage rate"}
      testId="sandbox-card-other-rate"
      action={null}
    >
      {resting
        ? awakeHourlyRate(price.awakeMc, price.offer ?? null)
        : hourlyRate(Math.max(price.suspendedMc, price.stoppedMc))}
    </SandboxFact>
  );
}

function SandboxProvenance(props: {
  readonly summary: SandboxSummary;
}): ReactNode {
  const { summary } = props;
  const viewerUserId = useAuthStore((s) => s.contextMetadata?.userId ?? null);
  const configurations = useSandboxConfigurations();
  const startedBy = sandboxStarter({
    summary,
    viewerUserId,
    // Personal only once every team answered: a team row from a server that
    // names no creator is never the viewer's.
    personal:
      configurations.complete &&
      sandboxConfigurationOf(summary, configurations)?.kind === "personal",
  });
  const { createdByTaskId, createdByTaskTitle, createdBy, keptBy } = summary;
  return (
    <>
      {/* The server names the task only to someone who may open it, and an
          older one names it to nobody. */}
      {createdByTaskId === null || createdByTaskTitle === null ? null : (
        <SandboxFact
          label="Created for"
          testId="sandbox-card-created-for"
          action={<OpenTaskAction taskId={createdByTaskId} />}
        >
          {displayTitle(createdByTaskTitle, "epic")}
        </SandboxFact>
      )}
      {startedBy === null ? null : (
        <SandboxFact
          label="Started by"
          testId="sandbox-card-started-by"
          action={null}
        >
          {asWholeValue(startedBy, createdBy)}
        </SandboxFact>
      )}
      {keptBy === null ? null : (
        <SandboxFact
          label="Kept by"
          testId="sandbox-card-kept-by"
          action={null}
        >
          {asWholeValue(sandboxMemberName(keptBy, viewerUserId), keptBy)}
        </SandboxFact>
      )}
    </>
  );
}

/** `You`, `The first shell`: capitalised to stand alone, but a member's name stays as they write it. */
function asWholeValue(who: string, member: SandboxMember | null): string {
  return who === member?.displayName ? who : sentenceCase(who);
}

function OpenTaskAction(props: { readonly taskId: string }): ReactNode {
  const navigate = useNavigate();
  return (
    <SandboxFactAction
      label="Open task"
      ariaLabel={undefined}
      disabled={false}
      onClick={() =>
        navigateToTabIntent(
          navigate,
          openOrFocusEpicIntent({ epicId: props.taskId, focus: undefined }),
          undefined,
        )
      }
    />
  );
}

/**
 * The room line, on a team pod only. A pod row without an environment (a
 * server from before environments) shows none: reading it with no
 * environment would read the person's own Automations host.
 */
function SandboxPodRoom(props: {
  readonly summary: SandboxSummary;
  readonly teamOwned: boolean;
}): ReactNode {
  const { summary } = props;
  if (!props.teamOwned || summary.kind !== "automation") return null;
  if (summary.environmentId === null) return null;
  return (
    <SandboxPodRoomLine
      environmentId={summary.environmentId}
      sandboxId={summary.id}
    />
  );
}

/**
 * A team pod's room for more shells, from its environment's pod list. Every
 * pod card of a team reads the same `GET /automation?environmentId=` (one
 * query per environment), so three pods cost one read.
 */
function SandboxPodRoomLine(props: {
  readonly environmentId: string;
  readonly sandboxId: string;
}): ReactNode {
  const automation = useSandboxAutomation(props.environmentId);
  const pod =
    automation.data?.pods.find((p) => p.sandbox.id === props.sandboxId) ?? null;
  if (pod === null) return null;
  return (
    <p
      className="text-ui-xs text-muted-foreground"
      data-testid="sandbox-card-pod-room"
    >
      {sandboxPodRoomLine(pod.headroom, pod.liveShells)}
    </p>
  );
}

/**
 * When this sandbox stops running, on a row whose kind the control plane is
 * withdrawing. Nothing is broken and nothing is lost yet, so it is a
 * warning: the end is ahead and the person can still move what they want to
 * keep.
 */
function SandboxWithdrawalNotice(props: {
  readonly summary: SandboxSummary;
}): ReactNode {
  const line = sandboxWithdrawalLine(
    props.summary.withdrawalEndsAt,
    props.summary.destroyAt,
  );
  if (line === null) return null;
  return (
    <p
      data-testid="sandbox-card-withdrawal"
      className="rounded-md border border-warning/30 bg-warning/10 px-2 py-1.5 mb-3 text-ui-xs leading-snug wrap-anywhere text-warning-foreground"
    >
      {line}
    </p>
  );
}

function SandboxLowDiskNotice(props: {
  readonly summary: SandboxSummary;
}): ReactNode {
  const line = sandboxLowDiskLine(props.summary);
  if (line === null) return null;
  return (
    <p
      data-testid="sandbox-card-low-disk"
      className="rounded-md border border-warning/30 bg-warning/10 px-2 py-1.5 mb-3 text-ui-xs leading-snug wrap-anywhere text-warning-foreground"
    >
      {line}
    </p>
  );
}

function SandboxGuestConfigFailure(props: {
  readonly summary: SandboxSummary;
}): ReactNode {
  const { summary } = useSetupSummary(
    props.summary,
    useSandboxList(false).isError,
  );
  const failure = sandboxGuestConfigFailure(summary);
  if (failure === null) return null;
  return (
    <p
      data-testid="sandbox-card-guest-config-failure"
      className="rounded-md border border-destructive/30 bg-destructive/5 px-2 py-1.5 mb-3 text-ui-xs leading-snug wrap-anywhere text-destructive"
    >
      {failure}
    </p>
  );
}

/**
 * Rate, today's charge, and the personal ledger as separate rows. A team's
 * sandbox keeps the rate lines and skips the ledger. Every group is a subgrid
 * of one two-column grid, so each label and each value lines up with every
 * other row of the tab.
 */
export function SandboxCostsPanel(props: {
  readonly sandbox: HostScopeSandbox;
}): ReactNode {
  const { summary, frozen, teamOwned } = props.sandbox;
  if (summary === null) {
    return <SandboxDetailsMissing state={props.sandbox.state} />;
  }
  return (
    <div
      className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)] gap-3 text-ui-xs"
      data-testid="sandbox-card-cost"
    >
      <SandboxCostRates
        summary={summary}
        teamOwned={teamOwned}
        ownerKind={props.sandbox.ownerKind}
      />
      {sandboxCardShowsCostView(teamOwned) ? (
        <SandboxCostLedger sandboxId={summary.id} frozen={frozen} />
      ) : null}
    </div>
  );
}

function SandboxCostRates(props: {
  readonly ownerKind: HostScopeSandbox["ownerKind"];
  readonly summary: SandboxSummary;
  readonly teamOwned: boolean;
}): ReactNode {
  if (
    sandboxIsFreePersonalPod(props.summary, props.teamOwned, props.ownerKind)
  ) {
    return (
      <dl className="col-span-full grid grid-cols-subgrid gap-y-1">
        <dt className="text-muted-foreground">Rate</dt>
        <dd>Free</dd>
      </dl>
    );
  }
  const price = props.summary.priceMcPerHour;
  if (price === null) return null;
  const storage = Math.max(price.suspendedMc, price.stoppedMc);
  return (
    <dl className="col-span-full grid grid-cols-subgrid gap-y-1">
      <dt className="text-muted-foreground">Rate</dt>
      <dd>{`${awakeHourlyRate(price.awakeMc, price.offer ?? null)} while awake`}</dd>
      <dt className="text-muted-foreground">Storage rate</dt>
      <dd>{`${hourlyRate(storage)} while suspended or stopped`}</dd>
    </dl>
  );
}

function SandboxCostLedger(props: {
  readonly sandboxId: string;
  readonly frozen: boolean;
}): ReactNode {
  // Also mounted by the host list's banner; the hook elects one owner, so a
  // change is still one invalidation (and a phone, which shows the tab
  // without the banner, still refreshes).
  useRefreshSandboxCosts();
  const costs = useSandboxCosts();
  const now = useSampledNow();
  const user = useAuthUser().data ?? null;
  const warning = useSandboxRunwayWarning();
  const cost =
    costs.data?.sandboxes.find((item) => item.sandboxId === props.sandboxId) ??
    null;
  const balanceMc = sandboxBalanceMc(user);
  const burn = costs.data?.awakeBurnMillicreditsPerHour ?? null;
  const keptFilesMc = sandboxKeptFilesMc(cost, props.frozen);
  return (
    <>
      <dl className="col-span-full grid grid-cols-subgrid gap-y-1">
        <SandboxLedgerRow
          label="Today"
          testId="sandbox-card-cost-today"
          value={
            cost === null
              ? null
              : formatSandboxCost(sandboxCostTodayMc(cost, now))
          }
          failed={costs.isError}
        />
        <SandboxLedgerRow
          label="Charged"
          testId="sandbox-card-cost-charged"
          value={cost === null ? null : chargedSince(cost)}
          failed={costs.isError}
        />
        <SandboxLedgerRow
          label="Compute"
          testId={undefined}
          value={
            cost === null
              ? null
              : formatSandboxCost(cost.charged.computeMillicredits)
          }
          failed={costs.isError}
        />
        <SandboxLedgerRow
          label="Storage"
          testId={undefined}
          value={
            cost === null
              ? null
              : formatSandboxCost(cost.charged.storageMillicredits)
          }
          failed={costs.isError}
        />
        {keptFilesMc === null ? null : (
          <SandboxLedgerRow
            label={SANDBOX_KEPT_FILES_LABEL}
            testId="sandbox-card-kept-files"
            value={formatSandboxChargeRoundedUp(keptFilesMc)}
            failed={false}
          />
        )}
        <SandboxLedgerRow
          label="Pending"
          testId={undefined}
          value={
            cost === null ? null : formatSandboxCost(cost.pendingMillicredits)
          }
          failed={costs.isError}
        />
        <dt className="text-muted-foreground">Balance</dt>
        <dd data-testid="sandbox-card-balance">
          {formatBalance(balanceMc, burn, props.frozen)}
        </dd>
      </dl>
      {/* An empty grid item would still take a row and its gap. */}
      {warning.kind === "none" ? null : (
        <div className="col-span-full">
          <SandboxRunwayWarningLine warning={warning} />
        </div>
      )}
    </>
  );
}

function chargedSince(cost: SandboxCost): string {
  const charged =
    cost.charged.computeMillicredits + cost.charged.storageMillicredits;
  return `${formatSandboxCost(charged)} since ${formatSandboxDay(cost.charged.sinceCreatedAt)}`;
}

function SandboxLedgerRow(props: {
  readonly label: string;
  readonly value: string | null;
  readonly failed: boolean;
  readonly testId: string | undefined;
}): ReactNode {
  return (
    <>
      <dt className="text-muted-foreground">{props.label}</dt>
      <dd data-testid={props.testId}>
        {props.value ?? (props.failed ? "Couldn't load the cost" : "Loading…")}
      </dd>
    </>
  );
}

/** Grants and readiness remain visible together, including while routes are unavailable. */
function SandboxSecretsSection(props: {
  readonly summary: SandboxSummary;
  readonly state: HostSandboxState | null;
  readonly frozen: boolean;
  readonly hostState: HostHealthState;
  readonly teamOwned: boolean;
}): ReactNode {
  const { summary } = props;
  const grants = useSandboxGrants(summary.environmentId, summary.hostId);
  const routes = sandboxHostVouches(props.hostState) ? summary.routes : null;
  const readiness = sandboxSecretsReadiness(
    props.state,
    props.frozen,
    summary,
    props.hostState,
  );
  // Query retains the last success on error. A previous list can include
  // private names removed without a change to the grant set's version.
  const grantsSummary = grants.data ?? null;
  const github = sandboxGitHubReadLines(
    grantsSummary?.github ?? null,
    grants.isError,
    grants.fetchStatus === "paused",
  );
  if (summary.phase === null && grantsSummary === null) return null;
  const configurationId = props.teamOwned
    ? summary.environmentId
    : PERSONAL_CONFIGURATION_ID;
  return (
    <>
      <section
        className="flex min-w-0 flex-col gap-2 text-ui-xs wrap-anywhere"
        aria-label="Secrets"
        data-testid="sandbox-card-secrets"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="font-medium">Secrets</h3>
          {configurationId === null ? null : (
            <Button
              type="button"
              variant="link"
              size="sm"
              onClick={() =>
                openEnvironmentPage({ configurationId, pageId: "secrets" })
              }
            >
              Manage
            </Button>
          )}
        </div>
        {grantsSummary === null && grants.isError ? (
          <div className="flex flex-wrap items-center gap-2">
            <p>Couldn't load this sandbox's secrets</p>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={grants.isFetching}
              onClick={() => void grants.refetch()}
            >
              Retry
            </Button>
          </div>
        ) : null}
        <SandboxGrantsList
          github={github}
          summary={grantsSummary}
          routes={routes}
          readiness={readiness}
        />
      </section>
      {summary.phase === null ? null : (
        <SandboxNetworkEvents
          key={JSON.stringify([summary.environmentId, summary.hostId])}
          ready={
            sandboxHostVouches(props.hostState) && summary.phase === "ready"
          }
          grants={grants}
          hostId={summary.hostId}
          awake={props.state === "awake" && !props.frozen}
          routeAddresses={sandboxRouteAddresses(grantsSummary)}
        />
      )}
    </>
  );
}

function SandboxGrantsList(props: {
  readonly github: readonly string[];
  readonly summary: SandboxGrantsSummary | null;
  readonly readiness: SandboxSecretsReadiness | null;
  readonly routes: SandboxSummary["routes"];
}): ReactNode {
  const views =
    props.summary === null
      ? []
      : sandboxGrantViews(props.summary, props.routes);
  const { github } = props;
  return (
    <div
      className="flex min-w-0 flex-col gap-2"
      data-testid="sandbox-card-grants"
    >
      {props.summary !== null && sandboxHasBrokeredGrant(props.summary) ? (
        <p
          className="text-muted-foreground"
          data-testid="sandbox-card-stand-in"
        >
          {SANDBOX_STAND_IN_CLAUSE}
        </p>
      ) : null}
      {props.readiness === null ? null : (
        <p
          data-testid="sandbox-card-secrets-readiness"
          data-tone={props.readiness.tone}
          className={cn(
            "wrap-anywhere",
            props.readiness.tone === "ready" && "text-success-foreground",
            props.readiness.tone === "pending" && "text-muted-foreground",
            props.readiness.tone === "degraded" && "text-warning-foreground",
          )}
        >
          {props.readiness.text}
        </p>
      )}
      {props.summary !== null && views.length === 0 ? (
        <p className="text-muted-foreground">
          No secrets are granted to this sandbox.
        </p>
      ) : (
        <ul className="flex min-w-0 flex-col gap-2">
          {views.map((view) => (
            <SandboxGrantRow key={view.secretName} view={view} />
          ))}
        </ul>
      )}
      {github.length === 0 ? null : (
        <div
          className="wrap-anywhere text-muted-foreground"
          data-testid="sandbox-card-github"
        >
          <ul>
            {github.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

function SandboxGrantRow(props: {
  readonly view: SandboxGrantView;
}): ReactNode {
  const { view } = props;
  return (
    <li
      className="text-ui-xs leading-snug break-words"
      data-testid="sandbox-card-grant"
    >
      <p>
        <span className="font-medium">{view.secretName}</span>
        <span className="text-muted-foreground">
          {" · "}
          {view.modeLine}
        </span>
        {view.via === null ? null : (
          <span className="text-muted-foreground">
            {" · "}
            {view.via}
          </span>
        )}
        {view.source === null ? null : (
          <span className="text-muted-foreground">
            {" · "}
            {view.source}
          </span>
        )}
      </p>
      {view.routes.length === 0 ? null : (
        <ul className="flex flex-col pl-3">
          {view.routes.map((route) => (
            <li
              key={route.route}
              data-testid="sandbox-card-grant-route"
              data-readiness={route.readiness ?? "unknown"}
            >
              <span>{route.address}</span>
              {route.readinessText === null ? null : (
                <span
                  className={cn(
                    route.readiness === "ready" && "text-success-foreground",
                    route.readiness === "pending" && "text-muted-foreground",
                    route.readiness === "unavailable" &&
                      "text-warning-foreground",
                  )}
                >
                  {" · "}
                  {route.readinessText}
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
      {view.rotation === null ? null : (
        <p
          className={cn(
            "pl-3",
            view.rotation.tone === "success" && "text-success-foreground",
            view.rotation.tone === "warning" && "text-warning-foreground",
            view.rotation.tone === "muted" && "text-muted-foreground",
          )}
          data-testid="sandbox-card-grant-rotation"
        >
          {view.rotation.text}
        </p>
      )}
    </li>
  );
}

function samePolicyBinding(
  a: SandboxPolicyTarget,
  b: SandboxPolicyTarget,
): boolean {
  return (
    a.registrationGen === b.registrationGen &&
    a.bindingGeneration === b.bindingGeneration &&
    a.sharingGeneration === b.sharingGeneration
  );
}

function usableGrants(
  grants: UseQueryResult<SandboxGrantsSummary | null>,
  renewing: boolean,
): boolean {
  return (
    grants.isEnabled &&
    grants.isSuccess &&
    (grants.fetchStatus === "idle" ||
      (renewing && grants.fetchStatus === "fetching"))
  );
}

function usePolicyStatus(
  applied: SandboxPolicyObservation | null,
  grants: UseQueryResult<SandboxGrantsSummary | null>,
): "applied" | "pending" | "unconfirmed" {
  const { refetch, isEnabled } = grants;
  // Even with cancelRefetch, TanStack can join an in-flight first read.
  // Drain it before starting the read for this observation. Do not cancel
  // the effect as the query goes through fetching, error and retry states.
  const firstInFlight = useEffectEvent(
    () => grants.data === undefined && grants.fetchStatus !== "idle",
  );
  const [checked, setChecked] = useState<SandboxPolicyObservation | null>(null);
  useEffect(() => {
    if (!isEnabled || !applied?.isFresh()) return;
    let live = true;
    const check = async () => {
      if (firstInFlight()) await refetch({ cancelRefetch: false });
      if (!live || !applied.isFresh()) return;
      await refetch({ cancelRefetch: true });
    };
    // Any successful focus or retry read after this point also began
    // after the observation. Compare the current tuple on every render.
    void check().then(
      () => {
        if (live && applied.isFresh()) setChecked(applied);
      },
      () => {
        if (live) setChecked(null);
      },
    );
    return () => {
      live = false;
    };
  }, [applied, isEnabled, refetch]);
  // During an identical renewal, the prior independently checked pair can
  // remain visible only through its own deadline, even if the new GET stalls.
  useEffect(() => {
    if (!checked || checked === applied || !checked.isFresh()) return;
    const timer = window.setTimeout(
      () => {
        setChecked((prior) => (prior === checked ? null : prior));
      },
      Math.max(0, checked.remainingMs()),
    );
    return () => window.clearTimeout(timer);
  }, [applied, checked]);
  const target = grants.data?.policyTarget;
  if (
    !target ||
    !applied?.isFresh() ||
    !checked ||
    !checked.isFresh() ||
    checked.policyRevision !== applied.policyRevision ||
    !samePolicyBinding(checked, applied) ||
    !usableGrants(grants, checked !== applied) ||
    !samePolicyBinding(applied, target) ||
    applied.policyRevision > target.policyRevision
  )
    return "unconfirmed";
  return applied.policyRevision === target.policyRevision
    ? "applied"
    : "pending";
}

function SandboxNetworkEvents(props: {
  readonly ready: boolean;
  readonly grants: UseQueryResult<SandboxGrantsSummary | null>;
  readonly hostId: string;
  readonly awake: boolean;
  readonly routeAddresses: ReadonlyMap<string, string>;
}): ReactNode {
  const { events, applied } = useSandboxEgressEvents(
    props.awake ? props.hostId : null,
  );
  const status = usePolicyStatus(props.ready ? applied : null, props.grants);
  const lines = sandboxCardEgressEventLines(events);
  let policyLabel = "Unconfirmed";
  if (status === "applied" && applied)
    policyLabel = `Last confirmed revision ${applied.policyRevision}`;
  else if (status === "pending" && props.grants.data?.policyTarget)
    policyLabel = `Waiting for revision ${props.grants.data.policyTarget.policyRevision}`;
  const policy = props.awake ? (
    <p className="text-ui-xs" data-policy-state={status}>
      Network policy · {policyLabel}
    </p>
  ) : null;
  if (lines.length === 0) return policy;
  const recent = (
    <section
      className="min-w-0 border-t border-border/50 pt-3 text-ui-xs"
      aria-label="Recent network events"
      data-testid="sandbox-card-egress-events"
    >
      <h3 className="font-medium">Recent network events</h3>
      <ul className="mt-3 flex flex-col gap-2">
        {lines.map((line) => (
          <SandboxEgressEventRow
            key={line.id}
            line={line}
            address={
              line.route === null
                ? null
                : (props.routeAddresses.get(line.route) ?? null)
            }
          />
        ))}
      </ul>
    </section>
  );
  return (
    <>
      {policy}
      {recent}
    </>
  );
}

function SandboxEgressEventRow(props: {
  readonly line: SandboxEgressEventLine;
  /** Where the event's route leads, when the grants summary names it. */
  readonly address: string | null;
}): ReactNode {
  const { line } = props;
  const now = useSampledNow();
  return (
    <li
      data-testid="sandbox-card-egress-event"
      data-tone={line.tone}
      className={cn(
        "rounded-md border px-2 py-1.5 mb-3 text-ui-xs leading-snug wrap-anywhere",
        line.tone === "notice"
          ? "border-border/60 text-muted-foreground"
          : "border-warning/30 bg-warning/10 text-warning-foreground",
      )}
    >
      <p className="font-medium">{line.headline}</p>
      <p>{line.description}</p>
      <p className="text-muted-foreground">
        {props.address === null ? null : `${props.address} · `}
        {formatRelativeTimestamp(line.at, now)}
        {line.reportedBySandbox ? " · reported by the sandbox" : null}
      </p>
    </li>
  );
}

/**
 * Re-applies the sandbox's setup (trust files, host aliases, environment, git)
 * and refetches it. Offered only on a host that serves the verb.
 */
function SandboxRepairAction(props: {
  readonly hostId: string;
  readonly guestConfigured: boolean | null | undefined;
}): ReactNode {
  const supported = useHostSupportsMethod(
    props.hostId,
    "host.sandbox.repairGuestConfiguration",
  );
  const repair = useSandboxRepairGuestConfiguration();
  const list = useSandboxList();
  if (!supported || props.guestConfigured !== false) return null;
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button
        type="button"
        variant="default"
        size="sm"
        disabled={repair.isPending}
        data-testid="sandbox-card-repair"
        onClick={() => {
          repair.mutate(
            {},
            {
              onSuccess: (result) => {
                if (result.guestConfigured) {
                  toast.success("Sandbox setup repaired");
                } else {
                  toast.warning(
                    `Sandbox setup is still failing. ${sandboxGuestConfigFailureReason(result.guestConfigFailureReason)}`,
                  );
                }
                void list.refetch();
              },
            },
          );
        }}
      >
        {repair.isPending ? (
          <AgentSpinningDots
            className={undefined}
            testId="sandbox-card-repair-spinner"
            variant={undefined}
          />
        ) : null}
        Repair setup
      </Button>
    </div>
  );
}

/** Shares the sandbox verbs with the host's single menu; dialogs outlive it. */
export function SandboxHeaderActions(props: {
  readonly hostName: string;
  readonly sandbox: HostScopeSandbox;
  readonly onDestroyed: (() => void) | null;
  readonly renderActions:
    | ((primary: ReactNode, menuItems: ReactNode) => ReactNode)
    | null;
}): ReactNode {
  const summary = props.sandbox.summary;
  if (summary === null) return props.renderActions?.(null, null) ?? null;
  if (sandboxCapacityWait(summary) !== null) {
    const wait = <SandboxCapacityWait summary={summary} />;
    const menuItems = <SandboxCopyDiagnosticsItem summary={summary} />;
    return props.renderActions === null ? (
      <SandboxOwnActions
        hostName={props.hostName}
        primary={wait}
        menuItems={menuItems}
      />
    ) : (
      props.renderActions(wait, menuItems)
    );
  }
  return (
    <SandboxHeaderActionSet
      key={summary.id}
      summary={summary}
      sandbox={props.sandbox}
      onDestroyed={props.onDestroyed}
      renderActions={props.renderActions}
      hostName={props.hostName}
    />
  );
}

/** The actions with a menu of their own, where the host offers none to share. */
function SandboxOwnActions(props: {
  readonly hostName: string;
  readonly primary: ReactNode;
  readonly menuItems: ReactNode;
}): ReactNode {
  return (
    <div className="flex max-w-full flex-wrap items-center gap-2">
      {props.primary}
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            size="icon-sm"
            variant="ghost"
            aria-label={`More actions for ${props.hostName}`}
          >
            <MoreHorizontal className="size-4" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-max">
          {props.menuItems}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}

function headerPendingVerb(
  pendingVerb: SandboxRowVerb | null,
  actions: readonly SandboxCardAction[],
): SandboxRowVerb | null {
  return pendingVerb === "resume" && !actions.includes("resume")
    ? null
    : pendingVerb;
}

function buildSandboxPrimaryControl(input: {
  readonly repair: boolean;
  readonly summary: SandboxSummary;
  readonly primary: SandboxRowVerb | null;
  readonly pendingVerb: SandboxRowVerb | null;
  readonly visiblePendingVerb: SandboxRowVerb | null;
  readonly onRun: (action: SandboxCardAction) => void;
}): ReactNode {
  if (input.repair) {
    return (
      <SandboxRepairAction
        hostId={input.summary.hostId}
        guestConfigured={input.summary.guestConfigured}
      />
    );
  }
  const { primary } = input;
  if (primary === null) return null;
  const isPending = input.visiblePendingVerb === primary;
  return (
    <Button
      type="button"
      size="sm"
      disabled={input.pendingVerb !== null}
      data-testid={`sandbox-card-${primary}`}
      onClick={() => input.onRun(primary)}
    >
      {isPending ? (
        <AgentSpinningDots
          className={undefined}
          testId={undefined}
          variant={undefined}
        />
      ) : null}
      {isPending ? (
        <span role="status">{sandboxVerbPendingLine(primary)}</span>
      ) : (
        SANDBOX_CARD_ACTION_LABEL[primary]
      )}
    </Button>
  );
}

function buildSandboxMenuItems(input: {
  readonly summary: SandboxSummary;
  readonly actions: readonly SandboxCardAction[];
  readonly primary: SandboxRowVerb | null;
  readonly keepOffered: boolean;
  readonly mayKeep: boolean;
  readonly pendingVerb: SandboxRowVerb | null;
  readonly onKeep: () => void;
  readonly onRun: (action: SandboxCardAction) => void;
}): ReactNode {
  const { summary, pendingVerb } = input;
  const item = (action: SandboxCardAction): ReactNode => (
    <DropdownMenuItem
      key={action}
      variant={action === "destroy" ? "destructive" : "default"}
      disabled={
        action === "destroy" ? pendingVerb === "destroy" : pendingVerb !== null
      }
      data-testid={`sandbox-card-${action}`}
      onSelect={() => input.onRun(action)}
    >
      {SANDBOX_CARD_ACTION_LABEL[action]}
    </DropdownMenuItem>
  );
  return (
    <>
      {input.keepOffered ? (
        <DropdownMenuItem
          disabled={!input.mayKeep || pendingVerb !== null}
          data-testid="sandbox-card-keep"
          onSelect={input.onKeep}
        >
          {KEEP_THIS_SANDBOX}
        </DropdownMenuItem>
      ) : null}
      {input.actions
        .filter((action) => action !== input.primary && action !== "destroy")
        .map(item)}
      <SandboxCopyDiagnosticsItem summary={summary} />
      {input.actions.includes("destroy") ? item("destroy") : null}
    </>
  );
}

/** Mounts with the open menu, so the ledger is read only then; the copy waits for that read. */
function SandboxCopyDiagnosticsItem(props: {
  readonly summary: SandboxSummary;
}): ReactNode {
  const { diagnostics, ledgerLoading } = useSandboxDetails(props.summary);
  const clipboard = useClipboardCopy({
    resetMs: 0,
    onSuccess: () => toast.success("Diagnostics copied"),
    onError: () => toast.error("Couldn't copy the diagnostics."),
  });
  return (
    <DropdownMenuItem
      disabled={ledgerLoading}
      data-testid="sandbox-card-copy-diagnostics"
      onSelect={() => clipboard.copy(diagnostics())}
    >
      Copy diagnostics
    </DropdownMenuItem>
  );
}

type HeaderDialog = "keep" | "stop" | "destroy";

/**
 * The header's open confirmation. It closes once the header stops offering
 * what it confirms, as the Settings row's does. Cleared during render, not
 * masked, so an action that comes back never reopens it.
 */
function useHeaderDialog(
  offers: (dialog: HeaderDialog) => boolean,
): readonly [HeaderDialog | null, (dialog: HeaderDialog | null) => void] {
  const [dialog, setDialog] = useState<HeaderDialog | null>(null);
  if (dialog !== null && !offers(dialog)) setDialog(null);
  return [dialog, setDialog];
}

function SandboxHeaderActionSet(props: {
  readonly summary: SandboxSummary;
  readonly sandbox: HostScopeSandbox;
  readonly hostName: string;
  readonly onDestroyed: (() => void) | null;
  readonly renderActions:
    | ((primary: ReactNode, menuItems: ReactNode) => ReactNode)
    | null;
}): ReactNode {
  const { sandbox } = props;
  const { summary } = useSetupSummary(
    props.summary,
    useSandboxList(false).isError,
  );
  const mayKeep = useMayChangeSandbox(sandbox.ownerKind);
  const mounted = useLiveFlag(true);
  const actions = sandboxCardActions(
    sandbox.state,
    sandbox.frozen,
    summary.kind,
    sandbox.teamOwned,
  );
  const operation = sandboxOperationShown(
    summary.kind,
    useSandboxOperation(summary.id),
    (action) => actions.includes(action),
  );
  const pendingVerb = operation?.kind === "pending" ? operation.verb : null;
  const visiblePendingVerb = headerPendingVerb(pendingVerb, actions);
  const verb = useSandboxVerb(summary);
  const destroy = useSandboxDestroy(summary);
  const keepOffered = sandboxCardKeepOffered(
    summary,
    sandbox.state,
    sandbox.frozen,
  );
  const [dialog, setDialog] = useHeaderDialog((confirmed) =>
    confirmed === "keep" ? keepOffered && mayKeep : actions.includes(confirmed),
  );
  const repairSupported = useHostSupportsMethod(
    summary.hostId,
    "host.sandbox.repairGuestConfiguration",
  );
  const repair = sandboxHeaderNeedsRepair(
    summary,
    sandbox.state,
    sandbox.frozen,
    repairSupported,
  );
  const primary = repair ? null : sandboxHeaderPrimaryAction(actions);
  const run = (action: SandboxCardAction): void => {
    // A pod's Stop ends its running shells, so it asks first.
    if (
      action === "destroy" ||
      (action === "stop" && summary.kind === "automation")
    ) {
      setDialog(action);
      return;
    }
    verb.mutate(action, {
      onSuccess: (outcome) =>
        toastSandboxVerbOutcome(action, outcome, summary.displayName),
    });
  };
  const primaryControl = buildSandboxPrimaryControl({
    repair,
    summary,
    primary,
    pendingVerb,
    visiblePendingVerb,
    onRun: run,
  });
  const menuItems = buildSandboxMenuItems({
    summary,
    actions,
    primary,
    keepOffered,
    mayKeep,
    pendingVerb,
    onKeep: () => setDialog("keep"),
    onRun: run,
  });
  return (
    <>
      {props.renderActions === null ? (
        <SandboxOwnActions
          hostName={props.hostName}
          primary={primaryControl}
          menuItems={menuItems}
        />
      ) : (
        props.renderActions(primaryControl, menuItems)
      )}
      {visiblePendingVerb !== null && visiblePendingVerb !== primary ? (
        <span role="status" className="text-ui-xs">
          {sandboxVerbPendingLine(visiblePendingVerb)}
        </span>
      ) : null}
      <SandboxOperationFailure
        suspendTarget={suspendTarget(summary, actions.includes("suspend"))}
        sandboxId={summary.id}
        name={summary.displayName}
        hostId={summary.hostId}
        operation={operation}
        busy={pendingVerb !== null}
        onDetails={null}
        onRetry={(pressed) => {
          if (!mounted()) return;
          const confirmation = sandboxRetryConfirmation(summary.kind, pressed);
          if (confirmation !== null) setDialog(confirmation);
          else if (pressed === "destroy")
            destroy.mutate(
              operation?.kind === "failed"
                ? operation.destroyRequest
                : undefined,
              {
                onSuccess: (gone) => {
                  if (gone) props.onDestroyed?.();
                },
              },
            );
          else
            verb.mutate(pressed, {
              onSuccess: (outcome) =>
                toastSandboxVerbOutcome(pressed, outcome, summary.displayName),
            });
        }}
      />
      {dialog === "keep" ? (
        <SandboxKeepDialog
          sandbox={summary}
          open
          onOpenChange={(open) => setDialog(open ? "keep" : null)}
        />
      ) : null}
      {dialog === "stop" ? (
        <SandboxStopDialog
          sandbox={summary}
          name={summary.displayName}
          open
          onOpenChange={(open) => setDialog(open ? "stop" : null)}
        />
      ) : null}
      <SandboxDestroyDialog
        sandbox={summary}
        name={summary.displayName}
        hostState={sandbox.registryState}
        open={dialog === "destroy"}
        onOpenChange={(open) => setDialog(open ? "destroy" : null)}
        onDestroyed={props.onDestroyed}
      />
    </>
  );
}

/**
 * `2 vCPU · 4 GB memory · 20 GB disk`; a size that grows, `2 vCPU · 4 GB,
 * grows to 16 vCPU · 64 GB · 50 GB disk`.
 */
function formatShape(summary: SandboxSummary): string {
  const { cpus, memoryMb, diskMb } = summary;
  const size =
    summary.grows === undefined
      ? `${cpus} vCPU · ${formatMemory(memoryMb)} memory`
      : sandboxSizeLabel(cpus, memoryMb, summary.grows);
  return diskMb > 0 ? `${size} · ${formatMemory(diskMb)} disk` : size;
}

/**
 * The balance line: the credits sandboxes are charged against and how long
 * they cover the account's awake burn, in the warnings' own words. A frozen
 * card's state line already says what wakes it, so it gets the figure alone.
 */
function formatBalance(
  balanceMc: number | null,
  burnMcPerHour: number | null,
  frozen: boolean,
): string {
  if (balanceMc === null) return "Loading…";
  const balance = formatSandboxDollars(balanceMc);
  if (frozen || burnMcPerHour === null) return balance;
  const minutes = sandboxRunwayMinutes(balanceMc, burnMcPerHour);
  return minutes === null
    ? balance
    : `${balance}, about ${formatRunway(minutes)} at your current burn`;
}
