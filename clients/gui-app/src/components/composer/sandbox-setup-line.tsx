import { openActiveModelPickerForHarness } from "@/lib/commands/active-model-picker-registry";
import type { GuiHarnessId } from "@traycer/protocol/host/index";
import { sandboxCapacityFailureMessage } from "@/hooks/sandboxes/sandbox-failure-copy";
import { createContext, use, useState, type ReactNode } from "react";
import { toast } from "sonner";
import {
  sandboxSupportReference,
  type SandboxSummary,
} from "@traycer/protocol/host/sandbox-control";
import {
  CapacityWaitLine,
  SandboxCapacityWait,
  SandboxStartCapacityWait,
} from "@/components/hosts/sandbox-capacity-wait";
import { useSandboxWaitCanceller } from "@/hooks/sandboxes/use-sandbox-wait-canceller";
import { AlertCircle, Check, ChevronDown, ChevronRight } from "lucide-react";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import {
  useBuyingOffer,
  useOpenBillingPage,
} from "@/hooks/buying/use-buying-offer";
import { useConfigurationBillingUrl } from "@/hooks/sandboxes/use-configuration-billing-url";
import { useNoCreditsFallback } from "@/hooks/sandboxes/use-stage-fallback-host-line";
import { useOffersAddCredits } from "@/hooks/sandboxes/use-team-billing-admin";
import { useClipboardCopy } from "@/hooks/ui/use-clipboard-copy";
import { useElapsedSeconds } from "@/hooks/use-elapsed-seconds";
import { formatStopwatch } from "@/lib/format-duration";
import { formatMessageTimeWithSeconds } from "@/lib/relative-time";
import { creditLine, shownShortfallMc } from "@/lib/buying/buying-offer";
import { STAGED_TAKING_LONGER_MS } from "@/lib/sandboxes/staged-sandbox-run";
import {
  stageConfigurationCopy,
  type StageConfiguration,
} from "@/lib/sandboxes/sandbox-stage-model";
import { sandboxSupportReferenceLine } from "@/lib/sandboxes/sandbox-row-lines";
import {
  ADD_CREDITS_LINK,
  CANCEL,
  CANCEL_AND_KEEP_THE_DRAFT,
  CANCEL_THE_MESSAGE,
  CHANGE_SHAPE_OR_REGION,
  CHOOSE_A_SMALLER_SHAPE,
  DETAILS,
  DONT_OPEN_TERMINAL,
  COPY_SUPPORT_REFERENCE,
  COULDNT_VERIFY_BALANCE,
  KEEP_WAITING,
  MESSAGE_STILL_PENDING,
  OPEN_TERMINAL,
  OPEN_TERMINAL_INSTEAD,
  RESUMING_SANDBOX,
  RESUMING_TAKING_LONGER,
  RETRY,
  RETRY_APPLYING,
  RETRY_CREATION,
  SANDBOXES_UNAVAILABLE,
  STARTING_SANDBOX,
  STARTING_TAKING_LONGER,
  STEP_CREATING,
  STEP_DELIVERING,
  STEP_OPENING_TERMINAL,
  STEP_RESUMING,
  STOP,
  configurationLabel,
  couldntResumeLine,
  couldntStartLine,
  sandboxCreditShortLine,
  shapeNotOfferedLine,
  readyButNotSentLine,
  readySecondsLabel,
  idleRuleLine,
  SANDBOX_READY,
  SANDBOX_AWAKE,
  sandboxAgentUnavailableLine,
  traycerOffOnSandboxLine,
  stepApplyingSettings,
  takingLongerDetail,
} from "@/lib/sandboxes/sandbox-strings";
import { CHAT_TRANSCRIPT_COLUMN_CLASS } from "@/components/chat/chat-transcript-column";
import { useReadingWidthStyle } from "@/lib/layout-overrides";
import { cn } from "@/lib/utils";
import {
  preparingDraft,
  stagedSandboxProvedGone,
  stagedSandboxRested,
  type StagedSandbox,
  type StagedSandboxFailure,
  type StagedSandboxStep,
} from "@/stores/composer/staged-sandbox-store";
import { requestSandboxPage } from "@/stores/sandboxes/sandbox-page-request-store";
import { sandboxSettingsStepsLine } from "@traycer/protocol/host/sandbox-settings";

/** The same ruled setup treatment and counter for a shell waiting on Automations. */
export function SandboxStartingLine(props: {
  readonly startedAt: number;
}): ReactNode {
  const seconds = useElapsedSeconds(props.startedAt, 0, null);
  return (
    <SandboxSetupLineFrame
      expanded={false}
      onToggle={null}
      trailing={null}
      head={
        <>
          <AgentSpinningDots
            className={undefined}
            testId={undefined}
            variant={undefined}
          />
          <span>{`Starting Automations · ${formatStopwatch(seconds)}`}</span>
        </>
      }
    >
      {null}
    </SandboxSetupLineFrame>
  );
}

/** The setup line of a start whose stage is not known. */
export function SandboxStartUnknownLine(): ReactNode {
  return <PlainSetupLine said={STARTING_SANDBOX} />;
}

/** The setup line of a message on its way to its sandbox, its stage already gone. */
export function SandboxDeliveringLine(): ReactNode {
  return <PlainSetupLine said={STEP_DELIVERING} />;
}

/** With no stage there is nothing to time or press. */
function PlainSetupLine(props: { readonly said: string }): ReactNode {
  return (
    <SandboxSetupLineFrame
      expanded={false}
      onToggle={null}
      trailing={null}
      head={
        <>
          <AgentSpinningDots
            className={undefined}
            testId={undefined}
            variant={undefined}
          />
          <span className="text-foreground/85">{props.said}</span>
        </>
      }
    >
      {null}
    </SandboxSetupLineFrame>
  );
}

const OpeningChatStatus = createContext(false);

