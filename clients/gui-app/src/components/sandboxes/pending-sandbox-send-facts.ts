import type { AccountContext } from "@traycer/protocol/common/schemas";
import { useSendInterest } from "@/hooks/host/use-send-interest";
/**
 * What the worker (`pending-sandbox-sends-driver.tsx`) and the lines drawn for a
 * waiting message (`pending-sandbox-sends.tsx`) both read. Runs from the app's
 * start, like the worker.
 */
import * as setup from "@/hooks/sandboxes/use-sandbox-setup-held";
import { pendingDispatchInFlight } from "@/lib/sandboxes/pending-sandbox-dispatch";
import { useSandboxSettingsStatus } from "@/hooks/sandboxes/use-sandbox-settings-status";
import { useCallback, useEffect, useState } from "react";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import type { HostSandboxState } from "@traycer/protocol/host/host-status";
import { restingVerb } from "@/components/composer/use-sandbox-staging";
import {
  stagedSandboxFallbackName,
  type StagedSandboxRunner,
} from "@/components/composer/use-staged-sandbox-send";
import {
  sandboxListReadSentAt,
  selectNewestSandboxRowAnswer,
  useSandboxList,
  useSandboxSingleRow,
  type SandboxSingleRowAnswer,
} from "@/hooks/sandboxes/use-sandbox-list-query";
import {
  decodePendingSandboxObservation,
  type PendingSandboxObservation,
} from "@/lib/sandboxes/pending-sandbox-observation";
import {
  recordSandboxStateSend,
  recordStoppedSandboxSend,
} from "@/stores/sandboxes/stopped-sandbox-send-receipt-store";
import { sandboxCapacityWait } from "@traycer-clients/shared/host-client/sandbox-control";
import {
  holdMarkedPendingObservation,
  markPendingSandboxRowSeen,
} from "@/lib/sandboxes/pending-stage-authority";
import type { ReturnedSandbox } from "@/lib/sandboxes/returned-sandbox";
import {
  returnMarkedPendingSandboxSend,
  afterSandboxReturn,
  returnPendingSandboxSend,
  returnPendingSandboxMessage,
  returnPendingSandboxSendToDraft,
  returnPendingSandboxSendToSandbox,
  returnPendingSandboxSendOnItsSandbox,
  pendingSandboxRecoveryDraftId,
  type ReturnedPendingSandboxSend,
  type ReturnedSandboxPick,
  returnedDestination,
  stagedSandboxDestination,
} from "@/lib/sandboxes/pending-sandbox-send";
import { SANDBOX_CAPACITY_WAIT_CANCELLED } from "@traycer/protocol/host/sandbox-control";
import {
  settleVerdict,
  stagedRunActive,
} from "@/lib/sandboxes/staged-sandbox-run";
import { useSignInLifetimeWhile } from "@/hooks/auth/use-verified-session";
import { signInLifetimeKey } from "@/lib/auth/sign-in-lifetime";
import type { PendingOpeningScope } from "@/hooks/providers/use-first-message-default-profile-id";
import { useHostBinding } from "@/lib/host";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  readStagedSandbox,
  useStagedSandbox,
  stagedCreateNeedsFreshKey,
  stagedSandboxProvedGone,
  stagedSandboxRested,
  useStagedSandboxStore,
  type StagedSandbox,
  type StagedSandboxFailure,
  type StagedSandboxTarget,
} from "@/stores/composer/staged-sandbox-store";
import {
  pendingSendSurfaceKey,
  usePendingSandboxSendStore,
  type ConfirmedSandboxStart,
  type PendingSandboxSend,
  type PendingSandboxSendDispatch,
  pendingSandboxSendFacts,
  markedPendingSendFacts,
  rehydratePendingSandboxSend,
} from "@/stores/sandboxes/pending-sandbox-send-store";
import {
  pendingSendState,
  transitionPendingSend,
  UNKNOWN_PENDING_SEND_FACTS,
  type PendingStageRetryAction,
  type PendingSendObservation,
  type PendingSendFacts,
  type PendingSendBlocker,
  type PendingSendTransition,
} from "@/lib/sandboxes/pending-sandbox-send-transition";
import { pendingSandboxSendChatId } from "@traycer-clients/shared/sandboxes/pending-sandbox-send-ids";
import { readOpeningSend } from "@/stores/sandboxes/opening-send-store";

/** How often a waiting send re-reads the requested agent's readiness. */
export const READINESS_POLL_MS = 2_000;
export const STOP_INTENT_CODE = "pending-send-stop";
export const STOP_FAILED_CODE = "stop";
export const stopsInFlight = new Map<string, { returned: boolean }>();
export interface StopAttention {
  readonly userId: string | null;
  readonly giveBack: (rowState: HostSandboxState) => ReturnedPendingSandboxSend;
}
export const stopAttention = new Map<string, StopAttention>();

/**
 * "Stopped" is only for a Stop that happened. A send that a suspend reached
 * first is an ordinary rest: Stop may yet fail, and Start would not fit.
 */
