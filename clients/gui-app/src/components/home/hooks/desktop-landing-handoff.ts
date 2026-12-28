import { UNDELIVERED_SEND_TOMBSTONE } from "@traycer-clients/shared/undelivered-sends-operations";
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
import { logLandingSendStop } from "@/lib/sandboxes/landing-send-log";
import { pendingLandingMarkerMatch } from "@/lib/sandboxes/pending-landing-marker";
import { pendingLandingSourceContent } from "@/lib/sandboxes/pending-landing-source-content";
import {
  pendingLandingConfirmedUnclaimedRecord,
  pendingLandingIssueRecord,
} from "@/lib/sandboxes/pending-landing-issue-record";
import type { PendingLandingSourceRef } from "@/lib/sandboxes/pending-landing-source-ref";
import {
  holdPendingSandboxLanding,
  recordPendingSandboxLandingIssue,
  holdPendingSendConfirmation,
  waitPendingSandboxSendReservation,
} from "@/lib/sandboxes/pending-sandbox-send-ownership";
import {
  forgetReturnedSend,
  pendingSandboxRecoveryDraftId,
  returnUnissuedLandingSandboxSend,
  type PendingSandboxSendInput,
} from "@/lib/sandboxes/pending-sandbox-send";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  readStagedSandbox,
  stagedSandboxRecordMatches,
  type StagedSandbox,
} from "@/stores/composer/staged-sandbox-store";
import {
  draftRuntimeRegistry,
  type DraftRuntime,
  type DraftRuntimeConsumeClaim,
} from "@/stores/home/draft-runtime-registry";
import {
  watchDraftRestore,
  projectLandingDraftForDesktop,
  useLandingDraftStore,
  type LandingDraftTab,
} from "@/stores/home/landing-draft-store";
import {
  pendingSendSurfaceKey,
  pendingSandboxSendRecordMatches,
  pendingSandboxSendStorageRecord,
  usePendingSandboxSendStore,
  type PendingSandboxSend,
} from "@/stores/sandboxes/pending-sandbox-send-store";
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

type SourceRemoval = "removed" | "kept" | "retired" | "held";

export interface DesktopLandingHandoff {
  readonly draftId: string;
  readonly current: () => boolean;
  readonly consume: () => "consumed" | "veto" | "uncertain";
  readonly consumptionState: () => "pre" | "consumed" | "uncertain";
  readonly postConsumeCurrent: () => boolean;
  readonly removeSource: () => Promise<SourceRemoval>;
  readonly issueCurrent: () => boolean;
  readonly unwindBeforeConsume: () => boolean;
  /** Gives the message back; the draft that holds it, or `null` when it is held. */
  readonly recoverUnissued: () => Promise<string | null>;
  /** Records that the create is about to go out. */
  readonly markCreateIssued: () => void;
  readonly confirmAccepted: () => Promise<boolean>;
  /** Ends the originating confirmation cutover; it never releases another reservation. */
  readonly finishConfirmation: () => void;
}

function preparedSourceIdentityStale(
  source: PreparedDesktopLandingSource,
): boolean {
  const { row, runtime, claim } = source;
  return (
    source.accountId.trim().length === 0 ||
    !Number.isSafeInteger(source.writeAdmissionId) ||
    source.writeAdmissionId < 1 ||
    source.source.draftId !== row.id ||
    claim.draftId !== row.id ||
    runtime.draftId !== row.id ||
    source.source.ownershipEpoch !== (row.ownershipEpoch ?? null) ||
    source.source.windowId !== landingImagePartition() ||
    source.source.clearRevision !== currentDesktopClearRevision()
  );
}

function preparedSourceOwnerStale(
  source: PreparedDesktopLandingSource,
): boolean {
  return (
    (useAuthStore.getState().profile?.userId ?? null) !== source.accountId ||
    !source.current() ||
    !draftRuntimeRegistry.isCurrentRuntime(source.runtime) ||
    !source.claim.current()
  );
}

function projectionDiffersFromInput(
  expected: DesktopPerWindowLandingDraft,
  input: PendingSandboxSendInput,
  accountId: string,
): boolean {
  const marker = input.intro === undefined ? {} : { intro: input.intro };
  return (
    !pendingLandingMarkerMatch(
      marker,
      expected.content,
      expected.deviceOnly,
      accountId,
    ) ||
    !jsonValuesEqual(expected.sandboxSetupFixFile, input.sandboxSetupFixFile) ||
    !jsonValuesEqual(expected.sandboxSetupOrigin, input.sandboxSetupOrigin) ||
    !jsonValuesEqual(expected.sandboxSetupStage, input.sandboxSetupStage)
  );
}