function SandboxSetupLineFrame(props: {
  readonly expanded: boolean;
  readonly onToggle: (() => void) | null;
  readonly head: ReactNode;
  readonly trailing: ReactNode;
  readonly children: ReactNode;
}): ReactNode {
  const compact = use(OpeningChatStatus) && !props.expanded;
  const ChevronIcon = props.expanded ? ChevronDown : ChevronRight;
  return (
    <div
      className="flex w-full min-w-0 flex-col gap-1"
      data-testid="sandbox-setup-line"
    >
      <div
        className={cn(
          "flex min-w-0 items-center gap-3",
          compact && "h-lh text-ui-xs",
        )}
      >
        <span aria-hidden className="h-px min-w-0 flex-1 bg-border/60" />
        {props.onToggle === null ? (
          <div
            role="status"
            className="flex items-center gap-2 text-ui-xs text-muted-foreground"
          >
            {props.head}
          </div>
        ) : (
          <button
            type="button"
            aria-expanded={props.expanded}
            data-testid="sandbox-setup-line-toggle"
            onClick={props.onToggle}
            className={cn(
              "flex min-w-0 items-center gap-2 rounded-sm text-left text-ui-xs text-muted-foreground outline-none transition-colors hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring wrap-anywhere",
              compact ? "whitespace-nowrap [&>span]:truncate" : "flex-wrap",
            )}
          >
            {props.head}
            <ChevronIcon aria-hidden className="size-3 shrink-0" />
          </button>
        )}
        {props.trailing}
        <span aria-hidden className="h-px min-w-0 flex-1 bg-border/60" />
      </div>
      {props.children}
    </div>
  );
}

/** What the line's buttons do, wired by the surface that owns the stage. */
export interface SandboxSetupLineActions {
  readonly onKeepWaiting: () => void;
  /** Withdraw the local start or message without cancelling a queued wake. */
  readonly onCancel: (() => void) | null;
  /** Withdraw only the terminal start that owns the cancelled wait. */
  readonly onWaitCancelled: (() => void) | null;
  readonly onChooseAnotherHost: (() => void) | null;
  readonly chooseAnotherHostLabel: string;
  /** A new create with a new key, after a terminal failure. */
  readonly onRetryCreation: () => void;
  /** The same create or wake again, with the same key. */
  readonly onRetry: () => void;
  /** The send handed to the ready sandbox, made again from its draft. */
  readonly onSendAgain: () => void;
  /** The shape sheet: Change shape or region, Choose a smaller shape. */
  readonly onChangeShape: (() => void) | null;
  /** Repairs the settings on the new host, then waits again. */
  readonly onRetryApplying: (() => void) | null;
  /** Repairs an older sandbox without acknowledging its settings. */
  readonly onRepairSetup: (() => void) | null;
  readonly repairSetupPending?: boolean;
  readonly applyingPending?: boolean;
  readonly applyingError?: boolean;
  readonly onStop: (() => void) | null;
  /**
   * A folderless terminal on the new host: Open terminal while the sandbox starts
   * and the settings branch, Open terminal instead on the no-provider
   * refusal. `null` until the host can open one, or where the surface cannot.
   */
  readonly onOpenTerminal: (() => void) | null;
  /** Omit to open the active picker. `null` hides the action. */
  readonly onChooseModel?: (() => void) | null;
}

/** The facts the line reads beyond the stage. */
export interface SandboxSetupLineFacts {
  readonly readinessLine?: string | null;
  readonly setupHeld?: "held" | "recovered" | null;
  /** The region and shape, for the shape refusal. */
  readonly regionLabel: string;
  readonly shapeLabel: string;
  /** A cheaper shape the balance covers exists. */
  readonly smallerShapeAffordable: boolean;
  /** Whether the stage's sandbox is awake now; `null` before its row is listed. */
  readonly sandboxAwake: boolean | null;
  /**
   * The stage's sandbox is listed awake and no start or resume of it is
   * under way: Stop is offered only then.
   */
  readonly sandboxStoppable: boolean;
  /** The stage's sandbox is listed suspended or stopped. */
  readonly sandboxResting: boolean;
  /** Copy from the resting row for this send's wake refusal. */
  readonly sandboxWakeRefusalMessage: string | null;
  readonly capacityWaitSummary?: SandboxSummary | undefined;
  /** The start carries no message: all it opens is a terminal. */
  readonly terminalOnly: boolean;
  /** Whose credits pay for the stage's sandbox; `null` for a team the app cannot name. */
  readonly credits: StageConfiguration | null;
  /** Whose credits a Retry that creates again uses. */
  readonly retryPayer?: string | null;
}

/**
 * The setup line a staged sandbox's first action draws above the draft
 * (the sandboxes plan): the worktree setup line's look (a hairline rule each
 * side, a spinner, `Starting sandbox · <name> · m:ss`, a chevron), driven by
 * the stage instead of persisted `setup.*` events, since no chat exists
 * before the host does. The elapsed counter is its only timing. A refusal
 * before anything was created is said in its place, above the draft, with
 * its remedies; the draft is kept on every branch.
 */
export function SandboxSetupLine(props: {
  readonly stage: StagedSandbox;
  /** The sandbox's name: the sheet's, else the one its create sends. */
  readonly name: string;
  readonly facts: SandboxSetupLineFacts;
  readonly actions: SandboxSetupLineActions;
  /** Only an undispatched send with exclusive ownership can be withdrawn. */
  readonly withdrawalAllowed?: boolean;
  /** A wait for room has one Cancel, which also withdraws the message. */
  readonly waitCancelWithdraws?: boolean;
  readonly harnessId?: GuiHarnessId;
  readonly notSentMessage?: string | undefined;
}): ReactNode {
  const { stage } = props;
  const actions =
    props.withdrawalAllowed === false
      ? {
          ...props.actions,
          onCancel: null,
          onWaitCancelled: null,
          onChooseAnotherHost: null,
          onStop: null,
          onChangeShape: null,
        }
      : {
          ...props.actions,
          onStop:
            stage.createdSandboxId !== null && props.facts.sandboxStoppable
              ? props.actions.onStop
              : null,
        };
  const failure = stage.failure;
  if (props.facts.capacityWaitSummary !== undefined) {
    return (
      <SandboxCapacityWaitLine
        name={props.name}
        summary={props.facts.capacityWaitSummary}
        terminalOnly={props.facts.terminalOnly}
        waitCancelWithdraws={props.waitCancelWithdraws === true}
        withdrawalAllowed={props.withdrawalAllowed}
        onCancel={actions.onCancel}
        onWaitCancelled={actions.onWaitCancelled}
      />
    );
  }
  if (failure !== null && isRefusal(failure)) {
    return (
      <SandboxRefusalLine
        stage={stage}
        name={props.name}
        failure={failure}
        notSentMessage={props.notSentMessage}
        harnessId={props.harnessId}
        facts={props.facts}
        actions={actions}
      />
    );
  }
  if (stage.phase === "staged" || stage.startedAt === null) {
    const readinessLine = props.facts.readinessLine ?? null;
    return stage.target.kind !== "new" || readinessLine === null ? null : (
      <div className="flex w-full min-w-0 items-center gap-3">
        <span aria-hidden className="h-px min-w-0 flex-1 bg-border/60" />
        <p
          className="m-0 min-w-0 text-center text-ui-xs text-muted-foreground wrap-anywhere"
          data-testid="sandbox-staged-readiness"
        >
          {readinessLine}
        </p>
        <span aria-hidden className="h-px min-w-0 flex-1 bg-border/60" />
      </div>
    );
  }
  // A sandbox that rested on its own is said by its state footer, never by
  // a create still on its way. A send this window can't give back stays
  // here, with the person's way to wake it.
  if (stagedSandboxRested(stage, props.facts.sandboxResting)) {
    return props.withdrawalAllowed === false ? (
      <div
        role="status"
        className="flex w-full min-w-0 items-center gap-3 text-ui-xs text-muted-foreground"
        data-testid="sandbox-rested-held-line"
      >
        <span aria-hidden className="h-px min-w-0 flex-1 bg-border/60" />
        <div className="flex min-w-0 flex-wrap items-center justify-center gap-x-2 gap-y-1">
          {props.facts.terminalOnly ? null : (
            <span className="text-foreground/85">{MESSAGE_STILL_PENDING}</span>
          )}
          <LineButton
            label={RETRY}
            testId="sandbox-rested-held-retry"
            onClick={actions.onRetry}
          />
        </div>
        <span aria-hidden className="h-px min-w-0 flex-1 bg-border/60" />
      </div>
    ) : null;
  }
  if (props.facts.setupHeld)
    return <HeldSetupLine {...props} actions={actions} />;
  return (
    <SandboxProgressLine
      key={String(stage.failure !== null)}
      stage={stage}
      name={props.name}
      startedAt={stage.startedAt}
      facts={props.facts}
      actions={actions}
    />
  );
}