export function recordStopReceipt(
  send: PendingSandboxSend,
  stage: StagedSandbox,
  returned: ReturnedPendingSandboxSend,
  rowState: HostSandboxState | null,
): void {
  if (rowState !== "suspended") {
    recordStoppedSandboxSend(
      send,
      stage,
      stage.target.name.length > 0
        ? stage.target.name
        : stagedSandboxFallbackName(send.text),
      returned,
    );
    return;
  }
  if (send.request.kind === "chat")
    recordSandboxStateSend(send, stage, returned, "rested");
}

/**
 * A stopped marked send goes back to its Start-page draft through main, kept
 * on its sandbox where legacy keeps it (this window's own Stop, or a
 * suspended sandbox) and on none otherwise, with legacy's Stop receipt.
 */
function returnStoppedMarkedSend(
  send: PendingSandboxSend,
  stage: StagedSandbox | undefined,
  attention: StopAttention | undefined,
  rowState: HostSandboxState | null,
): void {
  const accountId = send.userId;
  const here =
    stoppedFromOpening(send.id) ||
    (attention !== undefined &&
      attention.userId === (useAuthStore.getState().profile?.userId ?? null));
  let destination: ReturnedSandbox | null = null;
  if (stage !== undefined && (here || rowState === "suspended")) {
    const pick = returnedSandboxPick(send, stage, rowState);
    destination = returnedDestination(pick);
  }
  void returnMarkedPendingSandboxSend(
    send.id,
    { ended: null, destination },
    () => (useAuthStore.getState().profile?.userId ?? null) === accountId,
  ).then(
    (returned) => {
      // A held return keeps the Stop's sandbox for the next attempt.
      if (Object.hasOwn(usePendingSandboxSendStore.getState().sends, send.id))
        return;
      if (attention !== undefined && stopAttention.get(send.id) === attention)
        stopAttention.delete(send.id);
      if (!returned) return;
      const attempt = stopsInFlight.get(send.id);
      if (attempt !== undefined) attempt.returned = true;
      if (stage !== undefined)
        recordStopReceipt(
          send,
          stage,
          {
            kind: "landing-draft",
            draftId: pendingSandboxRecoveryDraftId(send.id),
          },
          rowState,
        );
    },
    () => undefined,
  );
}

/**
 * This window's own Stop of a send that has an opening here. It outlives the
 * item that drew the button: a phone mounts only the tile in front.
 */
function stoppedFromOpening(sendId: string): boolean {
  const opening = readOpeningSend(pendingSandboxSendChatId(sendId));
  return opening !== null && opening.pressed !== null;
}

function giveBackStopped(
  send: PendingSandboxSend,
  stage: StagedSandbox | undefined,
  attention: StopAttention | undefined,
  rowState: HostSandboxState | null,
): ReturnedPendingSandboxSend {
  if (attention === undefined) {
    return stage !== undefined &&
      (rowState === "suspended" || stoppedFromOpening(send.id))
      ? returnPendingSandboxSendToSandbox(
          send.id,
          returnedSandboxPick(send, stage, rowState),
        )
      : returnPendingSandboxSendToDraft(send.id);
  }
  return attention.userId === (useAuthStore.getState().profile?.userId ?? null)
    ? attention.giveBack(rowState === "suspended" ? "suspended" : "stopped")
    : returnPendingSandboxSendToDraft(send.id);
}

/** Attention is local to the requesting mounted strip and never persisted. */
export function returnStoppedPendingSend(
  id: string,
  rowState: HostSandboxState | null,
): void {
  const attention = stopAttention.get(id);
  const { sends } = usePendingSandboxSendStore.getState();
  if (!Object.hasOwn(sends, id)) return;
  const send = sends[id];
  const stage = readStagedSandbox(pendingSendSurfaceKey(id)) ?? send.stopStage;
  if (Object.hasOwn(send, "landingSource")) {
    returnStoppedMarkedSend(send, stage, attention, rowState);
    return;
  }
  if (send.request.kind === "message") {
    const saveInDrafts =
      attention === undefined ||
      attention.userId !== (useAuthStore.getState().profile?.userId ?? null);
    void returnPendingSandboxMessage(id, saveInDrafts, false)
      .then((returned) => {
        if (Object.hasOwn(usePendingSandboxSendStore.getState().sends, id))
          return;
        const attempt = stopsInFlight.get(id);
        if (attempt !== undefined) attempt.returned = true;
        if (stage !== undefined)
          recordStopReceipt(send, stage, returned, rowState);
      })
      .catch(() => undefined);
    stopAttention.delete(id);
    return;
  }
  const returned = giveBackStopped(send, stage, attention, rowState);
  afterSandboxReturn(id, returned, (completed) => {
    const attempt = stopsInFlight.get(id);
    if (attempt !== undefined) attempt.returned = true;
    if (stage !== undefined) {
      recordStopReceipt(send, stage, completed, rowState);
    }
  });
  stopAttention.delete(id);
}

/** The kernel's run-stage effect preserves the original terminal/send intent and key. */
export function executePendingStageRun(
  send: PendingSandboxSend,
  stage: StagedSandbox,
  runner: StagedSandboxRunner,
): void {
  const surfaceKey = pendingSendSurfaceKey(send.id);
  if (send.request.kind === "terminal" && !stage.openTerminal)
    useStagedSandboxStore.getState().report(surfaceKey, { openTerminal: true });
  runner(surfaceKey, stagedCreateNeedsFreshKey(stage), {
    taskId: send.epicId,
    resume: stage.phase === "creating" && stage.failure === null,
  });
}

