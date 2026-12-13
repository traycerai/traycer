import { isFieldRecord } from "@traycer-clients/shared/preference-field-edits";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { SubmittedCommandWitness } from "@/lib/composer/tiptap-json-content";
import { landingImagePartition } from "@/lib/composer/landing-image-store";
import { stripBase64ImageNodes } from "@/lib/composer/strip-base64-image-nodes";
import { jsonValuesEqual } from "@/lib/json-values-equal";
import { persistKey, STORE_KEYS } from "@/lib/persist";
import { recordMapStorageKey } from "@/lib/persist/keys";
import { currentDesktopClearRevision } from "@/lib/persist/preference-storage";
import {
  readUndeliveredSendAt,
  requestUndeliveredSendsReload,
  type PendingLandingReturnPort,
} from "@/lib/persist/undelivered-sends-port";
import { pendingLandingMarkerMatch } from "@/lib/sandboxes/pending-landing-marker";
import { pendingLandingSourceContent } from "@/lib/sandboxes/pending-landing-source-content";
import { pendingLandingConfirmedUnclaimedRecord, pendingLandingIssueRecord } from "@/lib/sandboxes/pending-landing-issue-record";
import type { PendingLandingSourceRef } from "@/lib/sandboxes/pending-landing-source-ref";
import { holdPendingSendConfirmation, waitPendingSandboxSendReservation } from "@/lib/sandboxes/pending-sandbox-send-ownership";
import { returnUnissuedLandingSandboxSend, type PendingSandboxSendInput } from "@/lib/sandboxes/pending-sandbox-send";
import { useAuthStore } from "@/stores/auth/auth-store";
import { readStagedSandbox, type StagedSandbox } from "@/stores/composer/staged-sandbox-store";
import { draftRuntimeRegistry, type DraftRuntime, type DraftRuntimeConsumeClaim } from "@/stores/home/draft-runtime-registry";
import { projectLandingDraftForDesktop, useLandingDraftStore, type LandingDraftTab } from "@/stores/home/landing-draft-store";
import { pendingSendSurfaceKey, pendingSandboxSendStorageRecord, usePendingSandboxSendStore, type PendingSandboxSend } from "@/stores/sandboxes/pending-sandbox-send-store";
import type { DesktopPerWindowLandingDraft } from "@/lib/windows/types";

/** Captured once before the staged handoff. Both predicates must be callback-free. */
export interface PreparedDesktopLandingSource {
  readonly row: LandingDraftTab;
  readonly runtime: DraftRuntime;
  readonly claim: DraftRuntimeConsumeClaim;
  readonly source: PendingLandingSourceRef;
  readonly accountId: string;
  readonly writeAdmissionId: number;
  readonly command: SubmittedCommandWitness | null;
  readonly current: () => boolean;
  /** Survives removal of the original row and editor. */
  readonly postConsumeCurrent: () => boolean;
}

export interface DesktopLandingHandoff {
  readonly draftId: string;
  readonly current: () => boolean;
  readonly consume: () => "consumed" | "veto" | "uncertain";
  readonly consumptionState: () => "pre" | "consumed" | "uncertain";
  readonly postConsumeCurrent: () => boolean;
  readonly removeSource: () => Promise<boolean>;
  readonly issueCurrent: () => boolean;
  readonly unwindBeforeConsume: () => boolean;
  readonly recoverUnissued: () => Promise<boolean>;
  readonly confirmAccepted: () => Promise<boolean>;
  /** Ends the originating confirmation cutover; it never releases another reservation. */
  readonly finishConfirmation: () => void;
}

