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
  readUndeliveredSendAt,
  requestUndeliveredSendsReload,
} from "@/lib/persist/undelivered-sends-port";
import { pendingLandingReturnRecord } from "@/lib/sandboxes/pending-landing-return-record";
import {
  pendingSendSurfaceKey,
  pendingSandboxSendStorageRecord,
  usePendingSandboxSendStore,
  type PendingSandboxSend,
} from "@/stores/sandboxes/pending-sandbox-send-store";
import { readStagedSandbox, useStagedSandboxStore } from "@/stores/composer/staged-sandbox-store";
import { forgetPendingSandboxSendHanded } from "@/lib/sandboxes/pending-sandbox-send-ownership";

/** Capture a fresh account and credential lifetime for this recorded return. */
export function captureRecordedReturnAuthority(accountId: string, clearRevision: number): (() => boolean) | null {
  const binding = getHostBindingSnapshot();
  if (binding === null) return null;
  const auth = binding.auth;
  const fact = auth.captureLocalCredentialRemoval();
  const lifetime = captureAccountWriteLifetime();
  if (fact === null || lifetime.accountId !== accountId || lifetime.clearRevision !== clearRevision ||
      !auth.isCommittedLocalIdentityAdmitted(accountId) || installedAccountPreferences() !== accountId) return null;
  return () => {
    const activeFact = auth.captureLocalCredentialRemoval();
    return getHostBindingSnapshot()?.auth === auth && auth.isCommittedLocalIdentityAdmitted(accountId) &&
      installedAccountPreferences() === accountId && accountWriteLifetimeCurrent(lifetime) &&
      activeFact !== null && auth.localCredentialIssueCurrent(fact) && fact.pending === null &&
      activeFact.pending === null && fact.outcome !== "unknown" && activeFact.outcome !== "unknown";
  };
}

/** Finish only the recorded return while this exact exclusive reservation is held. */
export async function finishRecordedPendingLandingReturn(
  id: string,
  reservationCurrent: () => boolean,
  priorCurrent: () => boolean,
  expectedRaw: string,
  expectedRevision: number,
  expectedSend: PendingSandboxSend,
): Promise<"committed" | "held" | "initiator-ended"> {
  const port = desktopPendingLandingReturn();
  const send = usePendingSandboxSendStore.getState().sends[id];
  if (port === null || send === undefined || send !== expectedSend || send.userId === null ||
      !reservationCurrent()) return "held";
  const accountId = send.userId;
  const name = persistKey(STORE_KEYS.pendingSandboxSend);
  const key = recordMapStorageKey(name, id);
  const originalStage = readStagedSandbox(pendingSendSurfaceKey(id));
  let token: string | null = null;
  try {
    const original = readUndeliveredSendAt(key);
    if (original.value === null || original.value !== expectedRaw || original.revision !== expectedRevision ||
        original.value !== JSON.stringify(pendingSandboxSendStorageRecord(send)) ||
        pendingLandingReturnRecord(original.value, id, accountId) === null) return "held";
    const authority = captureRecordedReturnAuthority(accountId, original.revision);
    if (authority === null) return "held";
    const stable = (): boolean => authority() && reservationCurrent();
    let selected = send;
    const sourceCurrent = (): boolean => {
      try {
        if (!stable()) return false;
        const live = usePendingSandboxSendStore.getState().sends[id];
        if (live === undefined || live.userId !== accountId) return false;
        const serialized = JSON.stringify(pendingSandboxSendStorageRecord(live));
        const stored = readUndeliveredSendAt(key);
        if (serialized !== expectedRaw || stored.value !== expectedRaw || stored.revision !== expectedRevision ||
            usePendingSandboxSendStore.getState().sends[id] !== live || !stable()) return false;
        selected = live;
        return true;
      } catch { return false; }
    };
    if (!sourceCurrent()) return "held";
    if (!priorCurrent()) return "initiator-ended";
    const prepared = await port.prepare({ pendingId: id, accountId,
      clearRevision: expectedRevision, expectedRaw });
    if (prepared.kind !== "prepared") return "held";
    token = prepared.token;
    if (!sourceCurrent() || !priorCurrent()) return "held";
    const outcome = port.finish({ kind: "finish", pendingId: id, token });
    if (outcome !== "committed" && outcome !== "committed-notify-failed") return "held";
    token = null;
    // The write is committed even if this renderer cannot finish its local cleanup.
    try {
      if (stable() && priorCurrent() && usePendingSandboxSendStore.getState().sends[id] === selected &&
          originalStage !== null && readStagedSandbox(pendingSendSurfaceKey(id)) === originalStage) {
        useStagedSandboxStore.getState().clear(pendingSendSurfaceKey(id));
        if (stable() && priorCurrent() && usePendingSandboxSendStore.getState().sends[id] === selected && readStagedSandbox(pendingSendSurfaceKey(id)) === null)
          forgetPendingSandboxSendHanded(id);
      }
      if (stable() && priorCurrent()) {
        usePendingSandboxSendStore.setState((state) => {
          if (state.sends[id] !== selected) return state;
          const sends = { ...state.sends };
          delete sends[id];
          return { sends };
        });
      }
    } catch {
      // The committed row still needs a reload if local cleanup was refused.
    } finally { requestUndeliveredSendsReload(name); }
    return "committed";
  } catch {
    return "held";
  } finally {
    if (token !== null) {
      try { port.finish({ kind: "cancel", pendingId: id, token }); } catch { /* main retains the pending record */ }
    }
  }
}