export interface PendingStageObservation {
  readonly send: PendingSandboxSend;
  readonly stage: StagedSandbox;
  readonly action: PendingStageRetryAction;
  readonly manualRetry: boolean;
  /** Who a manual retry's press was shown would pay. */
  readonly pressedAccount: AccountContext | undefined;
  readonly decision: PendingSendTransition;
  /** The row the decision observed; a withdrawal keeps a resting sandbox. */
  readonly rowState: HostSandboxState | null;
}

/** Stage work needs the captured failure; readiness retries may clear only its projection. */
export function executePendingStageDecision(
  plan: PendingStageObservation,
  runner: StagedSandboxRunner,
): boolean {
  const { send, stage, manualRetry, decision, rowState } = plan;
  if (
    decision.effects.includes("retry") &&
    (Object.hasOwn(send, "landingSource")
      ? holdMarkedPendingObservation(send, decision)
      : usePendingSandboxSendStore
          .getState()
          .holdObservation(send.id, decision)) === null
  )
    return true;
  const running = decision.effects.includes("run-stage");
  if (decision.effects.includes("retry") && !running)
    useStagedSandboxStore
      .getState()
      .report(pendingSendSurfaceKey(send.id), { failure: null });
  if (running) {
    if (manualRetry && decision.effects.includes("retry"))
      executePendingStageRetry(plan, runner);
    else executePendingStageRun(send, stage, runner);
    return true;
  }
  if (
    decision.effects.includes("return-message") ||
    decision.effects.includes("remove")
  ) {
    returnWatchedSend(send, stage, rowState, null);
    return true;
  }
  return false;
}

export interface ConfirmedClaim {
  readonly readSequence: number | null;
  readonly start: ConfirmedSandboxStart;
  readonly episode: string;
}

/**
 * The sandbox's own row, read again from here on: a send taken up after a
 * gap may wait on a sandbox destroyed meanwhile, whose host never answers.
 * Only a read sent after the pending request counts, so an older list
 * never reads as its sandbox being gone. A row that failed is said
 * on the line.
 */
export interface PendingSandboxRowFacts {
  readonly waitingRow: SandboxSummary | null;
  readonly readSequence: number | null;
  readonly row: SandboxSummary | null;
  readonly issuingRow: SandboxSummary | null;
  readonly observation: PendingSandboxObservation;
  readonly known: boolean;
  readonly ready: boolean;
  readonly failure: StagedSandboxFailure | null;
  readonly terminal: boolean;
  readonly refetch: () => Promise<unknown>;
  /** A read sent now, in place of one already out. */
  readonly readNow: () => Promise<unknown>;
}

const TERMINAL_SANDBOX_STATES = new Set<HostSandboxState>([
  "failed",
  "destroying",
  "destroyed",
]);

/** A frozen resting sandbox needs credits too; its request remains accountable. */
function pendingSandboxFailure(
  row: SandboxSummary | null,
): StagedSandboxFailure | null {
  if (row?.frozen === true && !TERMINAL_SANDBOX_STATES.has(row.state)) {
    return { kind: "credits", shortfallMc: null };
  }
  const verdict = settleVerdict(row);
  return verdict?.kind === "failure" ? verdict.failure : null;
}

function pendingRowHost(row: SandboxSummary | null): PendingSendFacts["host"] {
  if (row === null || TERMINAL_SANDBOX_STATES.has(row.state)) return "ended";
  if (row.state === "awake") return "awake";
  if (row.state === "suspended" || row.state === "stopped") return "resting";
  return "waking";
}

interface AuthoritativeRowSelection {
  readonly row: SandboxSummary | null;
  readonly sentAt: number | null;
  readonly sequence: number | null;
  readonly failed: boolean;
  readonly identityMatches: boolean;
  readonly missingSandboxId: string | undefined;
}

function sandboxRowFailed(
  selected: SandboxSingleRowAnswer | null,
  rowError: boolean,
  listError: boolean,
): boolean {
  return selected?.kind === "row" ? rowError : rowError || listError;
}

function resolveAuthoritativeSandboxRow(input: {
  readonly sandboxId: string | null;
  readonly hostId: string | null;
  readonly owner: string | null;
  readonly currentUserId: string | null;
  readonly selected: SandboxSingleRowAnswer | null;
  readonly rowError: boolean;
  readonly listError: boolean;
}): AuthoritativeRowSelection {
  const { sandboxId, hostId, owner, currentUserId, selected } = input;
  const failed = sandboxRowFailed(selected, input.rowError, input.listError);
  const authoritative =
    selected !== null &&
    owner === currentUserId &&
    Boolean(sandboxId) &&
    !failed;
  const row = authoritative ? selected.row : null;
  return {
    row,
    sentAt: selected?.sentAt ?? null,
    sequence: selected?.sequence ?? null,
    failed,
    identityMatches: authoritative && (row === null || row.hostId === hostId),
    missingSandboxId: row === null ? (sandboxId ?? undefined) : undefined,
  };
}

