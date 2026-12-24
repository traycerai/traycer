import { sandboxCapacityWait } from "@traycer-clients/shared/host-client/sandbox-control";
import { isRemoteHostDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import type { HostSandboxState } from "@traycer/protocol/host/host-status";
import { SandboxHeldCapacityWait } from "@/components/hosts/sandbox-capacity-wait";
import { useState, type ReactNode } from "react";
import { MoreHorizontal } from "lucide-react";
import { useNavigate } from "@tanstack/react-router";
import { openNewEpicIntent } from "@/lib/commands/actions/new-epic";
import { letGoOfPickedSandbox } from "@/lib/composer/composer-host-snapshot";
import { activateTabIntent } from "@/lib/tab-navigation";
import { toast } from "sonner";
import type {
  SandboxLifecycleVerb,
  SandboxSummary,
} from "@traycer/protocol/host/sandbox-control";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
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
import { SandboxOperationFailure } from "@/components/hosts/sandbox-operation-failure";
import { SandboxFailedRow } from "@/components/hosts/sandbox-failed-row-actions";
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
  sandboxAddCreditsUrl,
  sandboxGiveAnotherLabel,
  sandboxRowActionLabel,
  sandboxRowActions,
  sandboxRowName,
  type SandboxPageConfiguration,
  type SandboxRowAction,
  type SandboxRowActions as SandboxRowActionSet,
  type SandboxRowPod,
} from "@/lib/sandboxes/sandbox-row-lines";
import {
  DETAILS,
  alreadyDestroyedLine,
  sandboxVerbPendingLine,
} from "@/lib/sandboxes/sandbox-strings";
import { useRunnerHost } from "@/providers/use-runner-host";
import { useStagedSandboxStore } from "@/stores/composer/staged-sandbox-store";
import {
  requestSandboxPage,
  RETURN_TO_SANDBOXES,
} from "@/stores/sandboxes/sandbox-page-request-store";
import {
  usePublishSandboxRowUse,
  type SandboxRowFactsStore,
} from "@/stores/sandboxes/sandbox-row-facts-store";
import { useSystemTabModalActions } from "@/stores/tabs/use-system-tab-modal";

type RowDialog = "suspend" | "stop" | "destroy" | "keep" | "rename" | "idle";

