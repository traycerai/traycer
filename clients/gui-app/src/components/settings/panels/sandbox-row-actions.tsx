import { sandboxCapacityWait } from "@traycer-clients/shared/host-client/sandbox-control";
import { isRemoteHostDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import { SandboxCapacityWait } from "@/components/hosts/sandbox-capacity-wait";
import { useState, type ReactNode } from "react";
import { MoreHorizontal } from "lucide-react";
import { useNavigate } from "@tanstack/react-router";
import { openNewEpicIntent } from "@/lib/commands/actions/new-epic";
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
  SandboxSuspendDialog,
} from "@/components/hosts/sandbox-confirm-dialogs";
import { useOpenAutomationTerminal } from "@/components/settings/panels/use-open-automation-terminal";
import { useOpenSandboxOnLanding } from "@/components/settings/panels/use-open-sandbox-on-landing";
import { sandboxCardActions } from "@/components/hosts/sandbox-card-model";
import { SandboxOperationFailure } from "@/components/hosts/sandbox-operation-failure";
import { SandboxFailedRowActions } from "@/components/hosts/sandbox-failed-row-actions";
import { toastSandboxVerbOutcome } from "@/components/hosts/sandbox-confirm-model";
import { useComposerSurfaceHostKey } from "@/hooks/host/use-composer-surface-host-pin";
import { useHostDirectoryEntry } from "@/hooks/host/use-host-directory-entry";
import { useSandboxDestroy } from "@/hooks/sandboxes/use-sandbox-destroy-mutation";
import {
  sandboxOperationShown,
  sandboxRetryConfirmation,
  useSandboxOperation,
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
import { useOpenLink } from "@/lib/links/open-link";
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
import { openSandboxDetails } from "@/stores/sandboxes/sandbox-details-store";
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
  /**
   * Whether the row is in reach of the screen or has had focus. A row that
   * is not shows the same controls at rest, with none of the reads and
   * writes behind them.
   */
  readonly live: boolean;
  /**
   * The row's minute clock. The actions read the row's rather than their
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
): readonly [
  RowDialog | null,
  (dialog: RowDialog | null) => void,
  (dialog: RowDialog) => boolean,
] {
  const [dialog, setDialog] = useState<RowDialog | null>(null);
  // A dialog mounts when it first opens and stays, so it closes as it opens.
  const [opened, setOpened] = useState<readonly RowDialog[]>([]);
  const confirming = dialog === null ? undefined : CONFIRMS[dialog];
  if (confirming !== undefined && !offered(confirming)) setDialog(null);
  if (dialog !== null && !opened.includes(dialog)) {
    setOpened([...opened, dialog]);
  }
  const mounted = (candidate: RowDialog): boolean =>
    candidate === dialog || opened.includes(candidate);
  return [dialog, setDialog, mounted];
}

/**
 * One primary button, inline recovery and Details controls, and a More menu.
 * Give it another <period> appears before the retention deadline.
 * Interrupting and ending actions confirm in their dialogs; a wake is one click
 * after the row says who pays.
 */
export function SandboxRowActions(props: SandboxRowActionsProps): ReactNode {
  if (props.summary.state === "failed" && props.summary.kind !== "automation") {
    return (
      <SandboxFailedRowActions
        summary={props.summary}
        configuration={props.configuration}
        credits={props.credits}
      />
    );
  }
  const settingsFailure =
    props.settingsFailed || props.summary.guestConfigured === false;
  return props.live ? (
    <SandboxLifecycleRowActions {...props} settingsFailure={settingsFailure} />
  ) : (
    <SandboxRestingRowActions {...props} settingsFailure={settingsFailure} />
  );
}

/**
 * The controls a live row shows before anything is pending, with nothing
 * behind them: a row at rest is out of reach of the pointer, and the focus
 * that reaches one makes it live and lands on the same control there.
 */
function SandboxRestingRowActions(
  props: SandboxRowActionsProps & { readonly settingsFailure: boolean },
): ReactNode {
  const { summary } = props;
  const actions = settingsRowActions(props);
  const primary = useSandboxSettingsPrimaryAction(summary, actions.primary);
  const inlineActions = settingsFailureInlineActions(
    actions.menu,
    props.settingsFailure,
    null,
  );
  const atRest = (): void => undefined;
  return (
    <div className="flex max-w-full min-w-0 flex-wrap items-center gap-2">
      <SandboxRowActionButtons
        summary={summary}
        name={sandboxRowName(summary, props.pod)}
        labelled={props.pod !== null}
        giveAnother={sandboxGiveAnotherLabel(summary, props.now)}
        givingAnother={false}
        onGiveAnother={atRest}
        primary={primary}
        pendingVerb={null}
        busy={false}
        resumeOffered={
          actions.primary === "resume" || actions.menu.includes("resume")
        }
        dialogOpen={false}
        inlineActions={inlineActions}
        menuActions={actions.menu.filter(
          (action) => !inlineActions.includes(action),
        )}
        settingsFailure={props.settingsFailure}
        onChooseAnother={atRest}
        run={atRest}
      />
    </div>
  );
}

function useRowAutomationTerminal(
  summary: SandboxSummary,
  configuration: SandboxPageConfiguration,
) {
  return useOpenAutomationTerminal({
    existing: {
      hostId: summary.hostId,
      sandboxId: summary.id,
      awake: summary.state === "awake",
    },
    teamEnvironmentId:
      summary.kind === "automation" && configuration.kind === "team"
        ? summary.environmentId
        : null,
  });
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

/** The host registry can see a pod wake before its row does. */
function useRegistryAwake(hostId: string): boolean {
  const entry = useHostDirectoryEntry(hostId);
  return (
    entry !== null &&
    isRemoteHostDirectoryEntry(entry) &&
    entry.sandbox?.state === "awake"
  );
}

function SandboxLifecycleRowActions(
  props: SandboxRowActionsProps & { readonly settingsFailure: boolean },
): ReactNode {
  const { summary, configuration } = props;
  const name = sandboxRowName(summary, props.pod);
  const chooseAnother = useChooseAnotherHost();
  const verb = useSandboxVerb(summary);
  const destroy = useSandboxDestroy(summary);
  const operation = useSandboxOperation(summary.id);
  const pendingVerb = operation?.kind === "pending" ? operation.verb : null;
  const patch = useSandboxPatch(summary.id);
  const repair = useSandboxRepairGuestConfigurationOnHost(summary.hostId);
  const repairGuestSetup = useSandboxRepairGuestSetupOnHost(summary.hostId);
  const applyingOperation = useSandboxSettingsOperation(summary.hostId);
  const openLink = useOpenLink();
  const runnerHost = useRunnerHost();
  const openOnLanding = useOpenSandboxOnLanding();
  const openAutomationTerminal = useRowAutomationTerminal(
    summary,
    configuration,
  );
  const registryAwake = useRegistryAwake(summary.hostId);
  const actions = settingsRowActions(props);
  const primary = useSandboxSettingsPrimaryAction(summary, actions.primary);
  const giveAnother = sandboxGiveAnotherLabel(summary, props.now);
  const inlineActions = settingsFailureInlineActions(
    actions.menu,
    props.settingsFailure,
    pendingVerb,
  );
  const menuActions =
    pendingVerb === null
      ? actions.menu.filter((action) => !inlineActions.includes(action))
      : [];
  const offered = (action: SandboxRowAction): boolean =>
    actions.primary === action || actions.menu.includes(action);
  const [dialog, setDialog, dialogMounted] = useRowDialog(offered);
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
    openAutomationTerminal.starting;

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
    retry: () => openAutomationTerminal.retry(),
    "retry-applying": () => repair.mutate({}),
    "repair-setup": () => repairGuestSetup.mutate({}),
    "open-tab": () =>
      openOnLanding(summary, configuration, { terminal: false }),
    "open-terminal": () =>
      summary.kind === "automation"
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

  return (
    <div className="flex max-w-full min-w-0 flex-wrap items-center gap-2">
      {openAutomationTerminal.failure ? (
        <p role="alert" className="text-ui-xs text-destructive">
          {openAutomationTerminal.failure}
        </p>
      ) : null}
      <SettingsApplyFailure operation={applyingOperation} name={name} />
      <SandboxRowActionButtons
        summary={summary}
        name={name}
        labelled={props.pod !== null}
        giveAnother={giveAnother}
        givingAnother={patch.isPending}
        onGiveAnother={() =>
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
        primary={primary}
        pendingVerb={pendingVerb}
        busy={busy}
        resumeOffered={offered("resume")}
        dialogOpen={dialog !== null}
        inlineActions={inlineActions}
        menuActions={menuActions}
        settingsFailure={props.settingsFailure}
        onChooseAnother={chooseAnother}
        run={run}
      />
      <SandboxOperationFailure
        sandboxId={summary.id}
        name={name}
        configuration={props.credits ?? undefined}
        operation={
          sandboxCapacityWait(summary) === null ? shownOperation : null
        }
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
      <SandboxRowDialogs
        summary={summary}
        name={name}
        hostAwake={registryAwake}
        dialog={dialog}
        setDialog={setDialog}
        mounted={dialogMounted}
      />
    </div>
  );
}

/** The row's confirmations and editors: each mounts on its first open. */
function SandboxRowDialogs(props: {
  readonly summary: SandboxSummary;
  /** The row's name as shown, a pod's label included. */
  readonly name: string;
  readonly hostAwake: boolean;
  readonly dialog: RowDialog | null;
  readonly setDialog: (dialog: RowDialog | null) => void;
  readonly mounted: (dialog: RowDialog) => boolean;
}): ReactNode {
  const { summary, name, dialog, setDialog, mounted } = props;
  return (
    <>
      {mounted("suspend") ? (
        <SandboxSuspendDialog
          sandbox={summary}
          open={dialog === "suspend"}
          onOpenChange={(open) => setDialog(open ? "suspend" : null)}
        />
      ) : null}
      {mounted("stop") ? (
        <SandboxStopDialog
          sandbox={summary}
          name={name}
          open={dialog === "stop"}
          onOpenChange={(open) => setDialog(open ? "stop" : null)}
        />
      ) : null}
      {mounted("destroy") ? (
        <SandboxDestroyDialog
          sandbox={summary}
          name={name}
          hostAwake={props.hostAwake}
          open={dialog === "destroy"}
          onOpenChange={(open) => setDialog(open ? "destroy" : null)}
          onDestroyed={null}
        />
      ) : null}
      {mounted("keep") ? (
        <SandboxKeepDialog
          sandbox={summary}
          open={dialog === "keep"}
          onOpenChange={(open) => setDialog(open ? "keep" : null)}
        />
      ) : null}
      {mounted("rename") ? (
        <SandboxRenameDialog
          sandbox={summary}
          open={dialog === "rename"}
          onOpenChange={(open) => setDialog(open ? "rename" : null)}
        />
      ) : null}
      {mounted("idle") ? (
        <SandboxIdleSettingsDialog
          sandbox={summary}
          open={dialog === "idle"}
          onOpenChange={(open) => setDialog(open ? "idle" : null)}
        />
      ) : null}
    </>
  );
}

/** A row's controls, the same whether the row is live or at rest. */
function SandboxRowActionButtons(props: {
  readonly summary: SandboxSummary;
  /** The row's name as shown, a pod's label included. */
  readonly name: string;
  /** Heads the menu with that name. */
  readonly labelled: boolean;
  readonly giveAnother: string | null;
  readonly givingAnother: boolean;
  readonly onGiveAnother: () => void;
  readonly primary: SandboxRowAction | null;
  readonly pendingVerb: SandboxRowVerb | null;
  readonly busy: boolean;
  readonly resumeOffered: boolean;
  readonly dialogOpen: boolean;
  readonly inlineActions: readonly SandboxRowAction[];
  readonly menuActions: readonly SandboxRowAction[];
  readonly settingsFailure: boolean;
  readonly onChooseAnother: () => void;
  readonly run: (action: SandboxRowAction) => void;
}): ReactNode {
  const { summary, busy, run } = props;
  return (
    <>
      {props.giveAnother === null ? null : (
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={busy}
          data-testid="sandbox-row-give-another"
          onClick={props.onGiveAnother}
        >
          {props.givingAnother ? (
            <AgentSpinningDots
              className={undefined}
              testId={undefined}
              variant={undefined}
            />
          ) : null}
          {props.giveAnother}
        </Button>
      )}
      {sandboxCapacityWait(summary) !== null ? (
        <SandboxCapacityWait summary={summary} />
      ) : (
        <SandboxRowPrimaryAction
          primary={props.primary}
          pendingVerb={props.pendingVerb}
          busy={busy}
          resumeOffered={props.resumeOffered}
          dialogOpen={props.dialogOpen}
          run={run}
        />
      )}
      {props.inlineActions.map((action) => (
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
          onClick={props.onChooseAnother}
        >
          Choose another host
        </Button>
      ) : null}
      <Button
        type="button"
        variant="outline"
        size="sm"
        onClick={() => openSandboxDetails(summary.id)}
      >
        {DETAILS}
      </Button>
      <SandboxRowMenu
        actions={props.menuActions}
        name={props.name}
        labelled={props.labelled}
        busy={busy}
        run={run}
      />
    </>
  );
}

/** Setup remedies stay inline only while the lifecycle still offers them. */
function settingsFailureInlineActions(
  menu: readonly SandboxRowAction[],
  settingsFailure: boolean,
  pendingVerb: SandboxRowVerb | null,
): readonly SandboxRowAction[] {
  if (!settingsFailure || pendingVerb !== null) return [];
  return menu.filter(
    (action) => action === "open-terminal" || action === "stop",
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

function useChooseAnotherHost(): () => void {
  const surfaceKey = useComposerSurfaceHostKey();
  const navigate = useNavigate();
  const { close } = useSystemTabModalActions();
  return () => {
    void useStagedSandboxStore.getState().pick(surfaceKey, null, null);
    close();
    activateTabIntent(navigate, openNewEpicIntent(), undefined);
  };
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