/** Only a successful fresh read made for this account can settle its sandbox. */
export function usePendingSandboxRowFacts(
  sandboxId: string | null,
  userId: string | null,
  hostId: string | null,
  sendId: string | null,
): PendingSandboxRowFacts {
  const [mountedAt] = useState(() => Date.now());
  const currentUserId = useAuthStore((state) => state.profile?.userId ?? null);
  const sandboxRow = useSandboxSingleRow(sandboxId);
  const sandboxList = useSandboxList(false);
  const refetchQuery = sandboxRow.refetch;
  const refetch = useCallback(
    () => refetchQuery({ cancelRefetch: false }),
    [refetchQuery],
  );
  const readNow = useCallback(
    () => refetchQuery({ cancelRefetch: true }),
    [refetchQuery],
  );
  useEffect(() => {
    if (sendId !== null)
      usePendingSandboxSendStore.getState().ensureObservationBoundary(sendId);
  }, [sendId, sandboxRow.data, sandboxList.data]);
  const send = usePendingSandboxSendStore((state) =>
    sendId === null ? null : (state.sends[sendId] ?? null),
  );
  const resolved = resolveAuthoritativeSandboxRow({
    sandboxId,
    hostId,
    owner: userId,
    currentUserId,
    selected: selectNewestSandboxRowAnswer(
      sandboxId,
      sandboxRow.data,
      sandboxList.data,
      sandboxListReadSentAt,
    ),
    rowError: sandboxRow.isError,
    listError: sandboxList.isError,
  });
  const { row, sentAt, sequence, failed, identityMatches, missingSandboxId } =
    resolved;
  const observation: PendingSandboxObservation = {
    kind: "list",
    sentAt,
    mountedAt,
    missingSandboxId,
  };
  useEffect(() => {
    if (
      sendId !== null &&
      sandboxId !== null &&
      row !== null &&
      identityMatches
    )
      markPendingSandboxRowSeen(sendId, sandboxId, {
        kind: "list",
        sentAt,
        mountedAt,
      });
  }, [sendId, sandboxId, row, identityMatches, sentAt, mountedAt]);
  const held = setup.useSandboxSetupHeld(row, { isError: failed }, null);
  const guarded = setup.useSetupAfter((setups) => setups.has(hostId ?? ""));
  const stale = held || !guarded;
  const known = identityMatches && !(row && stale && setup.needsSetup(row));
  return {
    ...pendingSandboxRowProjection(send, row, observation, known),
    // A stale Awake can keep a verified connection, but can never admit
    // setup, start another dial, or supply account or delivery evidence.
    waitingRow: identityMatches ? row : null,
    readSequence: sequence,
    refetch,
    readNow,
  };
}

// A create advances the observation boundary before its frame can leave.
// Keep watching its admitted start without using that row to settle it.
function issuingCreateRow(
  send: PendingSandboxSend | null,
  row: SandboxSummary | null,
): SandboxSummary | null {
  return row !== null &&
    setup.needsSetup(row) &&
    send?.dispatch?.status === "sending" &&
    send.request.kind !== "message" &&
    pendingDispatchInFlight(send.id)
    ? row
    : null;
}

/** A row's identity and decoded provenance must both admit its visible projection. */
function pendingSandboxRowProjection(
  send: PendingSandboxSend | null,
  row: SandboxSummary | null,
  observation: PendingSandboxObservation,
  identityMatches: boolean,
): Omit<
  PendingSandboxRowFacts,
  "refetch" | "readNow" | "readSequence" | "waitingRow"
> {
  const host = identityMatches ? pendingRowHost(row) : "unknown";
  const observedHost =
    send === null
      ? decodePendingSandboxObservation(null, host, observation)
      : pendingSandboxSendFacts(send.id, {
          ...UNKNOWN_PENDING_SEND_FACTS,
          host,
          observation,
        }).host;
  const matching = identityMatches && observedHost !== "unknown";
  const verdict = matching ? settleVerdict(row) : null;
  const terminal =
    matching && (row === null || TERMINAL_SANDBOX_STATES.has(row.state));
  return {
    row: matching ? row : null,
    issuingRow: identityMatches ? issuingCreateRow(send, row) : null,
    observation,
    known: matching,
    ready: verdict?.kind === "awake",
    failure: matching ? pendingSandboxFailure(row) : null,
    terminal,
  };
}

/** The stage representation is decoded here; the kernel decides what it permits. */
export function stageBlocker(stage: StagedSandbox | null): PendingSendBlocker {
  const failure = stage?.failure;
  if (failure === undefined || failure === null) return "none";
  switch (failure.kind) {
    case "credits":
      return "credits";
    case "settings":
      return failure.code === STOP_INTENT_CODE ||
        failure.code === STOP_FAILED_CODE
        ? "stop"
        : "settings";
    case "no-provider":
    case "traycer-off":
    case "agent-setup-failed":
      return "provider";
    case "failed":
      return failure.code === "wake" ? "wake" : "not-sent";
    default:
      return "not-sent";
  }
}