/** Check the exact saved projection against the content this handoff will persist. */
export function preflightDesktopLandingSource(
  source: PreparedDesktopLandingSource,
  input: PendingSandboxSendInput,
): DesktopPerWindowLandingDraft | null {
  try {
    const { row, runtime, claim } = source;
    if (source.accountId.trim().length === 0 ||
        !Number.isSafeInteger(source.writeAdmissionId) || source.writeAdmissionId < 1 ||
        source.source.draftId !== row.id || claim.draftId !== row.id || runtime.draftId !== row.id ||
        source.source.ownershipEpoch !== (row.ownershipEpoch ?? null) ||
        source.source.windowId !== landingImagePartition() ||
        source.source.clearRevision !== currentDesktopClearRevision() ||
        (useAuthStore.getState().profile?.userId ?? null) !== source.accountId ||
        !source.current() || !draftRuntimeRegistry.isCurrentRuntime(runtime) || !claim.current()) return null;
    const rows = useLandingDraftStore.getState().drafts.filter((draft) => draft.id === row.id);
    if (rows.length !== 1 || rows[0] !== row) return null;
    const expected = projectLandingDraftForDesktop(row);
    const marker = input.intro === undefined ? {} : { intro: input.intro };
    if (!pendingLandingMarkerMatch(marker, expected.content, expected.deviceOnly, source.accountId) ||
        !jsonValuesEqual(expected.sandboxSetupFixFile, input.sandboxSetupFixFile) ||
        !jsonValuesEqual(expected.sandboxSetupOrigin, input.sandboxSetupOrigin) ||
        !jsonValuesEqual(expected.sandboxSetupStage, input.sandboxSetupStage)) return null;
    const content: unknown = expected.content !== null ? expected.content :
      isFieldRecord(expected.deviceOnly) ? expected.deviceOnly.content : null;
    const submitted: JsonContent = stripBase64ImageNodes(input.content);
    if (pendingLandingSourceContent(content, submitted, source.command) === null ||
        !source.current() || !claim.current() || !draftRuntimeRegistry.isCurrentRuntime(runtime) ||
        useLandingDraftStore.getState().drafts.filter((draft) => draft.id === row.id).length !== 1 ||
        !useLandingDraftStore.getState().drafts.includes(row)) return null;
    return expected;
  } catch { return null; }
}

interface DesktopHandoffInput {
  readonly source: PreparedDesktopLandingSource;
  readonly expected: DesktopPerWindowLandingDraft;
  readonly id: string;
  readonly epicId: string;
  readonly raw: string;
  readonly revision: number;
  readonly send: PendingSandboxSend;
  readonly stage: StagedSandbox;
  readonly reservationCurrent: () => boolean;
  readonly bridgeCurrent: () => boolean;
  readonly port: PendingLandingReturnPort;
  readonly unwind: () => boolean;
}