/**
 * The wait's Cancel also withdraws the terminal request once cancellation
 * succeeds. Without that capability the local action withdraws only the
 * terminal request. A message keeps its separate withdrawal action, except
 * in its own chat (`waitCancelWithdraws`).
 */
function SandboxCapacityWaitLine(props: {
  readonly name: string;
  readonly summary: SandboxSummary;
  readonly terminalOnly: boolean;
  readonly waitCancelWithdraws: boolean;
  readonly withdrawalAllowed: boolean | undefined;
  readonly onCancel: (() => void) | null;
  readonly onWaitCancelled: SandboxSetupLineActions["onWaitCancelled"];
}): ReactNode {
  const waitCancels = useSandboxWaitCanceller() !== null;
  let wait: ReactNode;
  if (props.waitCancelWithdraws && props.withdrawalAllowed === false)
    // A press would end the wait and leave the message pending.
    wait = <CapacityWaitLine actionOnly={false}>{null}</CapacityWaitLine>;
  else if (waitCancels && (props.terminalOnly || props.waitCancelWithdraws))
    wait = (
      <SandboxStartCapacityWait
        summary={props.summary}
        onCancelled={props.onWaitCancelled}
      />
    );
  else
    wait = (
      <>
        <SandboxCapacityWait summary={props.summary} />
        <LineButton
          label={capacityWaitCancelLabel(
            props.terminalOnly,
            props.withdrawalAllowed,
          )}
          testId="sandbox-setup-cancel"
          onClick={props.onCancel}
        />
      </>
    );
  return (
    <SandboxSetupLineFrame
      expanded
      onToggle={null}
      trailing={null}
      head={
        <>
          <AgentSpinningDots
            className={undefined}
            testId={undefined}
            variant={undefined}
          />
          <span className="text-foreground/85">{props.name}</span>
        </>
      }
    >
      {/* muted-fill-ok: the line renders on the composer/chat canvas, not a raised surface */}
      <div className="mx-auto flex w-full min-w-0 flex-wrap items-center gap-2 rounded-md border border-border/60 bg-muted/30 p-3 text-ui-xs text-muted-foreground wrap-anywhere">
        {wait}
      </div>
    </SandboxSetupLineFrame>
  );
}

/**
 * A capacity wait's way out: a composer keeps its draft, a pending send
 * withdraws its message, and a terminal start has neither.
 */
function capacityWaitCancelLabel(
  terminalOnly: boolean,
  withdrawalAllowed: boolean | undefined,
): string {
  if (terminalOnly) return DONT_OPEN_TERMINAL;
  return withdrawalAllowed === undefined
    ? CANCEL_AND_KEEP_THE_DRAFT
    : CANCEL_THE_MESSAGE;
}

function HeldSetupLine(props: Parameters<typeof SandboxSetupLine>[0]) {
  const { stage, actions } = props;
  return (
    <SandboxSetupLineFrame
      expanded
      onToggle={null}
      trailing={null}
      head={
        <>
          <AlertCircle
            aria-hidden
            className="size-3.5 shrink-0 text-destructive"
          />
          <span className="text-foreground/85">{props.name}</span>
        </>
      }
    >
      {/* muted-fill-ok: the line renders on the composer/chat canvas, not a raised surface */}
      <div className="mx-auto flex w-full min-w-0 flex-wrap gap-2 rounded-md border border-border/60 bg-muted/30 p-3 text-ui-xs text-muted-foreground">
        {props.facts.setupHeld === "recovered" &&
        props.withdrawalAllowed === undefined &&
        !preparingDraft(stage) ? (
          <FailedRetryButton gone={false} resuming actions={actions} />
        ) : null}
        <SettingsFailureButtons
          stage={stage}
          terminalOnly={props.facts.terminalOnly}
          actions={actions}
          held
        />
      </div>
    </SandboxSetupLineFrame>
  );
}

type RefusalFailure = Extract<
  StagedSandboxFailure,
  {
    readonly kind:
      | "credits"
      | "unverified"
      | "shape"
      | "unavailable"
      | "refused"
      | "no-provider"
      | "traycer-off"
      | "agent-setup-failed"
      | "not-sent";
  }
>;

function isRefusal(failure: StagedSandboxFailure): failure is RefusalFailure {
  return (
    failure.kind === "credits" ||
    failure.kind === "unverified" ||
    failure.kind === "shape" ||
    failure.kind === "unavailable" ||
    failure.kind === "refused" ||
    failure.kind === "no-provider" ||
    failure.kind === "traycer-off" ||
    failure.kind === "agent-setup-failed" ||
    failure.kind === "not-sent"
  );
}

