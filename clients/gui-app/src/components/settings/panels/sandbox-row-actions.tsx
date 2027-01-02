import { sandboxCapacityWait } from "@traycer-clients/shared/host-client/sandbox-control";
import { isRemoteHostDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import type { HostSandboxState } from "@traycer/protocol/host/host-status";
import { useState, type ReactNode, type Ref } from "react";
import { useNavigate } from "@tanstack/react-router";
import { openNewEpicIntent } from "@/lib/commands/actions/new-epic";
import { letGoOfPickedSandbox } from "@/lib/composer/composer-host-snapshot";
import { activateTabIntent } from "@/lib/tab-navigation";
import { toast } from "sonner";
import {
  SANDBOX_REFUSAL_CODE_FROZEN,
  type SandboxLifecycleVerb,
  type SandboxSummary,
} from "@traycer/protocol/host/sandbox-control";
import { SandboxChangePayerDialog } from "@/components/hosts/sandbox-change-payer-dialog";
import {
  SandboxDestroyDialog,
  SandboxIdleSettingsDialog,
  SandboxKeepDialog,
  SandboxRenameDialog,
  SandboxStopDialog,
  SandboxSuspendAnywayDialog,
  SandboxSuspendDialog,
} from "@/components/hosts/sandbox-confirm-dialogs";
import {
  useOpenAutomationTerminal,
  type AutomationTerminalControls,
} from "@/components/settings/panels/use-open-automation-terminal";
import { useOpenSandboxOnLanding } from "@/components/settings/panels/use-open-sandbox-on-landing";
import type { SandboxRowFix } from "@/components/settings/panels/sandbox-row-quick-look";
import {
  useSandboxRowMenu,
  type SandboxRowMenuState,
} from "@/components/settings/panels/use-sandbox-row-menu";
import { sandboxCardActions } from "@/components/hosts/sandbox-card-model";
import {
  SandboxFailedRow,
  type SandboxFailedRowState,
} from "@/components/hosts/sandbox-failed-row-actions";
import { SandboxRowMenu } from "@/components/settings/panels/sandbox-row-menu";
import { toastSandboxVerbOutcome } from "@/components/hosts/sandbox-confirm-model";
import { useComposerSurfaceHostKey } from "@/hooks/host/use-composer-surface-host-pin";
import { useHostDirectoryEntry } from "@/hooks/host/use-host-directory-entry";
import {
  useCapacityWaitCancel,
  type CapacityWaitCancel,
} from "@/hooks/sandboxes/use-capacity-wait-cancel";
import {
  sandboxOperationShown,
  sandboxRetryConfirmation,
  suspendAnywayTarget,
  useSandboxOperationInFlight,
  useSandboxRowOperation,
  type SandboxRowOperation,
  type SandboxRowVerb,
} from "@/hooks/sandboxes/use-sandbox-operation";
import {
  creditRefusalOf,
  sandboxOperationFailureReason,
  shortfallRefusalOf,
} from "@/hooks/sandboxes/use-sandbox-operation-failure";
import { usePersonalRestingPeriod } from "@/hooks/sandboxes/use-sandbox-defaults";
import { useSandboxPatch } from "@/hooks/sandboxes/use-sandbox-patch-mutation";
import {
  useSandboxGuestSetupRepairSupported,
  useSandboxRepairGuestConfigurationOnHost,
  useSandboxRepairGuestSetupOnHost,
  useSandboxRetryApplyingSupported,
  useSandboxSettingsOperation,
} from "@/hooks/sandboxes/use-sandbox-repair-guest-configuration-mutation";
import { useSandboxVerb } from "@/hooks/sandboxes/use-sandbox-verb-mutation";
import { useSandboxWaitCanceller } from "@/hooks/sandboxes/use-sandbox-wait-canceller";
import { useIsMutatingOf } from "@/hooks/use-mutation-state-of";
import {
  useBuyingOffer,
  useOpenBillingPage,
} from "@/hooks/buying/use-buying-offer";
import type { BuyingOffer } from "@/lib/buying/buying-offer";
import { sandboxMutationKeys } from "@/lib/query-keys";
import {
  sandboxAddCreditsUrl,
  sandboxGiveAnotherLabel,
  sandboxPeriodLabel,
  sandboxPayerChangeDue,
  sandboxRowActions,
  sandboxRowMenu,
  sandboxRowName,
  sandboxWaitMenu,
  type SandboxPageConfiguration,
  type SandboxRowAction,
  type SandboxRowActions as SandboxRowActionSet,
  type SandboxRowMenuGroup,
  type SandboxRowMenuRuns,
  type SandboxRowOutcome,
  type SandboxRowPendingAction,
  type SandboxRowPod,
} from "@/lib/sandboxes/sandbox-row-lines";
import { sandboxRowFix } from "@/lib/sandboxes/sandbox-row-need";
import { alreadyDestroyedLine } from "@/lib/sandboxes/sandbox-strings";
import { useRunnerHost } from "@/providers/use-runner-host";
import { useStagedSandboxStore } from "@/stores/composer/staged-sandbox-store";
import {
  usePublishSandboxRowUse,
  type SandboxRowFactsStore,
} from "@/stores/sandboxes/sandbox-row-facts-store";
import {
  noteSandboxCreditsPressed,
  useSandboxesPageStore,
} from "@/stores/sandboxes/sandboxes-page-store";
import { useSystemTabModalActions } from "@/stores/tabs/use-system-tab-modal";

type RowDialog =
  | "suspend"
  | "stop"
  | "destroy"
  | "keep"
  | "rename"
  | "idle"
  | "payer";

/** What a row says and offers that only its actions know. */
export interface SandboxRowUse {
  /** Where the person's last action on it stands; `null` once its state says it. */
  readonly outcome: SandboxRowOutcome | null;
  readonly menu: ReactNode;
  /** The menu's first item, where it puts right a row that needs the person. */
  readonly fix: SandboxRowFix | null;
  /** The button that folds the row out. */
  readonly rowRef: Ref<HTMLButtonElement>;
  readonly focusRow: () => void;
}

interface SandboxRowActionsProps {
  readonly summary: SandboxSummary;
  /** `null` on every row but a team pod's. */
  readonly pod: SandboxRowPod | null;
  readonly configuration: SandboxPageConfiguration;
  readonly credits: SandboxPageConfiguration | null;
  readonly payerLost: boolean;
  readonly unreachable: boolean;
  /** The person may buy the credits it uses. Whether this app leads to buying them is `useBuyingOffer`. */
  readonly frozenOffersAddCredits: boolean;
  readonly settingsFailed: boolean;
  /** The list's last read failed, so the row may have changed since. */
  readonly listFailed: boolean;
  readonly facts: SandboxRowFactsStore;
  /**
   * Draws the row, or nothing where the row is not shown. The hooks and the
   * dialogs are above it, so they stay either way.
   */
  readonly children: (use: SandboxRowUse) => ReactNode;
  /**
   * The list's minute clock. The actions read the row's rather than their
   * own: a reader joining the clock wakes every reader of it.
   */
  readonly now: number;
}

/**
 * The row action each confirmation confirms. Rename and Idle settings are
 * editors and stay open through a state change: closing one would drop what
 * was typed.
 */
const CONFIRMS: Partial<Record<RowDialog, SandboxRowAction>> = {
  suspend: "suspend",
  stop: "stop",
  destroy: "destroy",
  keep: "keep",
  payer: "change-payer",
};

/**
 * The row's open dialog. A confirmation closes once the row stops offering
 * what it confirms, and the row's state line says where the sandbox went.
 * Cleared during render, not masked, so a row that comes back never reopens
 * it.
 */
function useRowDialog(
  offered: (action: SandboxRowAction) => boolean,
): readonly [RowDialog | null, (dialog: RowDialog | null) => void] {
  const [dialog, setDialog] = useState<RowDialog | null>(null);
  const confirming = dialog === null ? undefined : CONFIRMS[dialog];
  if (confirming !== undefined && !offered(confirming)) setDialog(null);
  return [dialog, setDialog];
}

/**
 * The confirmation "Suspend anyway" opens, held above the failure that offers
 * it. A newer refusal, a changed row or a busy one closes it, as
 * `useRowDialog` closes the others.
 */
function useSuspendAnyway(input: {
  readonly summary: SandboxSummary;
  readonly offered: boolean;
  readonly listFailed: boolean;
  readonly busy: boolean;
  readonly failure: SandboxRowOperation | null;
  readonly onCloseAutoFocus: (event: Event) => void;
}): {
  readonly dialog: ReactNode;
  readonly dialogOpen: boolean;
  /** `null` while nothing may be suspended anyway. */
  readonly onOpen: (() => void) | null;
} {
  const { failure } = input;
  const [confirming, setConfirming] = useState<string | null>(null);
  const refusal = failure?.kind === "failed" ? failure.busySuspend : undefined;
  const target = input.busy ? null : suspendAnywayTarget(input);
  // One refusal, of one stretch awake.
  const key =
    target === null || refusal === undefined
      ? null
      : `${refusal} ${target.key}`;
  if (confirming !== null && confirming !== key) setConfirming(null);
  if (target === null || key === null) {
    return { dialog: null, dialogOpen: false, onOpen: null };
  }
  return {
    dialog: (
      <SandboxSuspendAnywayDialog
        key={key}
        sandbox={target.sandbox}
        open={confirming === key}
        onOpenChange={(open) => setConfirming(open ? key : null)}
        onCloseAutoFocus={input.onCloseAutoFocus}
      />
    ),
    dialogOpen: confirming === key,
    onOpen: () => setConfirming(key),
  };
}

/** The row's wait for a machine, and the Cancel that ends it. */
interface RowCapacityWait {
  readonly waiting: boolean;
  /** `null` where the viewer has none to press. */
  readonly cancel: CapacityWaitCancel | null;
  /** A Cancel has not settled, whether or not its wait is still listed. */
  readonly cancelling: boolean;
}

function useRowCapacityWait(summary: SandboxSummary): RowCapacityWait {
  const wait = sandboxCapacityWait(summary);
  const userId = useSandboxWaitCanceller();
  const cancel = useCapacityWaitCancel({
    sandboxId: summary.id,
    operationId: wait?.operationId ?? "",
    userId,
    onCancelled: null,
  });
  const cancels = useIsMutatingOf({
    mutationKey: sandboxMutationKeys.cancelWakes(userId, summary.id),
  });
  return {
    waiting: wait !== null,
    cancel: userId === null ? null : cancel,
    cancelling: cancels > 0,
  };
}

/**
 * Everything a row offers, in one menu, and where the person's last action on
 * it stands. Interrupting and ending actions confirm in their dialogs; a wake
 * is one click.
 */
export function SandboxRowActions(props: SandboxRowActionsProps): ReactNode {
  if (props.summary.state === "failed" && props.summary.kind !== "automation") {
    return <FailedRowActions {...props} />;
  }
  const settingsFailure =
    props.settingsFailed || props.summary.guestConfigured === false;
  if (props.summary.kind === "agent" && props.summary.createdByAgentId !== null)
    return (
      <AgentLifecycleRowActions {...props} settingsFailure={settingsFailure} />
    );
  return props.summary.kind === "automation" ? (
    <AutomationsLifecycleRowActions
      {...props}
      settingsFailure={settingsFailure}
    />
  ) : (
    <SandboxLifecycleRowActions
      {...props}
      settingsFailure={settingsFailure}
      automationTerminal={null}
    />
  );
}

function AgentLifecycleRowActions(
  props: SandboxRowActionsProps & { readonly settingsFailure: boolean },
): ReactNode {
  // Both the clock and Keep can change eligibility while a dialog is open.
  const offered =
    !props.summary.burst &&
    sandboxGiveAnotherLabel(props.summary, props.now) !== null;
  const personal = usePersonalRestingPeriod(offered);
  const period = props.summary.destroyAfterRestingMinutes ?? 0;
  const renewal = personal === 0 ? 0 : Math.max(period, personal ?? period);
  return (
    <SandboxLifecycleRowActions
      {...props}
      renewal={offered ? renewal : undefined}
      automationTerminal={null}
    />
  );
}

function FailedRowActions(props: SandboxRowActionsProps): ReactNode {
  const { summary, configuration, credits, facts, children } = props;
  const menu = useSandboxRowMenu();
  const rowOperation = useSandboxRowOperation(summary);
  const offer = useBuyingOffer();
  return (
    <SandboxFailedRow
      summary={summary}
      configuration={configuration}
      credits={credits}
      onCloseAutoFocus={menu.returnFocus}
    >
      {(row) => {
        const operation = row.operation === null ? null : rowOperation;
        const groups = sandboxRowMenu({
          actions: row.actions,
          failedVerb: failedVerbOf(operation),
          addCredits: null,
          giveAnother: null,
          setupFailed: false,
          runs: {
            retry: row.retry,
            destroy: row.destroy,
            "retry-failed": row.retryDestroy,
          },
        });
        return (
          <>
            <PublishRowUse
              facts={facts}
              sandboxId={summary.id}
              menuOpen={menu.open}
              dialogOpen={row.dialogOpen}
              inFlight={row.inFlight}
            />
            {children({
              outcome: failedRowOutcome(
                row,
                operationOutcome(operation, props, offer),
              ),
              menu: (
                <SandboxRowMenu
                  name={summary.displayName}
                  labelled={false}
                  busy={row.busy}
                  open={menu.open}
                  onOpenChange={menu.setOpen}
                  triggerRef={menu.triggerRef}
                  groups={groups}
                />
              ),
              fix: rowFix(menu, groups, row.busy, row.retryPayer),
              rowRef: menu.rowRef,
              focusRow: menu.focusRow,
            })}
          </>
        );
      }}
    </SandboxFailedRow>
  );
}

function rowFix(
  menu: SandboxRowMenuState,
  groups: readonly SandboxRowMenuGroup[],
  busy: boolean,
  payer: string | null,
): SandboxRowFix | null {
  const entry = sandboxRowFix(groups);
  if (entry === null) return null;
  return {
    label: entry.label,
    payer,
    busy,
    run: () => {
      menu.startFromRow();
      entry.run();
    },
  };
}

function failedRowOutcome(
  row: SandboxFailedRowState,
  settled: SandboxRowOutcome | null,
): SandboxRowOutcome | null {
  if (!row.busy) return settled;
  return { kind: "pending", action: row.pendingVerb ?? "retry" };
}

/** What a settled action left to say. */
function operationOutcome(
  operation: SandboxRowOperation | null,
  payer: Pick<SandboxRowActionsProps, "credits" | "frozenOffersAddCredits">,
  offer: BuyingOffer,
): SandboxRowOutcome | null {
  switch (operation?.kind) {
    case "failed":
      return {
        kind: "failed",
        verb: operation.verb,
        reference: operation.reference,
        reason: sandboxOperationFailureReason(
          operation.error,
          payer.credits,
          payer.frozenOffersAddCredits,
          offer,
        ),
      };
    case "skipped":
      return { kind: "destroy-skipped", reason: operation.message };
    case "pending":
    case undefined:
      return null;
  }
}

function pendingVerbOf(
  operation: SandboxRowOperation | null,
): SandboxRowVerb | null {
  return operation?.kind === "pending" ? operation.verb : null;
}

function failedVerbOf(
  operation: SandboxRowOperation | null,
): SandboxRowVerb | null {
  return operation?.kind === "failed" ? operation.verb : null;
}

function PublishRowUse(props: {
  readonly facts: SandboxRowFactsStore;
  readonly sandboxId: string;
  readonly menuOpen: boolean;
  readonly dialogOpen: boolean;
  readonly inFlight: boolean;
}): ReactNode {
  usePublishSandboxRowUse(props.facts, props.sandboxId, props);
  return null;
}

/** Only an Automations row holds the Automations reads and its retry claim. */
function AutomationsLifecycleRowActions(
  props: SandboxRowActionsProps & { readonly settingsFailure: boolean },
): ReactNode {
  const { summary, configuration } = props;
  const automationTerminal = useOpenAutomationTerminal({
    existing: {
      hostId: summary.hostId,
      sandboxId: summary.id,
      awake: summary.state === "awake",
    },
    teamEnvironmentId:
      configuration.kind === "team" ? summary.environmentId : null,
  });
  // Another client may start this pod and see it fail again before we
  // ever see it awake. Only a Retry during this failure owns an alert.
  const failedPod = summary.state === "failed" ? summary.id : null;
  const [retriedPod, setRetriedPod] = useState<string | null>(null);
  if (retriedPod !== null && retriedPod !== failedPod) setRetriedPod(null);
  return (
    <SandboxLifecycleRowActions
      {...props}
      automationTerminal={{
        ...automationTerminal,
        retry: () => {
          automationTerminal.retry();
          setRetriedPod(failedPod);
        },
        failure: retriedPod === null ? null : automationTerminal.failure,
      }}
    />
  );
}

/**
 * The row's actions, and on a team pod the viewer may act on, its lifecycle:
 * Stop while awake, Start while released, and Destroy where the host card
 * offers it. A pod has no Resume or Suspend, and a pod that reads stopped is
 * in a VM state its Start does not cover. Nothing starts a sandbox whose team
 * stopped paying, so changing who pays takes the place of what would.
 */
function settingsRowActions(
  props: SandboxRowActionsProps,
  settingsRetry: SettingsRetryAction | null,
  leadsToCredits: boolean,
): SandboxRowActionSet {
  const { summary } = props;
  const matrix = sandboxRowActions({
    summary,
    unreachable: props.unreachable,
    frozenOffersAddCredits: leadsToCredits,
    settingsFailed: props.settingsFailed,
  });
  if (sandboxPayerChangeDue(summary, props.payerLost)) {
    return {
      primary: "change-payer",
      menu: matrix.menu.filter(
        (action) => action !== "open-tab" && action !== "open-terminal",
      ),
    };
  }
  const actions =
    matrix.primary === "retry-applying"
      ? { primary: settingsRetry, menu: matrix.menu }
      : matrix;
  if (props.pod === null || !props.pod.lifecycle) return actions;
  const lifecycle = sandboxCardActions(
    summary.state,
    summary.frozen,
    summary.kind,
    true,
  ).filter(
    (action) =>
      action === "destroy" ||
      action === "stop" ||
      (action === "start" && summary.state === "released"),
  );
  return { primary: actions.primary, menu: [...actions.menu, ...lifecycle] };
}

/**
 * The host registry's state for the row's host, which can see a pod wake
 * before its row does; `null` while the registry has no answer.
 */
function useRegistryState(hostId: string): HostSandboxState | null {
  const entry = useHostDirectoryEntry(hostId);
  if (entry === null || !isRemoteHostDirectoryEntry(entry)) return null;
  return entry.sandbox?.state ?? null;
}

type SettingsRetryAction = "retry-applying" | "repair-setup";

/**
 * Applying a sandbox's settings again: the whole of them, or on a host that
 * only knows the older repair, its own setup.
 */
function useSettingsRetry(summary: SandboxSummary): {
  readonly action: SettingsRetryAction | null;
  readonly pending: SettingsRetryAction | null;
  readonly failed: boolean;
  readonly retryApplying: () => void;
  readonly repairSetup: () => void;
} {
  const repair = useSandboxRepairGuestConfigurationOnHost(summary.hostId);
  const repairGuestSetup = useSandboxRepairGuestSetupOnHost(summary.hostId);
  const operation = useSandboxSettingsOperation(summary.hostId);
  let pending: SettingsRetryAction | null = null;
  if (repairGuestSetup.isPending) pending = "repair-setup";
  if (repair.isPending || operation === "pending") pending = "retry-applying";
  return {
    action: useSettingsRetryAction(summary),
    pending,
    failed: operation === "failed",
    retryApplying: () => repair.mutate({}),
    repairSetup: () => repairGuestSetup.mutate({}),
  };
}

/** The repair its host knows; `null` where it knows neither. */
function useSettingsRetryAction(
  summary: SandboxSummary,
): SettingsRetryAction | null {
  const retryApplyingSupported = useSandboxRetryApplyingSupported(
    summary.hostId,
  );
  const repairGuestSetupSupported = useSandboxGuestSetupRepairSupported(
    summary.hostId,
  );
  if (retryApplyingSupported) return "retry-applying";
  return summary.guestConfigured === false && repairGuestSetupSupported
    ? "repair-setup"
    : null;
}

/** What the row has in flight, in the word its state line uses for it. */
function pendingActionOf(input: {
  readonly verb: SandboxRowVerb | null;
  readonly resumeOffered: boolean;
  readonly settings: SettingsRetryAction | null;
  readonly retrying: boolean;
}): SandboxRowPendingAction | null {
  // A Resume whose sandbox is already waking has its state to say so.
  if (input.verb !== null && (input.verb !== "resume" || input.resumeOffered))
    return input.verb;
  return input.settings ?? (input.retrying ? "retry" : null);
}

function rowOutcome(input: {
  readonly wait: RowCapacityWait;
  readonly pending: SandboxRowPendingAction | null;
  readonly settled: SandboxRowOutcome | null;
  readonly terminal: AutomationTerminalControls | null;
  readonly retryOffered: boolean;
  readonly applyingFailed: boolean;
}): SandboxRowOutcome | null {
  const { wait, pending, settled } = input;
  if (wait.waiting) {
    if (wait.cancelling) return { kind: "pending", action: "cancel-wait" };
    return wait.cancel?.failed === true ? { kind: "cancel-failed" } : null;
  }
  if (pending !== null) return { kind: "pending", action: pending };
  if (settled !== null) return settled;
  const reason = input.terminal?.failure ?? null;
  if (reason !== null && input.retryOffered) {
    return { kind: "retry-failed", reason };
  }
  return input.applyingFailed ? { kind: "applying-failed" } : null;
}

function retryFailedRun(input: {
  readonly kind: SandboxSummary["kind"];
  readonly shown: SandboxRowOperation | null;
  readonly onDialog: (dialog: "stop" | "destroy") => void;
  readonly onWake: (verb: SandboxLifecycleVerb) => void;
}): (() => void) | null {
  const { shown } = input;
  if (shown?.kind !== "failed") return null;
  const retry = sandboxRetryConfirmation(input.kind, shown.verb);
  return () => {
    if (retry.asks !== null) input.onDialog(retry.asks);
    else input.onWake(retry.run);
  };
}

function SandboxRowDialogs(props: {
  readonly summary: SandboxSummary;
  readonly name: string;
  readonly registryState: HostSandboxState | null;
  readonly dialog: RowDialog | null;
  readonly setDialog: (dialog: RowDialog | null) => void;
  readonly onCloseAutoFocus: (event: Event) => void;
}): ReactNode {
  const { summary, name, dialog, setDialog, onCloseAutoFocus } = props;
  return (
    <>
      <SandboxSuspendDialog
        sandbox={summary}
        open={dialog === "suspend"}
        onOpenChange={(open) => setDialog(open ? "suspend" : null)}
        onCloseAutoFocus={onCloseAutoFocus}
      />
      <SandboxStopDialog
        sandbox={summary}
        name={name}
        open={dialog === "stop"}
        onOpenChange={(open) => setDialog(open ? "stop" : null)}
        onCloseAutoFocus={onCloseAutoFocus}
      />
      <SandboxDestroyDialog
        sandbox={summary}
        name={name}
        hostState={props.registryState}
        open={dialog === "destroy"}
        onOpenChange={(open) => setDialog(open ? "destroy" : null)}
        onCloseAutoFocus={onCloseAutoFocus}
        onDestroyed={null}
      />
      <SandboxKeepDialog
        sandbox={summary}
        open={dialog === "keep"}
        onOpenChange={(open) => setDialog(open ? "keep" : null)}
        onCloseAutoFocus={onCloseAutoFocus}
      />
      <SandboxRenameDialog
        sandbox={summary}
        open={dialog === "rename"}
        onOpenChange={(open) => setDialog(open ? "rename" : null)}
        onCloseAutoFocus={onCloseAutoFocus}
      />
      <SandboxIdleSettingsDialog
        sandbox={summary}
        open={dialog === "idle"}
        onOpenChange={(open) => setDialog(open ? "idle" : null)}
        onCloseAutoFocus={onCloseAutoFocus}
      />
      <SandboxChangePayerDialog
        sandbox={summary}
        open={dialog === "payer"}
        onOpenChange={(open) => setDialog(open ? "payer" : null)}
        onCloseAutoFocus={onCloseAutoFocus}
      />
    </>
  );
}

function renewalLabel(minutes: number): string {
  return minutes === 0
    ? "Keep without automatic deletion"
    : `Give it another ${sandboxPeriodLabel(minutes)}`;
}

function lifecycleMenuGroups(input: {
  readonly renewal: number | undefined;
  readonly wait: RowCapacityWait;
  readonly actions: SandboxRowActionSet;
  readonly shown: SandboxRowOperation | null;
  readonly leadsToCredits: boolean;
  readonly creditsPressedFor: ReadonlySet<number>;
  readonly summary: SandboxSummary;
  readonly now: number;
  readonly settingsFailure: boolean;
  readonly terminal: AutomationTerminalControls | null;
  readonly runs: SandboxRowMenuRuns;
}): readonly SandboxRowMenuGroup[] {
  const { wait, shown, settingsFailure, terminal } = input;
  if (wait.waiting) return sandboxWaitMenu(wait.cancel?.run ?? null);
  return sandboxRowMenu({
    actions: input.actions,
    failedVerb: failedVerbOf(shown),
    addCredits: input.leadsToCredits
      ? addCreditsPlace(shown, input.creditsPressedFor)
      : null,
    giveAnother:
      input.renewal === undefined
        ? sandboxGiveAnotherLabel(input.summary, input.now)
        : renewalLabel(input.renewal),
    setupFailed: settingsFailure && terminal === null,
    runs: input.runs,
  });
}

function SandboxLifecycleRowActions(
  props: SandboxRowActionsProps & {
    readonly renewal?: number | undefined;
    readonly settingsFailure: boolean;
    readonly automationTerminal: AutomationTerminalControls | null;
  },
): ReactNode {
  const { summary, configuration, settingsFailure } = props;
  const menu = useSandboxRowMenu();
  const name = sandboxRowName(summary, props.pod);
  const chooseAnother = useChooseAnotherHost(summary.hostId);
  const verb = useSandboxVerb(summary);
  const operation = useSandboxRowOperation(summary);
  const operationInFlight = useSandboxOperationInFlight(summary.id);
  const pendingVerb = pendingVerbOf(operation);
  const wait = useRowCapacityWait(summary);
  const patch = useSandboxPatch(summary.id);
  const settings = useSettingsRetry(summary);
  const openBillingPage = useOpenBillingPage();
  const runnerHost = useRunnerHost();
  const openOnLanding = useOpenSandboxOnLanding();
  const creditsPressedFor = useSandboxesPageStore(
    (state) => state.creditsPressedFor,
  );
  const terminal = props.automationTerminal;
  const registryState = useRegistryState(summary.hostId);
  const offer = useBuyingOffer();
  const leadsToCredits = props.frozenOffersAddCredits && offer === "link";
  const actions = settingsRowActions(props, settings.action, leadsToCredits);
  const offered = (action: SandboxRowAction): boolean =>
    actions.primary === action || actions.menu.includes(action);
  const [dialog, setDialog] = useRowDialog(offered);
  const retrying = terminal?.starting === true;
  const busy =
    pendingVerb !== null ||
    patch.isPending ||
    settings.pending !== null ||
    retrying;
  const shown = wait.waiting
    ? null
    : sandboxOperationShown(summary.kind, operation, offered);
  const suspendAnyway = useSuspendAnyway({
    summary,
    offered: offered("suspend"),
    listFailed: props.listFailed,
    busy,
    failure: shown,
    onCloseAutoFocus: menu.returnFocus,
  });
  usePublishSandboxRowUse(props.facts, summary.id, {
    menuOpen: menu.open,
    dialogOpen: dialog !== null || suspendAnyway.dialogOpen,
    inFlight: busy || operationInFlight || wait.cancelling,
  });

  // A team wake no longer asks first: its payer is said where it is picked.
  const wake = (pressed: SandboxLifecycleVerb): void => {
    verb.mutate(pressed, {
      onSuccess: (outcome) => toastSandboxVerbOutcome(pressed, outcome, name),
    });
  };
  const retryFailed = retryFailedRun({
    kind: summary.kind,
    shown,
    onDialog: setDialog,
    onWake: wake,
  });
  const giveAnother = (): void => {
    const renewal = props.renewal;
    patch.mutate(
      {
        displayName: null,
        idleMinutes: null,
        destroyAfterRestingMinutes:
          renewal === undefined ? summary.destroyAfterRestingMinutes : null,
        ...(renewal === undefined ? {} : { renewRestingMinutes: renewal }),
      },
      {
        onSuccess: (outcome) => {
          if (outcome === "gone") {
            toast.info(alreadyDestroyedLine(summary.displayName));
          }
        },
      },
    );
  };

  // A wait can be cancelled for as long as it lasts.
  const menuBusy = busy && !wait.waiting;
  const groups = lifecycleMenuGroups({
    renewal: props.renewal,
    wait,
    actions,
    shown,
    leadsToCredits,
    creditsPressedFor,
    summary,
    now: props.now,
    settingsFailure,
    terminal,
    runs: {
      suspend: () => setDialog("suspend"),
      "suspend-anyway": suspendAnyway.onOpen,
      resume: () => wake("resume"),
      start: () => wake("start"),
      stop: () => setDialog("stop"),
      keep: () => setDialog("keep"),
      retry: terminal === null ? null : terminal.retry,
      "retry-failed": retryFailed,
      "retry-applying": settings.retryApplying,
      "repair-setup": settings.repairSetup,
      "add-credits": () => {
        if (shown?.kind === "failed") noteSandboxCreditsPressed(shown.record);
        openBillingPage(
          sandboxAddCreditsUrl(
            runnerHost.signInUrl,
            props.credits ?? configuration,
          ),
          null,
        );
      },
      "open-tab": () =>
        openOnLanding(summary, configuration, { terminal: false }),
      "open-terminal": () =>
        terminal !== null
          ? terminal.run()
          : openOnLanding(summary, configuration, { terminal: true }),
      "choose-another-host": settingsFailure ? chooseAnother : null,
      rename: () => setDialog("rename"),
      "idle-settings": () => setDialog("idle"),
      "change-payer": () => setDialog("payer"),
      "give-another": giveAnother,
      destroy: () => setDialog("destroy"),
    },
  });
  return (
    <>
      {props.children({
        outcome: rowOutcome({
          wait,
          pending: pendingActionOf({
            verb: pendingVerb,
            resumeOffered: offered("resume"),
            settings: settings.pending,
            retrying,
          }),
          settled: operationOutcome(shown, props, offer),
          terminal,
          retryOffered: offered("retry"),
          applyingFailed: settingsFailure && settings.failed,
        }),
        menu: (
          <SandboxRowMenu
            name={name}
            labelled={props.pod !== null}
            busy={menuBusy}
            open={menu.open}
            onOpenChange={menu.setOpen}
            triggerRef={menu.triggerRef}
            groups={groups}
          />
        ),
        fix: rowFix(menu, groups, menuBusy, null),
        rowRef: menu.rowRef,
        focusRow: menu.focusRow,
      })}
      <SandboxRowDialogs
        summary={summary}
        name={name}
        registryState={registryState}
        dialog={dialog}
        setDialog={setDialog}
        onCloseAutoFocus={menu.returnFocus}
      />
      {suspendAnyway.dialog}
    </>
  );
}

/**
 * Where Add credits stands by the Retry of a refused action. A Retry is refused
 * again until there are credits, so Add credits leads until it was pressed for
 * this refusal. It never leads where credits lift nothing, such as over a seat
 * waiting on payment, which is settled on the same page.
 */
function addCreditsPlace(
  operation: SandboxRowOperation | null,
  pressedFor: ReadonlySet<number>,
): "before-retry" | "after-retry" | null {
  if (operation?.kind !== "failed") return null;
  if (
    operation.code === SANDBOX_REFUSAL_CODE_FROZEN ||
    shortfallRefusalOf(operation.error) !== null
  ) {
    return pressedFor.has(operation.record) ? "after-retry" : "before-retry";
  }
  return creditRefusalOf(operation.error) === null ? null : "after-retry";
}

function useChooseAnotherHost(sandboxHostId: string | null): () => void {
  const surfaceKey = useComposerSurfaceHostKey();
  const navigate = useNavigate();
  const { close } = useSystemTabModalActions();
  return () => {
    letGoOfPickedSandbox(surfaceKey, sandboxHostId);
    void useStagedSandboxStore.getState().pick(surfaceKey, null, null);
    close();
    activateTabIntent(navigate, openNewEpicIntent(), undefined);
  };
}