function stageWakeCancelled(stage: StagedSandbox | null): boolean {
  const failure = stage?.failure;
  return (
    failure?.kind === "failed" &&
    failure.failureCode === SANDBOX_CAPACITY_WAIT_CANCELLED
  );
}

function stageRestedAt(
  stage: StagedSandbox | null,
  rowState: HostSandboxState | null,
): boolean {
  return (
    stage !== null &&
    stagedSandboxRested(
      stage,
      rowState === "suspended" || rowState === "stopped",
    )
  );
}

const readyStamp = (row: SandboxSummary | null) =>
  row && setup.setupFor(row.hostId)?.stamp;

/** The same row object can be admitted again under a different guard. */
function useAdmission(row: SandboxSummary | null) {
  const guard = setup.useSetupAfter((setups) => row && setups.get(row.hostId));
  return { stamp: guard?.stamp, proof: guard?.proof ?? null };
}

/** Confirming settings episode per send id on this page only; cleared when the claim ends. */
export const confirmedClaimEpisodes = new Map<string, string>();

/** Claims of which something left this window, so their arrival is not known; cleared with the claim. */
export const mayHaveIssued = new Set<string>();

usePendingSandboxSendStore.subscribe((next, prev) => {
  for (const id of confirmedClaimEpisodes.keys()) {
    const current = Object.hasOwn(next.sends, id) ? next.sends[id] : undefined;
    const hadDispatch = Boolean(prev.sends[id]?.dispatch);
    if (current === undefined || (hadDispatch && !current.dispatch)) {
      confirmedClaimEpisodes.delete(id);
      mayHaveIssued.delete(id);
    }
  }
});

/** A claim made on this page needs no second read while its confirming episode still holds. */
export function claimedStartCurrent(
  sendId: string,
  episode: string,
  dispatch: PendingSandboxSendDispatch,
  row: SandboxSummary | null,
): boolean {
  const start = dispatch.confirmedStart;
  if (!start || !row || row.id !== dispatch.delivery.sandboxId) return false;
  if (
    start.page !== performance.timeOrigin ||
    row.lastTransitionAt !== start.lastTransitionAt
  )
    return false;
  const stamp = readyStamp(row);
  if (
    !stamp ||
    stamp !== start.stamp ||
    row.guestConfigured === false ||
    !setup.admitted(row)
  )
    return false;
  const confirmedEpisode = confirmedClaimEpisodes.get(sendId);
  return confirmedEpisode !== undefined && confirmedEpisode === episode;
}

const settingsAnswered = (settings: {
  ready: boolean;
  data: unknown;
  legacyReady: boolean;
}) => settings.ready && (!!settings.data || settings.legacyReady);

/** A claimed send's settings: live answer wins; only an unanswered read falls back to this page's claim. */
export const claimSettingsReady = (
  sendId: string,
  settings: Parameters<typeof settingsAnswered>[0] & {
    readonly episode: string;
  },
  dispatch: PendingSandboxSendDispatch,
  row: SandboxSummary | null,
) =>
  settingsAnswered(settings) ||
  (settings.data === undefined &&
    claimedStartCurrent(sendId, settings.episode, dispatch, row));

function admittedSettingsProof(
  row: SandboxSummary,
  stamp: number | null | undefined,
): WeakSet<object> | null {
  const live = setup.setupFor(row.hostId);
  return live?.stamp === stamp && setup.admitted(row)
    ? (live?.proof ?? null)
    : null;
}

function useOpeningScope(
  row: PendingSandboxRowFacts,
  send: PendingSandboxSend | null,
  stage: StagedSandbox | null,
  admission: {
    readonly stamp: number | undefined;
    readonly proof: WeakSet<object> | null;
    readonly episode: string;
    readonly episodeNow: () => string;
  },
): PendingOpeningScope | null {
  const binding = useHostBinding();
  const target = row.row;
  const { stamp, proof, episode, episodeNow } = admission;
  const signIn = useSignInLifetimeWhile(
    !!stamp &&
      !!proof &&
      send?.request.kind === "chat" &&
      send.accountFollowsDefault === true,
  );
  if (
    !binding ||
    !signIn ||
    !send?.userId ||
    !target?.environmentId ||
    !row.ready ||
    target.id !== stage?.createdSandboxId ||
    target.hostId !== stage.createdHostId ||
    !setup.admitted(target)
  )
    return null;
  return {
    environmentId: target.environmentId,
    identity: JSON.stringify([
      send.userId,
      signIn,
      target.id,
      target.environmentId,
      stamp,
      episode,
    ]),
    current: () =>
      signInLifetimeKey(binding.auth) === signIn &&
      useAuthStore.getState().profile?.userId === send.userId &&
      admittedSettingsProof(target, stamp) === proof &&
      episodeNow() === episode,
  };
}

function awaitingDestination(send: PendingSandboxSend | null): boolean {
  return (
    send !== null &&
    send.delivery === null &&
    !send.dispatch &&
    !send.stopRequested &&
    !send.ended &&
    !send.returnRequested
  );
}