function projectedContent(expected: DesktopPerWindowLandingDraft): unknown {
  if (expected.content !== null) return expected.content;
  return isFieldRecord(expected.deviceOnly)
    ? expected.deviceOnly.content
    : null;
}

function preparedSourceReleased(source: PreparedDesktopLandingSource): boolean {
  const { row } = source;
  return (
    !source.current() ||
    !source.claim.current() ||
    !draftRuntimeRegistry.isCurrentRuntime(source.runtime) ||
    useLandingDraftStore
      .getState()
      .drafts.filter((draft) => draft.id === row.id).length !== 1 ||
    !useLandingDraftStore.getState().drafts.includes(row)
  );
}

/** The store's record for `id`, which a removal may already have dropped. */
export function pendingSendAt(id: string): PendingSandboxSend | undefined {
  return usePendingSandboxSendStore.getState().sends[id];
}

/**
 * The stage as main stores it: a Retry request is not part of the record.
 * `JSON.stringify` answers undefined for a value with no JSON form.
 */
function stageJson(stage: StagedSandbox): string | undefined {
  const { retryRequest: _retryRequest, ...stored } = stage;
  return JSON.stringify(stored);
}

/** Check the exact saved projection against the content this handoff will persist. */
export function preflightDesktopLandingSource(
  source: PreparedDesktopLandingSource,
  input: PendingSandboxSendInput,
): DesktopPerWindowLandingDraft | null {
  try {
    const { row } = source;
    if (preparedSourceIdentityStale(source) || preparedSourceOwnerStale(source))
      return null;
    const rows = useLandingDraftStore
      .getState()
      .drafts.filter((draft) => draft.id === row.id);
    if (rows.length !== 1 || rows[0] !== row) return null;
    const expected = projectLandingDraftForDesktop(row);
    if (projectionDiffersFromInput(expected, input, source.accountId))
      return null;
    const content = projectedContent(expected);
    const submitted: JsonContent = stripBase64ImageNodes(input.content);
    if (
      pendingLandingSourceContent(content, submitted, source.command) ===
        null ||
      preparedSourceReleased(source)
    )
      return null;
    return expected;
  } catch {
    return null;
  }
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
export function createDesktopLandingHandoff(
  input: DesktopHandoffInput,
): DesktopLandingHandoff | null {
  const {
    source,
    expected,
    id,
    epicId,
    revision,
    reservationCurrent,
    bridgeCurrent,
    port,
  } = input;
  const initial = pendingLandingIssueRecord(
    input.raw,
    id,
    source.accountId,
    revision,
  );
  if (
    revision !== source.source.clearRevision ||
    initial === null ||
    initial.raw.epicId !== epicId ||
    !jsonValuesEqual(initial.landingSource, source.source) ||
    input.send.userId !== source.accountId ||
    !pendingSandboxSendRecordMatches(input.raw, input.send)
  )
    return null;
  const key = recordMapStorageKey(
    persistKey(STORE_KEYS.pendingSandboxSend),
    id,
  );
  const surface = pendingSendSurfaceKey(id);
  const stageKey = recordMapStorageKey(
    persistKey(STORE_KEYS.stagedSandboxSend),
    surface,
  );
  let raw = input.raw;
  let selectedSend = input.send;
  let selectedStage = input.stage;
  let stageRaw: string;
  try {
    const serialized = stageJson(selectedStage);
    if (serialized === undefined) return null;
    stageRaw = serialized;
  } catch {
    return null;
  }
  let state: "pre" | "consumed" | "uncertain" = "pre";
  const witness = { consumed: false };
  let granted: (() => boolean) | null = null;
  let storedStageRaw: string | null = null;
  let sourceToken: string | null = null;
  let sourceRetired = false;
  let finished = false;
  let removal: Promise<SourceRemoval> | null = null;
  let confirmation: Promise<boolean> | null = null;
  let releaseConfirmation: (() => void) | null = null;
  const stable = (): boolean =>
    source.postConsumeCurrent() &&
    bridgeCurrent() &&
    reservationCurrent() &&
    (useAuthStore.getState().profile?.userId ?? null) === source.accountId &&
    landingImagePartition() === source.source.windowId;
  const selected = (): boolean =>
    usePendingSandboxSendStore.getState().sends[id] === selectedSend &&
    readStagedSandbox(surface) === selectedStage;
  const postConsumeCurrent = (): boolean =>
    witness.consumed && stable() && selected();
  const current = (): boolean =>
    state === "pre" &&
    source.current() &&
    source.claim.current() &&
    draftRuntimeRegistry.isCurrentRuntime(source.runtime) &&
    bridgeCurrent() &&
    reservationCurrent() &&
    selected() &&
    useLandingDraftStore
      .getState()
      .drafts.filter((row) => row.id === source.row.id).length === 1 &&
    useLandingDraftStore.getState().drafts.includes(source.row);
  let releaseLanding = (): void => undefined;
  const consume = (): "consumed" | "veto" | "uncertain" => {
    if (!current()) {
      logLandingSendStop("consume-vetoed", { pendingId: id, check: "stale" });
      return "veto";
    }
    releaseLanding = holdPendingSandboxLanding(id);
    try {
      const outcome = useLandingDraftStore
        .getState()
        .consumeDraftForHandoff(source.row, current, source.claim, witness);
      if (witness.consumed) state = "consumed";
      if (outcome !== "consumed")
        logLandingSendStop("consume-vetoed", { pendingId: id, check: outcome });
      return outcome;
    } catch {
      if (witness.consumed) state = "consumed";
      else state = "uncertain";
      return "uncertain";
    } finally {
      if (witness.consumed) source.runtime.notifyInvalidatedSource();
      else releaseLanding();
    }
  };
  // Read through a call: a synchronous store or port callback may grant or finish mid-check.
  const holdsGrant = (): boolean => granted?.() === true;
  const localIssueCurrent = (): boolean =>
    !finished && postConsumeCurrent() && holdsGrant();
  const liveSelectionHeld = (
    liveSend: PendingSandboxSend,
    liveStage: StagedSandbox,
  ): boolean =>
    stable() &&
    holdsGrant() &&
    usePendingSandboxSendStore.getState().sends[id] === liveSend &&
    readStagedSandbox(surface) === liveStage;
  const selectEquivalent = (): boolean => {
    try {
      if (!stable() || !holdsGrant()) return false;
      const liveSend = pendingSendAt(id);
      const liveStage = readStagedSandbox(surface);
      const stored = readUndeliveredSendAt(key);
      const storedStage = readUndeliveredSendAt(stageKey);
      if (
        liveSend === undefined ||
        liveStage === null ||
        stored.revision !== revision ||
        stored.value !== raw ||
        storedStage.revision !== revision ||
        storedStage.value === null ||
        !pendingSandboxSendRecordMatches(raw, liveSend) ||
        !stagedSandboxRecordMatches(stageRaw, liveStage) ||
        !liveSelectionHeld(liveSend, liveStage)
      )
        return false;
      if (
        !stagedSandboxRecordMatches(storedStage.value, liveStage) ||
        !liveSelectionHeld(liveSend, liveStage)
      )
        return false;
      selectedSend = liveSend;
      selectedStage = liveStage;
      storedStageRaw = storedStage.value;
      return true;
    } catch {
      return false;
    }
  };
  const sourceAbsent = (): boolean =>
    port.unclaimedSourceAbsent({
      kind: "unclaimed-source-absence",
      pendingId: id,
      accountId: source.accountId,
      clearRevision: revision,
      expectedRaw: raw,
      writeAdmissionId: source.writeAdmissionId,
    });
  const retirementCurrent = (): boolean =>
    storedStageRaw !== null &&
    port.sourceRetired({
      kind: "source-retired",
      pendingId: id,
      accountId: source.accountId,
      clearRevision: revision,
      expectedRaw: raw,
      expectedStageRaw: storedStageRaw,
      writeAdmissionId: source.writeAdmissionId,
    });
  /** The first check that leaves the issue not current, in order; `null` while it holds. */
  const issueStop = (token: string | null): string | null => {
    if (token === null) return "no-token";
    if (!localIssueCurrent()) return "records-changed";
    // Main checks the token against both exact stored records and the Clear
    // revision. The source's absence or retirement is a separate proof.
    if (!port.sourceCurrent(id, token)) return "source-not-current";
    if (sourceRetired && !retirementCurrent()) return "retirement-not-current";
    if (!sourceRetired && !sourceAbsent()) return "source-present";
    if (!port.sourceCurrent(id, token)) return "source-not-current";
    if (!localIssueCurrent()) return "records-changed";
    return null;
  };
  let loggedIssueStop: string | null = null;
  const checkIssue = (token: string | null): boolean => {
    let stop: string | null;
    try {
      stop = issueStop(token);
    } catch {
      stop = "threw";
    }
    // One line per change of reason: the check is asked again and again.
    if (stop !== null && stop !== loggedIssueStop)
      logLandingSendStop("issue-not-current", { pendingId: id, check: stop });
    loggedIssueStop = stop;
    return stop === null;
  };
  const issueCurrent = (): boolean => checkIssue(sourceToken);
  const scopeStable = (): boolean => !finished && witness.consumed && stable();
  const refuseRemoval = (check: number): "held" => {
    logLandingSendStop("remove-source-refused", { pendingId: id, check });
    return "held";
  };
  const requestRemoval = async (
    expectedStageRaw: string,
  ): Promise<SourceRemoval> => {
    const restore = watchDraftRestore(expected.id);
    try {
      const answer = await port.removeSource({
        kind: "remove-source",
        pendingId: id,
        accountId: source.accountId,
        clearRevision: revision,
        expectedRaw: raw,
        writeAdmissionId: source.writeAdmissionId,
        expectedStageRaw,
        expectedSource: expected,
        restoreIfKept: true,
        command: source.command,
      });
      if (answer.kind !== "source-removed") {
        // A lost reply alone proves nothing. The restore notice and
        // main's tombstone together also prove a completed give-back.
        if (
          (answer.kind === "source-kept" || restore.read() !== null) &&
          currentDesktopClearRevision() === revision &&
          localIssueCurrent()
        ) {
          const saved = readUndeliveredSendAt(key);
          if (
            saved.revision === revision &&
            saved.value === UNDELIVERED_SEND_TOMBSTONE &&
            localIssueCurrent() &&
            forgetReturnedSend(selectedSend)
          )
            return restore.read() === "retired" ? "retired" : "kept";
        }
        return refuseRemoval(4);
      }
      if (!checkIssue(answer.token)) {
        port.finish({ kind: "cancel", pendingId: id, token: answer.token });
        return refuseRemoval(5);
      }
      sourceToken = answer.token;
      return "removed";
    } finally {
      restore.stop();
    }
  };
  const removeSource = (): Promise<SourceRemoval> => {
    if (removal !== null) return removal;
    removal = (async (): Promise<SourceRemoval> => {
      try {
        if (!scopeStable()) return refuseRemoval(1);
        const exclusive = await waitPendingSandboxSendReservation(id);
        if (exclusive === null || !reservationCurrent() || !scopeStable())
          return refuseRemoval(2);
        granted = exclusive;
        if (
          !selectEquivalent() ||
          storedStageRaw === null ||
          currentDesktopClearRevision() !== revision ||
          !localIssueCurrent()
        )
          return refuseRemoval(3);
        return await requestRemoval(storedStageRaw);
      } catch {
        return refuseRemoval(6);
      }
    })();
    return removal;
  };
  const selectedSendSettled = (): boolean =>
    selectedSend.epicConfirmed ||
    selectedSend.delivery !== null ||
    selectedSend.dispatch !== null ||
    selectedSend.returnRequested !== undefined;
  const confirmedRecordIssuable = (nextRaw: string): boolean =>
    pendingLandingConfirmedUnclaimedRecord(
      nextRaw,
      id,
      source.accountId,
      revision,
    ) !== null && issueCurrent();
  const holdConfirmation = (): boolean => {
    const release = holdPendingSendConfirmation(id, reservationCurrent);
    if (release === null || !issueCurrent()) {
      release?.();
      return false;
    }
    releaseConfirmation = release;
    return true;
  };
  const swapConfirmedToken = (
    token: string,
    expectedStageRaw: string,
  ): boolean => {
    const answer = port.confirmSource({
      kind: "confirm-source",
      token,
      pendingId: id,
      accountId: source.accountId,
      clearRevision: revision,
      expectedRaw: raw,
      expectedStageRaw,
      writeAdmissionId: source.writeAdmissionId,
    });
    if (typeof answer === "string") return false;
    if (finished || sourceToken !== token) {
      port.finish({ kind: "cancel", pendingId: id, token: answer.token });
      return false;
    }
    sourceToken = answer.token;
    return true;
  };
  const confirmedRecordStored = (nextRaw: string): boolean => {
    const stored = readUndeliveredSendAt(key);
    const stage = readUndeliveredSendAt(stageKey);
    return (
      stored.revision === revision &&
      stored.value === nextRaw &&
      stage.revision === revision &&
      stage.value === storedStageRaw &&
      scopeStable() &&
      holdsGrant() &&
      readStagedSandbox(surface) === selectedStage
    );
  };
  /** Adopt a live send already rewritten as confirmed, or write `next` over the untouched `previous`. */
  const adoptConfirmedSend = (
    previous: PendingSandboxSend,
    next: PendingSandboxSend,
    nextRaw: string,
  ): boolean => {
    const live = pendingSendAt(id);
    if (live === previous) {
      usePendingSandboxSendStore.setState((snapshot) => {
        if (
          snapshot.sends[id] !== previous ||
          !postConsumeCurrent() ||
          !holdsGrant()
        )
          return snapshot;
        selectedSend = next;
        return { sends: { ...snapshot.sends, [id]: next } };
      });
      return true;
    }
    if (
      live === undefined ||
      !pendingSandboxSendRecordMatches(nextRaw, live) ||
      !scopeStable() ||
      !holdsGrant() ||
      readStagedSandbox(surface) !== selectedStage ||
      usePendingSandboxSendStore.getState().sends[id] !== live
    )
      return false;
    selectedSend = live;
    return true;
  };
  const settleConfirmedSend = (
    previous: PendingSandboxSend,
    next: PendingSandboxSend,
    nextRaw: string,
  ): boolean => {
    if (
      !confirmedRecordStored(nextRaw) ||
      !adoptConfirmedSend(previous, next, nextRaw)
    )
      return false;
    raw = nextRaw;
    return issueCurrent();
  };
  const reloadUncertainConfirmation = (): void => {
    try {
      requestUndeliveredSendsReload(persistKey(STORE_KEYS.pendingSandboxSend));
    } catch {
      /* The uncertain record stays held. */
    }
  };
  const refuseConfirmation = (check: number): false => {
    logLandingSendStop("confirm-refused", { pendingId: id, check });
    return false;
  };
  const confirmAccepted = (): Promise<boolean> => {
    if (confirmation !== null) return confirmation;
    confirmation = Promise.resolve().then(async () => {
      let attempted = false;
      let confirmed = false;
      try {
        if (!issueCurrent() || storedStageRaw === null || selectedSendSettled())
          return refuseConfirmation(1);
        const previous = selectedSend;
        const next: PendingSandboxSend = { ...previous, epicConfirmed: true };
        const nextRaw = JSON.stringify(pendingSandboxSendStorageRecord(next));
        if (!confirmedRecordIssuable(nextRaw) || !holdConfirmation())
          return refuseConfirmation(2);
        const token = sourceToken;
        if (
          token === null ||
          !(await port.retireSource({
            kind: "retire-source",
            pendingId: id,
            token,
          })) ||
          finished ||
          sourceToken !== token
        )
          return refuseConfirmation(3);
        sourceRetired = true;
        if (!issueCurrent()) return refuseConfirmation(4);
        attempted = true;
        if (!swapConfirmedToken(token, storedStageRaw))
          return refuseConfirmation(5);
        confirmed = settleConfirmedSend(previous, next, nextRaw);
        if (!confirmed)
          logLandingSendStop("confirm-refused", { pendingId: id, check: 6 });
        return confirmed;
      } catch {
        return refuseConfirmation(7);
      } finally {
        if (attempted && !confirmed) reloadUncertainConfirmation();
      }
    });
    return confirmation;
  };
  return {
    draftId: source.row.id,
    current,
    consume,
    consumptionState: () => state,
    postConsumeCurrent,
    removeSource,
    issueCurrent,
    unwindBeforeConsume: () => state === "pre" && input.unwind(),
    markCreateIssued: () => recordPendingSandboxLandingIssue(id, "issued"),
    recoverUnissued: () => {
      if (state !== "consumed" || !stable()) {
        logLandingSendStop("recover-unissued-refused", {
          pendingId: id,
          state,
          stable: stable(),
        });
        return Promise.resolve(null);
      }
      // Never to be sent: held or not, this send goes back without a lookup.
      recordPendingSandboxLandingIssue(id, "never");
      return returnUnissuedLandingSandboxSend({
        id,
        epicId,
        accountId: source.accountId,
        originalText: input.raw,
        originalRevision: revision,
        current: () => stable() && reservationCurrent(),
      }).then((returned) =>
        returned ? pendingSandboxRecoveryDraftId(id) : null,
      );
    },
    confirmAccepted,
    finishConfirmation: () => {
      finished = true;
      const release = releaseConfirmation;
      const token = sourceToken;
      releaseConfirmation = null;
      sourceToken = null;
      try {
        release?.();
      } finally {
        try {
          if (token !== null)
            port.finish({ kind: "cancel", pendingId: id, token });
        } finally {
          releaseLanding();
        }
      }
    },
  };
}