function SandboxRefusalLine(props: {
  readonly stage: StagedSandbox;
  readonly name: string;
  readonly failure: RefusalFailure;
  readonly notSentMessage: string | undefined;
  readonly harnessId: GuiHarnessId | undefined;
  readonly facts: SandboxSetupLineFacts;
  readonly actions: SandboxSetupLineActions;
}): ReactNode {
  const { failure, actions } = props;
  const { credits } = props.facts;
  const offer = useBuyingOffer();
  const offersAddCredits = useOffersAddCredits(credits);
  let sentence: string;
  let remedies: ReactNode;
  switch (failure.kind) {
    case "credits":
      sentence = sandboxCreditShortLine(
        credits,
        failure.creditSource ?? null,
        shownShortfallMc(failure.shortfallMc, offer),
        {
          waking: props.stage.target.kind === "existing",
          context: "sentence",
        },
      );
      if (offersAddCredits) sentence = creditLine(sentence, null, offer);
      remedies = (
        <CreditsRefusalRemedies
          credits={credits}
          fallback={props.stage.target.configuration}
          offersAddCredits={offersAddCredits}
          smallerShapeAffordable={props.facts.smallerShapeAffordable}
          onChangeShape={actions.onChangeShape}
        />
      );
      break;
    case "unverified":
      sentence = COULDNT_VERIFY_BALANCE;
      remedies = (
        <RefusalRetry
          payer={props.facts.retryPayer}
          onRetry={actions.onRetry}
        />
      );
      break;
    case "shape":
      sentence = shapeNotOfferedLine(
        props.facts.regionLabel,
        props.facts.shapeLabel,
      );
      remedies = (
        <LineButton
          label={CHANGE_SHAPE_OR_REGION}
          testId="sandbox-refusal-change-shape"
          onClick={actions.onChangeShape}
        />
      );
      break;
    case "unavailable":
      sentence = SANDBOXES_UNAVAILABLE;
      remedies = (
        <RefusalRetry
          payer={props.facts.retryPayer}
          onRetry={actions.onRetry}
        />
      );
      break;
    case "refused":
      sentence = failure.message;
      remedies = null;
      break;
    case "no-provider":
    case "traycer-off":
    case "agent-setup-failed":
      sentence = agentRefusalSentence(failure, props);
      remedies = <SandboxAgentRefusalRemedies actions={actions} />;
      break;
    case "not-sent":
      // Kept: the draft is still there, and Retry hands it to the sandbox.
      sentence = props.notSentMessage ?? readyButNotSentLine(props.name);
      remedies = (
        <LineButton
          label={RETRY}
          testId="sandbox-refusal-send-again"
          onClick={actions.onSendAgain}
        />
      );
      break;
  }
  return (
    <div
      role="alert"
      className="flex w-full min-w-0 flex-col gap-1"
      data-testid="sandbox-refusal-line"
      data-refusal={failure.kind}
    >
      <div className="flex min-w-0 items-center gap-3">
        <span aria-hidden className="h-px min-w-0 flex-1 bg-border/60" />
        <div className="flex items-center gap-2 text-ui-xs text-muted-foreground">
          <AlertCircle
            aria-hidden
            className="size-3.5 shrink-0 text-destructive"
          />
          <span className="text-foreground/85">{props.name}</span>
        </div>
        <span aria-hidden className="h-px min-w-0 flex-1 bg-border/60" />
      </div>
      {/* muted-fill-ok: the line renders on the composer/chat canvas, not a raised surface */}
      <div className="mx-auto flex w-full min-w-0 flex-col gap-2 rounded-md border border-border/60 bg-muted/30 p-3 text-ui-xs text-muted-foreground wrap-anywhere">
        <p className="m-0 text-foreground/85">{sentence}</p>
        <div className="flex flex-wrap gap-2">
          {remedies}
          <SandboxFailureExitActions
            stage={props.stage}
            terminalOnly={props.facts.terminalOnly}
            cancelLabel={
              props.facts.terminalOnly ? null : withdrawLabel(props.stage)
            }
            actions={actions}
            prefix="sandbox-refusal"
          />
        </div>
      </div>
    </div>
  );
}

function CreditsRefusalRemedies(props: {
  readonly credits: StageConfiguration | null;
  readonly fallback: StageConfiguration;
  readonly offersAddCredits: boolean;
  readonly smallerShapeAffordable: boolean;
  readonly onChangeShape: (() => void) | null;
}): ReactNode {
  // Add credits is offered only for credits the app can name.
  const billingUrl = useConfigurationBillingUrl(
    props.credits ?? props.fallback,
  );
  const offer = useBuyingOffer();
  const openBillingPage = useOpenBillingPage();
  return (
    <>
      {props.offersAddCredits && offer === "link" ? (
        <LineButton
          label={ADD_CREDITS_LINK}
          testId="sandbox-refusal-add-credits"
          onClick={() => openBillingPage(billingUrl, null)}
        />
      ) : null}
      {props.smallerShapeAffordable ? (
        <LineButton
          label={CHOOSE_A_SMALLER_SHAPE}
          testId="sandbox-refusal-smaller-shape"
          onClick={props.onChangeShape}
        />
      ) : null}
    </>
  );
}

function RefusalRetry(props: {
  readonly payer: string | null | undefined;
  readonly onRetry: () => void;
}): ReactNode {
  return (
    <>
      <RetryPayer line={props.payer ?? null} />
      <LineButton
        label={RETRY}
        testId="sandbox-refusal-retry"
        onClick={props.onRetry}
      />
    </>
  );
}

type AgentRefusalFailure = Extract<
  RefusalFailure,
  {
    readonly kind: "no-provider" | "traycer-off" | "agent-setup-failed";
  }
>;

function agentRefusalSentence(
  failure: AgentRefusalFailure,
  destination: {
    readonly harnessId: GuiHarnessId | undefined;
    readonly stage: StagedSandbox;
    readonly name: string;
  },
): string {
  const { name } = destination;
  switch (failure.kind) {
    case "traycer-off":
      return traycerOffOnSandboxLine(name);
    case "no-provider":
      return sandboxAgentUnavailableLine(
        destination.harnessId ??
          destination.stage.chatLaunch?.settings.harnessId ??
          null,
        name,
      );
    case "agent-setup-failed":
      return failure.detail;
  }
}