function destinationObservation(
  hostId: string | null,
  facts: PendingSandboxRowFacts,
) {
  if (facts.waitingRow && !canWatchDestination(facts.waitingRow))
    return "blocked";
  const target = facts.row;
  if (!target) return "unknown";
  if (target.hostId !== hostId || !canWatchDestination(target))
    return "blocked";
  return target.phase === "attaching" ? "arriving" : "eligible";
}

function useWaitingDestination(
  send: PendingSandboxSend | null,
  stage: StagedSandbox | null,
  sandboxId: string | null,
  facts: PendingSandboxRowFacts,
): void {
  const waiting =
    awaitingDestination(send) &&
    stage?.failure === null &&
    sandboxId !== null &&
    sandboxId === stage.createdSandboxId;
  const hostId =
    waiting && stage.phase === "creating" ? stage.createdHostId : null;
  const userId = send?.userId ?? null;
  const observation = destinationObservation(hostId, facts);
  useSendInterest({ hostId, userId, sendId: send?.id ?? null, observation });
}

function canWatchDestination(target: SandboxSummary): boolean {
  return (
    !target.capacityWait &&
    !target.rateLimit &&
    !target.frozen &&
    (target.state === "creating" ||
      target.state === "starting" ||
      target.state === "resuming" ||
      target.state === "awake")
  );
}

export function useWatchedSandboxRow(
  sandboxId: string | null,
  surfaceKey: string,
  send: PendingSandboxSend | null,
): {
  readonly ready: boolean;
  readonly refetch: () => Promise<unknown>;
  readonly environment: PendingSendFacts;
  readonly confirmedStart: () => ConfirmedClaim | null;
  readonly opening: PendingOpeningScope | null;
  readonly rowState: HostSandboxState | null;
} {
  const stage = useStagedSandbox(surfaceKey) ?? send?.stopStage ?? null;
  const row = usePendingSandboxRowFacts(
    sandboxId,
    send?.userId ?? null,
    stage?.createdHostId ?? null,
    send === null ? null : send.id,
  );
  useWaitingDestination(send, stage, sandboxId, row);
  const settings = useSandboxSettingsStatus(row.row, true);
  const rowState = row.row?.state ?? null;
  const { stamp, proof } = useAdmission(row.row);
  const { episode, episodeNow, failureNow } = settings;

  const renderedFailure = settings.isError ? null : settings.failure;
  useEffect(() => {
    if (!row.ready || !renderedFailure) return;
    const steps = failureNow();
    if (!steps) return;
    if (!stage || !row.row || readStagedSandbox(surfaceKey) !== stage) return;
    if (row.row.guestConfigured !== false && episodeNow() !== episode) return;
    // A setup changed since this render is a new admission: its own render records its failure.
    const proof = admittedSettingsProof(row.row, stamp);
    if (!proof) return;
    if (stage.failure) {
      if (stageBlocker(stage) !== "settings") return;
      if (
        stage.failure.kind === "settings" &&
        proof.has(stage.failure) &&
        JSON.stringify(stage.failure.steps) === JSON.stringify(steps)
      )
        return;
    } else if (stage.phase !== "handoff") return;
    const failure: StagedSandboxFailure = {
      kind: "settings",
      code: "SBX-0520",
      steps,
    };
    proof.add(failure);
    useStagedSandboxStore.getState().report(surfaceKey, { failure });
  }, [
    row.ready,
    renderedFailure,
    failureNow,
    episode,
    episodeNow,
    row.row,
    stage,
    stamp,
    surfaceKey,
  ]);
  const environment = sandboxEnvironment(row, {
    ...UNKNOWN_PENDING_SEND_FACTS,
    settingsReady: settingsAnswered(settings),
    clientReady: true,
    stageStatus: stage?.phase ?? "missing",
    stageCurrent: stage?.phase === "handoff",
    wakeInFlight: stagedRunActive(surfaceKey),
    stageRested: stageRestedAt(stage, rowState),
    wakeCancelled: stageWakeCancelled(stage),
  });
  const decision =
    send === null
      ? null
      : transitionPendingSend(
          pendingSendState(send, stageBlocker(stage)),
          sandboxObservation(stageBlocker(stage), environment),
          pendingSendFactsFor(send, environment),
        );
  useEffect(() => {
    if (send === null || decision === null) return;
    projectSandboxBlocker(surfaceKey, decision.state.blocker, row.failure);
    if (
      environment.stageRested &&
      !decision.effects.includes("return-message") &&
      pendingSendFactsFor(send, environment).host === "resting"
    )
      projectSandboxRest(surfaceKey, stage);
    if (decision.effects.includes("open-terminal"))
      clearPendingSandboxFailure(surfaceKey);
    if (decision.effects.includes("end-host")) {
      // A marked send's claim, if any, ends in main with its return.
      if (Object.hasOwn(send, "landingSource"))
        returnWatchedSend(send, stage, rowState, environment);
      else if (
        usePendingSandboxSendStore
          .getState()
          .endDispatch(send.id, null, "terminal-row", environment)
      ) {
        returnWatchedSend(send, stage, rowState, null);
      }
    }
    if (decision.effects.includes("rehydrate"))
      rehydratePendingSandboxSend(send.id);
    if (
      decision.effects.includes("return-message") ||
      decision.effects.includes("remove")
    ) {
      returnWatchedSend(send, stage, rowState, null);
    }
  }, [decision, environment, row.failure, rowState, send, stage, surfaceKey]);
  return {
    ready: row.ready,
    refetch: row.refetch,
    environment,
    opening: useOpeningScope(row, send, stage, {
      stamp,
      proof,
      episode,
      episodeNow,
    }),
    confirmedStart: () =>
      environment.host === "awake" &&
      !environment.frozen &&
      environment.settingsReady &&
      !!stamp &&
      !!row.row &&
      setup.admitted(row.row) &&
      readyStamp(row.row) === stamp &&
      settings.readyNow()
        ? {
            start: {
              lastTransitionAt: row.row.lastTransitionAt,
              stamp,
              page: performance.timeOrigin,
            },
            episode: settings.episode,
            readSequence: row.readSequence,
          }
        : null,
    rowState,
  };
}

