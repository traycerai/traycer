import { UnconfirmedStartLine } from "@/components/sandboxes/unconfirmed-start-line";
import type { SandboxWakeVerb } from "@traycer-clients/shared/host-client/sandbox-control";
import { openActiveModelPickerForHarness } from "@/lib/commands/active-model-picker-registry";
import type { GuiHarnessId } from "@traycer/protocol/host/index";
import { sandboxCapacityFailureMessage } from "@/hooks/sandboxes/sandbox-failure-copy";
import { useState, type ReactNode } from "react";
import { toast } from "sonner";
import { sandboxSupportReference } from "@traycer/protocol/host/sandbox-control";
import { AlertCircle, Check, ChevronDown, ChevronRight } from "lucide-react";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { useConfigurationBillingUrl } from "@/hooks/sandboxes/use-configuration-billing-url";
import { useOffersAddCredits } from "@/hooks/sandboxes/use-team-billing-admin";
import { useClipboardCopy } from "@/hooks/ui/use-clipboard-copy";
import { useElapsedSeconds } from "@/hooks/use-elapsed-seconds";
import { formatStopwatch } from "@/lib/format-duration";
import { useOpenLink } from "@/lib/links/open-link";
import { stageConfigurationCopy } from "@/lib/sandboxes/sandbox-stage-model";
import { sandboxSupportReferenceLine } from "@/lib/sandboxes/sandbox-row-lines";
import {
  ADD_CREDITS_LINK,
  CANCEL_AND_KEEP_THE_DRAFT,
  CANCEL_THE_MESSAGE,
  CHANGE_SHAPE_OR_REGION,
  CHOOSE_A_SMALLER_SHAPE,
  DETAILS,
  COPY_SUPPORT_REFERENCE,
  COULDNT_VERIFY_BALANCE,
  sandboxOperationMessage,
  CHECK_AGAIN,
  APPLYING_SETTINGS,
  WAITING_FOR_SANDBOX,
  RESUMING_SANDBOX,
  SANDBOX_AWAKE,
  STARTING_SANDBOX,
  MESSAGE_STILL_PENDING,
  OPEN_TERMINAL,
  OPEN_TERMINAL_INSTEAD,
  RETRY,
  RETRY_APPLYING,
  RETRY_CREATION,
  SANDBOXES_UNAVAILABLE,
  STEP_BOOTING,
  STEP_CREATING,
  STEP_DELIVERING,
  STEP_RESUMING,
  STEP_STARTING,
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
  sandboxAgentUnavailableLine,
  traycerOffOnSandboxLine,
  stepApplyingSettings,
} from "@/lib/sandboxes/sandbox-strings";
import { cn } from "@/lib/utils";
import {
  stagedSandboxProvedGone,
  stagedSandboxRested,
  stagedSandboxHasWoken,
  type StagedSandbox,
  type StagedSandboxFailure,
  type StagedSandboxStep,
} from "@/stores/composer/staged-sandbox-store";
import { openSandboxDetails } from "@/stores/sandboxes/sandbox-details-store";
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