function SandboxAgentRefusalRemedies(props: {
  readonly actions: SandboxSetupLineActions;
}): ReactNode {
  const { actions } = props;
  return (
    <LineButton
      label="Choose a model"
      testId="sandbox-refusal-choose-model"
      onClick={
        actions.onChooseModel === undefined
          ? () => {
              openActiveModelPickerForHarness("traycer", null);
            }
          : actions.onChooseModel
      }
    />
  );
}

/** What the exits call withdrawing a start: a draft still preparing sent nothing. */
function withdrawLabel(stage: StagedSandbox): string {
  return preparingDraft(stage) ? CANCEL : CANCEL_THE_MESSAGE;
}

/**
 * Shared exits never change a sandbox when the person withdraws the message.
 * `cancelLabel` `null` offers no withdrawal. A start that only opens a
 * terminal opens it here, not instead of a message.
 */
function SandboxFailureExitActions(props: {
  readonly stage: StagedSandbox;
  readonly terminalOnly: boolean;
  readonly cancelLabel: string | null;
  readonly actions: SandboxSetupLineActions;
  readonly prefix: "sandbox-refusal" | "sandbox-setup";
}): ReactNode {
  const { actions } = props;
  const sandboxId = props.stage.createdSandboxId;
  const chooseAnotherHostTestId = `${props.prefix}-choose-another-host`;
  return (
    <>
      {props.stage.failure?.kind === "credits" ? (
        <NoCreditsFallbackButton
          actions={actions}
          testId={chooseAnotherHostTestId}
        />
      ) : (
        <>
          <LineButton
            label={props.terminalOnly ? OPEN_TERMINAL : OPEN_TERMINAL_INSTEAD}
            testId={`${props.prefix}-open-terminal`}
            onClick={actions.onOpenTerminal}
          />
          <LineButton
            label={actions.chooseAnotherHostLabel}
            testId={chooseAnotherHostTestId}
            onClick={actions.onChooseAnotherHost}
          />
        </>
      )}
      {props.cancelLabel === null ? null : (
        <LineButton
          label={props.cancelLabel}
          testId={`${props.prefix}-cancel`}
          onClick={actions.onCancel}
        />
      )}
      {sandboxId === null ? null : (
        <LineButton
          label={DETAILS}
          testId={`${props.prefix}-details`}
          onClick={() => requestSandboxPage(sandboxId, null)}
        />
      )}
    </>
  );
}

function SandboxProgressLine(props: {
  readonly stage: StagedSandbox;
  readonly name: string;
  readonly startedAt: number;
  readonly facts: SandboxSetupLineFacts;
  readonly actions: SandboxSetupLineActions;
}): ReactNode {
  const { stage } = props;
  const failure = stage.failure;
  const resuming =
    stage.target.kind === "existing" ||
    (failure?.kind === "failed" && failure.code === "wake");
  const name = props.name;
  const configuration = configurationLabel(
    stageConfigurationCopy(stage.target.configuration),
  );
  const elapsedSeconds = useElapsedSeconds(props.startedAt, 0, null);
  const now = props.startedAt + elapsedSeconds * 1000;
  const rateLimit = stage.rateLimit;
  const queued =
    failure === null &&
    rateLimit !== null &&
    rateLimit !== undefined &&
    (rateLimit.retryAfterAt === null || rateLimit.retryAfterAt > now);
  const takingLonger = isTakingLonger(failure, elapsedSeconds, queued);
  const [manualExpanded, setManualExpanded] = useState<boolean | null>(null);
  const opening = use(OpeningChatStatus);
  const expanded =
    manualExpanded ?? (failure !== null || (!opening && takingLonger));
  const view: ProgressView = {
    stage,
    failure,
    resuming,
    configuration,
    takingLonger,
    queued,
    sandboxAwake: props.facts.sandboxAwake,
    sandboxStoppable: props.facts.sandboxStoppable,
    terminalOnly: props.facts.terminalOnly,
    credits: props.facts.credits,
    retryPayer: props.facts.retryPayer ?? null,
  };
  const title = progressTitle(
    view,
    name,
    props.facts.sandboxWakeRefusalMessage,
  );
  return (
    <SandboxSetupLineFrame
      expanded={expanded}
      onToggle={() => setManualExpanded(!expanded)}
      trailing={
        <LineButton
          label={STOP}
          testId="sandbox-setup-stop"
          // Expanded settings failures carry Stop in their remedy row.
          onClick={
            failure?.kind === "settings" && expanded
              ? null
              : props.actions.onStop
          }
        />
      }
      head={
        <ProgressHead
          view={view}
          title={title}
          name={name}
          elapsedSeconds={elapsedSeconds}
          now={now}
        />
      }
    >
      {/* Spoken as it changes. The line itself holds a clock and buttons. */}
      <span role="status" className="sr-only">
        {title}
      </span>
      {expanded ? <ProgressDetail view={view} actions={props.actions} /> : null}
    </SandboxSetupLineFrame>
  );
}

interface ProgressView {
  readonly stage: StagedSandbox;
  readonly failure: StagedSandboxFailure | null;
  readonly resuming: boolean;
  readonly configuration: string;
  readonly takingLonger: boolean;
  readonly queued: boolean;
  readonly sandboxAwake: boolean | null;
  readonly sandboxStoppable: boolean;
  readonly terminalOnly: boolean;
  readonly credits: StageConfiguration | null;
  readonly retryPayer: string | null;
}

function isTakingLonger(
  failure: StagedSandboxFailure | null,
  elapsedSeconds: number,
  queued: boolean,
): boolean {
  if (queued) return false;
  if (failure !== null) return waitEnded(failure);
  return elapsedSeconds * 1000 >= STAGED_TAKING_LONGER_MS;
}

/** The run stopped waiting with nothing wrong with the sandbox. */
function waitEnded(failure: StagedSandboxFailure): boolean {
  return failure.kind === "timed-out" || failure.kind === "rested";
}

/** The run is still going: no failure, or only the wait ended. */
function stillWaiting(failure: StagedSandboxFailure | null): boolean {
  return failure === null || waitEnded(failure);
}