export function clearPendingSandboxFailure(surfaceKey: string): void {
  const current = readStagedSandbox(surfaceKey);
  if (current === null || current.failure === null) return;
  useStagedSandboxStore.getState().report(surfaceKey, { failure: null });
}

/**
 * A new agent's message withdrawn because its sandbox rests goes back to its
 * task's composer, still on that sandbox; one whose sandbox ended goes back
 * without it. Either way the task says the sandbox's state where its setup
 * line was. Nothing opens: neither is anybody's gesture.
 */
function returnWatchedSend(
  send: PendingSandboxSend,
  stage: StagedSandbox | null,
  rowState: HostSandboxState | null,
  ended: PendingSendFacts | null,
): void {
  if (send.stopRequested === true) {
    returnStoppedPendingSend(send.id, rowState);
    return;
  }
  if (Object.hasOwn(send, "landingSource")) {
    returnMarkedWatchedSend(send, stage, rowState, ended);
    return;
  }
  // Ended with its sandbox still up: its task is gone, so the saved draft
  // keeps the sandbox.
  if (
    send.ended === true &&
    (rowState === "awake" || restingVerb(rowState) !== null)
  ) {
    returnPendingSandboxSendOnItsSandbox(send.id);
    return;
  }
  if (send.request.kind !== "chat" || stage === null) {
    returnPendingSandboxSend(send.id);
    return;
  }
  const resting = restingVerb(rowState) !== null;
  const returned = resting
    ? returnPendingSandboxSendToSandbox(
        send.id,
        returnedSandboxPick(send, stage, rowState),
      )
    : returnPendingSandboxSend(send.id);
  afterSandboxReturn(send.id, returned, (completed) =>
    recordSandboxStateSend(
      send,
      stage,
      completed,
      resting ? "rested" : "ended",
    ),
  );
}

/**
 * A marked send's automatic return, where legacy's `returnWatchedSend` gives
 * the message back: at rest, on a lost stage, or once its sandbox ended. It
 * goes to its Start-page draft through main's return; a resting sandbox is
 * kept as legacy's pick keeps it, and an ended one is asked for afresh. The
 * receipt follows legacy's.
 */
function returnMarkedWatchedSend(
  send: PendingSandboxSend,
  stage: StagedSandbox | null,
  rowState: HostSandboxState | null,
  ended: PendingSendFacts | null,
): void {
  const resting = ended === null && restingVerb(rowState) !== null;
  let destination: ReturnedSandbox | undefined;
  if (resting && stage !== null) {
    const pick = returnedSandboxPick(send, stage, rowState);
    destination = returnedDestination(pick);
  }
  const accountId = send.userId;
  void returnMarkedPendingSandboxSend(
    send.id,
    destination === undefined ? { ended } : { ended, destination },
    () => (useAuthStore.getState().profile?.userId ?? null) === accountId,
  ).then(
    (returned) => {
      if (
        returned &&
        stage !== null &&
        !Object.hasOwn(usePendingSandboxSendStore.getState().sends, send.id)
      )
        recordSandboxStateSend(
          send,
          stage,
          {
            kind: "landing-draft",
            draftId: pendingSandboxRecoveryDraftId(send.id),
          },
          resting ? "rested" : "ended",
        );
    },
    () => undefined,
  );
}

/**
 * The sandbox a send's message stays on in its task's composer, as that
 * composer's own pick of it would be: an awake one is its host, a resting
 * one is staged to wake, and one not created yet is its own stage again,
 * with the create's key whenever Cancel would keep it, so an accepted
 * create still unanswered is named again rather than billed twice. A
 * created sandbox only wakes, so it needs no key.
 */
export function returnedSandboxPick(
  send: PendingSandboxSend,
  stage: StagedSandbox,
  state: HostSandboxState | null,
): ReturnedSandboxPick {
  const { createdSandboxId, createdHostId, target } = stage;
  if (createdSandboxId === null || createdHostId === null)
    return { kind: "stage", ...stagedSandboxDestination(stage) };
  const created: Extract<StagedSandboxTarget, { kind: "existing" }> = {
    kind: "existing",
    hostId: createdHostId,
    sandboxId: createdSandboxId,
    name:
      target.name.length > 0
        ? target.name
        : stagedSandboxFallbackName(send.text),
    configuration: target.configuration,
    // Still on its way up, or awake: waking it joins that, or finds it up.
    verb: restingVerb(state) ?? "resume",
  };
  if (state === "awake") return { kind: "host", target: created };
  return { kind: "stage", target: created, clientRequestId: null };
}

