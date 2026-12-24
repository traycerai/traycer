import { SandboxWakeOffer } from "@/components/sandboxes/sandbox-wake-offer";
import {
  useSandboxWakeGuard,
  type SandboxWakeGuard,
} from "@/hooks/sandboxes/use-sandbox-wake-guard";
import { useSetupSummary } from "@/hooks/sandboxes/use-sandbox-setup-summary";
import { sandboxCapacityWait } from "@traycer-clients/shared/host-client/sandbox-control";
import { SandboxSessionNotice } from "@/components/hosts/sandbox-session-notice";
import { useEffect, useEffectEvent, useState, type ReactNode } from "react";
import type { SandboxPolicyTarget } from "@traycer/protocol/host/sandbox-egress";
import type { UseQueryResult } from "@tanstack/react-query";
import {
  sandboxConfigurationOf,
  useSandboxConfigurations,
} from "@/hooks/sandboxes/use-sandbox-configurations";
import { toast } from "sonner";
import type { SandboxGrantsSummary } from "@traycer/protocol/host/sandbox-secrets";
import type { HostSandboxState } from "@traycer/protocol/host/host-status";
import type {
  SandboxCost,
  SandboxSummary,
} from "@traycer/protocol/host/sandbox-control";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { HoverCard } from "@/components/ui/hover-card";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { SandboxRunwayWarningLine } from "@/components/hosts/sandbox-balance-banner";
import {
  SandboxDestroyDialog,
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
  sandboxCreatorName,
  sandboxGuestConfigFailure,
  sandboxGuestConfigFailureReason,
  sandboxLowDiskLine,
  sandboxHostVouches,
  sandboxCardRestingRetentionLine,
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
import { useSandboxRunwayWarning } from "@/hooks/sandboxes/use-sandbox-runway-warning";
import { useSandboxVerb } from "@/hooks/sandboxes/use-sandbox-verb-mutation";
import {
  sandboxOperationShown,
  sandboxRetryConfirmation,
  suspendTarget,
  type SandboxRowVerb,
  useSandboxOperation,
} from "@/hooks/sandboxes/use-sandbox-operation";
import { formatRelativeTimestamp, useSampledNow } from "@/lib/relative-time";
import {
  sandboxRegionLabel,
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
  SANDBOX_KEPT_FILES_LABEL,
  sandboxSizeLabel,
  sandboxVerbPendingLine,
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
import { cn } from "@/lib/utils";
import { Info, MoreHorizontal } from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { openEnvironmentPage } from "@/components/settings/environment/open-environment-page";
import { PERSONAL_CONFIGURATION_ID } from "@/lib/settings-environment-pages";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  useCanEditConfiguration,
  useCanEditConfigurationNow,
} from "@/components/settings/environment/configuration-source";

/**
 * Size, region, idle policy, last active, and the room line. Grants and the
 * ledger stay on their own tabs. A missing summary is the same missing state
 * the facts group shows.
 */
export function SandboxInstallationGroup(props: {
  readonly sandbox: HostScopeSandbox;
}): ReactNode {
  const { summary, state, frozen, teamOwned } = props.sandbox;
  const viewerUserId = useAuthStore((s) => s.contextMetadata?.userId ?? null);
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
            teamOwned={teamOwned}
            state={state}
            viewerUserId={viewerUserId}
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

function SandboxFacts(props: {
  readonly summary: SandboxSummary;
  readonly frozen: boolean;
  readonly idleKnown: boolean;
  readonly summaryStale: boolean;
  readonly teamOwned: boolean;
  readonly state: HostSandboxState | null;
  readonly viewerUserId: string | null;
}): ReactNode {
  const { summary } = props;
  const now = useSampledNow();
  const catalogue = useSandboxCatalogue(true).data ?? null;
  const provider =
    catalogue?.providers.find(
      (p) => p.provider === summary.provider && p.os.includes(summary.os),
    ) ?? null;
  const keeps =
    provider === null
      ? null
      : sandboxSuspendKeepsLine(provider.suspendFidelity);
  const regionLabel = sandboxRegionLabel(summary);
  const restingRetention = sandboxCardRestingRetentionLine(
    summary,
    props.state,
    props.frozen,
    props.summaryStale,
  );
  return (
    <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-ui-xs">
      <dt className="text-muted-foreground">Size</dt>
      <dd data-testid="sandbox-card-shape">{formatShape(summary)}</dd>
      {regionLabel === null ? null : (
        <>
          <dt className="text-muted-foreground">Region</dt>
          <dd data-testid="sandbox-card-region">{regionLabel}</dd>
        </>
      )}
      <SandboxOtherRate summary={summary} state={props.state} />
      {props.idleKnown ? (
        <>
          <dt className="text-muted-foreground">Idle policy</dt>
          <dd className="min-w-0 wrap-anywhere" data-testid="sandbox-card-idle">
            {sandboxIdleLine(summary, props.state)}
            {/* What a suspend keeps, on every sandbox that suspends when idle: an
            Automations row is never suspended, a failed agent's sandbox is
            destroyed, and a setup build's goes with its build. */}
            {keeps === null ||
            sandboxCardIdleKind(summary, props.state) !== "suspends" ||
            summary.kind === "automation"
              ? null
              : ` · ${keeps}`}
            {restingRetention === null ? null : (
              <SandboxRestingRetentionInfo line={restingRetention} />
            )}
          </dd>
        </>
      ) : null}
      <dt className="text-muted-foreground">Last active</dt>
      <dd data-testid="sandbox-card-last-active">
        {summary.lastActivityAt === null
          ? "No activity reported yet"
          : formatRelativeTimestamp(summary.lastActivityAt, now)}
      </dd>
      <SandboxProvenance
        summary={summary}
        teamOwned={props.teamOwned}
        viewerUserId={props.viewerUserId}
      />
    </dl>
  );
}

/** Resting removal policy shown on hover, keyboard focus, or tap without inline date clutter. */
function SandboxRestingRetentionInfo(props: {
  readonly line: string;
}): ReactNode {
  const [popoverOpen, setPopoverOpen] = useState(false);
  const content = <div className="px-3 py-1.5 text-ui-xs">{props.line}</div>;
  return (
    <Popover open={popoverOpen} onOpenChange={setPopoverOpen}>
      <HoverCard
        trigger={
          <PopoverTrigger asChild>
            <button
              type="button"
              aria-label="Removal policy"
              data-testid="sandbox-card-idle-retention-trigger"
              className="ml-1 inline-flex size-4 shrink-0 items-center justify-center rounded-sm align-text-bottom text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
            >
              <Info className="size-3.5" aria-hidden="true" />
            </button>
          </PopoverTrigger>
        }
        content={content}
        appearance="tooltip"
        semantics={{ role: "tooltip" }}
        enabled={!popoverOpen}
        open={null}
        onOpenChange={null}
        side="top"
        align="center"
        sideOffset={4}
        testId={null}
        className={null}
      />
      <PopoverContent
        appearance="tooltip"
        layout="bare"
        side="top"
        align="center"
        className="w-auto"
      >
        {content}
      </PopoverContent>
    </Popover>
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
    <>
      <dt className="text-muted-foreground">
        {resting ? "Awake rate" : "Storage rate"}
      </dt>
      <dd data-testid="sandbox-card-other-rate">
        {resting
          ? awakeHourlyRate(price.awakeMc, price.offer ?? null)
          : hourlyRate(Math.max(price.suspendedMc, price.stoppedMc))}
      </dd>
    </>
  );
}

function SandboxProvenance(props: {
  readonly summary: SandboxSummary;
  readonly teamOwned: boolean;
  readonly viewerUserId: string | null;
}): ReactNode {
  const { summary } = props;
  // A team row's creator; a personal row is the viewer's own.
  const creator = props.teamOwned
    ? sandboxCreatorName(summary, props.viewerUserId)
    : null;
  return (
    <>
      {summary.burst ? (
        <>
          <dt className="text-muted-foreground">Created by</dt>
          <dd>An agent, for one task</dd>
        </>
      ) : null}
      {creator === null || summary.burst ? null : (
        <>
          <dt className="text-muted-foreground">Created by</dt>
          <dd data-testid="sandbox-card-creator">{creator}</dd>
        </>
      )}
    </>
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
  const canEdit = useCanEditConfiguration();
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
        disabled={!canEdit || repair.isPending}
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
    | ((
        primary: ReactNode,
        menuItems: ReactNode,
        destructiveItems: ReactNode,
      ) => ReactNode)
    | null;
}): ReactNode {
  const summary = props.sandbox.summary;
  if (summary === null) return props.renderActions?.(null, null, null) ?? null;
  if (sandboxCapacityWait(summary) !== null) {
    const wait = <SandboxCapacityWait summary={summary} />;
    return props.renderActions === null
      ? wait
      : props.renderActions(wait, null, null);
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
  readonly canEdit: boolean;
  readonly pendingVerb: SandboxRowVerb | null;
  readonly visiblePendingVerb: SandboxRowVerb | null;
  readonly guard: SandboxWakeGuard;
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
  const wakes = primary === "resume" || primary === "start";
  return (
    <Button
      type="button"
      size="sm"
      disabled={!input.canEdit || input.pendingVerb !== null}
      data-testid={`sandbox-card-${primary}`}
      {...(wakes ? input.guard.presses : {})}
      onClick={() => {
        if (!wakes || input.guard.admits()) input.onRun(primary);
      }}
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
  readonly actions: readonly SandboxCardAction[];
  readonly primary: SandboxRowVerb | null;
  readonly canEdit: boolean;
  readonly pendingVerb: SandboxRowVerb | null;
  readonly onRun: (action: SandboxCardAction) => void;
}): ReactNode {
  return input.actions
    .filter((action) => action !== input.primary)
    .map((action) => {
      const busy =
        action === "destroy"
          ? input.pendingVerb === "destroy"
          : input.pendingVerb !== null;
      return (
        <DropdownMenuItem
          key={action}
          variant={action === "destroy" ? "destructive" : "default"}
          disabled={!input.canEdit || busy}
          data-testid={`sandbox-card-${action}`}
          onSelect={() => input.onRun(action)}
        >
          {action === "destroy"
            ? "Destroy sandbox…"
            : SANDBOX_CARD_ACTION_LABEL[action]}
        </DropdownMenuItem>
      );
    });
}

/** Keep destruction separate so callers can put it last after a separator. */
function buildSandboxHeaderMenu(input: {
  readonly actions: readonly SandboxCardAction[];
  readonly primary: SandboxRowVerb | null;
  readonly canEdit: boolean;
  readonly pendingVerb: SandboxRowVerb | null;
  readonly onRun: (action: SandboxCardAction) => void;
}): { readonly menuItems: ReactNode; readonly destructiveItems: ReactNode } {
  return {
    menuItems: buildSandboxMenuItems({
      ...input,
      actions: input.actions.filter((action) => action !== "destroy"),
    }),
    destructiveItems: input.actions.includes("destroy")
      ? buildSandboxMenuItems({ ...input, actions: ["destroy"] })
      : null,
  };
}

type HeaderDialog = "stop" | "destroy";

/**
 * The header's open confirmation. It closes once the header stops offering
 * what it confirms, as the Settings row's does. Cleared during render, not
 * masked, so an action that comes back never reopens it.
 */
function useHeaderDialog(
  actions: readonly SandboxCardAction[],
): readonly [HeaderDialog | null, (dialog: HeaderDialog | null) => void] {
  const [dialog, setDialog] = useState<HeaderDialog | null>(null);
  if (dialog !== null && !actions.includes(dialog)) setDialog(null);
  return [dialog, setDialog];
}
function SandboxHeaderActionSet(props: {
  readonly summary: SandboxSummary;
  readonly sandbox: HostScopeSandbox;
  readonly hostName: string;
  readonly onDestroyed: (() => void) | null;
  readonly renderActions:
    | ((
        primary: ReactNode,
        menuItems: ReactNode,
        destructiveItems: ReactNode,
      ) => ReactNode)
    | null;
}): ReactNode {
  const { sandbox } = props;
  const { summary } = useSetupSummary(
    props.summary,
    useSandboxList(false).isError,
  );
  const canEdit = useCanEditConfiguration();
  const canEditNow = useCanEditConfigurationNow();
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
  // The header's rate is what the sandbox costs as it rests, not awake.
  const guard = useSandboxWakeGuard({
    sandbox: summary,
    configuration: null,
    priceOnScreen: false,
  });
  const destroy = useSandboxDestroy(summary);
  const [dialog, setDialog] = useHeaderDialog(actions);
  if (dialog !== null && !canEdit) setDialog(null);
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
  if (
    actions.length === 0 &&
    operation === null &&
    !repair &&
    props.renderActions === null
  )
    return null;
  const primaryControl = buildSandboxPrimaryControl({
    repair,
    summary,
    primary,
    canEdit,
    pendingVerb,
    visiblePendingVerb,
    guard,
    onRun: run,
  });
  const { menuItems, destructiveItems } = buildSandboxHeaderMenu({
    actions,
    primary,
    canEdit,
    pendingVerb,
    onRun: run,
  });
  return (
    <>
      {props.renderActions === null ? (
        <div className="flex max-w-full flex-wrap items-center gap-2">
          {primaryControl}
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
            <DropdownMenuContent align="end">
              {menuItems}
              {destructiveItems === null ? null : (
                <>
                  <DropdownMenuSeparator />
                  {destructiveItems}
                </>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      ) : (
        props.renderActions(primaryControl, menuItems, destructiveItems)
      )}
      {visiblePendingVerb !== null && visiblePendingVerb !== primary ? (
        <span role="status" className="text-ui-xs">
          {sandboxVerbPendingLine(visiblePendingVerb)}
        </span>
      ) : null}
      <SandboxWakeOffer offer={guard.offer} />
      <SandboxOperationFailure
        suspendTarget={suspendTarget(summary, actions.includes("suspend"))}
        sandboxId={summary.id}
        name={summary.displayName}
        hostId={summary.hostId}
        operation={operation}
        busy={!canEdit || pendingVerb !== null}
        onRetry={(pressed) => {
          if (!canEditNow()) return;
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
