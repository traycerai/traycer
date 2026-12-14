import { logLandingSendStop } from "@/lib/sandboxes/landing-send-log";
import { getHostBindingSnapshot } from "@/lib/host/runtime";
import {
  accountWriteLifetimeCurrent,
  captureAccountWriteLifetime,
  installedAccountPreferences,
} from "@/lib/persist/preference-storage";
import { persistKey, STORE_KEYS } from "@/lib/persist";
import { recordMapStorageKey } from "@/lib/persist/keys";
import {
  desktopPendingLandingReturn,
  type PendingLandingReturnPort,
  readUndeliveredSendAt,
  requestUndeliveredSendsReload,
} from "@/lib/persist/undelivered-sends-port";
import { pendingLandingReturnRecord } from "@/lib/sandboxes/pending-landing-return-record";
import {
  pendingSendSurfaceKey,
  pendingSandboxSendRecordMatches,
  readPendingSandboxSend,
  usePendingSandboxSendStore,
  type PendingSandboxSend,
} from "@/stores/sandboxes/pending-sandbox-send-store";
import {
  readStagedSandbox,
  useStagedSandboxStore,
  type StagedSandbox,
} from "@/stores/composer/staged-sandbox-store";
import { forgetPendingSandboxSendHanded } from "@/lib/sandboxes/pending-sandbox-send-ownership";

/** Capture a fresh account and credential lifetime for this recorded return. */
export function captureRecordedReturnAuthority(
  accountId: string,
  clearRevision: number,
): (() => boolean) | null {
  const binding = getHostBindingSnapshot();
  if (binding === null) return null;
  const auth = binding.auth;
  const fact = auth.captureLocalCredentialRemoval();
  const lifetime = captureAccountWriteLifetime();
  if (
    fact === null ||
    lifetime.accountId !== accountId ||
    lifetime.clearRevision !== clearRevision ||
    !auth.isCommittedLocalIdentityAdmitted(accountId) ||
    installedAccountPreferences() !== accountId
  )
    return null;
  return () => {
    const activeFact = auth.captureLocalCredentialRemoval();
    return (
      getHostBindingSnapshot()?.auth === auth &&
      auth.isCommittedLocalIdentityAdmitted(accountId) &&
      installedAccountPreferences() === accountId &&
      accountWriteLifetimeCurrent(lifetime) &&
      activeFact !== null &&
      auth.localCredentialIssueCurrent(fact) &&
      fact.pending === null &&
      activeFact.pending === null &&
      fact.outcome !== "unknown" &&
      activeFact.outcome !== "unknown"
    );
  };
}

/** A recorded give-back, as its caller read it under its exclusive reservation. */
export interface RecordedPendingLandingReturn {
  readonly id: string;
  readonly reservationCurrent: () => boolean;
  readonly priorCurrent: () => boolean;
  readonly expectedRaw: string;
  readonly expectedRevision: number;
  readonly expectedSend: PendingSandboxSend;
}

/** Log a recorded return main did not finish, and hold it. */
function heldReturn(pendingId: string, check: number): "held" {
  logLandingSendStop("finish-recorded-held", { pendingId, check });
  return "held";
}