function progressTitle(
  view: ProgressView,
  name: string,
  wakeRefusalMessage: string | null,
): string {
  const { failure, resuming } = view;
  if (failure?.kind === "failed") {
    if (failure.code === "wake" && wakeRefusalMessage !== null)
      return wakeRefusalMessage;
    if (resuming) return couldntResumeLine(name);
    return (
      sandboxCapacityFailureMessage(failure.code) ?? couldntStartLine(name)
    );
  }
  if (failure?.kind === "settings") {
    return view.sandboxAwake === false
      ? `${view.configuration}'s settings didn't apply on ${name}`
      : `${name} is awake, but ${view.configuration}'s settings didn't apply`;
  }
  if (view.sandboxStoppable) return SANDBOX_AWAKE;
  if (view.queued) return "Queued";
  if (view.takingLonger) {
    return resuming ? RESUMING_TAKING_LONGER : STARTING_TAKING_LONGER;
  }
  return resuming ? RESUMING_SANDBOX : STARTING_SANDBOX;
}

function ProgressHead(props: {
  readonly view: ProgressView;
  readonly title: string;
  readonly name: string;
  readonly elapsedSeconds: number;
  readonly now: number;
}): ReactNode {
  const { failure } = props.view;
  const waiting = stillWaiting(failure);
  const reference = sandboxSupportReference(supportFailureCode(failure));
  const retryAfterAt = props.view.stage.rateLimit?.retryAfterAt;
  // A failure's title already names the sandbox.
  const namesSandbox =
    failure?.kind !== "failed" && failure?.kind !== "settings";
  return (
    <>
      {waiting ? (
        <AgentSpinningDots
          className={undefined}
          testId={undefined}
          variant={undefined}
        />
      ) : null}
      <span className="text-foreground/85">
        {waiting ? null : (
          <AlertCircle
            aria-hidden
            className="mr-2 inline size-3.5 align-text-bottom text-destructive"
          />
        )}
        {props.title}
      </span>
      {namesSandbox ? <HeadPart text={props.name} /> : null}
      {reference === null ? null : <HeadPart text={reference} />}
      {props.view.queued &&
      retryAfterAt !== null &&
      retryAfterAt !== undefined ? (
        <HeadPart
          text={`Retrying at ${formatMessageTimeWithSeconds(retryAfterAt, props.now)}`}
        />
      ) : null}
      {waiting ? (
        <HeadPart text={formatStopwatch(props.elapsedSeconds)} />
      ) : null}
    </>
  );
}

function HeadPart(props: { readonly text: string }): ReactNode {
  return (
    <>
      <span aria-hidden className="text-muted-foreground/40">
        ·
      </span>
      <span className="text-muted-foreground/80">{props.text}</span>
    </>
  );
}

function ProgressDetail(props: {
  readonly view: ProgressView;
  readonly actions: SandboxSetupLineActions;
}): ReactNode {
  const { stage, failure, resuming, configuration, terminalOnly } = props.view;
  const supportCode = supportFailureCode(failure);
  return (
    // muted-fill-ok: the line renders on the composer's canvas, not a raised surface
    <div
      className="mx-auto flex w-full min-w-0 flex-col gap-2 rounded-md border border-border/60 bg-muted/30 p-3 text-ui-xs text-muted-foreground wrap-anywhere"
      data-testid="sandbox-setup-line-detail"
    >
      {props.view.takingLonger && stage.stepAt !== null ? (
        <TakingLongerDetail
          step={stage.step}
          stepAt={stage.stepAt}
          resuming={resuming}
          configuration={configuration}
          credits={props.view.credits}
          terminalOnly={terminalOnly}
        />
      ) : null}
      {terminalOnly ? null : (
        <FailureSentence failure={failure} resuming={resuming} />
      )}
      {failure?.kind === "settings" ? (
        <>
          <p className="m-0">
            {sandboxSettingsStepsLine(
              failure.steps ?? { applied: [], notApplied: [] },
            )}
          </p>
          {stage.sendTaken && !terminalOnly ? (
            <p className="m-0">Your message waits until they apply.</p>
          ) : null}
          {props.actions.applyingError ? (
            <p role="alert">Settings still didn't apply</p>
          ) : null}
        </>
      ) : null}
      <SetupSteps
        step={stage.step}
        failure={failure}
        resuming={resuming}
        configuration={configuration}
        terminalOnly={terminalOnly}
        onOpenTerminal={failure === null ? props.actions.onOpenTerminal : null}
      />
      {failure?.kind === "failed" && !resuming ? (
        <RetryPayer line={props.view.retryPayer} />
      ) : null}
      <div className="flex flex-wrap gap-2">
        <ProgressBranchButtons view={props.view} actions={props.actions} />
        {supportCode === null ? null : (
          <CopySupportReference
            code={supportCode}
            sandboxId={stage.createdSandboxId}
          />
        )}
      </div>
    </div>
  );
}

function RetryPayer(props: { readonly line: string | null }): ReactNode {
  return props.line === null ? null : (
    <p className="m-0 w-full" data-testid="sandbox-retry-payer">
      {props.line}
    </p>
  );
}

/** Settings failures use the settings reference even on older hosts. */
function supportFailureCode(
  failure: StagedSandboxFailure | null,
): string | null {
  if (failure?.kind === "settings") {
    return sandboxSupportReference(failure.code) === null
      ? "envelope-delivery"
      : failure.code;
  }
  return failure?.kind === "failed" ? failure.code : null;
}

function CopySupportReference(props: {
  readonly code: string;
  readonly sandboxId: string | null;
}): ReactNode {
  const clipboard = useClipboardCopy({
    resetMs: 1500,
    onSuccess: null,
    onError: () => toast.error("Couldn't copy the diagnostics."),
  });
  return (
    <LineButton
      label={COPY_SUPPORT_REFERENCE}
      testId="sandbox-setup-copy-reference"
      onClick={() =>
        clipboard.copy(sandboxSupportReferenceLine(props.code, props.sandboxId))
      }
    />
  );
}

function FailureSentence(props: {
  readonly failure: StagedSandboxFailure | null;
  readonly resuming: boolean;
}): ReactNode {
  if (props.failure?.kind === "failed") {
    if (props.resuming || stepAfterWake(props.failure.step)) return null;
    return <p className="m-0">{MESSAGE_STILL_PENDING}</p>;
  }
  return null;
}