function SandboxSetupLineFrame(props: {
  readonly expanded: boolean;
  readonly onToggle: (() => void) | null;
  readonly head: ReactNode;
  readonly trailing: ReactNode;
  readonly children: ReactNode;
}): ReactNode {
  const ChevronIcon = props.expanded ? ChevronDown : ChevronRight;
  return (
    <div
      className="flex w-full min-w-0 flex-col gap-1"
      data-testid="sandbox-setup-line"
    >
      <div className="flex min-w-0 items-center gap-3">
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
            className="flex min-w-0 flex-wrap items-center gap-2 rounded-sm text-left text-ui-xs text-muted-foreground outline-none transition-colors hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring wrap-anywhere"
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
  /** Before dispatch: Cancel and keep the draft; never destroys the sandbox. */
  readonly onCancel: (() => void) | null;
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
   * A folderless terminal on the new host: Open terminal on the Booting step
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
  /** The cost line of the staged shape, shown when the line is expanded. */
  readonly costLine: string;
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
  /** The verb a wake of the listed row sends, or the one under way. */
  readonly sandboxWakeVerb: SandboxWakeVerb | null;
}

/** A staged action keeps the draft and its remedies visible until handoff. */
export function SandboxSetupLine(props: {
  readonly stage: StagedSandbox;
  /** The sandbox's name: the sheet's, else the one its create sends. */
  readonly name: string;
  readonly facts: SandboxSetupLineFacts;
  readonly actions: SandboxSetupLineActions;
  /** Only an undispatched send with exclusive ownership can be withdrawn. */
  readonly withdrawalAllowed?: boolean;
  readonly harnessId?: GuiHarnessId;
  readonly notSentMessage?: string | undefined;
}): ReactNode {
  const { stage } = props;
  const actions =
    props.withdrawalAllowed === false
      ? {
          ...props.actions,
          onCancel: null,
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
      <p
        className="m-0 text-ui-xs text-muted-foreground"
        data-testid="sandbox-staged-readiness"
      >
        {readinessLine}
      </p>
    );
  }
  // A sandbox that rested on its own is said by its state footer, never by
  // a create still on its way. A send this window can't give back stays
  // here, with the person's way to wake it.
  if (stagedSandboxRested(stage, props.facts.sandboxResting)) {
    return props.withdrawalAllowed === false ? (
      <div
        role="status"
        className="flex w-full min-w-0 flex-wrap items-baseline gap-x-2 gap-y-1 text-ui-xs"
        data-testid="sandbox-rested-held-line"
      >
        <span className="text-foreground/85">{MESSAGE_STILL_PENDING}</span>
        <LineButton
          label={RETRY}
          testId="sandbox-rested-held-retry"
          onClick={actions.onRetry}
        />
      </div>
    ) : null;
  }
  return (
    <SandboxProgressLine
      stage={stage}
      name={props.name}
      facts={props.facts}
      actions={actions}
    />
  );
}

