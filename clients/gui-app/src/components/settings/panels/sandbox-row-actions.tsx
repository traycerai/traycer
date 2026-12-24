import { sandboxCapacityWait } from "@traycer-clients/shared/host-client/sandbox-control";
import { isRemoteHostDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import type { HostSandboxState } from "@traycer/protocol/host/host-status";
import { useState, type ReactNode } from "react";
import { useNavigate } from "@tanstack/react-router";
import { openNewEpicIntent } from "@/lib/commands/actions/new-epic";
import { letGoOfPickedSandbox } from "@/lib/composer/composer-host-snapshot";
import { activateTabIntent } from "@/lib/tab-navigation";
import { toast } from "sonner";
import type {
  SandboxLifecycleVerb,
  SandboxSummary,
} from "@traycer/protocol/host/sandbox-control";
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
import { useSandboxDestroy } from "@/hooks/sandboxes/use-sandbox-destroy-mutation";
import {
  sandboxOperationShown,
  sandboxRetryConfirmation,
  suspendAnywayTarget,
  useSandboxOperation,
  useSandboxOperationInFlight,
  type SandboxRowOperation,
  type SandboxRowVerb,
} from "@/hooks/sandboxes/use-sandbox-operation";
import { creditRefusalOf } from "@/hooks/sandboxes/use-sandbox-operation-failure";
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
import { useOpenLink } from "@/lib/links/open-link";
import { sandboxMutationKeys } from "@/lib/query-keys";
import {
  SANDBOX_WAIT_MENU,
  sandboxAddCreditsUrl,
  sandboxGiveAnotherLabel,
  sandboxRowActions,
  sandboxRowMenu,
  sandboxRowName,
  sandboxVerbOvertaken,
  type SandboxPageConfiguration,
  type SandboxRowAction,
  type SandboxRowActions as SandboxRowActionSet,
  type SandboxRowMenuGroup,
  type SandboxRowMenuItem,
  type SandboxRowOutcome,
  type SandboxRowPendingAction,
  type SandboxRowPod,
} from "@/lib/sandboxes/sandbox-row-lines";
import { alreadyDestroyedLine } from "@/lib/sandboxes/sandbox-strings";
import { useRunnerHost } from "@/providers/use-runner-host";
import { useStagedSandboxStore } from "@/stores/composer/staged-sandbox-store";
import { openSandboxDetails } from "@/stores/sandboxes/sandbox-details-store";
import {
  usePublishSandboxRowMenuOpen,
  usePublishSandboxRowUse,
  type SandboxRowFactsStore,
} from "@/stores/sandboxes/sandbox-row-facts-store";
import { useSystemTabModalActions } from "@/stores/tabs/use-system-tab-modal";

type RowDialog = "suspend" | "stop" | "destroy" | "keep" | "rename" | "idle";

const DIALOG_OF: Partial<Record<SandboxRowMenuItem, RowDialog>> = {
  suspend: "suspend",
  stop: "stop",
  destroy: "destroy",
  keep: "keep",
  rename: "rename",
  "idle-settings": "idle",
};

/** What a row says and offers that only its actions know. */
export interface SandboxRowUse {
  /** Where the person's last action on it stands; `null` once its state says it. */
  readonly outcome: SandboxRowOutcome | null;
  readonly menu: ReactNode;
}

interface SandboxRowActionsProps {
  readonly summary: SandboxSummary;
  /** `null` on every row but a team pod's. */
  readonly pod: SandboxRowPod | null;
  readonly configuration: SandboxPageConfiguration;
  readonly credits: SandboxPageConfiguration | null;
  readonly unreachable: boolean;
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

function FailedRowActions(props: SandboxRowActionsProps): ReactNode {
  const { summary, configuration, credits, facts, children } = props;
  return (
    <SandboxFailedRow
      summary={summary}
      configuration={configuration}
      credits={credits}
    >
      {(row) => (
        <>
          <PublishRowUse
            facts={facts}
            sandboxId={summary.id}
            dialogOpen={row.dialogOpen}
            inFlight={row.inFlight}
          />
          {children({
            outcome: failedRowOutcome(row),
            menu: (
              <SandboxRowMenu
                name={summary.displayName}
                labelled={false}
                busy={row.busy}
                groups={sandboxRowMenu({
                  actions: row.actions,
                  failedVerb: failedVerbOf(row.operation),
                  suspendAnyway: false,
                  addCredits: false,
                  giveAnother: null,
                  setupFailed: false,
                  chooseAnotherHost: false,
                })}
                onSelect={(item) => failedRowMenu(summary.id, row)[item]?.()}
                openMarker={
                  <PublishMenuOpen facts={facts} sandboxId={summary.id} />
                }
              />
            ),
          })}
        </>
      )}
    </SandboxFailedRow>
  );
}

type RowMenuHandlers = Partial<Record<SandboxRowMenuItem, () => void>>;

function failedRowMenu(
  sandboxId: string,
  row: SandboxFailedRowState,
): RowMenuHandlers {
  return {
    retry: row.retry,
    destroy: row.destroy,
    "retry-failed": () => row.retryDestroy?.(),
    details: () => openSandboxDetails(sandboxId),
  };
}

function failedRowOutcome(
  row: SandboxFailedRowState,
): SandboxRowOutcome | null {
  if (!row.busy) return operationOutcome(row.operation);
  return { kind: "pending", action: row.pendingVerb ?? "retry" };
}

/** What a settled action left to say. */
function operationOutcome(
  operation: SandboxRowOperation | null,
): SandboxRowOutcome | null {
  switch (operation?.kind) {
    case "failed":
      return {
        kind: "failed",
        verb: operation.verb,
        reference: operation.reference,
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

function PublishMenuOpen(props: {
  readonly facts: SandboxRowFactsStore;
  readonly sandboxId: string;
}): ReactNode {
  usePublishSandboxRowMenuOpen(props.facts, props.sandboxId);
  return null;
}

function PublishRowUse(props: {
  readonly facts: SandboxRowFactsStore;
  readonly sandboxId: string;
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
 * in a VM state its Start does not cover.
 */
function settingsRowActions(
  props: SandboxRowActionsProps,
  settingsRetry: SettingsRetryAction | null,
): SandboxRowActionSet {
  const { summary } = props;
  const matrix = sandboxRowActions(props);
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

/**
 * The settled action the row shows. Its failure takes the place of the row's
 * state, so it gives way once the sandbox has moved past the verb.
 */
function settledOperation(
  summary: SandboxSummary,
  operation: SandboxRowOperation | null,
  offered: (action: SandboxRowAction) => boolean,
): SandboxRowOperation | null {
  const shown = sandboxOperationShown(summary.kind, operation, offered);
  return shown?.kind === "failed" && sandboxVerbOvertaken(summary, shown.verb)
    ? null
    : shown;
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
  readonly operation: SandboxRowOperation | null;
  readonly terminal: AutomationTerminalControls | null;
  readonly retryOffered: boolean;
  readonly applyingFailed: boolean;
}): SandboxRowOutcome | null {
  const { wait, pending } = input;
  if (wait.waiting) {
    if (wait.cancelling) return { kind: "pending", action: "cancel-wait" };
    return wait.cancel?.failed === true ? { kind: "cancel-failed" } : null;
  }
  if (pending !== null) return { kind: "pending", action: pending };
  const settled = operationOutcome(input.operation);
  if (settled !== null) return settled;
  const reason = input.terminal?.failure ?? null;
  if (reason !== null && input.retryOffered) {
    return { kind: "retry-failed", reason };
  }
  return input.applyingFailed ? { kind: "applying-failed" } : null;
}

function SandboxLifecycleRowActions(
  props: SandboxRowActionsProps & {
    readonly settingsFailure: boolean;
    readonly automationTerminal: AutomationTerminalControls | null;
  },
): ReactNode {
  const { summary, configuration, settingsFailure } = props;
  const name = sandboxRowName(summary, props.pod);
  const chooseAnother = useChooseAnotherHost(summary.hostId);
  const verb = useSandboxVerb(summary);
  const destroy = useSandboxDestroy(summary);
  const operation = useSandboxOperation(summary.id);
  const operationInFlight = useSandboxOperationInFlight(summary.id);
  const pendingVerb = pendingVerbOf(operation);
  const wait = useRowCapacityWait(summary);
  const patch = useSandboxPatch(summary.id);
  const settings = useSettingsRetry(summary);
  const openLink = useOpenLink();
  const runnerHost = useRunnerHost();
  const openOnLanding = useOpenSandboxOnLanding();
  const terminal = props.automationTerminal;
  const registryState = useRegistryState(summary.hostId);
  const actions = settingsRowActions(props, settings.action);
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
    : settledOperation(summary, operation, offered);
  const suspendAnyway = useSuspendAnyway({
    summary,
    offered: offered("suspend"),
    listFailed: props.listFailed,
    busy,
    failure: shown,
  });
  usePublishSandboxRowUse(props.facts, summary.id, {
    dialogOpen: dialog !== null || suspendAnyway.dialogOpen,
    inFlight: busy || operationInFlight || wait.cancelling,
  });

  // A team wake no longer asks first: its payer is said where it is picked.
  const wake = (pressed: SandboxLifecycleVerb): void => {
    verb.mutate(pressed, {
      onSuccess: (outcome) => toastSandboxVerbOutcome(pressed, outcome, name),
    });
  };
  const retryFailed = (): void => {
    if (shown?.kind !== "failed") return;
    const confirmation = sandboxRetryConfirmation(summary.kind, shown.verb);
    if (confirmation !== null) setDialog(confirmation);
    else if (shown.verb === "destroy") destroy.mutate(shown.destroyRequest);
    else wake(shown.verb);
  };
  const giveAnother = (): void =>
    patch.mutate(
      {
        displayName: null,
        idleMinutes: null,
        destroyAfterRestingMinutes: summary.destroyAfterRestingMinutes,
      },
      {
        onSuccess: (outcome) => {
          if (outcome === "gone") {
            toast.info(alreadyDestroyedLine(summary.displayName));
          }
        },
      },
    );
  // The items that act at once; the rest open their dialog.
  const immediate: RowMenuHandlers = {
    resume: () => wake("resume"),
    start: () => wake("start"),
    "add-credits": () =>
      void openLink(
        sandboxAddCreditsUrl(runnerHost.signInUrl, configuration),
        "account",
        null,
      ),
    retry: () => terminal?.retry(),
    "retry-failed": retryFailed,
    "suspend-anyway": () => suspendAnyway.onOpen?.(),
    "give-another": giveAnother,
    "retry-applying": settings.retryApplying,
    "repair-setup": settings.repairSetup,
    "choose-another-host": chooseAnother,
    "cancel-wait": () => wait.cancel?.run(),
    details: () => openSandboxDetails(summary.id),
    "open-tab": () =>
      openOnLanding(summary, configuration, { terminal: false }),
    "open-terminal": () =>
      terminal !== null
        ? terminal.run()
        : openOnLanding(summary, configuration, { terminal: true }),
  };

  const run = (item: SandboxRowMenuItem): void => {
    const opens = DIALOG_OF[item];
    if (opens !== undefined) setDialog(opens);
    else immediate[item]?.();
  };

  // A wait can be cancelled for as long as it lasts.
  const menuBusy = busy && !wait.waiting;
  const groups = wait.waiting
    ? waitMenu(wait.cancel)
    : sandboxRowMenu({
        actions,
        failedVerb: failedVerbOf(shown),
        suspendAnyway: suspendAnyway.onOpen !== null,
        addCredits: props.frozenOffersAddCredits && refusedForCredits(shown),
        giveAnother: sandboxGiveAnotherLabel(summary, props.now),
        setupFailed: settingsFailure && terminal === null,
        chooseAnotherHost: settingsFailure,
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
          operation: shown,
          terminal,
          retryOffered: offered("retry"),
          applyingFailed: settingsFailure && settings.failed,
        }),
        menu: (
          <SandboxRowMenu
            name={name}
            labelled={props.pod !== null}
            busy={menuBusy}
            groups={groups}
            onSelect={run}
            openMarker={
              <PublishMenuOpen facts={props.facts} sandboxId={summary.id} />
            }
          />
        ),
      })}
      <SandboxSuspendDialog
        sandbox={summary}
        open={dialog === "suspend"}
        onOpenChange={(open) => setDialog(open ? "suspend" : null)}
      />
      <SandboxStopDialog
        sandbox={summary}
        name={name}
        open={dialog === "stop"}
        onOpenChange={(open) => setDialog(open ? "stop" : null)}
      />
      <SandboxDestroyDialog
        sandbox={summary}
        name={name}
        hostState={registryState}
        open={dialog === "destroy"}
        onOpenChange={(open) => setDialog(open ? "destroy" : null)}
        onDestroyed={null}
      />
      <SandboxKeepDialog
        sandbox={summary}
        open={dialog === "keep"}
        onOpenChange={(open) => setDialog(open ? "keep" : null)}
      />
      <SandboxRenameDialog
        sandbox={summary}
        open={dialog === "rename"}
        onOpenChange={(open) => setDialog(open ? "rename" : null)}
      />
      <SandboxIdleSettingsDialog
        sandbox={summary}
        open={dialog === "idle"}
        onOpenChange={(open) => setDialog(open ? "idle" : null)}
      />
      {suspendAnyway.dialog}
    </>
  );
}

function waitMenu(
  cancel: CapacityWaitCancel | null,
): readonly SandboxRowMenuGroup[] {
  return cancel === null ? [] : SANDBOX_WAIT_MENU;
}

function refusedForCredits(operation: SandboxRowOperation | null): boolean {
  return (
    operation?.kind === "failed" && creditRefusalOf(operation.error) !== null
  );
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
