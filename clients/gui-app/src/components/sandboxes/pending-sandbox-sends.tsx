import { useSandboxReview } from "@/hooks/sandboxes/use-sandbox-review";
import { useQueryClient } from "@tanstack/react-query";
import { withListTrigger } from "@/lib/list-reads";
import { useLiveFlag } from "@/components/settings/environment/configuration-source";
import { pendingDispatchInFlight } from "@/lib/sandboxes/pending-sandbox-dispatch";
import type { BrowserAnnotationRecord } from "@traycer/protocol/persistence/epic/messages";
import { SandboxRetryApplyingButton } from "@/components/sandboxes/sandbox-retry-applying-button";
import { SandboxCapacityWait } from "@/components/hosts/sandbox-capacity-wait";
import { SandboxOperationFailure } from "@/components/hosts/sandbox-operation-failure";
import { unnamedTeamCreditsRanOut } from "@/components/hosts/sandbox-card-model";
import {
  useComposerSurfaceHostKey,
  useComposerSurfaceHostPin,
} from "@/hooks/host/use-composer-surface-host-pin";
import { useNewBotHostChoice } from "@/hooks/host/use-new-bot-host-pin";
import { useSandboxOperation } from "@/hooks/sandboxes/use-sandbox-operation";
import { useStageFallbackHostName } from "@/hooks/sandboxes/use-stage-fallback-host-line";
import { useSandboxSettingsStatus } from "@/hooks/sandboxes/use-sandbox-settings-status";
import {
  sandboxSettingsFailureLine,
  sandboxSettingsStepsLine,
  type SandboxSettingsSteps,
} from "@traycer/protocol/host/sandbox-settings";
import {
  use,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { useIsMutatingOf } from "@/hooks/use-mutation-state-of";
import { useShallow } from "zustand/react/shallow";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import type { HostSandboxState } from "@traycer/protocol/host/host-status";
import type { GuiHarnessId } from "@traycer/protocol/host/index";
import {
  PendingSandboxMessage,
  SandboxReadyLine,
  SandboxSetupLine,
  type SandboxSetupLineActions,
  type SandboxSetupLineFacts,
  SandboxStartUnknownLine,
} from "@/components/composer/sandbox-setup-line";
import { RestedTaskMessageLine } from "@/components/sandboxes/rested-task-message-line";
import { StoppedSandboxSendReceiptStrip } from "@/components/sandboxes/stopped-sandbox-send-receipts";
import { openStagedShapeSheet } from "@/components/composer/use-sandbox-staging";
import {
  stagedSandboxFallbackName,
  terminalOpenButtonAction,
  useNewHostActions,
  useSetupLineFacts,
  useStagedSandboxRunner,
  type StagedSandboxRunner,
} from "@/components/composer/use-staged-sandbox-send";
import {
  placePendingSandboxTerminalTile,
  type TerminalLaunchTarget,
} from "@/components/epic-canvas/sidebar/new-terminal-tile-ref";
import { useEpicTileNavigation } from "@/hooks/epic/use-epic-tile-navigation";
import { useHostClientForHostId } from "@/hooks/host/use-host-client-for-host-id";
import {
  useSandboxList,
  useSandboxRow,
} from "@/hooks/sandboxes/use-sandbox-list-query";
import {
  useSandboxVerb,
  type SandboxVerbOutcome,
} from "@/hooks/sandboxes/use-sandbox-verb-mutation";
import { useBillingUrlOf } from "@/hooks/sandboxes/use-configuration-billing-url";
import { useOffersAddCredits } from "@/hooks/sandboxes/use-team-billing-admin";
import { sandboxCreditsOf } from "@/hooks/sandboxes/sandbox-credits";
import { useSandboxConfigurations } from "@/hooks/sandboxes/use-sandbox-configurations";
import { useOpenLink } from "@/lib/links/open-link";
import { requestSandboxPage } from "@/stores/sandboxes/sandbox-page-request-store";
import {
  isNewConversationDraftOccupied,
  useNewConversationModalStore,
} from "@/stores/epics/new-conversation-modal-store";
import { recordCancelledSandboxSend } from "@/stores/sandboxes/stopped-sandbox-send-receipt-store";
import type { StageConfiguration } from "@/lib/sandboxes/sandbox-stage-model";
import { tileIntent } from "@/lib/canvas/tile-open/intent";
import { openChatClone } from "@/lib/chats/chat-clone-registry";
import {
  chatModelPickerSurfaceKey,
  openActiveModelPickerForHarness,
} from "@/lib/commands/active-model-picker-registry";
import { startVisibleInterval } from "@/lib/dom/visible-interval";
import type { NestedFocusProvenance } from "@/lib/epic-nested-focus-navigation";
import { supportsCreateChatAnnotations } from "@/lib/host/read-negotiated-method-version";
import { useHostNegotiatedMethodVersions } from "@/hooks/host/use-host-negotiated-method-version";
import type { ReturnedSandbox } from "@/lib/sandboxes/returned-sandbox";
import {
  completePendingSandboxTerminal,
  holdMarkedPendingStop,
  canCancelMarkedPendingSandboxSend,
  canWithdrawPendingSandboxSend,
  endMarkedPendingSandboxSend,
  afterSandboxReturn,
  returnPendingSandboxSend,
  resumePendingSandboxMessageReturn,
  returnPendingSandboxMessage,
  returnPendingSandboxSendToSandbox,
  pendingSandboxRecoveryDraftId,
  type ReturnedPendingSandboxSend,
  type ReturnedSandboxPick,
  returnedDestination,
} from "@/lib/sandboxes/pending-sandbox-send";
import {
  CHOOSE_ANOTHER_HOST,
  stoppingSandboxLine,
  couldntStopLine,
  RETRY,
  STOP,
  DETAILS,
  ownSandboxOutOfCreditsLine,
  teamCreditsRanOutLine,
  configurationLabel,
  sandboxAwakeChargeSentence,
  type SandboxConfigurationCopy,
  stageFallbackHostLine,
} from "@/lib/sandboxes/sandbox-strings";
import {
  SANDBOX_CAPACITY_WAIT_CANCELLED,
  sandboxSupportReference,
} from "@traycer/protocol/host/sandbox-control";
import { sandboxMutationKeys } from "@/lib/query-keys";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
import { CommandPaletteRouterContext } from "@/components/command-palette/command-palette-context";
import type { KeybindingRouter } from "@/lib/keybindings/dispatch";
import { draftTabIntent } from "@/lib/tab-navigation";
import { jsonValuesEqual } from "@/lib/json-values-equal";
import {
  holdPendingSandboxSendOwnership,
  ownsPendingSandboxSend,
  pendingSandboxLandingInFlight,
  subscribePendingSandboxLandings,
} from "@/lib/sandboxes/pending-sandbox-send-ownership";
import {
  stagedRunActive,
  stagedWakeRefusalMessage,
  wakeRefusalMessage,
} from "@/lib/sandboxes/staged-sandbox-run";
import { useAuthStore } from "@/stores/auth/auth-store";
import { SANDBOX_OUT_OF_CREDITS } from "@traycer-clients/shared/host-client/sandbox-control";
import {
  pressedCreateAccount,
  readStagedSandbox,
  stagedSandboxProvedGone,
  stagedWaitWithdrawal,
  useStagedSandbox,
  stagedCreateNeedsFreshKey,
  useStagedSandboxStore,
  type StagedSandbox,
  type StagedSandboxFailure,
  type StagedSandboxTarget,
} from "@/stores/composer/staged-sandbox-store";
import { AlertCircle, Check } from "lucide-react";
import { CHAT_TRANSCRIPT_COLUMN_CLASS } from "@/components/chat/chat-transcript-column";
import { Button } from "@/components/ui/button";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { useReadingWidthStyle } from "@/lib/layout-overrides";
import { cn } from "@/lib/utils";
import { useNewConversationModalOpenStore } from "@/stores/epics/new-conversation-modal-open-store";
import { newConversationSurfaceKey } from "@/stores/host/surface-host-selection-store";
import { toast } from "sonner";
import {
  pendingSendSurfaceKey,
  usePendingSandboxSendStore,
  type PendingSandboxSend,
  type PendingSandboxSendDispatch,
  type PendingSandboxSendRequest,
  pendingSandboxSendFacts,
  markedPendingSendFacts,
  readPendingSandboxSend,
} from "@/stores/sandboxes/pending-sandbox-send-store";
import {
  pendingSendState,
  transitionPendingSend,
  UNKNOWN_PENDING_SEND_FACTS,
  PENDING_STAGE_RETRY_EVENTS,
  type PendingStageRetryAction,
  type PendingSendFacts,
  type PendingSendEvent,
  type PendingSendView,
  type PendingSendTransition,
} from "@/lib/sandboxes/pending-sandbox-send-transition";
import {
  type PendingSandboxRowFacts,
  sandboxEnvironment,
  pendingSendFactsFor,
  sandboxObservation,
  usePendingSandboxRowFacts,
  claimSettingsReady,
  CAPTURE_HOST_UPDATE_LINE,
  returnedSandboxPick,
  retryAimsAtGoneSandbox,
  stageBlocker,
  executePendingStageDecision,
  STOP_INTENT_CODE,
  returnStoppedPendingSend,
  stopsInFlight,
  STOP_FAILED_CODE,
  recordStopReceipt,
  type StopAttention,
  stopAttention,
  sameHandoffTarget,
  type ConfirmedClaim,
  useWatchedSandboxRow,
  READINESS_POLL_MS,
  isCurrentHandoff,
} from "@/components/sandboxes/pending-sandbox-send-facts";
import {
  forgetOpeningPress,
  noteOpeningPressed,
  readOpeningSend,
  type OpeningChoice,
} from "@/stores/sandboxes/opening-send-store";
import { pendingSandboxSendChatId } from "@traycer-clients/shared/sandboxes/pending-sandbox-send-ids";
import { useTabOpeningSendIds } from "@/components/epic-canvas/hooks/use-tab-openings";

function pendingDispatchView(
  send: PendingSandboxSend,
  dispatch: PendingSandboxSendDispatch,
  row: PendingSandboxRowFacts,
  readiness: Pick<PendingSendFacts, "clientReady" | "settingsReady">,
): {
  readonly line: PendingSendView["line"];
  readonly retryable: boolean;
  readonly capacityWaitSummary: SandboxSummary | null;
} {
  const environment = sandboxEnvironment(row, {
    ...UNKNOWN_PENDING_SEND_FACTS,
    ...readiness,
    wakeCancelled: dispatch.wakeFailureCode === SANDBOX_CAPACITY_WAIT_CANCELLED,
    inFlight: pendingDispatchInFlight(send.id),
    agentReady: true,
    modelReady: true,
  });
  const stored = pendingSendState(send, "none");
  const facts = pendingSendFactsFor(send, environment);
  const { view } = transitionPendingSend(
    stored,
    sandboxObservation(dispatch.blocker ?? "none", environment),
    facts,
  );
  if (view.line === "settings" && !row.known)
    return { line: "waiting", retryable: false, capacityWaitSummary: null };
  // The view can run ahead of the stored record, which is what a Retry asks.
  const retryable =
    view.canRetry &&
    transitionPendingSend(
      stored,
      "request-dispatch-retry",
      facts,
    ).effects.includes("request-dispatch-retry");
  return {
    line: view.line,
    retryable,
    capacityWaitSummary:
      environment.waitingForCapacity && view.line === "waiting"
        ? row.row
        : null,
  };
}

/**
 * A claimed send. Until the sandbox takes the request, its setup line stays
 * above the message; only a refusal or a failure replaces it with the
 * dispatch line.
 */
function PendingDispatchItem(props: {
  readonly id: string;
  readonly userId: string | null;
  readonly dispatch: PendingSandboxSendDispatch;
  readonly tabId: string;
  readonly place: PendingSendPlace;
}): ReactNode {
  const row = usePendingSandboxRowFacts(
    props.dispatch.delivery.sandboxId,
    props.userId,
    props.dispatch.input.hostId,
    props.id,
  );
  const client = useHostClientForHostId(props.dispatch.input.hostId);
  const captureNeedsUpdate = usePendingCaptureNeedsHostUpdate(
    props.dispatch.input,
  );
  const settings = useSandboxSettingsStatus(row.row, true);
  const send = usePendingSandboxSendStore(
    (state): PendingSandboxSend | null => state.sends[props.id] ?? null,
  );
  const stage = useStagedSandbox(pendingSendSurfaceKey(props.id));
  if (send === null) return null;
  const settingsReady = claimSettingsReady(
    props.id,
    settings,
    props.dispatch,
    row.row,
  );
  const { line, retryable, capacityWaitSummary } = pendingDispatchView(
    send,
    props.dispatch,
    row,
    { clientReady: client !== null, settingsReady },
  );
  if (capacityWaitSummary !== null)
    return (
      <PendingDispatchCapacityWait
        displayName={row.row?.displayName ?? null}
        summary={capacityWaitSummary}
      />
    );
  if (stage !== null && (line === "waiting" || line === "creating"))
    return (
      <PendingStagedSendItem
        send={send}
        tabId={props.tabId}
        place={props.place}
      />
    );
  return (
    <PendingDispatchStatus
      id={props.id}
      userId={props.userId}
      sandboxId={props.dispatch.delivery.sandboxId}
      send={send}
      line={line}
      retryable={retryable}
      captureNeedsUpdate={captureNeedsUpdate}
      row={row.row}
      stage={stage}
      wakeFailureCode={props.dispatch.wakeFailureCode}
      principal={settings.data?.principal}
      settingsFailure={settings.failure}
    />
  );
}

function PendingDispatchCapacityWait(props: {
  readonly displayName: string | null;
  readonly summary: SandboxSummary;
}): ReactNode {
  return (
    <div className="flex w-full min-w-0 flex-col gap-1">
      <div className="flex min-w-0 items-center gap-3">
        <span aria-hidden className="h-px min-w-0 flex-1 bg-border/60" />
        <div
          role="status"
          className="flex items-center gap-2 text-ui-xs text-muted-foreground"
        >
          <AgentSpinningDots
            className={undefined}
            testId={undefined}
            variant={undefined}
          />
          {props.displayName === null ? null : (
            <span className="text-foreground/85">{props.displayName}</span>
          )}
        </div>
        <span aria-hidden className="h-px min-w-0 flex-1 bg-border/60" />
      </div>
      {/* muted-fill-ok: the line renders on the chat canvas, not a raised surface */}
      <div className="mx-auto w-full min-w-0 rounded-md border border-border/60 bg-muted/30 p-3 text-ui-xs text-muted-foreground wrap-anywhere">
        <SandboxCapacityWait summary={props.summary} />
      </div>
    </div>
  );
}

function PendingDispatchStatus(props: {
  readonly id: string;
  readonly userId: string | null;
  readonly sandboxId: string;
  readonly send: PendingSandboxSend;
  readonly line: PendingSendView["line"];
  readonly retryable: boolean;
  readonly captureNeedsUpdate: boolean;
  readonly row: SandboxSummary | null;
  readonly stage: StagedSandbox | null;
  readonly wakeFailureCode: string | undefined;
  readonly principal: SandboxConfigurationCopy | null | undefined;
  readonly settingsFailure: SandboxSettingsSteps | null;
}): ReactNode {
  const { line, retryable, row, principal, settingsFailure, send } = props;
  const title = pendingDispatchTitle({
    captureNeedsUpdate: props.captureNeedsUpdate,
    line,
    row,
    principal,
    settingsFailure,
    kind: send.request.kind,
    stage: props.stage,
    wakeFailureCode: props.wakeFailureCode,
  });
  const hasSettingsDetail = line === "settings" && settingsFailure !== null;
  const hasRemedy = line === "credits" || line === "settings";
  const hasDrawer = hasSettingsDetail || hasRemedy || retryable;
  return (
    <div
      className="flex w-full min-w-0 flex-col gap-1 text-ui-xs"
      data-testid="pending-sandbox-dispatch"
    >
      <div className="flex min-w-0 items-center gap-3">
        <span aria-hidden className="h-px min-w-0 flex-1 bg-border/60" />
        <div
          role="status"
          className="flex min-w-0 flex-wrap items-center justify-center gap-2 text-ui-xs text-muted-foreground wrap-anywhere"
        >
          {pendingDispatchMarkerIcon(line)}
          <span className="text-foreground/85">{title}</span>
        </div>
        <span aria-hidden className="h-px min-w-0 flex-1 bg-border/60" />
      </div>
      {hasDrawer ? (
        <PendingDispatchDrawer
          id={props.id}
          userId={props.userId}
          sandboxId={props.sandboxId}
          line={line}
          retryable={retryable}
          row={row}
          principal={principal}
          settingsFailure={settingsFailure}
        />
      ) : null}
    </div>
  );
}

function pendingDispatchTitle(input: {
  readonly captureNeedsUpdate: boolean;
  readonly line: PendingSendView["line"];
  readonly row: SandboxSummary | null;
  readonly principal: SandboxConfigurationCopy | null | undefined;
  readonly settingsFailure: SandboxSettingsSteps | null;
  readonly kind: PendingSandboxSendRequest["kind"];
  readonly stage: StagedSandbox | null;
  readonly wakeFailureCode: string | undefined;
}): ReactNode {
  if (input.captureNeedsUpdate) return CAPTURE_HOST_UPDATE_LINE;
  if (input.line === "settings")
    return pendingSettingsTitle(
      input.row,
      input.principal,
      input.settingsFailure,
    );
  return (
    <PendingDispatchLine
      kind={input.kind}
      line={input.line}
      row={input.row}
      wakeRefusal={
        stagedWakeRefusalMessage(input.stage, input.row) ??
        wakeRefusalMessage(input.wakeFailureCode, input.row)
      }
    />
  );
}

function PendingDispatchDrawer(props: {
  readonly id: string;
  readonly userId: string | null;
  readonly sandboxId: string;
  readonly line: PendingSendView["line"];
  readonly retryable: boolean;
  readonly row: SandboxSummary | null;
  readonly principal: SandboxConfigurationCopy | null | undefined;
  readonly settingsFailure: SandboxSettingsSteps | null;
}): ReactNode {
  const { line, retryable, row, principal, settingsFailure } = props;
  const hasRemedy = line === "credits" || line === "settings";
  return (
    // muted-fill-ok: the line renders on the chat canvas, not a raised surface
    <div className="mx-auto flex w-full min-w-0 flex-col gap-2 rounded-md border border-border/60 bg-muted/30 p-3 text-ui-xs text-muted-foreground wrap-anywhere">
      {line === "settings" && settingsFailure !== null ? (
        <PendingDispatchSettingsDetail
          steps={settingsFailure}
          row={row}
          principal={principal}
        />
      ) : null}
      {hasRemedy || retryable ? (
        <div className="flex flex-wrap items-center gap-2">
          {hasRemedy ? (
            <PendingDispatchRemedy
              id={props.sandboxId}
              userId={props.userId}
              row={row}
              failure={line}
            />
          ) : null}
          {retryable ? (
            <Button
              type="button"
              variant="link"
              size="inline-xs"
              data-testid="pending-sandbox-dispatch-retry"
              onClick={() => {
                if (
                  usePendingSandboxSendStore
                    .getState()
                    .requestDispatchRetry(props.id) === null
                )
                  toast.error("Couldn't retry this message.");
              }}
            >
              Retry
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function pendingDispatchMarkerIcon(line: PendingSendView["line"]): ReactNode {
  if (line === "delivered") {
    return (
      <Check
        aria-hidden
        className="size-3.5 shrink-0 text-success-foreground"
      />
    );
  }
  if (STATIONARY_DISPATCH_LINES.has(line)) {
    return (
      <AlertCircle aria-hidden className="size-3.5 shrink-0 text-destructive" />
    );
  }
  return (
    <AgentSpinningDots
      className={undefined}
      testId={undefined}
      variant={undefined}
    />
  );
}

const STATIONARY_DISPATCH_LINES: ReadonlySet<PendingSendView["line"]> = new Set(
  ["uncertain", "credits", "settings", "not-sent"],
);

function usePendingCaptureNeedsHostUpdate(input: {
  readonly hostId: string | null;
  readonly initialMessage?:
    | {
        readonly browserAnnotations?:
          | readonly BrowserAnnotationRecord[]
          | undefined;
      }
    | null
    | undefined;
}): boolean {
  const { hostId } = input;
  const hasCapture =
    (input.initialMessage?.browserAnnotations?.length ?? 0) > 0;
  const versions = useHostNegotiatedMethodVersions(
    hostId === null || !hasCapture ? [] : [hostId],
    "epic.createChat",
  );
  const version = hostId === null ? null : (versions.get(hostId) ?? null);
  return version !== null && !supportsCreateChatAnnotations(version);
}

function pendingSettingsTitle(
  row: SandboxSummary | null,
  principal: SandboxConfigurationCopy | null | undefined,
  failedSteps: SandboxSettingsSteps | null,
): string {
  if (row === null || !failedSteps) return "Applying settings…";
  return sandboxSettingsFailureLine(
    row.displayName,
    principal ? configurationLabel(principal) : "the sandbox",
    "SBX-0520",
  );
}

function PendingDispatchSettingsDetail(props: {
  readonly steps: SandboxSettingsSteps;
  readonly row: SandboxSummary | null;
  readonly principal: SandboxConfigurationCopy | null | undefined;
}): ReactNode {
  const configurations = useSandboxConfigurations();
  const credits =
    props.row === null ? null : sandboxCreditsOf(props.row, configurations);
  // The settings' principal is whose sandbox it is, which a team can pay for.
  const funding = props.row?.payerTeamId
    ? credits
    : (props.principal ?? credits);
  return (
    <div className="flex w-full flex-col gap-1">
      <p>{sandboxAwakeChargeSentence(funding)}</p>
      <p>{sandboxSettingsStepsLine(props.steps)}</p>
      <p>Your message waits until they apply.</p>
    </div>
  );
}

function pendingDispatchLineCopy(
  kind: PendingSandboxSendRequest["kind"],
  line: Exclude<PendingSendView["line"], "settings">,
): string {
  const message = kind === "message";
  // Every other send that reaches a dispatch creates a chat, a new one or a
  // fork, and the host makes each a bot.
  const copy: Readonly<
    Record<Exclude<PendingSendView["line"], "settings">, string>
  > = {
    hidden: "",
    waiting: "Waiting for the sandbox…",
    creating: message ? "Sending message…" : "Creating bot…",
    uncertain: message
      ? "Couldn't confirm the message was sent."
      : "Couldn't confirm the bot was created.",
    credits: "Add credits to resume this sandbox.",
    "not-sent": "Couldn't resume this sandbox.",
    model: "Waiting for a model…",
    provider: "Waiting for the agent…",
    delivered: message ? "Message sent." : "Bot ready.",
  };
  return copy[line];
}

/**
 * Anyone who cannot buy a team's credits is told whose ran out, not to add them.
 * Nothing while ownership is unknown. A wake refused for want of room says so
 * instead of the generic not-sent line.
 */
function PendingDispatchLine(props: {
  readonly kind: PendingSandboxSendRequest["kind"];
  readonly line: Exclude<PendingSendView["line"], "settings">;
  readonly row: SandboxSummary | null;
  readonly wakeRefusal: string | null;
}): ReactNode {
  if (props.line === "credits")
    return <PendingDispatchCreditsLine kind={props.kind} row={props.row} />;
  if (props.line === "not-sent" && props.wakeRefusal !== null)
    return props.wakeRefusal;
  return pendingDispatchLineCopy(props.kind, props.line);
}

function PendingDispatchCreditsLine(props: {
  readonly kind: PendingSandboxSendRequest["kind"];
  readonly row: SandboxSummary | null;
}): ReactNode {
  const configurations = useSandboxConfigurations();
  const credits =
    props.row === null ? null : sandboxCreditsOf(props.row, configurations);
  const offersAddCredits = useOffersAddCredits(credits);
  // Not known whose: a team's row (only a team agent sandbox names a creator)
  // reads as the sandbox page's header does for a team it cannot name; a row
  // not in hand, or one that may be the person's own, has no line.
  if (credits === null) {
    if (props.row?.payerTeamId) return SANDBOX_OUT_OF_CREDITS;
    return props.row !== null && props.row.createdBy !== null
      ? unnamedTeamCreditsRanOut(configurations.complete)
      : null;
  }
  if (credits.kind === "team" && credits.paysForOwn)
    return ownSandboxOutOfCreditsLine(credits.teamName);
  if (credits.kind === "team" && !offersAddCredits)
    return teamCreditsRanOutLine(credits.teamName);
  return pendingDispatchLineCopy(props.kind, "credits");
}

/** Repairs a live sandbox without releasing a possibly accepted request. */
function PendingDispatchRemedy(props: {
  readonly id: string;
  readonly userId: string | null;
  readonly row: SandboxSummary | null;
  readonly failure: "credits" | "settings";
}): ReactNode {
  const configurations = useSandboxConfigurations();
  const credits =
    props.row === null ? null : sandboxCreditsOf(props.row, configurations);
  const billingUrlOf = useBillingUrlOf();
  const openLink = useOpenLink();
  const addCredits =
    useOffersAddCredits(credits) && props.failure === "credits";
  if (props.failure === "settings" && props.row !== null)
    return (
      <SandboxRetryApplyingButton
        hostId={props.row.hostId}
        guestSetupFailed={props.row.guestConfigured === false}
      />
    );
  return (
    <Button
      type="button"
      variant="link"
      size="inline-xs"
      onClick={() => {
        if ((useAuthStore.getState().profile?.userId ?? null) !== props.userId)
          return;
        if (addCredits && credits !== null)
          void openLink(billingUrlOf(credits), "account", null);
        else requestSandboxPage(props.id, null);
      }}
    >
      {addCredits ? "Add credits" : "Details"}
    </Button>
  );
}

/**
 * The task's pending sends: each message
 * the person sent to a staged sandbox, with the setup line above it, until it
 * is handed to the agent there. A refusal or a failure is said on the line in
 * place, with its remedies; the message is kept on every branch. A send whose
 * opening tile is in the tab is drawn there and not here.
 */
export function PendingSandboxSendStrip(props: {
  readonly epicId: string;
  readonly tabId: string;
}): ReactNode {
  const readingWidth = useReadingWidthStyle();
  const userId = useAuthStore((state) => state.profile?.userId ?? null);
  const ids = usePendingSandboxSendStore(
    useShallow((state) =>
      Object.values(state.sends)
        .filter(
          (send) =>
            send.epicId === props.epicId &&
            send.request.kind !== "message" &&
            send.delivery === null &&
            send.userId === userId,
        )
        .sort((a, b) => a.createdAt - b.createdAt)
        .map((send) => send.id),
    ),
  );
  const drawnInTiles = useTabOpeningSendIds(props.tabId);
  const drawnHere = ids.filter((id) => !drawnInTiles.includes(id));
  return (
    <>
      <StoppedSandboxSendReceiptStrip
        epicId={props.epicId}
        tabId={props.tabId}
        saidInTiles={drawnInTiles}
      />
      {ids.length === 0 && drawnInTiles.length === 0 ? (
        <RestedTaskMessageLine epicId={props.epicId} tabId={props.tabId} />
      ) : null}
      {drawnHere.length === 0 ? null : (
        <div
          className={cn(
            CHAT_TRANSCRIPT_COLUMN_CLASS,
            "flex flex-col gap-3 py-3",
            readingWidth.className,
          )}
          style={{ maxWidth: readingWidth.maxWidth }}
          data-testid="pending-sandbox-sends"
        >
          {drawnHere.map((id) => (
            <PendingSendItem key={id} id={id} tabId={props.tabId} />
          ))}
        </div>
      )}
    </>
  );
}

const NO_SEND_IDS: readonly string[] = [];

/** A bound send's setup and pending bubble stay beside that chat on every copy. */
export function PendingSandboxSendForChat(props: {
  readonly epicId: string;
  readonly chatId: string;
  readonly tabId: string;
}): ReactNode {
  const readingWidth = useReadingWidthStyle();
  const userId = useAuthStore((state) => state.profile?.userId ?? null);
  const ids = usePendingSandboxSendStore(
    useShallow((state) =>
      Object.values(state.sends)
        .filter(
          (send) =>
            send.epicId === props.epicId &&
            send.userId === userId &&
            send.delivery === null &&
            send.request.kind === "message" &&
            send.request.chatId === props.chatId,
        )
        .map((send) => send.id),
    ),
  );
  return (
    <>
      <StoppedSandboxSendReceiptStrip
        epicId={props.epicId}
        tabId={props.tabId}
        chatId={props.chatId}
        saidInTiles={NO_SEND_IDS}
      />
      {ids.length === 0 ? null : (
        <div
          className={cn(
            CHAT_TRANSCRIPT_COLUMN_CLASS,
            "flex flex-col gap-3 py-2",
            readingWidth.className,
          )}
          style={{ maxWidth: readingWidth.maxWidth }}
        >
          {ids.map((id) => (
            <PendingSendItem key={id} id={id} tabId={props.tabId} />
          ))}
        </div>
      )}
    </>
  );
}

/**
 * Whether this window may withdraw the send now. A marked send is judged
 * separately (`marked`): only a confirmed, unclaimed one, and only its Cancel.
 */
function usePendingSendWithdrawal(id: string): {
  readonly legacy: boolean;
  readonly marked: boolean;
} {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    let disposed = false;
    const ownership = holdPendingSandboxSendOwnership(id);
    void ownership.ready.then((granted) => {
      if (!disposed) setReady(granted);
    });
    return () => {
      disposed = true;
      ownership.release();
    };
  }, [id]);
  // Judged inside the store's subscription, so a confirmation or any other
  // change to the send is seen while its row stays on screen.
  const legacy = usePendingSandboxSendStore(
    () => ready && canWithdrawPendingSandboxSend(id),
  );
  const marked = usePendingSandboxSendStore(
    () => ready && canCancelMarkedPendingSandboxSend(id),
  );
  return { legacy, marked };
}

/**
 * The person's Cancel of a confirmed, unclaimed marked send: main records the
 * return, and the message goes back to its Start-page draft, as a legacy
 * Cancel records its receipt. Held or uncertain leaves the row and its Cancel.
 */
function cancelMarkedPendingSend(
  send: PendingSandboxSend,
  tabId: string,
): void {
  const accountId = send.userId;
  noteOpeningPressed(send, tabId, null);
  void endMarkedPendingSandboxSend(
    send.id,
    { ended: null },
    () => (useAuthStore.getState().profile?.userId ?? null) === accountId,
  ).then(
    (end) => {
      if (end === "returned" && readPendingSandboxSend(send.id) === null)
        recordCancelledSandboxSend(send, {
          kind: "landing-draft",
          draftId: pendingSandboxRecoveryDraftId(send.id),
        });
      // Main kept the message here: the row and its Cancel stay.
      else if (end === "held" && pressEndedNothing(send.id))
        toast.error("Couldn't cancel this message.");
    },
    () => undefined,
  );
}

/**
 * Whether the send is still held with no return under way, after a button that
 * was to give its message back. Its opening then forgets the press.
 */
function pressEndedNothing(sendId: string): boolean {
  const left = readPendingSandboxSend(sendId);
  if (left === null || left.returnRequested !== undefined) return false;
  forgetOpeningPress(sendId);
  return true;
}

/** Opens a marked send's returned Start-page draft, where legacy opens the task composer. */
function openMarkedReturnedDraft(
  id: string,
  router: KeybindingRouter | null,
): void {
  const draftId = pendingSandboxRecoveryDraftId(id);
  useLandingDraftStore.getState().openDraft(draftId);
  router?.navigateToTabIntent(draftTabIntent(draftId));
}

const RETURNED_DRAFT_SETTLE_MS = 10_000;

/**
 * The Start page's surface key can name the window, not the draft, so a
 * deferred action acts only while the returned draft is still the one shown.
 */
function startPageShows(draftId: string): boolean {
  return useLandingDraftStore.getState().activeDraftId === draftId;
}

/** Runs `then` once the Start page has staged `target` from the returned draft, or gives up. */
function whenStartPageStaged(
  surfaceKey: string,
  draftId: string,
  target: StagedSandboxTarget,
  then: () => void,
): void {
  const staged = (): boolean => {
    const stage = useStagedSandboxStore.getState().bySurface[surfaceKey];
    return stage !== undefined && jsonValuesEqual(stage.target, target);
  };
  if (staged()) {
    if (startPageShows(draftId)) then();
    return;
  }
  const stop = useStagedSandboxStore.subscribe(() => {
    if (!staged()) return;
    stop();
    clearTimeout(timer);
    if (startPageShows(draftId)) then();
  });
  const timer = setTimeout(stop, RETURNED_DRAFT_SETTLE_MS);
}

/** Opens the model picker on the Start page's composer once it is the returned draft's. */
function whenStartPagePicker(surfaceKey: string, draftId: string): void {
  const deadline = Date.now() + RETURNED_DRAFT_SETTLE_MS;
  const attempt = (): void => {
    if (
      !startPageShows(draftId) ||
      openActiveModelPickerForHarness("traycer", surfaceKey) ||
      Date.now() > deadline
    )
      return;
    setTimeout(attempt, 100);
  };
  attempt();
}

/**
 * A staged row's withdrawals. A marked send's go back to its Start-page draft
 * through main, wherever legacy offers its own.
 */
function stagedSendGiveBacks(input: {
  readonly send: PendingSandboxSend;
  readonly withdrawal: { readonly legacy: boolean; readonly marked: boolean };
  /** A marked send's own actions, built only for a marked send. */
  readonly markedActions: () => MarkedGiveBackActions;
  readonly chooseModel: (() => void) | null;
  readonly backToComposer: (
    restage: boolean,
    pick: ReturnedSandboxPick | null,
  ) => ReturnedPendingSandboxSend;
}): {
  readonly canWithdraw: boolean;
  readonly onChooseModel: (() => void) | null;
  readonly onChooseAnotherHost: () => void;
  readonly onChangeShape: () => void;
} {
  const { send, withdrawal, backToComposer } = input;
  if (!Object.hasOwn(send, "landingSource")) {
    return {
      canWithdraw: withdrawal.legacy,
      onChooseModel: input.chooseModel,
      onChooseAnotherHost: () => backToComposer(false, null),
      onChangeShape: () => backToComposer(true, null),
    };
  }
  const markedActions = input.markedActions();
  // As legacy's model recovery: a confirmed chat this window may withdraw.
  const modelRecovery =
    withdrawal.marked && send.epicConfirmed && send.ended !== true;
  return {
    canWithdraw: withdrawal.marked,
    onChooseModel: modelRecovery ? markedActions.onChooseModel : null,
    onChooseAnotherHost: markedActions.onChooseAnotherHost,
    onChangeShape: markedActions.onChangeShape,
  };
}

/** Every model recovery opens the picker on the models a sandbox can run. */
const MODEL_CHOICE = {
  kind: "model",
  harnessId: "traycer",
} satisfies OpeningChoice;

interface MarkedGiveBackActions {
  readonly onChangeShape: () => void;
  readonly onChooseAnotherHost: () => void;
  readonly onChooseModel: () => void;
}

/**
 * A marked send's line actions that give its message back, as legacy's do,
 * to its Start-page draft through main: Change shape keeps the sandbox it
 * asked for and opens the shape sheet on it; Choose another host keeps no
 * sandbox; Choose model keeps the sandbox as Cancel would and opens the
 * picker. Each opens the draft, where legacy opens the task composer. A send
 * with an opening in this window leaves both to its tile.
 */
function markedGiveBackActions(input: {
  readonly send: PendingSandboxSend;
  readonly tabId: string;
  readonly namedHostId: string | null;
  readonly stage: StagedSandbox;
  readonly rowState: HostSandboxState | null;
  readonly router: KeybindingRouter | null;
  readonly startPageKey: string;
}): MarkedGiveBackActions {
  const { send, tabId, namedHostId, stage, rowState, router, startPageKey } =
    input;
  const accountId = send.userId;
  const returnedDraftId = pendingSandboxRecoveryDraftId(send.id);
  const current = (): boolean =>
    (useAuthStore.getState().profile?.userId ?? null) === accountId;
  const giveBack = (
    destination: ReturnedSandbox | null,
    choice: OpeningChoice,
    opened: () => void,
  ): void => {
    const inOpening = noteOpeningPressed(send, tabId, choice);
    void endMarkedPendingSandboxSend(
      send.id,
      { ended: null, destination },
      current,
    ).then(
      (end) => {
        if (end === "held") {
          pressEndedNothing(send.id);
          if (
            Object.hasOwn(usePendingSandboxSendStore.getState().sends, send.id)
          )
            toast.error("Couldn't give this message back.");
          return;
        }
        // Recorded: the return's driver finishes it, and no draft holds the
        // message yet.
        if (end === "recorded" || inOpening) return;
        openMarkedReturnedDraft(send.id, router);
        opened();
      },
      () => undefined,
    );
  };
  return {
    onChangeShape: () => {
      const { target } = stage;
      const destination = { target, clientRequestId: null };
      giveBack(destination, { kind: "shape", target }, () =>
        whenStartPageStaged(startPageKey, returnedDraftId, stage.target, () =>
          openStagedShapeSheet(startPageKey),
        ),
      );
    },
    onChooseAnotherHost: () =>
      giveBack(null, { kind: "host", hostId: namedHostId }, () => undefined),
    onChooseModel: () => {
      const pick = returnedSandboxPick(send, stage, rowState);
      giveBack(returnedDestination(pick), MODEL_CHOICE, () =>
        whenStartPagePicker(startPageKey, returnedDraftId),
      );
    },
  };
}

function PendingSendItem(props: {
  readonly id: string;
  readonly tabId: string;
}): ReactNode {
  const send = usePendingSandboxSendStore(
    (state): PendingSandboxSend | null => state.sends[props.id] ?? null,
  );
  const unconfirmed = useUnconfirmedMarkedSend(send);
  if (send === null || unconfirmed) return null;
  return (
    <div
      className="flex w-full flex-col gap-2"
      data-testid="pending-sandbox-send"
    >
      <PendingSendState send={send} tabId={props.tabId} place="strip" />
      <PendingSendMessage send={send} />
    </div>
  );
}

/** Where a held send's state is drawn: above its task's canvas, or in its chat. */
type PendingSendPlace = "strip" | "chat";

/** Before the sandbox's start is known, the strip says nothing. */
function startUnknownLine(place: PendingSendPlace): ReactNode {
  return place === "chat" ? <SandboxStartUnknownLine /> : null;
}

/**
 * A held send's state and its buttons without its message, for the chat that
 * draws the message itself. A state the strip says nothing of says here that
 * the sandbox is starting.
 */
export function PendingSendStatus(props: {
  readonly id: string;
  readonly tabId: string;
  /** Its send is gone, and its message not yet in the draft it goes back to. */
  readonly returning: boolean;
}): ReactNode {
  const send = usePendingSandboxSendStore(
    (state): PendingSandboxSend | null => state.sends[props.id] ?? null,
  );
  const unconfirmed = useUnconfirmedMarkedSend(send);
  const stage = useStagedSandbox(pendingSendSurfaceKey(props.id));
  if (props.returning)
    return <MessageReturnLine failed={false} onTryAgain={undefined} />;
  // Delivered, it has nothing left to say: the chat's own tile is about to
  // take this one's place.
  if (send === null || send.delivery !== null) return null;
  const notBegun =
    send.returnRequested === undefined &&
    stage?.phase === "staged" &&
    stage.failure === null;
  if (unconfirmed || notBegun) return <SandboxStartUnknownLine />;
  return <PendingSendState send={send} tabId={props.tabId} place="chat" />;
}

/**
 * An unconfirmed marked send its landing left is settled by its task lookup
 * alone: its task may hold the message already, so it offers no give-back,
 * Stop or change.
 */
function useUnconfirmedMarkedSend(send: PendingSandboxSend | null): boolean {
  const landing = useSyncExternalStore(
    subscribePendingSandboxLandings,
    () => send !== null && pendingSandboxLandingInFlight(send.id),
  );
  return (
    send !== null &&
    !landing &&
    Object.hasOwn(send, "landingSource") &&
    !send.epicConfirmed &&
    (send.dispatch ?? null) === null &&
    send.returnRequested === undefined
  );
}

function PendingSendState(props: {
  readonly send: PendingSandboxSend;
  readonly tabId: string;
  readonly place: PendingSendPlace;
}): ReactNode {
  const { send, tabId, place } = props;
  if (send.returnRequested !== undefined)
    return <PendingMessageReturnItem send={send} />;
  const dispatch = send.dispatch ?? null;
  if (dispatch === null)
    return <PendingStagedSendItem send={send} tabId={tabId} place={place} />;
  return (
    <PendingDispatchItem
      id={send.id}
      userId={send.userId}
      dispatch={dispatch}
      tabId={tabId}
      place={place}
    />
  );
}

function PendingMessageReturnItem(props: {
  readonly send: PendingSandboxSend;
}): ReactNode {
  const { send } = props;
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  // As it was decided when it began, sandbox and all.
  const giveBack = useCallback(
    () => resumePendingSandboxMessageReturn(send.id),
    [send.id],
  );
  useEffect(() => {
    let disposed = false;
    void giveBack().then(
      () => {
        if (
          !disposed &&
          Object.hasOwn(usePendingSandboxSendStore.getState().sends, send.id)
        )
          setFailed(true);
      },
      () => {
        if (!disposed) setFailed(true);
      },
    );
    return () => {
      disposed = true;
    };
  }, [attempt, giveBack, send.id]);
  return (
    <MessageReturnLine
      failed={failed}
      onTryAgain={() => {
        setFailed(false);
        setAttempt((value) => value + 1);
      }}
    />
  );
}

/** A message on its way back to a draft, and once that `failed`, the way to ask again. */
function MessageReturnLine(props: {
  readonly failed: boolean;
  readonly onTryAgain: (() => void) | undefined;
}): ReactNode {
  const { failed, onTryAgain } = props;
  return (
    <div className="flex w-full min-w-0 items-center gap-3 text-ui-xs text-muted-foreground">
      <span aria-hidden className="h-px min-w-0 flex-1 bg-border/60" />
      <div className="flex min-w-0 flex-wrap items-center justify-center gap-2 wrap-anywhere">
        {failed ? (
          <AlertCircle
            aria-hidden
            className="size-3.5 shrink-0 text-destructive"
          />
        ) : (
          <AgentSpinningDots
            className={undefined}
            testId={undefined}
            variant={undefined}
          />
        )}
        <p role="status" className="m-0 text-foreground/85">
          {failed
            ? "Couldn't return your message. It is still kept here."
            : "Returning your message…"}
        </p>
        <Button
          type="button"
          variant="link"
          size="inline-xs"
          aria-busy={!failed}
          disabled={!failed}
          onClick={onTryAgain}
        >
          Cancel the message
        </Button>
      </div>
      <span aria-hidden className="h-px min-w-0 flex-1 bg-border/60" />
    </div>
  );
}

/** A queued strip publishes intent; only the owning window runs stage or host effects. */
function usePendingStagedSendRetry(
  send: PendingSandboxSend,
  runner: StagedSandboxRunner,
): (action: PendingStageRetryAction) => void {
  return useCallback(
    (action: PendingStageRetryAction) => {
      const surfaceKey = pendingSendSurfaceKey(send.id);
      const current = readStagedSandbox(surfaceKey);
      const { sends } = usePendingSandboxSendStore.getState();
      if (
        current === null ||
        !Object.hasOwn(sends, send.id) ||
        retryAimsAtGoneSandbox(action, current)
      )
        return;
      // A marked send's owner takes a stage Retry as legacy's does; every
      // write it makes to the record goes through main.
      const marked = Object.hasOwn(sends[send.id], "landingSource");
      const publish =
        action === "send-again" || !ownsPendingSandboxSend(send.id);
      const environment: PendingSendFacts = {
        ...UNKNOWN_PENDING_SEND_FACTS,
        retryAction: action,
        settingsReady: true,
        stageStatus: current.phase,
        stageGone: stagedSandboxProvedGone(current.failure),
        wakeInFlight: stagedRunActive(surfaceKey),
      };
      const plan = transitionPendingSend(
        pendingSendState(sends[send.id], stageBlocker(current)),
        publish ? "request-retry" : PENDING_STAGE_RETRY_EVENTS[action],
        marked
          ? markedPendingSendFacts(send.id, environment, "served")
          : pendingSandboxSendFacts(send.id, environment),
      );
      if (plan.effects.includes("request-retry")) {
        void useStagedSandboxStore
          .getState()
          .requestRetry(surfaceKey, send.userId, action)
          .then((id) => {
            if (id === null) toast.error("Couldn't retry this message.");
          });
      }
      executePendingStageDecision(
        {
          send: sends[send.id],
          stage: current,
          action,
          manualRetry: true,
          pressedAccount: pressedCreateAccount(current),
          decision: plan,
          rowState: null,
        },
        runner,
      );
    },
    [send, runner],
  );
}

/** The Stop's durable intent and its stage line; `false` when the intent was not held. */
function holdPendingStopIntent(id: string): boolean {
  const send = readPendingSandboxSend(id);
  // A marked send's Stop intent is recorded by main.
  const held =
    send !== null && Object.hasOwn(send, "landingSource")
      ? holdMarkedPendingStop(id)
      : usePendingSandboxSendStore.getState().holdStop(id);
  if (!held) return false;
  try {
    useStagedSandboxStore.getState().report(pendingSendSurfaceKey(id), {
      failure: { kind: "settings", code: STOP_INTENT_CODE },
    });
  } catch {
    // The pending record already holds the durable intent. A failed stage
    // projection cannot veto the authorized Stop or erase its observer.
  }
  return true;
}

/** Stop holds the unsent copy until the mutation or a fresh row proves rest. */
async function stopPendingSend(
  id: string,
  stop: () => Promise<SandboxVerbOutcome>,
  requested: () => void,
  refresh: () => Promise<unknown>,
): Promise<void> {
  const plan = pendingStopDecision(id, "stop", "unknown", null);
  if (plan?.effects.includes("hold-stop") && !holdPendingStopIntent(id)) return;
  if (!plan?.effects.includes("stop-host")) {
    if (plan?.effects.includes("remove")) {
      requested();
      returnStoppedPendingSend(id, null);
    }
    return;
  }
  const boundary =
    usePendingSandboxSendStore.getState().sends[id]?.stopRequestedAt ?? null;
  const originalSend = usePendingSandboxSendStore.getState().sends[id];
  const originalStage =
    readStagedSandbox(pendingSendSurfaceKey(id)) ?? originalSend.stopStage;
  requested();
  void refresh();
  stopsInFlight.set(id, { returned: false });
  try {
    const outcome = await stop();
    observePendingStopResult(originalSend, originalStage, boundary, outcome);
  } catch {
    const failed = pendingStopDecision(id, "stop-failed", "unknown", boundary);
    if (failed?.outcome === "applied") {
      pressEndedNothing(id);
      // Retain the failure on the existing stage across a new mutation observer.
      useStagedSandboxStore.getState().report(pendingSendSurfaceKey(id), {
        failure: { kind: "settings", code: STOP_FAILED_CODE },
      });
    }
  } finally {
    stopsInFlight.delete(id);
  }
}

/** A stop completion either gives back the held copy or points at task-loss recovery. */
function observePendingStopResult(
  originalSend: PendingSandboxSend,
  originalStage: StagedSandbox | undefined,
  boundary: number | null,
  outcome: SandboxVerbOutcome,
): void {
  const id = originalSend.id;
  const host = stoppedHostObservation(outcome);
  const rowState = outcome.kind === "settled" ? outcome.state : null;
  const settled = pendingStopDecision(id, "stop-result", host, boundary);
  if (settled?.effects.includes("remove"))
    returnStoppedPendingSend(id, rowState);
  else if (
    settled === null &&
    stopsInFlight.get(id)?.returned !== true &&
    host === "resting" &&
    originalStage !== undefined &&
    originalSend.userId === (useAuthStore.getState().profile?.userId ?? null)
  ) {
    // Task deletion may already have recovered and removed the pending send.
    // Point at that saved draft; never recreate or return its message twice.
    const draftId = pendingSandboxRecoveryDraftId(id);
    if (
      useLandingDraftStore
        .getState()
        .drafts.some((draft) => draft.id === draftId)
    ) {
      recordStopReceipt(
        originalSend,
        originalStage,
        { kind: "landing-draft", draftId },
        rowState,
      );
    }
  }
}

/** A moving or non-resting verb answer proves no completed Stop. */
function stoppedHostObservation(
  outcome: SandboxVerbOutcome,
): PendingSendFacts["host"] {
  if (outcome.kind === "gone") return "ended";
  if (
    outcome.kind === "settled" &&
    (outcome.state === "stopped" || outcome.state === "suspended")
  )
    return "resting";
  return "unknown";
}

/** Every completion rechecks the current record and the original account. */
function pendingStopDecision(
  id: string,
  event: PendingSendEvent,
  host: PendingSendFacts["host"],
  boundary: number | null,
): PendingSendTransition | null {
  const { sends } = usePendingSandboxSendStore.getState();
  if (!Object.hasOwn(sends, id)) return null;
  const stage =
    readStagedSandbox(pendingSendSurfaceKey(id)) ?? sends[id].stopStage;
  return transitionPendingSend(
    pendingSendState(
      sends[id],
      stageBlocker(readStagedSandbox(pendingSendSurfaceKey(id))),
    ),
    event,
    pendingSendFactsFor(sends[id], {
      ...UNKNOWN_PENDING_SEND_FACTS,
      host,
      observation:
        event === "stop"
          ? { kind: "none" }
          : { kind: "stop-result", requestedAt: boundary },
      sandboxKnown: (stage?.createdSandboxId ?? null) !== null,
      inFlight: stopsInFlight.has(id),
    }),
  );
}

/** The existing failure projection retains a Stop failure across observer replacement. */
function isStopFailure(failure: StagedSandboxFailure | null): boolean {
  return failure?.kind === "settings" && failure.code === STOP_FAILED_CODE;
}

/**
 * How far a Stop is. Its answer can come while the sandbox is still stopping,
 * which the list says from then on; without either, nobody answered it.
 */
function stopProgress(stop: {
  readonly asking: boolean;
  readonly failed: boolean;
  readonly rowState: HostSandboxState | null;
}): { readonly pending: boolean; readonly failed: boolean } {
  const { asking, failed, rowState } = stop;
  return { pending: asking || (rowState === "stopping" && !failed), failed };
}

function PendingStopLine(props: {
  readonly name: string;
  readonly sandboxId: string;
  readonly configuration: StageConfiguration;
  readonly pending: boolean;
  readonly failed: boolean;
  readonly canWithdraw: boolean;
  readonly place: PendingSendPlace;
  readonly stop: () => void;
}): ReactNode {
  const operation = useSandboxOperation(props.sandboxId);
  const failure =
    operation?.kind === "failed" && operation.verb === "stop" && !props.pending
      ? operation
      : null;
  const showError = failure !== null || (props.failed && !props.pending);
  const headerText = pendingStopHeaderText(
    props.name,
    failure !== null,
    props.failed,
    props.pending,
  );
  return (
    <div
      data-testid="sandbox-setup-line"
      className="flex w-full min-w-0 flex-col gap-1"
    >
      <div className="flex min-w-0 items-center gap-3">
        <span aria-hidden className="h-px min-w-0 flex-1 bg-border/60" />
        <div
          role="status"
          className="flex min-w-0 flex-wrap items-center justify-center gap-2 text-ui-xs text-muted-foreground wrap-anywhere"
        >
          {showError ? (
            <AlertCircle
              aria-hidden
              className="size-3.5 shrink-0 text-destructive"
            />
          ) : (
            <AgentSpinningDots
              className={undefined}
              testId={undefined}
              variant={undefined}
            />
          )}
          <span className="text-foreground/85">{headerText}</span>
        </div>
        <span aria-hidden className="h-px min-w-0 flex-1 bg-border/60" />
      </div>
      {/* The chat's card is only for what there is to press. */}
      {props.place === "chat" && props.pending ? null : (
        // muted-fill-ok: the line renders on the chat canvas, not a raised surface
        <div className="mx-auto flex w-full min-w-0 flex-col gap-2 rounded-md border border-border/60 bg-muted/30 p-3 text-ui-xs text-muted-foreground wrap-anywhere">
          {failure !== null ? (
            <SandboxOperationFailure
              sandboxId={props.sandboxId}
              name={props.name}
              configuration={props.configuration}
              operation={failure}
              busy={props.pending}
              onDetails={() => requestSandboxPage(props.sandboxId, null)}
              onRetry={props.canWithdraw ? props.stop : null}
            />
          ) : (
            <PendingStopFallback
              sandboxId={props.sandboxId}
              pending={props.pending}
              failed={props.failed}
              canWithdraw={props.canWithdraw}
              stop={props.stop}
            />
          )}
        </div>
      )}
    </div>
  );
}

function pendingStopHeaderText(
  name: string,
  hasOperationFailure: boolean,
  failed: boolean,
  pending: boolean,
): string {
  if (hasOperationFailure) return name;
  if (!failed || pending) return stoppingSandboxLine(name);
  return `${couldntStopLine(name)} · ${sandboxSupportReference("stop")}`;
}

/** A held Stop stays readable while its outcome is pending or no longer cached. */
function PendingStopFallback(props: {
  readonly sandboxId: string;
  readonly pending: boolean;
  readonly failed: boolean;
  readonly canWithdraw: boolean;
  readonly stop: () => void;
}): ReactNode {
  return (
    <div className="flex flex-wrap gap-2">
      {props.canWithdraw ? (
        <Button
          type="button"
          variant="link"
          size="inline-xs"
          data-testid="sandbox-setup-stop"
          disabled={props.pending}
          onClick={props.stop}
        >
          {props.pending ? STOP : RETRY}
        </Button>
      ) : null}
      {props.failed && !props.pending ? (
        <Button
          type="button"
          variant="link"
          size="inline-xs"
          onClick={() => requestSandboxPage(props.sandboxId, null)}
        >
          {DETAILS}
        </Button>
      ) : null}
    </div>
  );
}

type PendingLineRemedies = Pick<
  SandboxSetupLineActions,
  "onChooseModel" | "onChooseAnotherHost" | "chooseAnotherHostLabel"
>;

/**
 * A message to an existing chat is handed back to that chat's composer first:
 * "Choose a model" opens its picker, and "Choose
 * another host" the chat's clone flow, which carries the message to the clone
 * unsent. A message the composer could not take went to Drafts instead, and
 * nothing is carried. Every other request takes `otherwise`.
 */
function pendingMessageRemedies(
  send: PendingSandboxSend,
  otherwise: PendingLineRemedies,
): PendingLineRemedies {
  const request = send.request;
  if (request.kind !== "message") return otherwise;
  return {
    onChooseModel: () => {
      void returnPendingSandboxMessage(send.id, false, true).then(
        (returned) => {
          if (returned.kind === "chat" && returned.chatId === request.chatId) {
            openActiveModelPickerForHarness(
              "traycer",
              chatModelPickerSurfaceKey({
                epicId: send.epicId,
                chatId: returned.chatId,
              }),
            );
          }
        },
        () => undefined,
      );
    },
    onChooseAnotherHost: () => {
      // Another host is the person's choice: a draft keeps no sandbox.
      void returnPendingSandboxMessage(send.id, false, false).then(
        (returned) => {
          if (returned.kind === "chat") openChatClone(request.chatId);
        },
        () => undefined,
      );
    },
    chooseAnotherHostLabel: CHOOSE_ANOTHER_HOST,
  };
}

/**
 * What the line calls giving the send back with no sandbox, named for the host
 * of the composer that shows it: its task's, or the Start Page's when the
 * message goes to Drafts. A sandbox staged there stays staged, so that
 * composer's chip will not show its host. `hostId` is the host it names.
 */
function usePendingGiveBackHost(
  send: PendingSandboxSend,
  taskDraftOccupied: boolean,
): { readonly label: string; readonly hostId: string | null } {
  const taskKey = newConversationSurfaceKey(send.epicId);
  const startPageKey = useComposerSurfaceHostKey();
  const taskPin = useNewBotHostChoice(send.epicId);
  const startPagePin = useComposerSurfaceHostPin();
  const toDrafts =
    !send.epicConfirmed || (send.request.kind === "chat" && taskDraftOccupied);
  const destinationStage = useStagedSandbox(toDrafts ? startPageKey : taskKey);
  const destinationPin = toDrafts ? startPagePin : taskPin;
  const hostId =
    destinationStage === null ? destinationPin.resolvedHostId : null;
  const name = useStageFallbackHostName(hostId);
  return {
    label: stageFallbackHostLine(name),
    hostId: name === null ? null : hostId,
  };
}

/** Model recovery needs an undispatched message and an empty destination draft. */
function pendingSandboxModelRecovery(input: {
  readonly send: PendingSandboxSend;
  readonly stage: StagedSandbox;
  readonly tabId: string;
  readonly canWithdraw: boolean;
  readonly draftOccupied: boolean;
  readonly pick: ReturnedSandboxPick;
}): (() => void) | null {
  if (
    input.send.request.kind !== "chat" ||
    !input.send.epicConfirmed ||
    input.send.ended === true ||
    !input.canWithdraw ||
    input.draftOccupied
  )
    return null;
  return () => {
    endSendBackToComposer({
      send: input.send,
      stage: input.stage,
      tabId: input.tabId,
      restage: false,
      pick: input.pick,
      namedHostId: null,
      modelPickerHarnessId: "traycer",
    });
  };
}

function useReviewedRetry(
  send: PendingSandboxSend,
  retry: (action: PendingStageRetryAction) => void,
) {
  const { reviewStage, dialog } = useSandboxReview(
    send.epicConfirmed ? send.epicId : null,
  );
  const retryCreation = (action: "retry-stage" | "retry-creation") => {
    const surface = pendingSendSurfaceKey(send.id);
    const current = readStagedSandbox(surface);
    if (!current) return;
    const fresh =
      action === "retry-creation" || stagedCreateNeedsFreshKey(current);
    const offer = reviewStage(current, fresh);
    if (!offer) return retry(action);
    void offer.then((preview) => {
      if (
        !preview ||
        readStagedSandbox(surface) !== current ||
        readPendingSandboxSend(send.id) !== send
      )
        return;
      useStagedSandboxStore
        .getState()
        .report(surface, { sandboxPreview: preview });
      retry(action);
    });
  };
  return { retryCreation, dialog };
}

function PendingStagedSendItem(props: {
  readonly send: PendingSandboxSend;
  readonly tabId: string;
  readonly place: PendingSendPlace;
}): ReactNode {
  const { send, place } = props;
  const withdrawal = usePendingSendWithdrawal(send.id);
  const canWithdraw = withdrawal.legacy;
  const marked = Object.hasOwn(send, "landingSource");
  const router = use(CommandPaletteRouterContext);
  const startPageKey = useComposerSurfaceHostKey();
  const taskDraftOccupied = useNewConversationModalStore((state) =>
    isNewConversationDraftOccupied(
      state.draftPatchesByEpicId[send.epicId],
      send.userId,
    ),
  );
  const giveBackHost = usePendingGiveBackHost(send, taskDraftOccupied);
  const surfaceKey = pendingSendSurfaceKey(send.id);
  const observedStage = useStagedSandbox(surfaceKey);
  const stage = observedStage ?? send.stopStage ?? null;
  const attention = useRef<StopAttention | null>(null);
  useEffect(
    () => () => {
      if (stopAttention.get(send.id) === attention.current)
        stopAttention.delete(send.id);
    },
    [send.id, send.userId],
  );
  const facts = useSetupLineFacts(stage, send.request.kind === "terminal");
  // A cancelled wait ends its send only while this item still shows the start
  // the press acted on: a late answer must not end a newer one.
  const mounted = useLiveFlag(true);
  const runner = useStagedSandboxRunner();
  const retrySend = usePendingStagedSendRetry(send, runner);
  const { dialog, retryCreation } = useReviewedRetry(send, retrySend);
  const sandboxId = stage?.createdSandboxId ?? "";
  const verb = useSandboxVerb(sandboxId);
  const activeVerbs = useIsMutatingOf({
    mutationKey: sandboxMutationKeys.verb(sandboxId),
  });
  const queryClient = useQueryClient();
  const sandboxList = useSandboxList();
  const { openTileReportingPlacement } = useEpicTileNavigation();
  const epicId = send.epicId;
  const run = useCallback(
    (fresh: boolean): void => {
      const { sends } = usePendingSandboxSendStore.getState();
      if (!Object.hasOwn(sends, send.id)) return;
      const current = readStagedSandbox(surfaceKey);
      let event: PendingSendEvent = "observe";
      if (current?.failure !== null && current?.failure !== undefined)
        event = "retry";
      if (current?.failure?.kind === "settings") event = "settings-repaired";
      const plan = transitionPendingSend(
        pendingSendState(sends[send.id], stageBlocker(current)),
        event,
        pendingSendFactsFor(sends[send.id], {
          ...UNKNOWN_PENDING_SEND_FACTS,
          settingsReady: true,
          stageStatus: current?.phase ?? "missing",
          wakeInFlight: stagedRunActive(surfaceKey),
        }),
      );
      if (
        event === "settings-repaired" &&
        plan.outcome === "applied" &&
        plan.state.blocker !== "stop"
      )
        useStagedSandboxStore.getState().report(surfaceKey, { failure: null });
      if (!plan.effects.includes("run-stage")) return;
      runner(surfaceKey, fresh, {
        taskId: send.epicConfirmed ? epicId : null,
        resume: false,
      });
    },
    [epicId, runner, send.epicConfirmed, send.id, surfaceKey],
  );
  const terminal = useMemo(
    () => ({
      epicId,
      open: (
        target: TerminalLaunchTarget,
        provenance: NestedFocusProvenance,
      ) => {
        return placePendingSandboxTerminalTile(
          { ...target, epicId },
          send.id,
          (ref) => {
            const { placement } = openTileReportingPlacement(
              tileIntent(ref, { tabId: props.tabId }, "explicit", "direct_ui"),
              provenance,
            );
            return (
              placement.kind === "created" ||
              placement.kind === "focused-existing"
            );
          },
        );
      },
    }),
    [epicId, openTileReportingPlacement, send.id, props.tabId],
  );
  const newHost = useNewHostActions(
    surfaceKey,
    stage?.createdHostId ?? null,
    terminal,
    run,
  );
  useOpenTerminalWhenUp(send, stage, props.tabId, newHost.onOpenTerminal);
  if (stage === null || facts === null) return startUnknownLine(place);
  const rowState =
    sandboxList.data?.sandboxes.find((row) => row.id === stage.createdSandboxId)
      ?.state ?? null;
  const backToComposer = (
    restage: boolean,
    pick: ReturnedSandboxPick | null,
  ): ReturnedPendingSandboxSend => {
    return endSendBackToComposer({
      send,
      stage,
      tabId: props.tabId,
      restage,
      pick,
      namedHostId: giveBackHost.hostId,
    });
  };
  const stop = (): void => {
    void stopPendingSend(
      send.id,
      () => verb.mutateAsync("stop"),
      () => {
        attention.current = {
          userId: send.userId,
          // Back in this task's composer, still on its sandbox: its send
          // wakes it again.
          giveBack: (rowState) =>
            backToComposer(false, returnedSandboxPick(send, stage, rowState)),
        };
        stopAttention.set(send.id, attention.current);
        noteOpeningPressed(send, props.tabId, null);
      },
      () =>
        withListTrigger(queryClient, "sandbox-query:mutation", () =>
          sandboxList.refetch({ cancelRefetch: false }),
        ),
    );
  };
  const name =
    stage.target.name.length > 0
      ? stage.target.name
      : stagedSandboxFallbackName(send.text);
  const chooseModel = pendingSandboxModelRecovery({
    send,
    stage,
    tabId: props.tabId,
    canWithdraw,
    draftOccupied: taskDraftOccupied,
    pick: returnedSandboxPick(send, stage, rowState),
  });
  const giveBacks = stagedSendGiveBacks({
    send,
    withdrawal,
    markedActions: () =>
      markedGiveBackActions({
        send,
        tabId: props.tabId,
        namedHostId: giveBackHost.hostId,
        stage,
        rowState,
        router,
        startPageKey,
      }),
    chooseModel,
    backToComposer,
  });
  const lineRemedies = pendingMessageRemedies(send, {
    onChooseModel: giveBacks.onChooseModel,
    onChooseAnotherHost: giveBacks.onChooseAnotherHost,
    chooseAnotherHostLabel: giveBackHost.label,
  });
  const cancelSend = (): void => {
    if (marked) {
      cancelMarkedPendingSend(send, props.tabId);
      return;
    }
    if (send.request.kind === "message") {
      void returnPendingSandboxMessage(send.id, false, true).catch(
        () => undefined,
      );
      return;
    }
    const returned = backToComposer(
      false,
      returnedSandboxPick(send, stage, rowState),
    );
    afterSandboxReturn(send.id, returned, (completed) =>
      recordCancelledSandboxSend(send, completed),
    );
  };
  if (pendingSendState(send, stageBlocker(stage)).blocker === "stop")
    return (
      <PendingStopLine
        name={name}
        sandboxId={sandboxId}
        configuration={stage.target.configuration}
        {...stopProgress({
          asking: verb.isPending || activeVerbs > 0,
          failed: verb.error !== null || isStopFailure(stage.failure),
          rowState,
        })}
        canWithdraw={giveBacks.canWithdraw}
        place={place}
        stop={stop}
      />
    );
  return (
    <>
      {dialog}
      <PendingSendSetupLine
        request={send.request}
        harnessId={send.settings.harnessId}
        withdrawalAllowed={giveBacks.canWithdraw}
        waitCancelWithdraws={place === "chat"}
        stage={stage}
        name={name}
        facts={facts}
        actions={{
          onKeepWaiting: () => retrySend("keep-waiting"),
          onCancel: cancelSend,
          onWaitCancelled: stagedWaitWithdrawal(
            surfaceKey,
            stage,
            facts.capacityWaitSummary,
            () => {
              // An opening is kept with its tile gone, as Stop's press is.
              const opening = readOpeningSend(
                pendingSandboxSendChatId(send.id),
              );
              if (mounted() || opening !== null) cancelSend();
            },
          ),
          onChooseAnotherHost: lineRemedies.onChooseAnotherHost,
          chooseAnotherHostLabel: lineRemedies.chooseAnotherHostLabel,
          onRetryCreation: () => retryCreation("retry-creation"),
          onRetry: () => retryCreation("retry-stage"),
          onSendAgain: () => retrySend("send-again"),
          onChangeShape: giveBacks.onChangeShape,
          onRetryApplying: newHost.onRetryApplying,
          onRepairSetup: newHost.onRepairSetup,
          repairSetupPending: newHost.repairSetupPending,
          applyingPending: newHost.applyingPending,
          applyingError: newHost.applyingError,
          onStop: stop,
          onOpenTerminal: pendingTerminalButtonAction(
            send,
            stage,
            newHost.onOpenTerminal,
          ),
          onChooseModel: lineRemedies.onChooseModel,
        }}
      />
    </>
  );
}

function PendingSendMessage(props: {
  readonly send: PendingSandboxSend;
}): ReactNode {
  if (
    props.send.request.kind !== "chat" &&
    props.send.request.kind !== "message"
  )
    return null;
  return <PendingSandboxMessage text={props.send.text} />;
}

/** An existing chat keeps its binding, so its message changes no shape. */
function PendingSendSetupLine(props: {
  readonly request: PendingSandboxSendRequest;
  readonly harnessId: GuiHarnessId;
  readonly stage: StagedSandbox;
  readonly name: string;
  readonly facts: SandboxSetupLineFacts;
  readonly withdrawalAllowed: boolean;
  readonly waitCancelWithdraws: boolean;
  readonly actions: SandboxSetupLineActions;
}): ReactNode {
  const { request, actions, ...line } = props;
  const captureNeedsUpdate = usePendingCaptureNeedsHostUpdate({
    hostId: line.stage.createdHostId,
    initialMessage: request.kind === "chat" ? request : null,
  });
  return (
    <SandboxSetupLine
      {...line}
      actions={
        request.kind === "message"
          ? { ...actions, onChangeShape: null }
          : actions
      }
      notSentMessage={captureNeedsUpdate ? CAPTURE_HOST_UPDATE_LINE : undefined}
    />
  );
}

function pendingTerminalButtonAction(
  send: PendingSandboxSend,
  stage: StagedSandbox,
  open: ((provenance: NestedFocusProvenance) => boolean) | null,
): (() => void) | null {
  if (open === null || send.request.kind !== "terminal")
    return terminalOpenButtonAction(open);
  const surfaceKey = pendingSendSurfaceKey(send.id);
  return () => {
    if (!open("user")) return;
    // Opening marks the stage in use, so compare its target after placement.
    const live = readStagedSandbox(surfaceKey);
    if (
      live !== null &&
      sameHandoffTarget(live, stage) &&
      readPendingSandboxSend(send.id) === send
    )
      completePendingSandboxTerminal(send.id);
  };
}

/** A visible terminal ask holds its original-account ownership and repairs legacy intent. */
function usePendingTerminalOwnership(
  sendId: string | null,
  userId: string | null,
  surfaceKey: string,
): boolean {
  const [owned, setOwned] = useState(false);
  useEffect(() => {
    if (sendId === null) return;
    let disposed = false;
    const ownership = holdPendingSandboxSendOwnership(sendId);
    void ownership.ready.then((granted) => {
      if (disposed || !granted) return;
      if ((useAuthStore.getState().profile?.userId ?? null) !== userId) return;
      // A historical terminal record can predate the stage's intent flag.
      // Restore it before the row watcher can wake its resting sandbox.
      const current = readStagedSandbox(surfaceKey);
      if (current !== null && !current.openTerminal) {
        useStagedSandboxStore.getState().report(surfaceKey, {
          openTerminal: true,
        });
      }
      setOwned(true);
    });
    return () => {
      disposed = true;
      ownership.release();
    };
  }, [sendId, surfaceKey, userId]);
  return owned;
}

/** Observe and poll a terminal's sandbox before handoff, including a held Stop. */
function usePendingTerminalSandbox(
  send: PendingSandboxSend | null,
  stage: StagedSandbox | null,
  owned: boolean,
): {
  readonly ready: boolean;
  readonly confirmedStart: () => ConfirmedClaim | null;
  readonly environment: PendingSendFacts;
} {
  const sendId = send?.request.kind === "terminal" ? send.id : null;
  const surfaceKey = sendId === null ? "" : pendingSendSurfaceKey(sendId);
  const sandboxId = stage?.createdSandboxId ?? null;
  const watching =
    owned &&
    sendId !== null &&
    send?.epicConfirmed === true &&
    sandboxId !== null;
  const sandboxRow = useWatchedSandboxRow(
    watching ? sandboxId : null,
    surfaceKey,
    send,
  );
  const refetchSandboxes = sandboxRow.refetch;
  useEffect(() => {
    if (!watching) return;
    return startVisibleInterval({
      tick: () => {
        void refetchSandboxes();
      },
      intervalMs: READINESS_POLL_MS,
      fireOnShow: true,
    });
  }, [refetchSandboxes, watching]);
  // An endpoint alone cannot open a terminal. The row and handoff must agree.
  return {
    ready: watching && stage?.phase === "handoff" && sandboxRow.ready,
    environment: sandboxRow.environment,
    confirmedStart: sandboxRow.confirmedStart,
  };
}

/**
 * `Open terminal instead`: the terminal opens here once the sandbox is up,
 * and the send ends with it.
 */
function useOpenTerminalWhenUp(
  send: PendingSandboxSend | null,
  stage: StagedSandbox | null,
  tabId: string,
  openTerminal: ((provenance: NestedFocusProvenance) => boolean) | null,
): void {
  const sendId = send?.request.kind === "terminal" ? send.id : null;
  const userId = send?.userId ?? null;
  const surfaceKey = sendId === null ? "" : pendingSendSurfaceKey(sendId);
  const owned = usePendingTerminalOwnership(sendId, userId, surfaceKey);
  const { ready, environment, confirmedStart } = usePendingTerminalSandbox(
    send,
    stage,
    owned,
  );
  const rejected = useRef<string | null>(null);
  const terminalReady = ready && openTerminal !== null;
  useEffect(() => {
    if (!terminalReady || sendId === null || stage === null) return;
    const confirmed = confirmedStart();
    if (confirmed === null) return;
    const { sends } = usePendingSandboxSendStore.getState();
    if (!Object.hasOwn(sends, sendId)) return;
    const current = sends[sendId];
    if (!isCurrentHandoff(surfaceKey, stage)) return;
    const decision = transitionPendingSend(
      pendingSendState(current, stageBlocker(stage)),
      "observe",
      pendingSandboxSendFacts(sendId, {
        ...environment,
        clientReady: true,
        stageStatus: "handoff",
        stageCurrent: true,
      }),
    );
    if (!decision.effects.includes("open-terminal")) return;
    // A rejected placement waits for another read or admission. Publishing
    // the registration already used by this render is neither.
    const attempt = JSON.stringify([
      current.userId,
      sendId,
      tabId,
      stage.clientRequestId,
      stage.createdSandboxId,
      stage.createdHostId,
      confirmed.episode,
      confirmed.readSequence,
      environment.observation.kind === "list"
        ? environment.observation.sentAt
        : null,
    ]);
    if (rejected.current === attempt) return;
    if (!openTerminal("automatic")) {
      rejected.current = attempt;
      return;
    }
    if (isCurrentHandoff(surfaceKey, stage))
      completePendingSandboxTerminal(sendId);
  }, [
    stage,
    tabId,
    openTerminal,
    environment,
    confirmedStart,
    sendId,
    surfaceKey,
    terminalReady,
  ]);
}

interface SendBackToComposer {
  readonly send: PendingSandboxSend;
  readonly stage: StagedSandbox;
  readonly tabId: string;
  readonly restage: boolean;
  readonly pick: ReturnedSandboxPick | null;
  /** The host the button named, when it gives the sandbox up for one. */
  readonly namedHostId: string | null;
  readonly modelPickerHarnessId?: GuiHarnessId;
}

/** The control its opening's tile opens, as the task composer does. */
function openingChoice(input: SendBackToComposer): OpeningChoice | null {
  const { restage, stage, pick, modelPickerHarnessId } = input;
  if (restage) return { kind: "shape", target: stage.target };
  if (modelPickerHarnessId !== undefined)
    return { kind: "model", harnessId: modelPickerHarnessId };
  return pick === null ? { kind: "host", hostId: input.namedHostId } : null;
}

/**
 * Ends the send and puts the message back in this task's new-agent
 * composer, opened unnamed so its picker stays live. `pick` keeps it on the
 * sandbox the send was made on (a Stop's give-back, Cancel, a model
 * recovery), staged when it rests so the composer's Send wakes it again;
 * `null` leaves the person to pick a host. `restage` stages the same
 * sandbox's shape there, for a shape change. A fork has no message to put
 * back: it ends, and the chat it came from is where to fork again. A send
 * with an opening in this window opens no composer: its tile shows it.
 */
function endSendBackToComposer(
  input: SendBackToComposer,
): ReturnedPendingSandboxSend {
  const { send } = input;
  if (
    input.modelPickerHarnessId !== undefined &&
    isNewConversationDraftOccupied(
      useNewConversationModalStore.getState().draftPatchesByEpicId[send.epicId],
      send.userId,
    )
  )
    return { kind: "none" };
  const inOpening = noteOpeningPressed(send, input.tabId, openingChoice(input));
  const returned =
    input.pick === null
      ? returnPendingSandboxSend(send.id)
      : returnPendingSandboxSendToSandbox(send.id, input.pick);
  const refused = pressEndedNothing(send.id) && returned.kind === "none";
  // An opening finds its message in one draft only, which main can refuse.
  if (refused && readOpeningSend(pendingSandboxSendChatId(send.id)) !== null)
    toast.error("Couldn't give this message back.");
  if (inOpening) return returned;
  if (
    returned.kind !== "task" &&
    Object.hasOwn(usePendingSandboxSendStore.getState().sends, send.id)
  )
    return returned;
  // A task that never came to be: its start-task draft holds the message.
  if (
    send.request.kind === "message" ||
    send.request.kind === "fork" ||
    returned.kind === "landing-draft"
  ) {
    return returned;
  }
  if (input.restage) {
    const key = newConversationSurfaceKey(send.epicId);
    useStagedSandboxStore.getState().stage(key, input.stage.target);
    openStagedShapeSheet(key);
  }
  useNewConversationModalOpenStore.getState().open({
    epicId: send.epicId,
    tabId: input.tabId,
    placement: returned.kind === "task" ? returned.placement : null,
    parentId: returned.kind === "task" ? returned.parentId : null,
    // Unnamed: a named host stages nothing, and refuses to send while it rests.
    hostId: null,
    modelPickerHarnessId: input.modelPickerHarnessId,
    box: crypto.randomUUID(),
  });
  return returned;
}

/**
 * The settled setup line above an agent whose first message waited for its
 * sandbox: `Sandbox ready · name · 24 s`, its expansion the sandbox's idle
 * rule. Nothing for any other agent.
 */
export function SandboxReadyLineForChat(props: {
  readonly chatId: string;
}): ReactNode {
  const userId = useAuthStore((state) => state.profile?.userId ?? null);
  const delivered = usePendingSandboxSendStore(
    (state) =>
      Object.values(state.sends).find(
        (send) =>
          send.userId === userId && send.delivery?.chatId === props.chatId,
      ) ?? null,
  );
  const sandboxId = delivered?.delivery?.sandboxId ?? null;
  const row = useSandboxRow("id", sandboxId, true);
  if (delivered === null || delivered.delivery === null) return null;
  return (
    <SandboxReadyLine
      name={row?.displayName ?? stagedSandboxFallbackName(delivered.text)}
      readySeconds={delivered.delivery.readySeconds}
      idleMinutes={row?.idleMinutes ?? null}
    />
  );
}