type RefusalFailure = Extract<
  StagedSandboxFailure,
  {
    readonly kind:
      | "credits"
      | "unconfirmed"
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
    failure.kind === "unconfirmed" ||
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

function CreditRemedies(props: {
  readonly stage: StagedSandbox;
  readonly smallerShapeAffordable: boolean;
  readonly onChangeShape: SandboxSetupLineActions["onChangeShape"];
}): ReactNode {
  const configuration = props.stage.target.configuration;
  const billingUrl = useConfigurationBillingUrl(configuration);
  const openLink = useOpenLink();
  const offersAddCredits = useOffersAddCredits(configuration);
  return (
    <>
      {offersAddCredits ? (
        <LineButton
          label={ADD_CREDITS_LINK}
          testId="sandbox-refusal-add-credits"
          onClick={() => void openLink(billingUrl, "account", null)}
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
  const configuration = props.stage.target.configuration;
  let sentence: ReactNode;
  let remedies: ReactNode;
  switch (failure.kind) {
    case "credits":
      sentence = sandboxCreditShortLine(
        configuration,
        failure.creditSource ?? null,
        failure.shortfallMc,
        {
          waking: props.stage.target.kind === "existing",
          context: "sentence",
        },
      );
      remedies = (
        <CreditRemedies
          stage={props.stage}
          smallerShapeAffordable={props.facts.smallerShapeAffordable}
          onChangeShape={actions.onChangeShape}
        />
      );
      break;
    case "unconfirmed":
      sentence = (
        <UnconfirmedStartLine name={props.name} evidence={failure.evidence} />
      );
      remedies = (
        <LineButton
          label={CHECK_AGAIN}
          testId="sandbox-refusal-retry"
          onClick={actions.onRetry}
        />
      );
      break;
    case "unverified":
      sentence = COULDNT_VERIFY_BALANCE;
      remedies = (
        <LineButton
          label={RETRY}
          testId="sandbox-refusal-retry"
          onClick={actions.onRetry}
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
        <LineButton
          label={RETRY}
          testId="sandbox-refusal-retry"
          onClick={actions.onRetry}
        />
      );
      break;
    case "refused":
      sentence = failure.message;
      remedies =
        failure.code === undefined ? null : (
          <>
            <HeadPart text={failure.code} />
            <LineButton
              label={RETRY}
              testId="sandbox-refusal-retry"
              onClick={actions.onRetry}
            />
          </>
        );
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
      className="flex w-full min-w-0 flex-wrap items-baseline gap-x-2 gap-y-1 text-ui-xs"
      data-testid="sandbox-refusal-line"
      data-refusal={failure.kind}
    >
      <span className="text-foreground/85">{sentence}</span>
      {remedies}
      <SandboxFailureExitActions
        stage={props.stage}
        actions={actions}
        prefix="sandbox-refusal"
      />
    </div>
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

/** Shared exits never change a sandbox when the person withdraws the message. */
function SandboxFailureExitActions(props: {
  readonly stage: StagedSandbox;
  readonly actions: SandboxSetupLineActions;
  readonly prefix: "sandbox-refusal" | "sandbox-setup";
}): ReactNode {
  const { actions } = props;
  const sandboxId = props.stage.createdSandboxId;
  return (
    <>
      {props.stage.failure?.kind === "credits" ? null : (
        <LineButton
          label={OPEN_TERMINAL_INSTEAD}
          testId={`${props.prefix}-open-terminal`}
          onClick={actions.onOpenTerminal}
        />
      )}
      <LineButton
        label={actions.chooseAnotherHostLabel}
        testId={`${props.prefix}-choose-another-host`}
        onClick={actions.onChooseAnotherHost}
      />
      <LineButton
        label={CANCEL_THE_MESSAGE}
        testId={`${props.prefix}-cancel`}
        onClick={actions.onCancel}
      />
      {sandboxId === null ? null : (
        <LineButton
          label={DETAILS}
          testId={`${props.prefix}-details`}
          onClick={() => openSandboxDetails(sandboxId)}
        />
      )}
    </>
  );
}

function SandboxProgressLine(props: {
  readonly stage: StagedSandbox;
  readonly name: string;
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
  const [manualExpanded, setManualExpanded] = useState<boolean | null>(null);
  const expanded = manualExpanded ?? failure !== null;
  const view: ProgressView = {
    stage,
    failure,
    resuming,
    wakeVerb: resuming
      ? lineWakeVerb(stage, failure, props.facts.sandboxWakeVerb)
      : null,
    configuration,
    sandboxAwake: props.facts.sandboxAwake,
  };
  return (
    <SandboxSetupLineFrame
      expanded={expanded}
      onToggle={() => setManualExpanded(!expanded)}
      trailing={
        !expanded && stage.rateLimited && failure === null ? (
          <LineButton
            label={CANCEL_AND_KEEP_THE_DRAFT}
            testId="sandbox-setup-cancel"
            onClick={props.actions.onCancel}
          />
        ) : (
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
        )
      }
      head={
        <ProgressHead
          view={view}
          name={name}
          sandboxWakeRefusalMessage={props.facts.sandboxWakeRefusalMessage}
        />
      }
    >
      {expanded ? (
        <ProgressDetail
          view={view}
          facts={props.facts}
          actions={props.actions}
        />
      ) : null}
    </SandboxSetupLineFrame>
  );
}

/** What the line's parts read of the stage. */
interface ProgressView {
  readonly stage: StagedSandbox;
  readonly failure: StagedSandboxFailure | null;
  readonly resuming: boolean;
  /** The verb waking an existing sandbox sends; `null` for a create. */
  readonly wakeVerb: SandboxWakeVerb | null;
  readonly configuration: string;
  readonly sandboxAwake: boolean | null;
}

/** A failed wake names the verb it sent; a wake under way, the live row's. */
function lineWakeVerb(
  stage: StagedSandbox,
  failure: StagedSandboxFailure | null,
  live: SandboxWakeVerb | null,
): SandboxWakeVerb {
  if (failure?.kind === "failed" && failure.verb) return failure.verb;
  return live ?? stageWakeVerb(stage, failure);
}

/** The verb a failed wake sent, or the one its existing sandbox needs. */
function stageWakeVerb(
  stage: StagedSandbox,
  failure: StagedSandboxFailure | null,
): SandboxWakeVerb {
  if (failure?.kind === "failed" && failure.verb) return failure.verb;
  return stage.target.kind === "existing" ? stage.target.verb : "resume";
}

function progressTitle(view: ProgressView, name: string): string {
  const { failure } = view;
  if (failure?.kind === "failed") {
    if (failure.evidence)
      return sandboxOperationMessage(name, failure.evidence);
    if (view.wakeVerb !== null)
      return view.wakeVerb === "start"
        ? couldntStartLine(name)
        : couldntResumeLine(name);
    return (
      sandboxCapacityFailureMessage(failure.code) ?? couldntStartLine(name)
    );
  }
  if (failure?.kind === "settings") {
    return view.sandboxAwake === false
      ? `${view.configuration}'s settings didn't apply on ${name}`
      : `${name} is awake, but ${view.configuration}'s settings didn't apply`;
  }
  // An existing sandbox's wake keeps its own headings; only a sandbox this
  // send creates waits as one.
  if (view.stage.target.kind === "existing") {
    if (view.sandboxAwake === true) return SANDBOX_AWAKE;
    return view.wakeVerb === "start" ? STARTING_SANDBOX : RESUMING_SANDBOX;
  }
  return view.stage.step === "applying"
    ? APPLYING_SETTINGS
    : WAITING_FOR_SANDBOX;
}

function ProgressHead(props: {
  readonly view: ProgressView;
  readonly name: string;
  readonly sandboxWakeRefusalMessage: string | null;
}): ReactNode {
  const { failure } = props.view;
  const waiting = failure === null;
  const reference = sandboxSupportReference(supportFailureCode(failure));
  return (
    <>
      {waiting ? (
        <AgentSpinningDots
          className={undefined}
          testId={undefined}
          variant={undefined}
        />
      ) : (
        <AlertCircle
          aria-hidden
          className="size-3.5 shrink-0 text-destructive"
        />
      )}
      <span className="text-foreground/85">
        {(failure?.kind === "failed" && failure.code === "wake"
          ? props.sandboxWakeRefusalMessage
          : null) ?? progressTitle(props.view, props.name)}
      </span>
      {reference === null ? null : <HeadPart text={reference} />}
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
  readonly facts: SandboxSetupLineFacts;
  readonly actions: SandboxSetupLineActions;
}): ReactNode {
  const { stage, failure, resuming, configuration } = props.view;
  const supportCode = supportFailureCode(failure);
  return (
    // muted-fill-ok: the line renders on the composer's canvas, not a raised surface
    <div
      className="mx-auto flex w-full min-w-0 flex-col gap-2 rounded-md border border-border/60 bg-muted/30 p-3 text-ui-xs text-muted-foreground wrap-anywhere"
      data-testid="sandbox-setup-line-detail"
    >
      {failure?.kind === "settings" ? null : (
        <p className="m-0">{props.facts.costLine}</p>
      )}
      <FailureSentence failure={failure} resuming={resuming} />
      {failure?.kind === "settings" ? (
        <>
          <p className="m-0">
            {sandboxSettingsStepsLine(
              failure.steps ?? { applied: [], notApplied: [] },
            )}
          </p>
          {stage.sendTaken ? (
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
        wakeVerb={props.view.wakeVerb}
        configuration={configuration}
        onOpenTerminal={failure === null ? props.actions.onOpenTerminal : null}
      />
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

/** Settings failures use the settings reference even on older hosts. */
function supportFailureCode(
  failure: StagedSandboxFailure | null,
): string | null {
  if (failure?.kind === "settings") {
    return sandboxSupportReference(failure.code) === null
      ? "envelope-delivery"
      : failure.code;
  }
  return failure?.kind === "failed"
    ? (failure.evidence?.verb ?? failure.code)
    : null;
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
    if (props.resuming || stagedSandboxHasWoken(props.failure.step))
      return null;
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
        gone={stagedSandboxProvedGone(failure)}
        resuming={resuming}
        actions={actions}
      />
    );
  }
  if (failure?.kind === "settings") {
    return (
      <SettingsFailureButtons stage={props.view.stage} actions={actions} />
    );
  }
  return (
    <>
      <LineButton
        label={CANCEL_AND_KEEP_THE_DRAFT}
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
  readonly stage: StagedSandbox;
  readonly actions: SandboxSetupLineActions;
}): ReactNode {
  const { actions } = props;
  const sandboxId = props.stage.createdSandboxId;
  return (
    <>
      {sandboxId === null ? null : (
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
        onClick={actions.onOpenTerminal}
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
      {props.stage.sendTaken ? (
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
          onClick={() => openSandboxDetails(sandboxId)}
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
        actions={actions}
        prefix="sandbox-setup"
      />
    </>
  );
}

function stepLabel(
  step: StagedSandboxStep,
  wakeVerb: SandboxWakeVerb | null,
  configuration: string,
): string {
  switch (step) {
    case "creating":
      return STEP_CREATING;
    case "booting":
      if (wakeVerb === null) return STEP_BOOTING;
      return wakeVerb === "start" ? STEP_STARTING : STEP_RESUMING;
    case "woken":
      return WAITING_FOR_SANDBOX;
    case "applying":
      return stepApplyingSettings(configuration);
    case "delivering":
      return STEP_DELIVERING;
  }
}

const STEP_ORDER: readonly StagedSandboxStep[] = [
  "creating",
  "booting",
  "woken",
  "applying",
  "delivering",
];

function SetupSteps(props: {
  readonly step: StagedSandboxStep;
  readonly failure: StagedSandboxFailure | null;
  readonly wakeVerb: SandboxWakeVerb | null;
  readonly configuration: string;
  readonly onOpenTerminal: (() => void) | null;
}): ReactNode {
  // A wake has no create step.
  const steps = STEP_ORDER.filter((step) => {
    if (step === "creating") return props.wakeVerb === null;
    if (step === "applying" || step === "woken")
      return props.step === step && props.failure === null;
    return true;
  });
  const current = STEP_ORDER.indexOf(props.step);
  const failedStep = failedStepOf(props.failure);
  return (
    <ol className="m-0 flex list-none flex-col gap-1 p-0">
      {steps.map((step) => {
        const index = STEP_ORDER.indexOf(step);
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
            {stepLabel(step, props.wakeVerb, props.configuration)}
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

function failedStepOf(
  failure: StagedSandboxFailure | null,
): StagedSandboxStep | null {
  if (failure === null) return null;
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
  const ChevronIcon = expanded ? ChevronDown : ChevronRight;
  return (
    <div
      className="flex w-full flex-col gap-1 px-3 py-2"
      data-testid="sandbox-ready-line"
    >
      <div className="flex items-center gap-3">
        <span aria-hidden className="h-px min-w-0 flex-1 bg-border/60" />
        <button
          type="button"
          aria-expanded={expanded}
          data-testid="sandbox-ready-line-toggle"
          onClick={() => setExpanded(!expanded)}
          className="flex min-w-0 flex-wrap items-center gap-2 rounded-sm text-left text-ui-xs text-muted-foreground outline-none transition-colors hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring wrap-anywhere"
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
        <p
          className="m-0 text-center text-ui-xs text-muted-foreground"
          data-testid="sandbox-ready-line-detail"
        >
          {idleRuleLine(props.idleMinutes)}
        </p>
      ) : null}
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