function ProgressBranchButtons(props: {
  readonly view: ProgressView;
  readonly actions: SandboxSetupLineActions;
}): ReactNode {
  const { actions } = props;
  const { failure, resuming } = props.view;
  if (failure?.kind === "failed") {
    return (
      <FailedButtons
        stage={props.view.stage}
        terminalOnly={props.view.terminalOnly}
        gone={stagedSandboxProvedGone(failure)}
        resuming={resuming}
        actions={actions}
      />
    );
  }
  if (failure?.kind === "settings") {
    return (
      <SettingsFailureButtons
        stage={props.view.stage}
        terminalOnly={props.view.terminalOnly}
        actions={actions}
      />
    );
  }
  if (failure !== null && waitEnded(failure)) {
    return (
      <>
        <LineButton
          label={KEEP_WAITING}
          testId="sandbox-setup-keep-waiting"
          onClick={actions.onKeepWaiting}
        />
        <SandboxFailureExitActions
          stage={props.view.stage}
          terminalOnly={props.view.terminalOnly}
          cancelLabel={
            props.view.terminalOnly ? CANCEL : withdrawLabel(props.view.stage)
          }
          actions={actions}
          prefix="sandbox-setup"
        />
      </>
    );
  }
  if (!props.view.takingLonger && !props.view.queued) return null;
  return (
    <>
      <LineButton
        label={KEEP_WAITING}
        testId="sandbox-setup-keep-waiting"
        onClick={actions.onKeepWaiting}
      />
      <LineButton
        label={props.view.terminalOnly ? CANCEL : CANCEL_AND_KEEP_THE_DRAFT}
        testId="sandbox-setup-cancel"
        onClick={actions.onCancel}
      />
      <LineButton
        label={actions.chooseAnotherHostLabel}
        testId="sandbox-setup-choose-another-host"
        onClick={actions.onChooseAnotherHost}
      />
    </>
  );
}

function SettingsFailureButtons(props: {
  readonly held?: boolean;
  readonly stage: StagedSandbox;
  readonly terminalOnly: boolean;
  readonly actions: SandboxSetupLineActions;
}): ReactNode {
  const { actions } = props;
  const sandboxId = props.stage.createdSandboxId;
  return (
    <>
      {props.held || sandboxId === null ? null : (
        <>
          <LineButton
            label={RETRY_APPLYING}
            testId="sandbox-setup-retry-applying"
            onClick={actions.onRetryApplying}
            pending={actions.applyingPending}
          />
          <LineButton
            label="Repair setup"
            testId="sandbox-setup-repair-setup"
            onClick={actions.onRepairSetup}
            pending={actions.repairSetupPending}
          />
        </>
      )}
      <LineButton
        label={OPEN_TERMINAL}
        testId="sandbox-setup-open-terminal"
        onClick={props.held ? null : actions.onOpenTerminal}
      />
      <LineButton
        label={STOP}
        testId="sandbox-setup-stop"
        onClick={actions.onStop}
      />
      <LineButton
        label={actions.chooseAnotherHostLabel}
        testId="sandbox-setup-choose-another-host"
        onClick={actions.onChooseAnotherHost}
      />
      {props.stage.sendTaken && !props.terminalOnly ? (
        <LineButton
          label={CANCEL_THE_MESSAGE}
          testId="sandbox-setup-cancel"
          onClick={actions.onCancel}
        />
      ) : null}
      {sandboxId === null ? null : (
        <LineButton
          label={DETAILS}
          testId="sandbox-setup-details"
          onClick={() => requestSandboxPage(sandboxId, null)}
        />
      )}
    </>
  );
}

function FailedRetryButton(props: {
  readonly gone: boolean;
  readonly resuming: boolean;
  readonly actions: SandboxSetupLineActions;
}): ReactNode {
  const { actions } = props;
  // A retry aimed at a sandbox proved gone could only repeat the not-found.
  if (props.gone) return null;
  if (props.resuming) {
    return (
      <LineButton
        label={RETRY}
        testId="sandbox-setup-retry"
        onClick={actions.onRetry}
      />
    );
  }
  return (
    <LineButton
      label={RETRY_CREATION}
      testId="sandbox-setup-retry-creation"
      onClick={actions.onRetryCreation}
    />
  );
}

function FailedButtons(props: {
  readonly stage: StagedSandbox;
  readonly terminalOnly: boolean;
  readonly gone: boolean;
  readonly resuming: boolean;
  readonly actions: SandboxSetupLineActions;
}): ReactNode {
  const { actions } = props;
  return (
    <>
      <FailedRetryButton
        gone={props.gone}
        resuming={props.resuming}
        actions={actions}
      />
      <SandboxFailureExitActions
        stage={props.stage}
        terminalOnly={props.terminalOnly}
        cancelLabel={props.terminalOnly ? null : withdrawLabel(props.stage)}
        actions={actions}
        prefix="sandbox-setup"
      />
    </>
  );
}

function stepLabel(
  step: StagedSandboxStep,
  resuming: boolean,
  configuration: string,
  terminalOnly: boolean,
): string {
  switch (step) {
    case "creating":
      return STEP_CREATING;
    case "booting":
      return resuming ? STEP_RESUMING : STARTING_SANDBOX;
    case "applying":
      return stepApplyingSettings(configuration);
    case "delivering":
      return terminalOnly ? STEP_OPENING_TERMINAL : STEP_DELIVERING;
  }
}

function TakingLongerDetail(props: {
  readonly step: StagedSandboxStep;
  readonly stepAt: number;
  readonly resuming: boolean;
  readonly configuration: string;
  readonly credits: StageConfiguration | null;
  readonly terminalOnly: boolean;
}): ReactNode {
  const age = useElapsedSeconds(props.stepAt, 0, null);
  return (
    <p className="m-0">
      {takingLongerDetail({
        step: stepLabel(
          props.step,
          props.resuming,
          props.configuration,
          props.terminalOnly,
        ),
        age: formatStopwatch(age),
        awake: stepAfterWake(props.step),
        messageWaits: !props.terminalOnly,
        credits: props.credits,
      })}
    </p>
  );
}

/** The sandbox had woken by this step, so its compute was being charged. */
function stepAfterWake(step: StagedSandboxStep): boolean {
  return step === "applying" || step === "delivering";
}

const STEP_ORDER: readonly StagedSandboxStep[] = [
  "creating",
  "booting",
  "applying",
  "delivering",
];