/** Persist the kernel's live blocker in the setup line's existing representation. */
function projectSandboxBlocker(
  surfaceKey: string,
  blocker: PendingSendBlocker,
  failure: StagedSandboxFailure | null,
): void {
  if (blocker !== "credits" && blocker !== "settings") return;
  if (failure === null || failure.kind !== blocker) return;
  const current = readStagedSandbox(surfaceKey);
  if (
    current === null ||
    JSON.stringify(current.failure) === JSON.stringify(failure)
  )
    return;
  useStagedSandboxStore.getState().report(surfaceKey, { failure });
}

/**
 * A send this window can't give back keeps the person's way to wake its
 * sandbox: a stopped stage, which Retry runs again. A refusal already on the
 * stage has its own remedy; "ready, but nothing was sent" no longer holds.
 */
function projectSandboxRest(
  surfaceKey: string,
  stage: StagedSandbox | null,
): void {
  if (stage === null) return;
  if (stage.failure !== null && stage.failure.kind !== "not-sent") return;
  useStagedSandboxStore
    .getState()
    .report(surfaceKey, { phase: "creating", failure: { kind: "rested" } });
}

export const CAPTURE_HOST_UPDATE_LINE =
  "Update the host to start a bot with this capture.";

export function sameHandoffTarget(
  left: StagedSandbox,
  right: StagedSandbox,
): boolean {
  return (
    left.clientRequestId === right.clientRequestId &&
    left.createdSandboxId === right.createdSandboxId &&
    left.createdHostId === right.createdHostId
  );
}

/**
 * The kernel's durable facts for a send: a marked send's are the record main
 * serves, and every write it makes is proved by main again; a legacy send's
 * are its own store's, as before.
 */
export function pendingSendFactsFor(
  send: PendingSandboxSend,
  environment: PendingSendFacts,
): PendingSendFacts {
  return Object.hasOwn(send, "landingSource")
    ? markedPendingSendFacts(send.id, environment, "served")
    : pendingSandboxSendFacts(send.id, environment);
}

/** Converts observations into facts; only the transition kernel chooses effects. */
export function sandboxEnvironment(
  row: PendingSandboxRowFacts,
  environment: PendingSendFacts,
): PendingSendFacts {
  let host: PendingSendFacts["host"] = "unknown";
  if (row.terminal) host = "ended";
  else if (row.known && row.row !== null) {
    host = "waking";
    if (row.row.state === "awake") host = "awake";
    else if (row.row.state === "suspended" || row.row.state === "stopped")
      host = "resting";
  }
  return {
    ...environment,
    observation: row.observation,
    host,
    waitingForCapacity:
      row.row !== null && sandboxCapacityWait(row.row) !== null,
    frozen: row.row?.frozen ?? false,
    settingsReady:
      row.row?.guestConfigured !== false && environment.settingsReady,
  };
}

export function sandboxObservation(
  blocker: PendingSendBlocker,
  environment: PendingSendFacts,
): PendingSendObservation {
  if (environment.host === "ended") return "terminal-row";
  if (
    blocker === "credits" &&
    environment.host !== "unknown" &&
    !environment.frozen
  )
    return "unfrozen";
  if (
    blocker === "settings" &&
    environment.host === "awake" &&
    environment.settingsReady
  )
    return "settings-repaired";
  if (blocker === "client" && environment.clientReady) return "client-restored";
  return "observe";
}

/**
 * A Retry aimed at a sandbox proved gone could only repeat the not-found: the
 * line offers none, and a request published before the proof runs nothing.
 */
export function retryAimsAtGoneSandbox(
  action: PendingStageRetryAction,
  stage: StagedSandbox,
): boolean {
  return (
    (action === "retry-stage" || action === "retry-creation") &&
    stagedSandboxProvedGone(stage.failure)
  );
}

/** Manual stage retries preserve the captured failure until the runner has read it. */
function executePendingStageRetry(
  { send, stage, action, pressedAccount }: PendingStageObservation,
  runner: StagedSandboxRunner,
): void {
  const surfaceKey = pendingSendSurfaceKey(send.id);
  let fresh = false;
  if (action === "retry-creation") fresh = true;
  else if (action === "retry-stage") fresh = stagedCreateNeedsFreshKey(stage);
  if (fresh && pressedAccount !== undefined)
    useStagedSandboxStore.getState().report(surfaceKey, { pressedAccount });
  runner(surfaceKey, fresh, {
    taskId: send.epicId,
    resume: false,
  });
}

export function isCurrentHandoff(
  surfaceKey: string,
  stage: StagedSandbox | null,
): boolean {
  const live = readStagedSandbox(surfaceKey);
  return (
    stage?.phase === "handoff" &&
    live?.phase === "handoff" &&
    sameHandoffTarget(live, stage)
  );
}