const DIALOG_OF: Partial<Record<SandboxRowAction, RowDialog>> = {
  suspend: "suspend",
  stop: "stop",
  destroy: "destroy",
  keep: "keep",
  rename: "rename",
  "idle-settings": "idle",
};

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
   * Draws the row around its controls, or nothing where the row is not
   * shown. The hooks and the dialogs are above it, so they stay either way.
   */
  readonly children: (controls: ReactNode) => ReactNode;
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
function useRowCapacityWait(summary: SandboxSummary): {
  readonly waiting: boolean;
  /** `null` where the viewer has none to press. */
  readonly cancel: CapacityWaitCancel | null;
  /** A Cancel has not settled, whether or not its wait is still listed. */
  readonly cancelling: boolean;
} {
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
 * One primary button, inline recovery and Details controls, and a More menu.
 * Give it another <period> appears before the retention deadline.
 * Interrupting and ending actions confirm in their dialogs; a wake is one click
 * after the row says who pays.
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
      onDetails={() => requestSandboxPage(summary.id, RETURN_TO_SANDBOXES)}
    >
      {({ controls, dialogOpen, inFlight }) => (
        <>
          <PublishRowUse
            facts={facts}
            sandboxId={summary.id}
            dialogOpen={dialogOpen}
            inFlight={inFlight}
          />
          {children(controls)}
        </>
      )}
    </SandboxFailedRow>
  );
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
): SandboxRowActionSet {
  const { summary } = props;
  const actions = sandboxRowActions(props);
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

function SandboxLifecycleRowActions(
  props: SandboxRowActionsProps & {
    readonly settingsFailure: boolean;
    readonly automationTerminal: AutomationTerminalControls | null;
  },
): ReactNode {
  const { summary, configuration } = props;
  const name = sandboxRowName(summary, props.pod);
  const chooseAnother = useChooseAnotherHost(summary.hostId);
  const verb = useSandboxVerb(summary);
  const destroy = useSandboxDestroy(summary);
  const operation = useSandboxOperation(summary.id);
  const operationInFlight = useSandboxOperationInFlight(summary.id);
  const pendingVerb = pendingVerbOf(operation);
  const capacityWait = useRowCapacityWait(summary);
  const patch = useSandboxPatch(summary.id);
  const repair = useSandboxRepairGuestConfigurationOnHost(summary.hostId);
  const repairGuestSetup = useSandboxRepairGuestSetupOnHost(summary.hostId);
  const applyingOperation = useSandboxSettingsOperation(summary.hostId);
  const openLink = useOpenLink();
  const runnerHost = useRunnerHost();
  const openOnLanding = useOpenSandboxOnLanding();
  const openAutomationTerminal = props.automationTerminal;
  const registryState = useRegistryState(summary.hostId);
  const actions = settingsRowActions(props);
  const primary = useSandboxSettingsPrimaryAction(summary, actions.primary);
  const inlineActions = settingsFailureInlineActions(
    actions.menu,
    summary.kind,
    props.settingsFailure,
    pendingVerb,
  );
  const menuActions =
    pendingVerb === null
      ? actions.menu.filter((action) => !inlineActions.includes(action))
      : [];
  const offered = (action: SandboxRowAction): boolean =>
    actions.primary === action || actions.menu.includes(action);
  const [dialog, setDialog] = useRowDialog(offered);
  const shownOperation = sandboxOperationShown(
    summary.kind,
    operation,
    offered,
  );
  const busy =
    pendingVerb !== null ||
    patch.isPending ||
    repair.isPending ||
    repairGuestSetup.isPending ||
    applyingOperation === "pending" ||
    openAutomationTerminal?.starting === true;
  const shownFailure = capacityWait.waiting ? null : shownOperation;
  const openDetails = (): void =>
    requestSandboxPage(summary.id, RETURN_TO_SANDBOXES);
  const suspendAnyway = useSuspendAnyway({
    summary,
    offered: offered("suspend"),
    listFailed: props.listFailed,
    busy,
    failure: shownFailure,
  });
  usePublishSandboxRowUse(props.facts, summary.id, {
    dialogOpen: dialog !== null || suspendAnyway.dialogOpen,
    inFlight: busy || operationInFlight || capacityWait.cancelling,
  });

  // A team wake no longer asks first: its payer is said where it is picked.
  const wake = (pressed: SandboxLifecycleVerb): void => {
    verb.mutate(pressed, {
      onSuccess: (outcome) => toastSandboxVerbOutcome(pressed, outcome, name),
    });
  };
  // The actions that act at once; the rest open their dialog.
  const immediate: Partial<Record<SandboxRowAction, () => void>> = {
    resume: () => wake("resume"),
    start: () => wake("start"),
    "add-credits": () =>
      void openLink(
        sandboxAddCreditsUrl(runnerHost.signInUrl, configuration),
        "account",
        null,
      ),
    retry: () => openAutomationTerminal?.retry(),
    "retry-applying": () => repair.mutate({}),
    "repair-setup": () => repairGuestSetup.mutate({}),
    "open-tab": () =>
      openOnLanding(summary, configuration, { terminal: false }),
    "open-terminal": () =>
      openAutomationTerminal !== null
        ? openAutomationTerminal.run()
        : openOnLanding(summary, configuration, { terminal: true }),
  };

  const run = (action: SandboxRowAction): void => {
    const opens = DIALOG_OF[action];
    if (opens !== undefined) {
      setDialog(opens);
      return;
    }
    immediate[action]?.();
  };

  const controls = (
    <div className="flex max-w-full min-w-0 flex-wrap items-center gap-2">
      <AutomationRetryFailure
        terminal={openAutomationTerminal}
        offered={offered("retry")}
      />
      <SettingsApplyFailure operation={applyingOperation} name={name} />
      <GiveAnotherButton
        label={sandboxGiveAnotherLabel(summary, props.now)}
        busy={busy}
        pending={patch.isPending}
        onClick={() =>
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
          )
        }
      />
      {capacityWait.waiting ? (
        <SandboxHeldCapacityWait cancel={capacityWait.cancel} />
      ) : (
        <SandboxRowPrimaryAction
          primary={primary}
          pendingVerb={pendingVerb}
          busy={busy}
          resumeOffered={offered("resume")}
          dialogOpen={dialog !== null}
          run={run}
        />
      )}
      {inlineActions.map((action) => (
        <Button
          key={action}
          type="button"
          variant="outline"
          size="sm"
          disabled={busy}
          onClick={() => run(action)}
        >
          {sandboxRowActionLabel(action)}
        </Button>
      ))}
      {props.settingsFailure ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={chooseAnother}
        >
          Choose another host
        </Button>
      ) : null}
      <Button type="button" variant="outline" size="sm" onClick={openDetails}>
        {DETAILS}
      </Button>
      <SandboxRowMenu
        actions={menuActions}
        name={name}
        labelled={props.pod !== null}
        busy={busy}
        run={run}
      />
      <SandboxOperationFailure
        onSuspendAnyway={suspendAnyway.onOpen}
        onDetails={openDetails}
        sandboxId={summary.id}
        name={name}
        configuration={props.credits ?? undefined}
        operation={shownFailure}
        busy={busy}
        onRetry={(pressed) => {
          const confirmation = sandboxRetryConfirmation(summary.kind, pressed);
          if (confirmation !== null) setDialog(confirmation);
          else if (pressed === "destroy")
            destroy.mutate(
              operation?.kind === "failed"
                ? operation.destroyRequest
                : undefined,
            );
          else wake(pressed);
        }}
      />
    </div>
  );
  return (
    <>
      {props.children(controls)}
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

function pendingVerbOf(
  operation: SandboxRowOperation | null,
): SandboxRowVerb | null {
  return operation?.kind === "pending" ? operation.verb : null;
}

function GiveAnotherButton(props: {
  /** `null` until the retention deadline is near. */
  readonly label: string | null;
  readonly busy: boolean;
  readonly pending: boolean;
  readonly onClick: () => void;
}): ReactNode {
  if (props.label === null) return null;
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      disabled={props.busy}
      data-testid="sandbox-row-give-another"
      onClick={props.onClick}
    >
      {props.pending ? (
        <AgentSpinningDots
          className={undefined}
          testId={undefined}
          variant={undefined}
        />
      ) : null}
      {props.label}
    </Button>
  );
}