function SetupSteps(props: {
  readonly step: StagedSandboxStep;
  readonly failure: StagedSandboxFailure | null;
  readonly resuming: boolean;
  readonly configuration: string;
  readonly terminalOnly: boolean;
  readonly onOpenTerminal: (() => void) | null;
}): ReactNode {
  // A wake has no create step.
  const steps = props.resuming
    ? STEP_ORDER.filter((step) => step !== "creating")
    : STEP_ORDER;
  const current = steps.indexOf(props.step);
  const failedStep = failedStepOf(props.failure);
  return (
    <ol className="m-0 flex list-none flex-col gap-1 p-0">
      {steps.map((step, index) => {
        const failed = step === failedStep;
        const done = !failed && index < current;
        const active = !failed && index === current && props.failure === null;
        return (
          <li
            key={step}
            className={cn(
              "flex items-center gap-2",
              done || active || failed ? "text-foreground/85" : undefined,
            )}
            data-testid={`sandbox-setup-step-${step}`}
          >
            {done ? (
              <Check
                aria-hidden
                className="size-3.5 shrink-0 text-success-foreground"
              />
            ) : null}
            {failed ? (
              <AlertCircle
                aria-hidden
                className="size-3.5 shrink-0 text-destructive"
              />
            ) : null}
            {active ? (
              <AgentSpinningDots
                className={undefined}
                testId={undefined}
                variant={undefined}
              />
            ) : null}
            {!done && !failed && !active ? (
              <span aria-hidden className="size-3.5 shrink-0" />
            ) : null}
            {stepLabel(
              step,
              props.resuming,
              props.configuration,
              props.terminalOnly,
            )}
            {step === "booting" && props.onOpenTerminal !== null ? (
              <LineButton
                label={OPEN_TERMINAL}
                testId="sandbox-setup-booting-open-terminal"
                onClick={props.onOpenTerminal}
              />
            ) : null}
          </li>
        );
      })}
    </ol>
  );
}

function NoCreditsFallbackButton(props: {
  readonly actions: SandboxSetupLineActions;
  readonly testId: string;
}): ReactNode {
  const fallback = useNoCreditsFallback(
    props.actions.onChooseAnotherHost,
    props.actions.chooseAnotherHostLabel,
  );
  return fallback === null ? null : (
    <LineButton
      label={fallback.label}
      testId={props.testId}
      onClick={fallback.onAction}
    />
  );
}

function LineButton(props: {
  readonly label: string;
  readonly testId: string;
  readonly onClick: (() => void) | null;
  readonly pending?: boolean;
}): ReactNode {
  if (props.onClick === null) return null;
  return (
    <Button
      type="button"
      variant="link"
      size="inline-xs-wrap"
      data-testid={props.testId}
      onClick={props.onClick}
      disabled={props.pending}
    >
      {props.label}
      {props.pending ? (
        <AgentSpinningDots
          className={undefined}
          testId={undefined}
          variant={undefined}
        />
      ) : null}
    </Button>
  );
}

/** The step a failure stopped at: settings fail at applying. */
function failedStepOf(
  failure: StagedSandboxFailure | null,
): StagedSandboxStep | null {
  if (failure === null) return null;
  if (failure.kind === "settings") return "applying";
  if (failure.kind === "failed") return failure.step;
  return null;
}

/**
 * The setup line once the message was handed to the agent:
 * `Sandbox ready · name · 24 s`, collapsed, above the
 * chat's first message. Expanded, the idle rule with the sandbox's own idle
 * period, once its row says it.
 */
export function SandboxReadyLine(props: {
  readonly name: string;
  readonly readySeconds: number;
  /** The sandbox's idle period in minutes; `null` until its row is read. */
  readonly idleMinutes: number | null;
}): ReactNode {
  const [expanded, setExpanded] = useState(false);
  const readingWidth = useReadingWidthStyle();
  const ChevronIcon = expanded ? ChevronDown : ChevronRight;
  return (
    <div
      className={cn(
        CHAT_TRANSCRIPT_COLUMN_CLASS,
        "flex flex-col gap-1 py-2",
        readingWidth.className,
      )}
      style={{ maxWidth: readingWidth.maxWidth }}
      data-testid="sandbox-ready-line"
    >
      <div className="flex min-w-0 items-center gap-3">
        <span aria-hidden className="h-px min-w-0 flex-1 bg-border/60" />
        <button
          type="button"
          aria-expanded={expanded}
          data-testid="sandbox-ready-line-toggle"
          onClick={() => setExpanded(!expanded)}
          className={cn(
            "flex min-w-0 items-center gap-2 rounded-sm text-left text-ui-xs text-muted-foreground outline-none transition-colors hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring wrap-anywhere",
            expanded ? "flex-wrap" : "whitespace-nowrap [&>span]:truncate",
          )}
        >
          <Check
            aria-hidden
            className="size-3.5 shrink-0 text-success-foreground"
          />
          <span className="text-foreground/85">{SANDBOX_READY}</span>
          <HeadPart text={props.name} />
          <HeadPart text={readySecondsLabel(props.readySeconds)} />
          <ChevronIcon aria-hidden className="size-3 shrink-0" />
        </button>
        <span aria-hidden className="h-px min-w-0 flex-1 bg-border/60" />
      </div>
      {expanded && props.idleMinutes !== null ? (
        // muted-fill-ok: the line renders on the chat canvas, not a raised surface
        <div
          className="mx-auto w-full rounded-md border border-border/60 bg-muted/30 px-3 py-2 text-ui-xs text-muted-foreground"
          data-testid="sandbox-ready-line-detail"
        >
          <p className="m-0">{idleRuleLine(props.idleMinutes)}</p>
        </div>
      ) : null}
    </div>
  );
}

/** Keep one line above the message through the gap between delivery and the live chat. */
export function SandboxReadyLineRoom(props: {
  readonly children?: ReactNode;
}): ReactNode {
  const readingWidth = useReadingWidthStyle();
  return (
    <div
      className={cn(
        CHAT_TRANSCRIPT_COLUMN_CLASS,
        "py-2 text-ui-xs",
        readingWidth.className,
      )}
      style={{ maxWidth: readingWidth.maxWidth }}
      data-testid="sandbox-ready-line-room"
    >
      <div className="min-h-lh">
        <OpeningChatStatus value>{props.children}</OpeningChatStatus>
      </div>
    </div>
  );
}

/** The message waiting behind the setup line, as the person sent it. */
export function PendingSandboxMessage(props: {
  readonly text: string;
}): ReactNode {
  return (
    <div
      className="flex w-full justify-end"
      data-testid="pending-sandbox-message"
    >
      <p className="m-0 max-w-full whitespace-pre-wrap break-words rounded-md border border-border/60 px-3 py-2 text-ui-sm text-foreground">
        {props.text}
      </p>
    </div>
  );
}