/** Finish only the recorded return while this exact exclusive reservation is held. */
export async function finishRecordedPendingLandingReturn(
  request: RecordedPendingLandingReturn,
): Promise<"committed" | "held" | "initiator-ended"> {
  const {
    id,
    reservationCurrent,
    priorCurrent,
    expectedRaw,
    expectedRevision,
    expectedSend,
  } = request;
  const port = desktopPendingLandingReturn();
  const send = readPendingSandboxSend(id);
  if (
    port === null ||
    send !== expectedSend ||
    send.userId === null ||
    !reservationCurrent()
  )
    return heldReturn(id, 1);
  const accountId = send.userId;
  const name = persistKey(STORE_KEYS.pendingSandboxSend);
  const key = recordMapStorageKey(name, id);
  const originalStage = readStagedSandbox(pendingSendSurfaceKey(id));
  let token: string | null = null;
  try {
    if (
      !originalRecordHolds({
        id,
        accountId,
        key,
        send,
        expectedRaw,
        expectedRevision,
      })
    )
      return heldReturn(id, 2);
    const authority = captureRecordedReturnAuthority(
      accountId,
      expectedRevision,
    );
    if (authority === null) return heldReturn(id, 3);
    const stable = (): boolean => authority() && reservationCurrent();
    let selected = send;
    const sourceCurrent = (): boolean => {
      try {
        if (!stable()) return false;
        const live = readPendingSandboxSend(id);
        if (live === null || live.userId !== accountId) return false;
        const stored = readUndeliveredSendAt(key);
        if (
          !pendingSandboxSendRecordMatches(expectedRaw, live) ||
          stored.value !== expectedRaw ||
          stored.revision !== expectedRevision ||
          usePendingSandboxSendStore.getState().sends[id] !== live ||
          !stable()
        )
          return false;
        selected = live;
        return true;
      } catch {
        return false;
      }
    };
    if (!sourceCurrent()) return heldReturn(id, 4);
    if (!priorCurrent()) return "initiator-ended";
    const prepared = await port.prepare({
      pendingId: id,
      accountId,
      clearRevision: expectedRevision,
      expectedRaw,
    });
    if (prepared.kind !== "prepared") return heldReturn(id, 5);
    token = prepared.token;
    if (!sourceCurrent()) return heldReturn(id, 6);
    // The finally cancels this token before the caller hands the intent on.
    if (!priorCurrent()) return "initiator-ended";
    const outcome = port.finish({ kind: "finish", pendingId: id, token });
    if (outcome !== "committed" && outcome !== "committed-notify-failed")
      return heldReturn(id, 7);
    token = null;
    // The write is committed even if this renderer cannot finish its local cleanup.
    clearCommittedReturn(
      id,
      selected,
      originalStage,
      () => stable() && priorCurrent(),
    );
    requestUndeliveredSendsReload(name);
    return "committed";
  } catch {
    return heldReturn(id, 8);
  } finally {
    if (token !== null) cancelPreparedReturn(port, id, token);
  }
}

/** The stored row is still the exact recorded return this reservation read. */
function originalRecordHolds(input: {
  readonly id: string;
  readonly accountId: string;
  readonly key: string;
  readonly send: PendingSandboxSend;
  readonly expectedRaw: string;
  readonly expectedRevision: number;
}): boolean {
  const original = readUndeliveredSendAt(input.key);
  return (
    original.value !== null &&
    original.value === input.expectedRaw &&
    original.revision === input.expectedRevision &&
    pendingSandboxSendRecordMatches(original.value, input.send) &&
    pendingLandingReturnRecord(original.value, input.id, input.accountId) !==
      null
  );
}

/**
 * Drop the committed send's local stage and row while they are still the ones
 * it returned. The committed row still needs a reload if this is refused.
 */
function clearCommittedReturn(
  id: string,
  selected: PendingSandboxSend,
  originalStage: StagedSandbox | null,
  current: () => boolean,
): void {
  try {
    clearCurrentCommittedReturn(id, selected, originalStage, current);
  } catch {
    // Local cleanup was refused; the caller's reload still runs.
  }
}

function clearCurrentCommittedReturn(
  id: string,
  selected: PendingSandboxSend,
  originalStage: StagedSandbox | null,
  current: () => boolean,
): void {
  const surface = pendingSendSurfaceKey(id);
  const stillSelected = (): boolean =>
    current() && usePendingSandboxSendStore.getState().sends[id] === selected;
  if (
    stillSelected() &&
    originalStage !== null &&
    readStagedSandbox(surface) === originalStage
  ) {
    useStagedSandboxStore.getState().clear(surface);
    if (stillSelected() && readStagedSandbox(surface) === null)
      forgetPendingSandboxSendHanded(id);
  }
  if (current()) {
    usePendingSandboxSendStore.setState((state) => {
      if (state.sends[id] !== selected) return state;
      const sends = { ...state.sends };
      delete sends[id];
      return { sends };
    });
  }
}

function cancelPreparedReturn(
  port: PendingLandingReturnPort,
  id: string,
  token: string,
): void {
  try {
    port.finish({ kind: "cancel", pendingId: id, token });
  } catch {
    // Main retains the pending record.
  }
}