/** Setup remedies stay inline only while the lifecycle still offers them. */
function settingsFailureInlineActions(
  menu: readonly SandboxRowAction[],
  kind: SandboxSummary["kind"],
  settingsFailure: boolean,
  pendingVerb: SandboxRowVerb | null,
): readonly SandboxRowAction[] {
  if (!settingsFailure || pendingVerb !== null) return [];
  return menu.filter(
    (action) =>
      action === "open-terminal" ||
      (action === "stop" && kind !== "automation"),
  );
}

/** A lone secondary action stays visible; larger groups share a menu. */
function SandboxRowMenu(props: {
  readonly actions: readonly SandboxRowAction[];
  readonly name: string;
  /** Heads the menu with the name its actions act on. */
  readonly labelled: boolean;
  readonly busy: boolean;
  readonly run: (action: SandboxRowAction) => void;
}): ReactNode {
  if (props.actions.length === 0) return null;
  const [onlyAction] = props.actions;
  if (props.actions.length === 1) {
    return (
      <Button
        type="button"
        variant={onlyAction === "destroy" ? "destructive-ghost" : "outline"}
        size="sm"
        disabled={props.busy}
        data-testid={`sandbox-row-menu-${onlyAction}`}
        aria-label={`${sandboxRowActionLabel(onlyAction)} ${props.name}`}
        onClick={() => props.run(onlyAction)}
      >
        {sandboxRowActionLabel(onlyAction)}
      </Button>
    );
  }
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label={`More actions for ${props.name}`}
          data-testid="sandbox-row-menu"
        >
          <MoreHorizontal className="size-3.5" aria-hidden />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" data-testid="sandbox-row-menu-content">
        {props.labelled ? (
          <DropdownMenuLabel className="wrap-anywhere">
            {props.name}
          </DropdownMenuLabel>
        ) : null}
        {props.actions
          .filter((action) => action !== "destroy")
          .map((action) => (
            <DropdownMenuItem
              key={action}
              disabled={props.busy}
              data-testid={`sandbox-row-menu-${action}`}
              onSelect={() => props.run(action)}
            >
              {sandboxRowActionLabel(action)}
            </DropdownMenuItem>
          ))}
        {props.actions.includes("destroy") ? (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              variant="destructive"
              data-testid="sandbox-row-menu-destroy"
              onSelect={() => props.run("destroy")}
            >
              {sandboxRowActionLabel("destroy")}
            </DropdownMenuItem>
          </>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function useSandboxSettingsPrimaryAction(
  summary: SandboxSummary,
  primary: SandboxRowAction | null,
): SandboxRowAction | null {
  const retryApplyingSupported = useSandboxRetryApplyingSupported(
    summary.hostId,
  );
  const repairGuestSetupSupported = useSandboxGuestSetupRepairSupported(
    summary.hostId,
  );
  if (primary !== "retry-applying" || retryApplyingSupported) return primary;
  return summary.guestConfigured === false && repairGuestSetupSupported
    ? "repair-setup"
    : null;
}

function SandboxRowPrimaryAction(props: {
  readonly primary: SandboxRowAction | null;
  readonly pendingVerb: SandboxRowVerb | null;
  readonly busy: boolean;
  readonly dialogOpen: boolean;
  readonly resumeOffered: boolean;
  readonly run: (action: SandboxRowAction) => void;
}): ReactNode {
  const { primary } = props;
  const pendingVerb =
    props.pendingVerb === "resume" && !props.resumeOffered
      ? null
      : props.pendingVerb;
  if (pendingVerb !== null) {
    return (
      <Button type="button" variant="outline" size="sm" disabled>
        <AgentSpinningDots
          className={undefined}
          testId={undefined}
          variant={undefined}
        />
        <span role="status">{sandboxVerbPendingLine(pendingVerb)}</span>
      </Button>
    );
  }
  if (primary === null) return null;
  return (
    <Button
      type="button"
      variant={primary === "destroy" ? "destructive" : "outline"}
      size="sm"
      disabled={props.busy}
      data-testid={`sandbox-row-${primary}`}
      onClick={() => props.run(primary)}
    >
      {props.busy &&
      !props.dialogOpen &&
      !(props.pendingVerb === "resume" && !props.resumeOffered) ? (
        <AgentSpinningDots
          className={undefined}
          testId={undefined}
          variant={undefined}
        />
      ) : null}
      {sandboxRowActionLabel(primary)}
    </Button>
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

function AutomationRetryFailure(props: {
  readonly terminal: AutomationTerminalControls | null;
  readonly offered: boolean;
}): ReactNode {
  const failure = props.terminal?.failure ?? null;
  if (!props.offered || failure === null) return null;
  return (
    <p role="alert" className="text-ui-xs text-destructive">
      {failure}
    </p>
  );
}

function SettingsApplyFailure(props: {
  readonly operation: "pending" | "failed" | null;
  readonly name: string;
}): ReactNode {
  if (props.operation !== "failed") return null;
  return (
    <p role="alert" className="text-ui-xs text-destructive">
      {props.name}'s settings still didn't apply · SBX-0520
    </p>
  );
}
