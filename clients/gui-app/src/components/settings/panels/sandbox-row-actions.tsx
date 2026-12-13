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
import { useSandboxDestroy } from "@/hooks/sandboxes/use-sandbox-destroy-mutation";
import {
  sandboxOperationShown,
  useSandboxOperation,
  type SandboxRowVerb,
  type SandboxRowOperation,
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
import { useSampledNow } from "@/lib/relative-time";
import {
  sandboxAddCreditsUrl,
  sandboxGiveAnotherLabel,
  sandboxRowActionLabel,
  sandboxRowActions,
  type SandboxPageConfiguration,
  type SandboxRowAction,
  type SandboxRowActions as RowActions,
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
  readonly teamPodAuthorized?: boolean;
  readonly targetName?: string;
  readonly summary: SandboxSummary;
  readonly configuration: SandboxPageConfiguration;
  readonly credits: SandboxPageConfiguration | null;
  readonly unreachable: boolean;
  readonly frozenOffersAddCredits: boolean;
  readonly settingsFailed: boolean;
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
  return (
    <SandboxLifecycleRowActions
      {...props}
      targetName={props.targetName ?? props.summary.displayName}
      settingsFailure={
        props.settingsFailed || props.summary.guestConfigured === false
      }
    />
  );
}

function settingsRowActions(props: SandboxRowActionsProps): RowActions {
  const { summary, configuration, credits } = props;
  const actions = sandboxRowActions(props);
  if (
    summary.kind !== "automation" ||
    !props.teamPodAuthorized ||
    configuration.kind !== "team" ||
    configuration.environmentId === null ||
    summary.environmentId !== configuration.environmentId ||
    credits?.kind !== "team" ||
    credits.teamId !== configuration.teamId ||
    credits.environmentId !== configuration.environmentId
  )
    return actions;

  // Only a released pod starts again. The public "Stopped" label also
  // covers VM states whose resume and start verbs do not apply to pods.
  const lifecycle = sandboxCardActions(
    summary.state,
    summary.frozen,
    summary.kind,
    true,
  ).filter(
    (action) =>
      action === "destroy" ||
      (action === "stop" && summary.state === "awake") ||
      (action === "start" && summary.state === "released"),
  );
  return { primary: actions.primary, menu: [...actions.menu, ...lifecycle] };
}

/** Retry needs the same permission as the menu. */
function settingsRowOperation(
  summary: SandboxSummary,
  operation: SandboxRowOperation | null,
  offered: (action: SandboxRowAction) => boolean,
): SandboxRowOperation | null {
  if (
    summary.kind === "automation" &&
    operation?.kind === "failed" &&
    !offered(operation.verb)
  )
    return null;
  return sandboxOperationShown(operation, offered);
}

function SandboxLifecycleRowActions(
  props: SandboxRowActionsProps & {
    readonly settingsFailure: boolean;
    readonly targetName: string;
  },
): ReactNode {
  const { summary, configuration, targetName } = props;
  const chooseAnother = useChooseAnotherHost();
  const verb = useSandboxVerb(summary.id);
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
  const openAutomationTerminal = useOpenAutomationTerminal({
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
  const now = useSampledNow();
  const actions = settingsRowActions(props);
  const primary = useSandboxSettingsPrimaryAction(summary, actions.primary);
  const giveAnother = sandboxGiveAnotherLabel(summary, now);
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
  const [dialog, setDialog] = useRowDialog(offered);
  const shownOperation = settingsRowOperation(summary, operation, offered);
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
      onSuccess: (outcome) =>
        toastSandboxVerbOutcome(pressed, outcome, targetName),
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
      <SettingsApplyFailure
        operation={applyingOperation}
        name={summary.displayName}
      />
      {giveAnother === null ? null : (
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={busy}
          data-testid="sandbox-row-give-another"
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
        >
          {patch.isPending ? (
            <AgentSpinningDots
              className={undefined}
              testId={undefined}
              variant={undefined}
            />
          ) : null}
          {giveAnother}
        </Button>
      )}
      <SandboxRowPrimaryAction
        primary={primary}
        pendingVerb={pendingVerb}
        busy={busy}
        resumeOffered={offered("resume")}
        dialogOpen={dialog !== null}
        run={run}
      />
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
      <Button
        type="button"
        variant="outline"
        size="sm"
        onClick={() => openSandboxDetails(summary.id)}
      >
        {DETAILS}
      </Button>
      <SandboxRowMenu
        actions={menuActions}
        name={targetName}
        showName={targetName !== summary.displayName}
        automation={summary.kind === "automation"}
        busy={busy}
        run={run}
      />
      <SandboxOperationFailure
        sandboxId={summary.id}
        name={targetName}
        configuration={props.credits ?? undefined}
        operation={shownOperation}
        busy={busy}
        onRetry={(pressed) => {
          if (pressed !== "destroy") return wake(pressed);
          const request =
            operation?.kind === "failed" ? operation.destroyRequest : undefined;
          // A pod may have woken or changed names since the failed press.
          // Never turn an idle-only batch retry into an unconditional Destroy.
          if (summary.kind === "automation" && request === undefined)
            run("destroy");
          else destroy.mutate(request);
        }}
      />
      <SandboxSuspendDialog
        sandbox={summary}
        open={dialog === "suspend"}
        onOpenChange={(open) => setDialog(open ? "suspend" : null)}
      />
      <SandboxStopDialog
        sandbox={summary}
        targetName={targetName}
        open={dialog === "stop"}
        onOpenChange={(open) => setDialog(open ? "stop" : null)}
      />
      <SandboxDestroyDialog
        sandbox={summary}
        targetName={targetName}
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
    </div>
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
  readonly showName: boolean;
  readonly automation: boolean;
  readonly busy: boolean;
  readonly run: (action: SandboxRowAction) => void;
}): ReactNode {
  if (props.actions.length === 0) return null;
  const [onlyAction] = props.actions;
  const destroyBusy = props.automation && props.busy;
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
        {props.showName ? (
          <DropdownMenuLabel className="max-w-[70vw] wrap-anywhere">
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
              disabled={destroyBusy}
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