/** A handoff owns the original claim, then the freshly granted reservation. */
export function createDesktopLandingHandoff(input: DesktopHandoffInput): DesktopLandingHandoff | null {
  const { source, expected, id, epicId, revision, reservationCurrent, bridgeCurrent, port } = input;
  const initial = pendingLandingIssueRecord(input.raw, id, source.accountId, revision);
  if (revision !== source.source.clearRevision || initial === null || initial.raw.epicId !== epicId ||
      !jsonValuesEqual(initial.landingSource, source.source) || input.send.userId !== source.accountId ||
      JSON.stringify(pendingSandboxSendStorageRecord(input.send)) !== input.raw) return null;
  const key = recordMapStorageKey(persistKey(STORE_KEYS.pendingSandboxSend), id);
  const surface = pendingSendSurfaceKey(id);
  const stageKey = recordMapStorageKey(persistKey(STORE_KEYS.stagedSandboxSend), surface);
  let raw = input.raw;
  let selectedSend = input.send;
  let selectedStage = input.stage;
  let stageRaw: string;
  try {
    const serialized = JSON.stringify(selectedStage);
    if (serialized === undefined) return null;
    stageRaw = serialized;
  } catch { return null; }
  let state: "pre" | "consumed" | "uncertain" = "pre";
  const witness = { consumed: false };
  let granted: (() => boolean) | null = null;
  let storedStageRaw: string | null = null;
  let receipt = false;
  let sourceToken: string | null = null;
  let sourceRetired = false;
  let finished = false;
  let removal: Promise<boolean> | null = null;
  let confirmation: Promise<boolean> | null = null;
  let releaseConfirmation: (() => void) | null = null;
  const stable = (): boolean => source.postConsumeCurrent() && bridgeCurrent() && reservationCurrent() &&
    (useAuthStore.getState().profile?.userId ?? null) === source.accountId &&
    landingImagePartition() === source.source.windowId;
  const selected = (): boolean => usePendingSandboxSendStore.getState().sends[id] === selectedSend &&
    readStagedSandbox(surface) === selectedStage;
  const postConsumeCurrent = (): boolean => witness.consumed && stable() && selected();
  const current = (): boolean => state === "pre" && source.current() && source.claim.current() &&
    draftRuntimeRegistry.isCurrentRuntime(source.runtime) && bridgeCurrent() && reservationCurrent() && selected() &&
    useLandingDraftStore.getState().drafts.filter((row) => row.id === source.row.id).length === 1 &&
    useLandingDraftStore.getState().drafts.includes(source.row);
  const consume = (): "consumed" | "veto" | "uncertain" => {
    if (!current()) return "veto";
    try {
      const outcome = useLandingDraftStore.getState().consumeDraftForHandoff(source.row, current, source.claim, witness);
      if (witness.consumed) state = "consumed";
      return outcome;
    } catch {
      if (witness.consumed) state = "consumed";
      else state = "uncertain";
      return "uncertain";
    } finally {
      if (witness.consumed) source.runtime.notifyInvalidatedSource();
    }
  };
  const selectEquivalent = (): boolean => {
    try {
      if (!stable() || granted?.() !== true) return false;
      const liveSend = usePendingSandboxSendStore.getState().sends[id];
      const liveStage = readStagedSandbox(surface);
      const stored = readUndeliveredSendAt(key);
      const storedStage = readUndeliveredSendAt(stageKey);
      if (liveSend === undefined || liveStage === null || stored.revision !== revision || stored.value !== raw ||
          storedStage.revision !== revision || storedStage.value === null ||
          JSON.stringify(pendingSandboxSendStorageRecord(liveSend)) !== raw ||
          JSON.stringify(liveStage) !== stageRaw || !stable() || granted?.() !== true ||
          usePendingSandboxSendStore.getState().sends[id] !== liveSend || readStagedSandbox(surface) !== liveStage)
        return false;
      const { retryRequest: _retry, ...stageForStorage } = liveStage;
      if (!jsonValuesEqual(JSON.parse(storedStage.value), stageForStorage) ||
          !stable() || granted?.() !== true ||
          usePendingSandboxSendStore.getState().sends[id] !== liveSend || readStagedSandbox(surface) !== liveStage)
        return false;
      selectedSend = liveSend;
      selectedStage = liveStage;
      storedStageRaw = storedStage.value;
      return true;
    } catch { return false; }
  };
  const sourceAbsent = (): boolean => port.unclaimedSourceAbsent({ kind: "unclaimed-source-absence",
    pendingId: id, accountId: source.accountId, clearRevision: revision, expectedRaw: raw,
    writeAdmissionId: source.writeAdmissionId });
  const exactLive = (): boolean => {
    try {
      if (finished || !postConsumeCurrent() || granted?.() !== true || currentDesktopClearRevision() !== revision) return false;
      const stored = readUndeliveredSendAt(key);
      const storedStage = readUndeliveredSendAt(stageKey);
      return stored.revision === revision && stored.value === raw && storedStageRaw !== null &&
        storedStage.revision === revision && storedStage.value === storedStageRaw &&
        !finished && postConsumeCurrent() && granted?.() === true;
    } catch { return false; }
  };
  const retirementCurrent = (): boolean => storedStageRaw !== null && port.sourceRetired({ kind: "source-retired",
    pendingId: id, accountId: source.accountId, clearRevision: revision, expectedRaw: raw,
    expectedStageRaw: storedStageRaw, writeAdmissionId: source.writeAdmissionId });
  const issueCurrent = (): boolean => {
    try { return receipt && sourceToken !== null && exactLive() &&
      port.sourceCurrent(id, sourceToken) &&
      (sourceRetired ? retirementCurrent() : sourceAbsent()) &&
      port.sourceCurrent(id, sourceToken) && exactLive(); }
    catch { return false; }
  };
  const scopeStable = (): boolean => !finished && witness.consumed && stable();
  const removeSource = (): Promise<boolean> => {
    if (removal !== null) return removal;
    removal = (async () => {
      try {
        if (!scopeStable()) return false;
        const exclusive = await waitPendingSandboxSendReservation(id);
        if (exclusive === null || !reservationCurrent() || !scopeStable()) return false;
        granted = exclusive;
        if (!selectEquivalent() || !exactLive() || storedStageRaw === null) return false;
        const answer = await port.removeSource({ kind: "remove-source", pendingId: id,
          accountId: source.accountId, clearRevision: revision, expectedRaw: raw,
          writeAdmissionId: source.writeAdmissionId, expectedStageRaw: storedStageRaw, expectedSource: expected, command: source.command });
        if (answer.kind !== "source-removed") return false;
        if (finished || !exactLive() || !sourceAbsent() || !exactLive()) {
          port.finish({ kind: "cancel", pendingId: id, token: answer.token });
          return false;
        }
        sourceToken = answer.token;
        receipt = true;
        return issueCurrent();
      } catch { return false; }
    })();
    return removal;
  };
  const confirmAccepted = (): Promise<boolean> => {
    if (confirmation !== null) return confirmation;
    confirmation = Promise.resolve().then(async () => {
      let attempted = false;
      let confirmed = false;
      try {
        if (!issueCurrent() || storedStageRaw === null || selectedSend.epicConfirmed || selectedSend.delivery !== null ||
            selectedSend.dispatch !== null || selectedSend.returnRequested !== undefined) return false;
        const previous = selectedSend;
        const next: PendingSandboxSend = { ...previous, epicConfirmed: true };
        const nextRaw = JSON.stringify(pendingSandboxSendStorageRecord(next));
        if (pendingLandingConfirmedUnclaimedRecord(nextRaw, id, source.accountId, revision) === null || !issueCurrent()) return false;
        const release = holdPendingSendConfirmation(id, reservationCurrent);
        if (release === null || !issueCurrent()) {
          release?.();
          return false;
        }
        releaseConfirmation = release;
        const token = sourceToken;
        if (token === null || !await port.retireSource({ kind: "retire-source", pendingId: id, token }) ||
            finished || sourceToken !== token) return false;
        sourceRetired = true;
        if (!issueCurrent()) return false;
        attempted = true;
        const answer = port.confirmSource({ kind: "confirm-source", token, pendingId: id,
          accountId: source.accountId, clearRevision: revision, expectedRaw: raw,
          expectedStageRaw: storedStageRaw, writeAdmissionId: source.writeAdmissionId });
        if (typeof answer === "string") return false;
        if (finished || sourceToken !== token) {
          port.finish({ kind: "cancel", pendingId: id, token: answer.token });
          return false;
        }
        sourceToken = answer.token;
        const stored = readUndeliveredSendAt(key);
        const stage = readUndeliveredSendAt(stageKey);
        if (stored.revision !== revision || stored.value !== nextRaw || stage.revision !== revision ||
            stage.value !== storedStageRaw || !scopeStable() || granted?.() !== true ||
            readStagedSandbox(surface) !== selectedStage) return false;
        const live = usePendingSandboxSendStore.getState().sends[id];
        if (live !== previous) {
          if (live === undefined || JSON.stringify(pendingSandboxSendStorageRecord(live)) !== nextRaw ||
              !scopeStable() || granted?.() !== true || readStagedSandbox(surface) !== selectedStage ||
              usePendingSandboxSendStore.getState().sends[id] !== live) return false;
          selectedSend = live;
        } else {
          usePendingSandboxSendStore.setState((snapshot) => {
            if (snapshot.sends[id] !== previous || !postConsumeCurrent() || granted?.() !== true) return snapshot;
            selectedSend = next;
            return { sends: { ...snapshot.sends, [id]: next } };
          });
        }
        raw = nextRaw;
        confirmed = issueCurrent();
        return confirmed;
      } catch { return false; }
      finally {
        if (attempted && !confirmed) {
          try { requestUndeliveredSendsReload(persistKey(STORE_KEYS.pendingSandboxSend)); }
          catch { /* The uncertain record stays held. */ }
        }
      }
    });
    return confirmation;
  };
  return {
    draftId: source.row.id, current, consume, consumptionState: () => state,
    postConsumeCurrent, removeSource, issueCurrent,
    unwindBeforeConsume: () => state === "pre" && input.unwind(),
    recoverUnissued: () => state !== "consumed" || !stable() ? Promise.resolve(false) :
      returnUnissuedLandingSandboxSend(id, epicId, source.accountId, input.raw, revision,
        () => stable() && reservationCurrent()),
    confirmAccepted,
    finishConfirmation: () => {
      finished = true;
      const release = releaseConfirmation;
      const token = sourceToken;
      releaseConfirmation = null;
      sourceToken = null;
      try { release?.(); }
      finally { if (token !== null) port.finish({ kind: "cancel", pendingId: id, token }); }
    },
  };
}
