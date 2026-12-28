import { createHash } from "node:crypto";
import { landingDraftContentFingerprint } from "@traycer-clients/shared/landing-send-operations";
import { isFieldRecord } from "@traycer-clients/shared/preference-field-edits";
import {
  UNDELIVERED_SEND_STORE_NAMES,
  UNDELIVERED_SEND_TOMBSTONE,
  dispatchRetryHolds,
  undeliveredSendRecordKey,
  undeliveredSendRecordPrefix,
  undeliveredSendImageHashes,
} from "@traycer-clients/shared/undelivered-sends-operations";
import {
  pendingSandboxRecoveryDraftId,
  PENDING_SEND_SURFACE_PREFIX,
} from "@traycer-clients/shared/sandboxes/pending-sandbox-recovery-id";
import type {
  PendingLandingReturnRequest,
  PendingLandingReturnFinish,
  PendingLandingSourceRemoveRequest,
  PendingLandingSourceRemoveResult,
  PendingLandingSourceRetireRequest,
  PendingLandingReturnSync,
  PendingLandingConfirmSourceResult,
  PendingLandingDriverObservationResult,
  PendingLandingConfirmExistingRequest,
  PendingLandingConfirmExistingResult,
} from "@traycer-clients/shared/pending-landing-return-operations";
import { jsonValuesEqual } from "@/lib/json-values-equal";
import type { DesktopStateAdmissions } from "../desktop-state/desktop-state-admissions";
import type { DesktopStateService } from "../desktop-state/desktop-state-service";
import type {
  UndeliveredSendsAnswer,
  UndeliveredSendsStore,
} from "../desktop-state/undelivered-sends-store";
import type { DraftImageStore } from "../draft-images/draft-image-store";
import type { PerWindowState } from "../windows/per-window-state";
import type { PerWindowLandingDraft } from "../../ipc-contracts/window-types";
import {
  parseLandingDraft,
  parseJsonValue,
} from "../../ipc-contracts/window-state-parsers";
import {
  pendingLandingIssueRecord,
  pendingLandingConfirmedUnclaimedRecord,
} from "@/lib/sandboxes/pending-landing-issue-record";
import {
  pendingLandingContentMatch,
  pendingLandingSetupFileLinked,
} from "./pending-landing-content-match";
import { pendingLandingSetup } from "./pending-landing-setup";
import { pendingLandingSourceMatch } from "./pending-landing-source-match";
import type { PendingLandingSourceRef } from "@/lib/sandboxes/pending-landing-source-ref";
import { pendingLandingIntroAdmitted } from "@/lib/sandboxes/pending-landing-marker";
import {
  pendingLandingReturnRecord,
  type PendingLandingReturnRecord,
} from "@/lib/sandboxes/pending-landing-return-record";
import {
  pendingLandingRowMatch,
  type PendingLandingRowMatch,
} from "./pending-landing-row-match";
import { pendingLandingRunExpectation } from "./pending-landing-run-match";
import { pendingLandingImagesReadable } from "./pending-landing-image-proof";
import { pendingLandingReturnProposal } from "./pending-landing-return-proposal";
import {
  claimDispatchKeys,
  pendingLandingDriverRecord,
  pendingLandingStagelessDriverRecord,
  type PendingLandingDriverRecord,
} from "./pending-landing-driver-record";
import {
  PendingReturnProofSlot,
  type ProofDocument,
} from "./pending-return-proof-slot";

// A source ID alone cannot distinguish a refusal from a later send.
// The window file carries only a fingerprint, never a second message.
function refusalFingerprint(
  raw: string,
  stage: string,
  row: PerWindowLandingDraft,
): string {
  return createHash("sha256")
    .update(raw)
    .update("\0")
    .update(stage)
    .update("\0")
    .update(landingDraftContentFingerprint(row))
    .digest("hex");
}

function keptDestination(
  stage: PendingLandingDriverRecord["stage"],
  userId: string,
) {
  if (!stage || !isFieldRecord(stage.target)) return null;
  const existing = stage.target.kind === "existing";
  if (
    !existing &&
    (stage.createdHostId !== null || stage.createdSandboxId !== null)
  )
    return null;
  if (
    !existing &&
    stage.createTaskId != null &&
    (typeof stage.createTaskId !== "string" || !stage.createTaskId.trim())
  )
    return null;
  return parseJsonValue({
    target: stage.target,
    userId,
    clientRequestId: existing ? null : stage.clientRequestId,
    ...(!existing && stage.createTaskId !== undefined
      ? { createTaskId: stage.createTaskId }
      : {}),
  });
}

interface Admission {
  readonly accountId: string;
  readonly clearRevision: number;
  readonly writeId: number;
  readonly windowLifetime: symbol;
  readonly windowId: string;
  readonly landingCurrent: () => boolean;
}

interface Snapshot {
  readonly raw: string;
  readonly record: PendingLandingReturnRecord;
  readonly draftId: string;
  readonly ownerWindowId: string;
  readonly ownershipEpoch: string | null;
  readonly row: PendingLandingRowMatch;
  readonly draft: PerWindowLandingDraft;
}

interface ReturnEvidence {
  readonly kind: "return";
  readonly admission: Admission;
  readonly snapshot: Snapshot;
  readonly pendingId: string;
}

/** The give-back's own recovery draft exists or was retired: only the record's tombstone is owed. */
interface GivenEvidence {
  readonly kind: "given";
  readonly admission: Admission;
  readonly pendingId: string;
  readonly raw: string;
}

interface SourceEvidence {
  readonly kind: "source";
  readonly admission: Admission;
  readonly pendingId: string;
  readonly pendingKey: string;
  readonly pendingRaw: string;
  readonly stageKey: string;
  readonly stageRaw: string;
  readonly storeIdentity: symbol;
  readonly source: PendingLandingSourceRef;
  readonly mirrorHostId: string | null;
  retired: boolean;
  retiring: boolean;
}

interface DriverEvidence {
  readonly kind: "driver";
  readonly admission: Admission;
  readonly pendingId: string;
  readonly pendingKey: string;
  readonly pendingRaw: string;
  readonly state: "unclaimed" | "claimed";
  readonly stageKey: string;
  readonly stageRaw: string;
  readonly storeIdentity: symbol;
  readonly source: PendingLandingSourceRef;
  /** Proved for writes that never claim: it may have a failed stage. */
  readonly unissued: boolean;
}

type Evidence =
  | ReturnEvidence
  | GivenEvidence
  | DriverEvidence
  | SourceEvidence;

/** A pending send's Retry mailbox register, as the undelivered store keeps it. */
const DISPATCH_RETRY_PREFIX = "retry-request:";

/** Which driver proofs a write takes: a claim never on an unissued proof. */
const CLAIMED_ONLY = (evidence: DriverEvidence): boolean =>
  evidence.state === "claimed" && !evidence.unissued;
const UNISSUED_ONLY = (evidence: DriverEvidence): boolean =>
  evidence.state === "unclaimed" && evidence.unissued;
const CLAIMED_OR_UNISSUED = (evidence: DriverEvidence): boolean =>
  CLAIMED_ONLY(evidence) || UNISSUED_ONLY(evidence);

/** What main reads of each desktop service. */
type ReturnAccounts = Pick<
  DesktopStateAdmissions,
  "canWrite" | "current" | "windowLifetime"
>;
type ReturnWindows = Pick<
  PerWindowState,
  | "checkPendingLandingReturn"
  | "insertPendingLandingReturn"
  | "landingMoveLifetime"
  | "pendingLandingReturnDraftExists"
  | "removeStagedLandingDraft"
  | "restoreKeptStagedDraft"
  | "restorePendingLandingReturn"
  | "retireStagedLandingSource"
  | "stagedLandingSourceAbsent"
  | "stagedLandingSourceRetired"
  | "stagedSourceRemovalInstalled"
> &
  Partial<Pick<PerWindowState, "bindPendingLandingSource">>;
type ReturnPreferences = Pick<
  DesktopStateService,
  "checkPendingLandingRunPick" | "ensurePendingLandingRunPick"
>;
type ReturnImages = Pick<DraftImageStore, "get">;

/** The bridge preserves the existing undelivered writer/other-window fanout. */
export class PendingLandingReturnMain {
  private readonly slots = new PendingReturnProofSlot<Evidence>();
  constructor(
    private readonly accounts: ReturnAccounts,
    private readonly windows: ReturnWindows,
    private readonly preferences: ReturnPreferences,
    private readonly sends: UndeliveredSendsStore,
    private readonly images: ReturnImages,
    private readonly windowFor: (document: ProofDocument) => string | null,
    private readonly captureNotify: (
      windowId: string,
    ) => (answer: UndeliveredSendsAnswer) => void,
  ) {
    windows.bindPendingLandingSource?.(
      (windowId, accountId, clearRevision, draftId, hostId) => {
        const name = UNDELIVERED_SEND_STORE_NAMES[2];
        const { response } = sends.call({ kind: "list", name }, { windowId });
        if (response.kind !== "list" || response.revision !== clearRevision)
          return false;
        const prefix = undeliveredSendRecordPrefix(name);
        for (const [key, text] of Object.entries(response.entries)) {
          if (!key.startsWith(prefix) || text === UNDELIVERED_SEND_TOMBSTONE)
            continue;
          let id: string;
          try {
            id = decodeURIComponent(key.slice(prefix.length));
          } catch {
            continue;
          }
          const record =
            pendingLandingIssueRecord(text, id, accountId, clearRevision) ??
            pendingLandingReturnRecord(text, id, accountId);
          if (
            record?.landingSource?.draftId === draftId &&
            record.landingSource.clearRevision === clearRevision &&
            (hostId === undefined || record.raw.sourceMirrorHostId === hostId)
          )
            return true;
        }
        return false;
      },
      (windowId, accountId, clearRevision, pendingId, fingerprint, source) => {
        try {
          const read = (
            name: (typeof UNDELIVERED_SEND_STORE_NAMES)[number],
            id: string,
          ) => {
            const key = undeliveredSendRecordKey(name, id);
            const { response } = sends.call({ kind: "get", key }, { windowId });
            return response.kind === "value" &&
              response.revision === clearRevision
              ? response.value
              : null;
          };
          const expectedRaw = read(UNDELIVERED_SEND_STORE_NAMES[2], pendingId);
          if (expectedRaw === UNDELIVERED_SEND_TOMBSTONE) return true;
          if (expectedRaw === null) return false;
          const record = pendingLandingIssueRecord(
            expectedRaw,
            pendingId,
            accountId,
            clearRevision,
          );
          if (record?.landingSource.windowId !== windowId) return false;
          const surface = PENDING_SEND_SURFACE_PREFIX + pendingId;
          const stage = read(UNDELIVERED_SEND_STORE_NAMES[1], surface);
          const admission = this.admit(windowId, {
            accountId,
            clearRevision,
            pendingId,
            expectedRaw,
          });
          if (!admission || !stage) return false;
          return this.finishKept(admission, pendingId, expectedRaw, () => {
            const row = source(record.landingSource.draftId);
            return (
              row !== undefined &&
              refusalFingerprint(expectedRaw, stage, row) === fingerprint &&
              this.slots.holders(
                undeliveredSendRecordKey(
                  UNDELIVERED_SEND_STORE_NAMES[2],
                  pendingId,
                ),
              ) === 0 &&
              read(UNDELIVERED_SEND_STORE_NAMES[1], surface) === stage &&
              this.admitted(admission)
            );
          });
        } catch {
          return false;
        }
      },
    );
  }

  private finishKept(
    admission: Admission,
    id: string,
    raw: string,
    current: () => boolean,
  ): boolean {
    const outcome = this.commit(admission, id, raw, current);
    return outcome === "committed" || outcome === "committed-notify-failed";
  }

  private admit(
    windowId: string,
    request: PendingLandingReturnRequest,
  ): Admission | null {
    const current = this.accounts.current();
    const writeId = current.writeAdmissionId ?? current.admissionId;
    const windowLifetime = this.accounts.windowLifetime(windowId);
    if (
      request.pendingId.trim().length === 0 ||
      request.accountId.trim().length === 0 ||
      !Number.isSafeInteger(request.clearRevision) ||
      request.clearRevision < 0 ||
      current.accountId !== request.accountId ||
      (current.clearRevision ?? 0) !== request.clearRevision ||
      windowLifetime === undefined ||
      !this.accounts.canWrite(windowId, request.accountId, writeId)
    )
      return null;
    return {
      accountId: request.accountId,
      clearRevision: request.clearRevision,
      writeId,
      windowLifetime,
      windowId,
      landingCurrent: this.windows.landingMoveLifetime(windowId, writeId),
    };
  }

  private admitted(admission: Admission): boolean {
    const current = this.accounts.current();
    return (
      current.accountId === admission.accountId &&
      (current.writeAdmissionId ?? current.admissionId) === admission.writeId &&
      (current.clearRevision ?? 0) === admission.clearRevision &&
      this.accounts.windowLifetime(admission.windowId) ===
        admission.windowLifetime &&
      this.accounts.canWrite(
        admission.windowId,
        admission.accountId,
        admission.writeId,
      ) &&
      admission.landingCurrent()
    );
  }

  private snapshot(admission: Admission, pendingId: string): Snapshot | null {
    try {
      return this.snapshotUnchecked(admission, pendingId);
    } catch {
      return null;
    }
  }

  /** A reload can separate retirement from confirmation. Only this send's retirement proves absence then. */
  private sourceAbsentAfterHandoff(
    admission: Admission,
    pendingId: string,
    source: PendingLandingSourceRef,
  ): boolean {
    const { windowId, accountId, writeId } = admission;
    return (
      this.windows.stagedLandingSourceAbsent(
        windowId,
        accountId,
        writeId,
        source,
      ) ||
      this.windows.stagedLandingSourceRetired(
        windowId,
        accountId,
        writeId,
        pendingId,
        source,
        "settled-file",
      )
    );
  }

  private source(
    admission: Admission,
    pendingId: string,
  ): {
    readonly key: string;
    readonly raw: string;
    readonly record: PendingLandingReturnRecord;
  } | null {
    if (!this.admitted(admission)) return null;
    const key = undeliveredSendRecordKey(
      UNDELIVERED_SEND_STORE_NAMES[2],
      pendingId,
    );
    if (key.length > 1024) return null;
    const read = this.sends.call(
      { kind: "get", key },
      { windowId: admission.windowId },
    ).response;
    if (
      read.kind !== "value" ||
      read.revision !== admission.clearRevision ||
      read.value === null
    )
      return null;
    const record = pendingLandingReturnRecord(
      read.value,
      pendingId,
      admission.accountId,
    );
    if (
      record === null ||
      !pendingLandingIntroAdmitted(record.raw.intro, admission.accountId)
    )
      return null;
    if (
      record.landingSource !== undefined &&
      (record.landingSource.clearRevision !== admission.clearRevision ||
        !(record.raw.epicConfirmed === true
          ? this.windows.stagedLandingSourceRetired(
              admission.windowId,
              admission.accountId,
              admission.writeId,
              pendingId,
              record.landingSource,
              "settled-file",
            )
          : this.sourceAbsentAfterHandoff(
              admission,
              pendingId,
              record.landingSource,
            )))
    )
      return null;
    if (!this.admitted(admission)) return null;
    return { key, raw: read.value, record };
  }

  private snapshotUnchecked(
    admission: Admission,
    pendingId: string,
  ): Snapshot | null {
    const source = this.source(admission, pendingId);
    if (source === null) return null;
    const { key, raw, record } = source;
    const draftId = pendingSandboxRecoveryDraftId(pendingId);
    const found: {
      row: PendingLandingRowMatch | null;
      draft: PerWindowLandingDraft | null;
    } = { row: null, draft: null };
    const owner = this.windows.checkPendingLandingReturn(
      admission.windowId,
      admission.accountId,
      admission.clearRevision,
      draftId,
      (saved, live) => {
        found.row = pendingLandingRowMatch(record, draftId, saved, live);
        found.draft = found.row === null ? null : saved;
        return found.row !== null;
      },
    );
    if (
      owner.kind !== "match" ||
      found.row === null ||
      found.draft === null ||
      !this.admitted(admission)
    )
      return null;
    if (found.row.images.length > 0) {
      const roots = undeliveredSendImageHashes(new Map([[key, raw]]));
      if (found.row.images.some((image) => !roots.has(image.hash))) return null;
    }
    if (!this.admitted(admission)) return null;
    return {
      raw,
      record,
      draftId,
      ownerWindowId: owner.windowId,
      ownershipEpoch: owner.ownershipEpoch,
      row: found.row,
      draft: found.draft,
    };
  }

  private same(
    admission: Admission,
    pendingId: string,
    original: Snapshot,
  ): boolean {
    const live = this.snapshot(admission, pendingId);
    return (
      live !== null &&
      live.raw === original.raw &&
      live.draftId === original.draftId &&
      live.ownerWindowId === original.ownerWindowId &&
      live.ownershipEpoch === original.ownershipEpoch &&
      jsonValuesEqual(live.row, original.row) &&
      jsonValuesEqual(live.draft, original.draft)
    );
  }

  private settings(admission: Admission, snapshot: Snapshot): boolean {
    const expected = pendingLandingRunExpectation(snapshot.record.raw);
    if (expected === null) return false;
    try {
      return (
        this.preferences.checkPendingLandingRunPick(
          admission.accountId,
          snapshot.row.runSettingsKey,
          admission.clearRevision,
          expected.matches,
        ) === "match"
      );
    } catch {
      return false;
    }
  }

  /** Recheck a recorded source without deriving issue or return authority from its absence. */
  unclaimedSourceAbsent(
    document: ProofDocument,
    frame: object,
    windowId: string,
    request: Extract<
      PendingLandingReturnSync,
      { kind: "unclaimed-source-absence" }
    >,
  ): boolean {
    try {
      if (
        document.isDestroyed() ||
        document.mainFrame !== frame ||
        this.windowFor(document) !== windowId
      )
        return false;
      const admission = this.admit(windowId, request);
      if (admission === null || admission.writeId !== request.writeAdmissionId)
        return false;
      const key = undeliveredSendRecordKey(
        UNDELIVERED_SEND_STORE_NAMES[2],
        request.pendingId,
      );
      if (
        key.length > 1024 ||
        !this.sends.matchesServedRecord(
          key,
          request.expectedRaw,
          admission.clearRevision,
        )
      )
        return false;
      const record =
        pendingLandingIssueRecord(
          request.expectedRaw,
          request.pendingId,
          admission.accountId,
          admission.clearRevision,
        ) ??
        pendingLandingConfirmedUnclaimedRecord(
          request.expectedRaw,
          request.pendingId,
          admission.accountId,
          admission.clearRevision,
        );
      if (
        record === null ||
        !pendingLandingIntroAdmitted(record.raw.intro, admission.accountId) ||
        pendingLandingRunExpectation(record.raw) === null
      )
        return false;
      const setup = pendingLandingSetup(record.raw);
      if (
        setup === null ||
        pendingLandingContentMatch(record.raw.content, record.raw.content) ===
          null ||
        !pendingLandingSetupFileLinked(
          record.raw.content,
          setup.sandboxSetupFixFile,
        )
      )
        return false;
      const source = record.landingSource;
      // The originating landing also asks before issue, while its removal proof still holds the key.
      const recovering =
        record.raw.epicConfirmed === false && this.slots.holders(key) === 0;
      return (
        source.clearRevision === admission.clearRevision &&
        this.admitted(admission) &&
        (recovering
          ? this.sourceAbsentAfterHandoff(admission, request.pendingId, source)
          : this.windows.stagedLandingSourceAbsent(
              windowId,
              admission.accountId,
              admission.writeId,
              source,
            )) &&
        this.sends.matchesServedRecord(
          key,
          request.expectedRaw,
          admission.clearRevision,
        ) &&
        this.admitted(admission) &&
        !document.isDestroyed() &&
        document.mainFrame === frame &&
        this.windowFor(document) === windowId
      );
    } catch {
      return false;
    }
  }

  /** Confirm only the exact pending/stage pair while its admitted source is absent. */
  confirmSource(
    document: ProofDocument,
    frame: object,
    windowId: string,
    request: Extract<PendingLandingReturnSync, { kind: "confirm-source" }>,
  ): PendingLandingConfirmSourceResult {
    let notify: (answer: UndeliveredSendsAnswer) => void;
    try {
      notify = this.captureNotify(windowId);
    } catch {
      return "held";
    }
    const admission = this.admit(windowId, request);
    if (admission === null || admission.writeId !== request.writeAdmissionId)
      return "held";
    const evidence = this.slots.read(
      document,
      frame,
      request.pendingId,
      request.token,
    );
    if (
      evidence?.kind !== "source" ||
      !evidence.retired ||
      evidence.pendingRaw !== request.expectedRaw ||
      evidence.stageRaw !== request.expectedStageRaw ||
      evidence.admission.writeId !== admission.writeId ||
      !this.sourceEvidenceCurrent(
        document,
        frame,
        windowId,
        request.token,
        evidence,
      ) ||
      !this.windows.stagedLandingSourceRetired(
        windowId,
        admission.accountId,
        admission.writeId,
        request.pendingId,
        evidence.source,
        "busy-file",
      )
    )
      return "held";
    const pendingKey = undeliveredSendRecordKey(
      UNDELIVERED_SEND_STORE_NAMES[2],
      request.pendingId,
    );
    const stageKey = undeliveredSendRecordKey(
      UNDELIVERED_SEND_STORE_NAMES[1],
      `${PENDING_SEND_SURFACE_PREFIX}${request.pendingId}`,
    );
    const record = pendingLandingIssueRecord(
      request.expectedRaw,
      request.pendingId,
      admission.accountId,
      admission.clearRevision,
    );
    let stage: unknown;
    try {
      stage = JSON.parse(request.expectedStageRaw);
    } catch {
      return "held";
    }
    if (
      pendingKey.length > 1024 ||
      stageKey.length > 1024 ||
      record === null ||
      !isFieldRecord(stage) ||
      Object.hasOwn(stage, "retryRequest")
    )
      return "held";
    const current = (raw: string): boolean =>
      this.sends.dispatchProofIdentity() === evidence.storeIdentity &&
      !document.isDestroyed() &&
      document.mainFrame === frame &&
      this.windowFor(document) === windowId &&
      this.admitted(admission) &&
      this.sends.matchesServedRecord(
        pendingKey,
        raw,
        admission.clearRevision,
      ) &&
      this.sends.matchesServedRecord(
        stageKey,
        request.expectedStageRaw,
        admission.clearRevision,
      ) &&
      this.windows.stagedLandingSourceRetired(
        windowId,
        admission.accountId,
        admission.writeId,
        request.pendingId,
        record.landingSource,
        "busy-file",
      ) &&
      this.admitted(admission) &&
      !document.isDestroyed() &&
      document.mainFrame === frame &&
      this.windowFor(document) === windowId &&
      this.sends.dispatchProofIdentity() === evidence.storeIdentity;
    let attempted = false;
    try {
      if (
        !this.sourceEvidenceCurrent(
          document,
          frame,
          windowId,
          request.token,
          evidence,
        ) ||
        !current(request.expectedRaw)
      )
        return "held";
      const confirmedRaw = JSON.stringify({
        ...record.raw,
        epicConfirmed: true,
      });
      let answer: UndeliveredSendsAnswer;
      try {
        attempted = true;
        answer = this.sends.call(
          {
            kind: "write",
            clearRevision: admission.clearRevision,
            writes: [
              {
                kind: "put",
                key: pendingKey,
                expected: request.expectedRaw,
                value: confirmedRaw,
              },
            ],
          },
          { windowId },
        );
      } catch {
        return "uncertain";
      }
      let notified = true;
      try {
        notify(answer);
      } catch {
        notified = false;
      }
      if (
        answer.response.kind !== "written" ||
        answer.response.revision !== admission.clearRevision ||
        answer.response.outcomes[0] !== "written"
      )
        return answer.response.kind === "undecided" || !notified
          ? "uncertain"
          : "held";
      if (!notified || !current(confirmedRaw)) return "uncertain";
      const successor = this.slots.beginPairIfAbsent(
        document,
        frame,
        request.pendingId,
        pendingKey,
        stageKey,
      );
      if (successor === null) return "uncertain";
      let published = false;
      try {
        if (!current(confirmedRaw) || !successor.isCurrent())
          return "uncertain";
        const token = successor.publish({
          ...evidence,
          pendingRaw: confirmedRaw,
        });
        if (token === null || !successor.isCurrent() || !current(confirmedRaw))
          return "uncertain";
        published = true;
        return { kind: "confirmed", token };
      } finally {
        if (!published) successor.cancel();
      }
    } catch {
      return attempted ? "uncertain" : "held";
    }
  }

  /**
   * Confirm an unconfirmed marked record whose landing ended after its task
   * was created, writing exactly what that landing's confirm would have. Main
   * retires an absent source itself only when the caller proved the task
   * exists on the record's task host and the record names the source's
   * mirror host; a record without both is held. No other proof may hold the
   * record meanwhile, and only the source's own window can retire it.
   */
  async confirmExisting(
    document: ProofDocument,
    frame: object,
    windowId: string,
    request: PendingLandingConfirmExistingRequest,
  ): Promise<PendingLandingConfirmExistingResult> {
    const held = { kind: "held" } as const;
    const uncertain = { kind: "uncertain" } as const;
    let attempted = false;
    try {
      if (
        document.isDestroyed() ||
        document.mainFrame !== frame ||
        this.windowFor(document) !== windowId
      )
        return held;
      const admission = this.admit(windowId, request);
      if (admission === null || admission.writeId !== request.writeAdmissionId)
        return held;
      const pendingKey = undeliveredSendRecordKey(
        UNDELIVERED_SEND_STORE_NAMES[2],
        request.pendingId,
      );
      const stageKey = undeliveredSendRecordKey(
        UNDELIVERED_SEND_STORE_NAMES[1],
        `${PENDING_SEND_SURFACE_PREFIX}${request.pendingId}`,
      );
      if (pendingKey.length > 1024 || stageKey.length > 1024) return held;
      const record = pendingLandingIssueRecord(
        request.expectedRaw,
        request.pendingId,
        admission.accountId,
        admission.clearRevision,
      );
      if (
        record === null ||
        !pendingLandingIntroAdmitted(record.raw.intro, admission.accountId) ||
        pendingLandingRunExpectation(record.raw) === null
      )
        return held;
      const setup = pendingLandingSetup(record.raw);
      if (
        setup === null ||
        pendingLandingContentMatch(record.raw.content, record.raw.content) ===
          null ||
        !pendingLandingSetupFileLinked(
          record.raw.content,
          setup.sandboxSetupFixFile,
        )
      )
        return held;
      const { taskHostId, sourceMirrorHostId } = record.raw;
      if (
        typeof taskHostId !== "string" ||
        taskHostId.trim().length === 0 ||
        !Object.hasOwn(record.raw, "sourceMirrorHostId") ||
        (sourceMirrorHostId !== null &&
          (typeof sourceMirrorHostId !== "string" ||
            sourceMirrorHostId.trim().length === 0))
      )
        return held;
      // The confirmed record must be one the marked driver can prove.
      const confirmedRaw = JSON.stringify({
        ...record.raw,
        epicConfirmed: true,
      });
      if (
        pendingLandingDriverRecord(
          confirmedRaw,
          request.expectedStageRaw,
          request.pendingId,
          admission.accountId,
          admission.clearRevision,
          false,
        )?.state !== "unclaimed"
      )
        return held;
      if (
        this.slots.holders(pendingKey) > 0 ||
        this.slots.holders(stageKey) > 0
      )
        return held;
      const slot = this.slots.beginPairIfAbsent(
        document,
        frame,
        request.pendingId,
        pendingKey,
        stageKey,
      );
      if (slot === null) return held;
      try {
        const source = record.landingSource;
        const current = (): boolean =>
          slot.isCurrent() &&
          this.slots.holders(pendingKey) === 1 &&
          this.slots.holders(stageKey) === 1 &&
          !document.isDestroyed() &&
          document.mainFrame === frame &&
          this.windowFor(document) === windowId &&
          this.admitted(admission) &&
          this.sends.matchesServedRecord(
            pendingKey,
            request.expectedRaw,
            admission.clearRevision,
          ) &&
          this.sends.matchesServedRecord(
            stageKey,
            request.expectedStageRaw,
            admission.clearRevision,
          );
        const retired = (): boolean =>
          this.windows.stagedLandingSourceRetired(
            windowId,
            admission.accountId,
            admission.writeId,
            request.pendingId,
            source,
            "busy-file",
          );
        if (source.clearRevision !== admission.clearRevision || !current())
          return held;
        if (
          !retired() &&
          (source.windowId !== windowId ||
            !this.windows.stagedLandingSourceAbsent(
              windowId,
              admission.accountId,
              admission.writeId,
              source,
            ) ||
            !(await this.windows.retireStagedLandingSource(
              windowId,
              admission.accountId,
              admission.writeId,
              request.pendingId,
              source,
              sourceMirrorHostId,
              current,
            )))
        )
          return held;
        if (!current() || !retired() || !current()) return held;
        const notify = this.captureNotify(windowId);
        attempted = true;
        const answer = this.sends.call(
          {
            kind: "write",
            clearRevision: admission.clearRevision,
            writes: [
              {
                kind: "put",
                key: pendingKey,
                expected: request.expectedRaw,
                value: confirmedRaw,
              },
            ],
          },
          { windowId },
        );
        let notified = true;
        try {
          notify(answer);
        } catch {
          notified = false;
        }
        if (
          answer.response.kind !== "written" ||
          answer.response.revision !== admission.clearRevision ||
          answer.response.outcomes[0] !== "written"
        )
          return answer.response.kind === "undecided" || !notified
            ? uncertain
            : held;
        return notified &&
          this.admitted(admission) &&
          this.sends.matchesServedRecord(
            pendingKey,
            confirmedRaw,
            admission.clearRevision,
          ) &&
          this.sends.matchesServedRecord(
            stageKey,
            request.expectedStageRaw,
            admission.clearRevision,
          ) &&
          retired()
          ? { kind: "confirmed", raw: confirmedRaw }
          : uncertain;
      } finally {
        slot.cancel();
      }
    } catch {
      return attempted ? uncertain : held;
    }
  }

  /** An exclusive driver can prove one exact marked pending/stage pair once. */
  prepareDriver(
    document: ProofDocument,
    frame: object,
    windowId: string,
    request: Extract<PendingLandingReturnSync, { kind: "prepare-driver" }>,
  ):
    | {
        readonly kind: "driver-ready";
        readonly token: string;
        readonly state: "unclaimed" | "claimed";
      }
    | { readonly kind: "held" } {
    const held = { kind: "held" } as const;
    try {
      if (
        document.isDestroyed() ||
        document.mainFrame !== frame ||
        this.windowFor(document) !== windowId
      )
        return held;
      const admission = this.admit(windowId, request);
      if (admission === null || admission.writeId !== request.writeAdmissionId)
        return held;
      const pendingKey = undeliveredSendRecordKey(
        UNDELIVERED_SEND_STORE_NAMES[2],
        request.pendingId,
      );
      const stageKey = undeliveredSendRecordKey(
        UNDELIVERED_SEND_STORE_NAMES[1],
        `${PENDING_SEND_SURFACE_PREFIX}${request.pendingId}`,
      );
      const unissued = request.unissued === true;
      // A stage that is gone is proved by its tombstone, for an unissued return only.
      const parsed =
        unissued && request.expectedStageRaw === UNDELIVERED_SEND_TOMBSTONE
          ? pendingLandingStagelessDriverRecord(
              request.expectedRaw,
              request.pendingId,
              admission.accountId,
              admission.clearRevision,
            )
          : pendingLandingDriverRecord(
              request.expectedRaw,
              request.expectedStageRaw,
              request.pendingId,
              admission.accountId,
              admission.clearRevision,
              unissued,
            );
      if (
        parsed === null ||
        (unissued && parsed.state !== "unclaimed") ||
        !pendingLandingIntroAdmitted(parsed.raw.intro, admission.accountId) ||
        pendingLandingRunExpectation(parsed.raw) === null
      )
        return held;
      const setup = pendingLandingSetup(parsed.raw);
      if (
        setup === null ||
        pendingLandingContentMatch(parsed.raw.content, parsed.raw.content) ===
          null ||
        !pendingLandingSetupFileLinked(
          parsed.raw.content,
          setup.sandboxSetupFixFile,
        )
      )
        return held;
      const slot = this.slots.beginPair(
        document,
        frame,
        request.pendingId,
        pendingKey,
        stageKey,
      );
      if (slot === null) return held;
      let published = false;
      try {
        const storeIdentity = this.sends.dispatchProofIdentity();
        const evidence: DriverEvidence = {
          kind: "driver",
          admission,
          pendingId: request.pendingId,
          pendingKey,
          pendingRaw: request.expectedRaw,
          state: parsed.state,
          stageKey,
          stageRaw: request.expectedStageRaw,
          storeIdentity,
          source: parsed.source,
          unissued,
        };
        const current = (): boolean =>
          slot.isCurrent() &&
          this.driverCurrent(document, frame, windowId, evidence);
        if (
          !current() ||
          !this.sends.provePendingDispatchDurable(
            pendingKey,
            request.expectedRaw,
            stageKey,
            request.expectedStageRaw,
            admission.clearRevision,
          ) ||
          !current()
        )
          return held;
        const token = slot.publish(evidence);
        if (token === null || !current()) return held;
        published = true;
        return { kind: "driver-ready", token, state: parsed.state };
      } finally {
        if (!published) slot.cancel();
      }
    } catch {
      return held;
    }
  }

  /** Cheap recheck; changed records and document invalidation retire the slot. */
  checkDriver(
    document: ProofDocument,
    frame: object,
    windowId: string,
    pendingId: string,
    token: string,
  ): boolean {
    const evidence = this.slots.read(document, frame, pendingId, token);
    const current =
      evidence?.kind === "driver" &&
      this.driverCurrent(document, frame, windowId, evidence) &&
      this.slots.read(document, frame, pendingId, token) === evidence;
    if (!current) this.slots.take(document, frame, pendingId, token);
    return current;
  }

  /** Claim one validated unclaimed record in the same main turn as the final source checks. */
  claimDriver(
    document: ProofDocument,
    frame: object,
    windowId: string,
    request: Extract<PendingLandingReturnSync, { kind: "claim-driver" }>,
  ): "claimed" | "held" | "uncertain" {
    let attempted = false;
    try {
      const evidence = this.slots.read(
        document,
        frame,
        request.pendingId,
        request.token,
      );
      if (
        evidence?.kind !== "driver" ||
        evidence.state !== "unclaimed" ||
        evidence.unissued ||
        !this.driverCurrent(document, frame, windowId, evidence)
      )
        return "held";
      const original = pendingLandingDriverRecord(
        evidence.pendingRaw,
        evidence.stageRaw,
        request.pendingId,
        evidence.admission.accountId,
        evidence.admission.clearRevision,
        false,
      );
      const candidate = pendingLandingDriverRecord(
        request.claimedRaw,
        evidence.stageRaw,
        request.pendingId,
        evidence.admission.accountId,
        evidence.admission.clearRevision,
        false,
      );
      // The first boundary is the renderer's, so main bounds it: never ahead
      // of main's clock, never behind a boundary the record already holds.
      const boundary = candidate?.raw.observationRequestedAt;
      const priorBoundary = original?.raw.observationRequestedAt;
      if (
        original?.state !== "unclaimed" ||
        candidate?.state !== "claimed" ||
        !isFieldRecord(candidate.raw.dispatch) ||
        candidate.raw.dispatch.status !== "sending" ||
        claimDispatchKeys(candidate.raw.dispatch).length !== 3 ||
        typeof boundary !== "number" ||
        boundary > Date.now() ||
        (typeof priorBoundary === "number" && boundary < priorBoundary)
      )
        return "held";
      const {
        dispatch: _oldDispatch,
        observationRequestedAt: _oldObservation,
        ...before
      } = original.raw;
      const {
        dispatch: _newDispatch,
        observationRequestedAt: _newObservation,
        ...after
      } = candidate.raw;
      if (!jsonValuesEqual(before, after)) return "held";
      const notify = this.captureNotify(windowId);
      if (
        !this.driverCurrent(document, frame, windowId, evidence) ||
        this.slots.take(document, frame, request.pendingId, request.token) !==
          evidence ||
        !this.driverCurrent(document, frame, windowId, evidence)
      )
        return "held";
      attempted = true;
      const answer = this.sends.call(
        {
          kind: "write",
          clearRevision: evidence.admission.clearRevision,
          writes: [
            {
              kind: "put",
              key: evidence.pendingKey,
              expected: evidence.pendingRaw,
              value: request.claimedRaw,
            },
          ],
        },
        { windowId },
      );
      let notified = true;
      try {
        notify(answer);
      } catch {
        notified = false;
      }
      if (
        answer.response.kind !== "written" ||
        answer.response.revision !== evidence.admission.clearRevision ||
        answer.response.outcomes[0] !== "written"
      )
        return answer.response.kind === "undecided" || !notified
          ? "uncertain"
          : "held";
      const claimed: DriverEvidence = {
        ...evidence,
        pendingRaw: request.claimedRaw,
        state: "claimed",
      };
      return notified && this.driverCurrent(document, frame, windowId, claimed)
        ? "claimed"
        : "uncertain";
    } catch {
      return attempted ? "uncertain" : "held";
    } finally {
      try {
        this.slots.take(document, frame, request.pendingId, request.token);
      } catch {
        /* Navigation already invalidated this proof. */
      }
    }
  }

  /**
   * Write the dispatch observation boundary under the exact claimed proof. A
   * same-millisecond repeat returns the unchanged boundary, so it cannot mark a
   * distinct wake request.
   */
  observeDriver(
    document: ProofDocument,
    frame: object,
    windowId: string,
    request: Extract<PendingLandingReturnSync, { kind: "observe-driver" }>,
  ): PendingLandingDriverObservationResult {
    if (request.strict === true)
      return this.observeStrict(
        document,
        frame,
        windowId,
        request.pendingId,
        request.token,
      );
    let attempted = false;
    try {
      const evidence = this.slots.read(
        document,
        frame,
        request.pendingId,
        request.token,
      );
      // A claim's dispatch boundary, or an unclaimed record's stage-run
      // boundary (legacy `holdObservation`), taken on an unissued proof.
      if (
        evidence?.kind !== "driver" ||
        !CLAIMED_OR_UNISSUED(evidence) ||
        evidence.stageRaw === UNDELIVERED_SEND_TOMBSTONE ||
        !this.driverCurrent(document, frame, windowId, evidence)
      )
        return "held";
      const original = pendingLandingDriverRecord(
        evidence.pendingRaw,
        evidence.stageRaw,
        request.pendingId,
        evidence.admission.accountId,
        evidence.admission.clearRevision,
        evidence.unissued,
      );
      if (original?.state !== evidence.state) return "held";
      // The claim wrote a claim's first boundary. A clock that went back
      // holds, so older host evidence never qualifies; the same millisecond
      // keeps it.
      const at = Date.now();
      const prior = original.raw.observationRequestedAt;
      if (
        (evidence.state === "claimed" && typeof prior !== "number") ||
        (prior !== undefined && (typeof prior !== "number" || at < prior))
      )
        return "held";
      const raw = JSON.stringify({
        ...original.raw,
        observationRequestedAt: at,
      });
      const notify = this.captureNotify(windowId);
      if (
        !this.driverCurrent(document, frame, windowId, evidence) ||
        this.slots.take(document, frame, request.pendingId, request.token) !==
          evidence ||
        !this.driverCurrent(document, frame, windowId, evidence)
      )
        return "held";
      if (raw === evidence.pendingRaw) return { kind: "observed", raw };
      attempted = true;
      const answer = this.sends.call(
        {
          kind: "write",
          clearRevision: evidence.admission.clearRevision,
          writes: [
            {
              kind: "put",
              key: evidence.pendingKey,
              expected: evidence.pendingRaw,
              value: raw,
            },
          ],
        },
        { windowId },
      );
      let notified = true;
      try {
        notify(answer);
      } catch {
        notified = false;
      }
      if (
        answer.response.kind !== "written" ||
        answer.response.revision !== evidence.admission.clearRevision ||
        answer.response.outcomes[0] !== "written"
      )
        return answer.response.kind === "undecided" || !notified
          ? "uncertain"
          : "held";
      const observed: DriverEvidence = { ...evidence, pendingRaw: raw };
      return notified && this.driverCurrent(document, frame, windowId, observed)
        ? { kind: "observed", raw }
        : "uncertain";
    } catch {
      return attempted ? "uncertain" : "held";
    } finally {
      try {
        this.slots.take(document, frame, request.pendingId, request.token);
      } catch {
        /* Navigation already invalidated this proof. */
      }
    }
  }

  /** Record the exact claimed delivery only after its caller has received host acceptance. */
  recordDriverReceipt(
    document: ProofDocument,
    frame: object,
    windowId: string,
    request: Extract<
      PendingLandingReturnSync,
      { kind: "record-driver-receipt" }
    >,
  ): "recorded" | "held" | "uncertain" {
    return this.writeClaimedDriver(
      document,
      frame,
      windowId,
      request.pendingId,
      request.token,
      (original) =>
        isFieldRecord(original.raw.dispatch)
          ? {
              stageRaw: null,
              pendingRaw: JSON.stringify({
                ...original.raw,
                dispatch: null,
                delivery: original.raw.dispatch.delivery,
              }),
            }
          : null,
    );
  }

  /**
   * A definite host refusal: the stage says not sent and the claim ends, as
   * the legacy known refusal leaves them. Both puts commit in one store pass
   * after the same-turn proof check, so they cannot split today; the stage
   * still goes first, so that if they ever did, a claim on a failed stage
   * would hold rather than an unclaimed record on a clean stage being claimed
   * and sent again.
   */
  refuseDriver(
    document: ProofDocument,
    frame: object,
    windowId: string,
    request: Extract<PendingLandingReturnSync, { kind: "refuse-driver" }>,
  ): "recorded" | "held" | "uncertain" {
    return this.writeClaimedDriver(
      document,
      frame,
      windowId,
      request.pendingId,
      request.token,
      (original, evidence) => {
        if (
          !isFieldRecord(original.raw.dispatch) ||
          original.raw.dispatch.status !== "sending" ||
          claimDispatchKeys(original.raw.dispatch).length !== 3
        )
          return null;
        const stage: unknown = JSON.parse(evidence.stageRaw);
        if (!isFieldRecord(stage) || stage.failure !== null) return null;
        return {
          stageRaw: JSON.stringify({ ...stage, failure: { kind: "not-sent" } }),
          pendingRaw: JSON.stringify({ ...original.raw, dispatch: null }),
        };
      },
    );
  }

  /**
   * Any other failed create, an accepted one whose receipt was not recorded,
   * or an observed claim whose sandbox rests or whose client is gone. A
   * claim whose wake was refused keeps that line, as legacy's view does.
   */
  markDriverUncertain(
    document: ProofDocument,
    frame: object,
    windowId: string,
    request: Extract<PendingLandingReturnSync, { kind: "uncertain-driver" }>,
  ): "recorded" | "held" | "uncertain" {
    return this.writeClaimedDriver(
      document,
      frame,
      windowId,
      request.pendingId,
      request.token,
      (original) =>
        isFieldRecord(original.raw.dispatch) &&
        original.raw.dispatch.status === "sending" &&
        claimDispatchKeys(original.raw.dispatch).length === 3
          ? {
              stageRaw: null,
              pendingRaw: JSON.stringify({
                ...original.raw,
                dispatch: { ...original.raw.dispatch, status: "uncertain" },
              }),
            }
          : null,
    );
  }

  /**
   * The person's Retry woke a resting sandbox and the wake was refused: the
   * claim stays sending, held by the wake, with the server's code for its
   * line, in the order and shape the legacy lifecycle writes them.
   */
  markDriverWakeFailed(
    document: ProofDocument,
    frame: object,
    windowId: string,
    request: Extract<PendingLandingReturnSync, { kind: "wake-failed-driver" }>,
  ): "recorded" | "held" | "uncertain" {
    return this.writeClaimedDriver(
      document,
      frame,
      windowId,
      request.pendingId,
      request.token,
      (original) => {
        const { dispatch } = original.raw;
        if (
          !isFieldRecord(dispatch) ||
          dispatch.status !== "sending" ||
          claimDispatchKeys(dispatch).length !== 3
        )
          return null;
        return {
          stageRaw: null,
          pendingRaw: JSON.stringify({
            ...original.raw,
            dispatch: {
              ...dispatch,
              blocker: "wake",
              ...(request.failureCode === null
                ? {}
                : { wakeFailureCode: request.failureCode }),
            },
          }),
        };
      },
    );
  }

  /**
   * The person's Retry of an uncertain claim, for the exact request main
   * holds in its mailbox now. The same request goes again, after a boundary
   * strictly later than the last one.
   */
  retryDriver(
    document: ProofDocument,
    frame: object,
    windowId: string,
    request: Extract<PendingLandingReturnSync, { kind: "retry-driver" }>,
  ): "recorded" | "held" | "uncertain" {
    return this.writeClaimedDriver(
      document,
      frame,
      windowId,
      request.pendingId,
      request.token,
      (original, evidence) => {
        const { dispatch, observationRequestedAt: prior } = original.raw;
        // An uncertain claim, or one whose wake was refused (legacy's latched blocker).
        const retryable =
          isFieldRecord(dispatch) &&
          ((dispatch.status === "uncertain" &&
            claimDispatchKeys(dispatch).length === 3) ||
            (dispatch.status === "sending" && dispatch.blocker === "wake"));
        if (
          !retryable ||
          !isFieldRecord(dispatch) ||
          typeof prior !== "number" ||
          original.raw.retryHandledId === request.requestId
        )
          return null;
        const key = undeliveredSendRecordKey(
          UNDELIVERED_SEND_STORE_NAMES[2],
          `${DISPATCH_RETRY_PREFIX}${request.pendingId}`,
        );
        const read = this.sends.call(
          { kind: "get", key },
          { windowId },
        ).response;
        if (
          read.kind !== "value" ||
          read.revision !== evidence.admission.clearRevision ||
          read.value === null
        )
          return null;
        const mailbox: unknown = JSON.parse(read.value);
        if (
          !isFieldRecord(mailbox) ||
          mailbox.id !== request.requestId ||
          !dispatchRetryHolds(original.raw, mailbox)
        )
          return null;
        // A clock that has not moved past the last boundary holds.
        const at = Date.now();
        if (at <= prior) return null;
        return {
          stageRaw: null,
          pendingRaw: JSON.stringify({
            ...original.raw,
            dispatch: {
              input: dispatch.input,
              status: "sending",
              delivery: dispatch.delivery,
              ...(dispatch.confirmedStart === undefined
                ? {}
                : { confirmedStart: dispatch.confirmedStart }),
            },
            retryHandledId: request.requestId,
            observationRequestedAt: at,
          }),
        };
      },
    );
  }

  /** A token-scoped write to a claimed record, and first its stage. */
  private writeClaimedDriver(
    document: ProofDocument,
    frame: object,
    windowId: string,
    pendingId: string,
    token: string,
    next: (
      original: PendingLandingDriverRecord,
      evidence: DriverEvidence,
    ) => {
      readonly stageRaw: string | null;
      readonly pendingRaw: string;
    } | null,
  ): "recorded" | "held" | "uncertain" {
    return this.writeDriver(
      document,
      frame,
      windowId,
      pendingId,
      token,
      CLAIMED_ONLY,
      next,
      false,
    );
  }

  /**
   * A wake or create boundary, strictly after the last: a clock that has not
   * moved past it holds, and the same millisecond is never reused. Taken on a
   * claimed proof, or on an unissued proof of an unclaimed record.
   */
  private observeStrict(
    document: ProofDocument,
    frame: object,
    windowId: string,
    pendingId: string,
    token: string,
  ): PendingLandingDriverObservationResult {
    const planned: { raw: string | null } = { raw: null };
    const result = this.writeDriver(
      document,
      frame,
      windowId,
      pendingId,
      token,
      CLAIMED_OR_UNISSUED,
      (original) => {
        const prior = original.raw.observationRequestedAt;
        const at = Date.now();
        if (prior !== undefined && (typeof prior !== "number" || at <= prior))
          return null;
        planned.raw = JSON.stringify({
          ...original.raw,
          observationRequestedAt: at,
        });
        return { stageRaw: null, pendingRaw: planned.raw };
      },
      false,
    );
    if (result !== "recorded") return result;
    return planned.raw === null
      ? "uncertain"
      : { kind: "observed", raw: planned.raw };
  }

  /**
   * The created sandbox a stage run names, and whether a list read showed
   * its row, as the legacy presence writes. A row seen is only for the
   * presence already recorded, or for the sandbox the stage names.
   */
  presenceDriver(
    document: ProofDocument,
    frame: object,
    windowId: string,
    request: Extract<PendingLandingReturnSync, { kind: "presence-driver" }>,
  ): "recorded" | "held" | "uncertain" {
    return this.writeDriver(
      document,
      frame,
      windowId,
      request.pendingId,
      request.token,
      CLAIMED_OR_UNISSUED,
      (original) => {
        const prior = original.raw.createdSandbox;
        const priorId =
          isFieldRecord(prior) && typeof prior.sandboxId === "string"
            ? prior.sandboxId
            : null;
        // A presence names the stage's own created sandbox once the stage
        // names one; before that, only an unclaimed creating stage takes it.
        const stageId = original.stage?.createdSandboxId ?? null;
        if (
          stageId !== null
            ? stageId !== request.sandboxId
            : original.state !== "unclaimed" ||
              original.stage?.phase !== "creating"
        )
          return null;
        if (
          request.rowSeen &&
          priorId !== request.sandboxId &&
          !(
            priorId === null &&
            original.stage?.createdSandboxId === request.sandboxId
          )
        )
          return null;
        const presence = {
          sandboxId: request.sandboxId,
          rowSeen: request.rowSeen,
        };
        if (isFieldRecord(prior) && jsonValuesEqual(prior, presence))
          return null;
        return {
          stageRaw: null,
          pendingRaw: JSON.stringify({
            ...original.raw,
            createdSandbox: presence,
          }),
        };
      },
      false,
    );
  }

  /**
   * The person's Stop of an unclaimed record's sandbox: its durable intent,
   * with a boundary strictly after the last, and the stage it stopped, as the
   * legacy `holdStop` writes them. Only an unissued proof takes it, and a
   * stopping record is never claimed.
   */
  stopDriver(
    document: ProofDocument,
    frame: object,
    windowId: string,
    request: Extract<PendingLandingReturnSync, { kind: "stop-driver" }>,
  ): "recorded" | "held" | "uncertain" {
    return this.writeDriver(
      document,
      frame,
      windowId,
      request.pendingId,
      request.token,
      UNISSUED_ONLY,
      (original, evidence) => {
        const prior = original.raw.observationRequestedAt;
        const at = Date.now();
        if (prior !== undefined && (typeof prior !== "number" || at <= prior))
          return null;
        const stage: unknown = JSON.parse(evidence.stageRaw);
        if (!isFieldRecord(stage) || stage.createdSandboxId === null)
          return null;
        return {
          stageRaw: null,
          pendingRaw: JSON.stringify({
            ...original.raw,
            stopRequested: true,
            stopRequestedAt: at,
            observationRequestedAt: at,
            stopStage: stage,
          }),
        };
      },
      false,
    );
  }

  /**
   * Record a give-back intent on a confirmed marked record, for the landing
   * return to finish into its Start-page draft. A Cancel takes only an
   * unclaimed record, proved for its return. A claimed one goes back only
   * once the renderer's authoritative row says its sandbox ended, as the
   * legacy end-host does. The record may change in nothing but its claim,
   * which ends, and the intent, which the landing return record must accept.
   */
  returnDriver(
    document: ProofDocument,
    frame: object,
    windowId: string,
    request: Extract<PendingLandingReturnSync, { kind: "return-driver" }>,
  ): "recorded" | "held" | "uncertain" {
    // A Cancel takes only an unclaimed record; an ended sandbox only a claim;
    // a deleted task either, as legacy's end-host does.
    const accept =
      request.reason === "cancel"
        ? UNISSUED_ONLY
        : request.reason === "sandbox-ended"
          ? CLAIMED_ONLY
          : CLAIMED_OR_UNISSUED;
    return this.writeDriver(
      document,
      frame,
      windowId,
      request.pendingId,
      request.token,
      accept,
      (original, evidence) => {
        if (Object.hasOwn(original.raw, "returnRequested")) return null;
        const returned = pendingLandingReturnRecord(
          request.returnedRaw,
          request.pendingId,
          evidence.admission.accountId,
        );
        if (
          returned === null ||
          returned.raw.epicConfirmed !== true ||
          returned.raw.dispatch !== null ||
          returned.landingSource === undefined
        )
          return null;
        // With its stage gone, a message goes back with no sandbox.
        if (original.stage === null && returned.target !== null) return null;
        const { dispatch: _oldDispatch, ...before } = original.raw;
        const {
          dispatch: _newDispatch,
          returnRequested: _intent,
          ...after
        } = returned.raw;
        if (!jsonValuesEqual(before, after)) return null;
        return { stageRaw: null, pendingRaw: request.returnedRaw };
      },
      true,
    );
  }

  /**
   * One token-scoped write to a proved record and, first, its stage. Only
   * every put written and announced, with the new bytes still served,
   * records; anything else that may have written is uncertain.
   */
  private writeDriver(
    document: ProofDocument,
    frame: object,
    windowId: string,
    pendingId: string,
    token: string,
    accept: (evidence: DriverEvidence) => boolean,
    next: (
      original: PendingLandingDriverRecord,
      evidence: DriverEvidence,
    ) => {
      readonly stageRaw: string | null;
      readonly pendingRaw: string;
    } | null,
    stageless: boolean,
  ): "recorded" | "held" | "uncertain" {
    let attempted = false;
    try {
      const evidence = this.slots.read(document, frame, pendingId, token);
      if (
        evidence?.kind !== "driver" ||
        !accept(evidence) ||
        !this.driverCurrent(document, frame, windowId, evidence)
      )
        return "held";
      const gone = evidence.stageRaw === UNDELIVERED_SEND_TOMBSTONE;
      // Only a return may be written on a record whose stage is gone.
      if (gone && (!stageless || !evidence.unissued)) return "held";
      const original = gone
        ? pendingLandingStagelessDriverRecord(
            evidence.pendingRaw,
            pendingId,
            evidence.admission.accountId,
            evidence.admission.clearRevision,
          )
        : pendingLandingDriverRecord(
            evidence.pendingRaw,
            evidence.stageRaw,
            pendingId,
            evidence.admission.accountId,
            evidence.admission.clearRevision,
            evidence.unissued,
          );
      if (original?.state !== evidence.state) return "held";
      const planned = next(original, evidence);
      if (planned === null) return "held";
      const writes: {
        readonly kind: "put";
        readonly key: string;
        readonly expected: string;
        readonly value: string;
      }[] = [];
      if (planned.stageRaw !== null)
        writes.push({
          kind: "put",
          key: evidence.stageKey,
          expected: evidence.stageRaw,
          value: planned.stageRaw,
        });
      writes.push({
        kind: "put",
        key: evidence.pendingKey,
        expected: evidence.pendingRaw,
        value: planned.pendingRaw,
      });
      const notify = this.captureNotify(windowId);
      if (
        !this.driverCurrent(document, frame, windowId, evidence) ||
        this.slots.take(document, frame, pendingId, token) !== evidence ||
        !this.driverCurrent(document, frame, windowId, evidence)
      )
        return "held";
      attempted = true;
      const answer = this.sends.call(
        {
          kind: "write",
          clearRevision: evidence.admission.clearRevision,
          writes,
        },
        { windowId },
      );
      let notified = true;
      try {
        notify(answer);
      } catch {
        notified = false;
      }
      const { response } = answer;
      if (
        response.kind !== "written" ||
        response.revision !== evidence.admission.clearRevision
      )
        return response.kind === "undecided" || !notified
          ? "uncertain"
          : "held";
      const written = writes.map(
        (_, index) => response.outcomes[index] === "written",
      );
      if (!written.every(Boolean))
        return written.some(Boolean) || !notified ? "uncertain" : "held";
      const after: DriverEvidence = {
        ...evidence,
        pendingRaw: planned.pendingRaw,
        stageRaw: planned.stageRaw ?? evidence.stageRaw,
      };
      return notified && this.driverCurrent(document, frame, windowId, after)
        ? "recorded"
        : "uncertain";
    } catch {
      return attempted ? "uncertain" : "held";
    } finally {
      try {
        this.slots.take(document, frame, pendingId, token);
      } catch {
        /* Navigation invalidated this proof. */
      }
    }
  }

  private driverCurrent(
    document: ProofDocument,
    frame: object,
    windowId: string,
    evidence: DriverEvidence,
  ): boolean {
    try {
      const { admission } = evidence;
      return (
        this.sends.dispatchProofIdentity() === evidence.storeIdentity &&
        admission.windowId === windowId &&
        !document.isDestroyed() &&
        document.mainFrame === frame &&
        this.windowFor(document) === windowId &&
        this.admitted(admission) &&
        this.sends.matchesServedRecord(
          evidence.pendingKey,
          evidence.pendingRaw,
          admission.clearRevision,
        ) &&
        this.sends.matchesServedRecord(
          evidence.stageKey,
          evidence.stageRaw,
          admission.clearRevision,
        ) &&
        this.windows.stagedLandingSourceRetired(
          windowId,
          admission.accountId,
          admission.writeId,
          evidence.pendingId,
          evidence.source,
          // An unrelated window save is nearly always running when an answer
          // arrives; held here, the receipt would not be recorded.
          "busy-file",
        ) &&
        this.sends.matchesServedRecord(
          evidence.pendingKey,
          evidence.pendingRaw,
          admission.clearRevision,
        ) &&
        this.sends.matchesServedRecord(
          evidence.stageKey,
          evidence.stageRaw,
          admission.clearRevision,
        ) &&
        this.admitted(admission) &&
        !document.isDestroyed() &&
        document.mainFrame === frame &&
        this.windowFor(document) === windowId &&
        this.sends.dispatchProofIdentity() === evidence.storeIdentity
      );
    } catch {
      return false;
    }
  }

  /** Whether `removeSource` and `retireSource` can complete in this process. */
  sourceRemovalInstalled(): boolean {
    return this.windows.stagedSourceRemovalInstalled();
  }

  /** Prove the one removal caused by this admitted, still-unissued handoff. */
  async removeSource(
    document: ProofDocument,
    frame: object,
    windowId: string,
    request: PendingLandingSourceRemoveRequest,
  ): Promise<PendingLandingSourceRemoveResult> {
    if (
      document.isDestroyed() ||
      document.mainFrame !== frame ||
      this.windowFor(document) !== windowId
    )
      return { kind: "held" };
    const admission = this.admit(windowId, request);
    if (admission === null || admission.writeId !== request.writeAdmissionId)
      return { kind: "held" };
    const key = undeliveredSendRecordKey(
      UNDELIVERED_SEND_STORE_NAMES[2],
      request.pendingId,
    );
    if (key.length > 1024) return { kind: "held" };
    const read = this.sends.call({ kind: "get", key }, { windowId }).response;
    if (
      read.kind !== "value" ||
      read.revision !== admission.clearRevision ||
      read.value !== request.expectedRaw
    )
      return { kind: "held" };
    const record = pendingLandingIssueRecord(
      request.expectedRaw,
      request.pendingId,
      admission.accountId,
      admission.clearRevision,
    );
    const expected = parseLandingDraft(request.expectedSource);
    if (
      record === null ||
      expected === null ||
      !jsonValuesEqual(expected, request.expectedSource) ||
      record.landingSource.windowId !== windowId ||
      record.landingSource.draftId !== expected.id ||
      record.landingSource.ownershipEpoch !==
        (expected.ownershipEpoch ?? null) ||
      !pendingLandingIntroAdmitted(record.raw.intro, admission.accountId) ||
      pendingLandingRunExpectation(record.raw) === null
    )
      return { kind: "held" };
    const future = pendingLandingDriverRecord(
      JSON.stringify({ ...record.raw, epicConfirmed: true }),
      request.expectedStageRaw,
      request.pendingId,
      admission.accountId,
      admission.clearRevision,
      false,
    );
    if (future?.state !== "unclaimed") return { kind: "held" };
    const images = pendingLandingSourceMatch(
      record.raw,
      admission.accountId,
      expected,
      request.command,
    );
    if (images === null) return { kind: "held" };
    const roots = undeliveredSendImageHashes(
      new Map([[key, request.expectedRaw]]),
    );
    if (images.some((image) => !roots.has(image.hash))) return { kind: "held" };
    if (
      !this.admitted(admission) ||
      document.isDestroyed() ||
      document.mainFrame !== frame ||
      this.windowFor(document) !== windowId
    )
      return { kind: "held" };
    const stageKey = undeliveredSendRecordKey(
      UNDELIVERED_SEND_STORE_NAMES[1],
      `${PENDING_SEND_SURFACE_PREFIX}${request.pendingId}`,
    );
    if (
      stageKey.length > 1024 ||
      !this.sends.matchesServedRecord(
        stageKey,
        request.expectedStageRaw,
        admission.clearRevision,
      )
    )
      return { kind: "held" };
    const slot = this.slots.beginPairIfAbsent(
      document,
      frame,
      request.pendingId,
      key,
      stageKey,
    );
    if (slot === null) return { kind: "held" };
    let published = false;
    const storeIdentity = this.sends.dispatchProofIdentity();
    try {
      const current = (): boolean =>
        this.sends.dispatchProofIdentity() === storeIdentity &&
        slot.isCurrent() &&
        this.windowFor(document) === windowId &&
        this.admitted(admission) &&
        this.sends.matchesServedRecord(
          key,
          request.expectedRaw,
          admission.clearRevision,
        ) &&
        this.sends.matchesServedRecord(
          stageKey,
          request.expectedStageRaw,
          admission.clearRevision,
        ) &&
        slot.isCurrent() &&
        this.windowFor(document) === windowId &&
        this.sends.dispatchProofIdentity() === storeIdentity;
      if (
        !current() ||
        !this.sends.provePendingDispatchDurable(
          key,
          request.expectedRaw,
          stageKey,
          request.expectedStageRaw,
          admission.clearRevision,
        ) ||
        !current() ||
        !(await pendingLandingImagesReadable(
          images,
          admission.clearRevision,
          current,
          (hash) => this.images.get(hash),
        )) ||
        !current()
      )
        return { kind: "held" };
      const removed = await this.windows.removeStagedLandingDraft(
        windowId,
        admission.accountId,
        admission.writeId,
        admission.clearRevision,
        expected,
        current,
      );
      if (!current()) return { kind: "held" };
      if (!removed) {
        const destination =
          request.restoreIfKept &&
          keptDestination(future.stage, admission.accountId);
        if (destination) {
          const kept = { ...expected, returnedSandbox: destination };
          const { pendingId, expectedRaw, expectedStageRaw } = request;
          const restored = await this.windows.restoreKeptStagedDraft(
            windowId,
            admission.accountId,
            admission.clearRevision,
            expected,
            kept,
            {
              id: pendingId,
              fingerprint: refusalFingerprint(
                expectedRaw,
                expectedStageRaw,
                kept,
              ),
            },
            current,
            () => this.finishKept(admission, pendingId, expectedRaw, current),
          );
          if (restored) return { kind: "source-kept" };
        }
        return { kind: "held" };
      }
      const evidence: SourceEvidence = {
        kind: "source",
        admission,
        pendingId: request.pendingId,
        pendingKey: key,
        pendingRaw: request.expectedRaw,
        stageKey,
        stageRaw: request.expectedStageRaw,
        storeIdentity,
        source: record.landingSource,
        mirrorHostId: expected.mirrorHostId ?? null,
        retired: false,
        retiring: false,
      };
      const token = slot.publish(evidence);
      if (token === null || !current()) return { kind: "held" };
      published = true;
      return { kind: "source-removed", token };
    } catch {
      return { kind: "held" };
    } finally {
      if (!published) slot.cancel();
    }
  }

  private sourceEvidenceCurrent(
    document: ProofDocument,
    frame: object,
    windowId: string,
    token: string,
    evidence: SourceEvidence,
  ): boolean {
    try {
      const { admission } = evidence;
      return (
        this.sends.dispatchProofIdentity() === evidence.storeIdentity &&
        this.slots.read(document, frame, evidence.pendingId, token) ===
          evidence &&
        admission.windowId === windowId &&
        this.windowFor(document) === windowId &&
        this.admitted(admission) &&
        this.sends.matchesServedRecord(
          evidence.pendingKey,
          evidence.pendingRaw,
          admission.clearRevision,
        ) &&
        this.sends.matchesServedRecord(
          evidence.stageKey,
          evidence.stageRaw,
          admission.clearRevision,
        ) &&
        this.admitted(admission) &&
        this.windowFor(document) === windowId &&
        this.slots.read(document, frame, evidence.pendingId, token) ===
          evidence &&
        this.sends.dispatchProofIdentity() === evidence.storeIdentity
      );
    } catch {
      return false;
    }
  }

  sourceCurrent(
    document: ProofDocument,
    frame: object,
    windowId: string,
    pendingId: string,
    token: string,
  ): boolean {
    const evidence = this.slots.read(document, frame, pendingId, token);
    return (
      evidence?.kind === "source" &&
      this.sourceEvidenceCurrent(document, frame, windowId, token, evidence)
    );
  }

  async retireSource(
    document: ProofDocument,
    frame: object,
    windowId: string,
    request: PendingLandingSourceRetireRequest,
  ): Promise<boolean> {
    const evidence = this.slots.read(
      document,
      frame,
      request.pendingId,
      request.token,
    );
    if (evidence?.kind !== "source" || evidence.retired || evidence.retiring)
      return false;
    evidence.retiring = true;
    const current = (): boolean =>
      this.sourceEvidenceCurrent(
        document,
        frame,
        windowId,
        request.token,
        evidence,
      );
    let completed = false;
    try {
      if (
        !current() ||
        !(await this.windows.retireStagedLandingSource(
          windowId,
          evidence.admission.accountId,
          evidence.admission.writeId,
          request.pendingId,
          evidence.source,
          evidence.mirrorHostId,
          current,
        )) ||
        !current() ||
        !this.windows.stagedLandingSourceRetired(
          windowId,
          evidence.admission.accountId,
          evidence.admission.writeId,
          request.pendingId,
          evidence.source,
          "busy-file",
        ) ||
        !current()
      )
        return false;
      evidence.retired = true;
      completed = true;
      return true;
    } catch {
      return false;
    } finally {
      if (!completed)
        this.slots.take(document, frame, request.pendingId, request.token);
    }
  }

  sourceRetired(
    document: ProofDocument,
    frame: object,
    windowId: string,
    request: Extract<PendingLandingReturnSync, { kind: "source-retired" }>,
  ): boolean {
    try {
      const admission = this.admit(windowId, request);
      if (admission === null || admission.writeId !== request.writeAdmissionId)
        return false;
      const key = undeliveredSendRecordKey(
        UNDELIVERED_SEND_STORE_NAMES[2],
        request.pendingId,
      );
      const stageKey = undeliveredSendRecordKey(
        UNDELIVERED_SEND_STORE_NAMES[1],
        `${PENDING_SEND_SURFACE_PREFIX}${request.pendingId}`,
      );
      const record =
        pendingLandingIssueRecord(
          request.expectedRaw,
          request.pendingId,
          admission.accountId,
          admission.clearRevision,
        ) ??
        pendingLandingConfirmedUnclaimedRecord(
          request.expectedRaw,
          request.pendingId,
          admission.accountId,
          admission.clearRevision,
        );
      if (record === null || key.length > 1024 || stageKey.length > 1024)
        return false;
      const current = (): boolean =>
        !document.isDestroyed() &&
        document.mainFrame === frame &&
        this.windowFor(document) === windowId &&
        this.admitted(admission) &&
        this.sends.matchesServedRecord(
          key,
          request.expectedRaw,
          admission.clearRevision,
        ) &&
        this.sends.matchesServedRecord(
          stageKey,
          request.expectedStageRaw,
          admission.clearRevision,
        );
      return (
        current() &&
        this.windows.stagedLandingSourceRetired(
          windowId,
          admission.accountId,
          admission.writeId,
          request.pendingId,
          record.landingSource,
          "busy-file",
        ) &&
        current()
      );
    } catch {
      return false;
    }
  }

  async prepare(
    document: ProofDocument,
    frame: object,
    windowId: string,
    request: PendingLandingReturnRequest,
  ): Promise<{
    readonly token: string;
  } | null> {
    if (
      document.isDestroyed() ||
      document.mainFrame !== frame ||
      this.windowFor(document) !== windowId
    )
      return null;
    const admission = this.admit(windowId, request);
    if (admission === null) return null;
    const source = (() => {
      try {
        return this.source(admission, request.pendingId);
      } catch {
        return null;
      }
    })();
    if (
      source === null ||
      source.raw !== request.expectedRaw ||
      document.isDestroyed() ||
      document.mainFrame !== frame ||
      this.windowFor(document) !== windowId ||
      !this.admitted(admission)
    )
      return null;
    const slot = this.slots.begin(
      document,
      frame,
      request.pendingId,
      source.key,
    );
    if (slot === null) return null;
    let published = false;
    try {
      const sourceCurrent = (): boolean => {
        if (!slot.isCurrent() || this.windowFor(document) !== windowId)
          return false;
        const live = this.source(admission, request.pendingId);
        return (
          live !== null &&
          live.raw === source.raw &&
          slot.isCurrent() &&
          this.windowFor(document) === windowId
        );
      };
      let snapshot = this.snapshot(admission, request.pendingId);
      let inserted = false;
      if (snapshot === null) {
        const draftId = pendingSandboxRecoveryDraftId(request.pendingId);
        if (!sourceCurrent()) return null;
        if (
          this.windows.checkPendingLandingReturn(
            windowId,
            admission.accountId,
            admission.clearRevision,
            draftId,
            () => false,
          ).kind !== "absent"
        ) {
          if (
            !this.windows.pendingLandingReturnDraftExists(
              windowId,
              admission.accountId,
              admission.clearRevision,
              draftId,
            ) ||
            !sourceCurrent()
          )
            return null;
          const token = slot.publish({
            kind: "given",
            admission,
            pendingId: request.pendingId,
            raw: source.raw,
          });
          if (token === null) return null;
          published = true;
          return { token };
        }
        const proposal = pendingLandingReturnProposal(
          source.record,
          draftId,
          Date.now(),
        );
        if (proposal === null) return null;
        if (proposal.row.images.length > 0) {
          const roots = undeliveredSendImageHashes(
            new Map([[source.key, source.raw]]),
          );
          if (proposal.row.images.some((image) => !roots.has(image.hash)))
            return null;
        }
        if (
          !(await pendingLandingImagesReadable(
            proposal.row.images,
            admission.clearRevision,
            sourceCurrent,
            (hash) => this.images.get(hash),
          )) ||
          !sourceCurrent()
        )
          return null;
        if (
          !(await this.windows.insertPendingLandingReturn(
            windowId,
            admission.accountId,
            admission.clearRevision,
            proposal.draft,
            sourceCurrent,
          )) ||
          !sourceCurrent()
        )
          return null;
        inserted = true;
        snapshot = this.snapshot(admission, request.pendingId);
      }
      if (snapshot === null || snapshot.raw !== source.raw) return null;
      if (
        !inserted &&
        (!sourceCurrent() ||
          !this.windows.restorePendingLandingReturn(
            windowId,
            admission.accountId,
            admission.clearRevision,
            snapshot.ownerWindowId,
            snapshot.draft,
          ) ||
          !sourceCurrent() ||
          !this.same(admission, request.pendingId, snapshot))
      )
        return null;
      const accepted = snapshot;
      const expected = pendingLandingRunExpectation(accepted.record.raw);
      if (expected === null) return null;
      const current = (): boolean =>
        slot.isCurrent() &&
        this.windowFor(document) === windowId &&
        this.same(admission, request.pendingId, accepted) &&
        slot.isCurrent() &&
        this.windowFor(document) === windowId;
      if (!current()) return null;
      await this.preferences.ensurePendingLandingRunPick(
        admission.accountId,
        accepted.row.runSettingsKey,
        admission.clearRevision,
        current,
        expected.selection,
        expected.matches,
      );
      if (!current() || !this.settings(admission, accepted)) return null;
      if (
        !(await pendingLandingImagesReadable(
          accepted.row.images,
          admission.clearRevision,
          current,
          (hash) => this.images.get(hash),
        ))
      )
        return null;
      if (!current() || !this.settings(admission, accepted)) return null;
      const token = slot.publish({
        kind: "return",
        admission,
        snapshot: accepted,
        pendingId: request.pendingId,
      });
      if (token === null) return null;
      published = true;
      return { token };
    } catch {
      return null;
    } finally {
      if (!published) slot.cancel();
    }
  }

  finish(
    document: ProofDocument,
    frame: object,
    windowId: string,
    pendingId: string,
    token: string,
  ): PendingLandingReturnFinish {
    const current = (): boolean =>
      !document.isDestroyed() &&
      document.mainFrame === frame &&
      this.windowFor(document) === windowId;
    if (!current()) return "held";
    const proof = this.slots.take(document, frame, pendingId, token);
    if (
      proof === null ||
      (proof.kind !== "return" && proof.kind !== "given") ||
      proof.pendingId !== pendingId ||
      proof.admission.windowId !== windowId
    )
      return "held";
    const { admission } = proof;
    if (proof.kind === "given") {
      const draftId = pendingSandboxRecoveryDraftId(pendingId);
      return this.commit(
        admission,
        pendingId,
        proof.raw,
        () =>
          current() &&
          this.admitted(admission) &&
          this.source(admission, pendingId)?.raw === proof.raw &&
          this.windows.pendingLandingReturnDraftExists(
            windowId,
            admission.accountId,
            admission.clearRevision,
            draftId,
          ) &&
          current(),
      );
    }
    return this.commit(
      admission,
      pendingId,
      proof.snapshot.raw,
      () =>
        current() &&
        this.same(admission, pendingId, proof.snapshot) &&
        this.settings(admission, proof.snapshot) &&
        this.admitted(admission) &&
        current(),
    );
  }

  private commit(
    admission: Admission,
    pendingId: string,
    expected: string,
    current: () => boolean,
  ): PendingLandingReturnFinish {
    let notify: (answer: UndeliveredSendsAnswer) => void;
    try {
      notify = this.captureNotify(admission.windowId);
    } catch {
      return "held";
    }
    if (!current()) return "held";
    let answer: UndeliveredSendsAnswer;
    try {
      const key = undeliveredSendRecordKey(
        UNDELIVERED_SEND_STORE_NAMES[2],
        pendingId,
      );
      answer = this.sends.call(
        {
          kind: "write",
          clearRevision: admission.clearRevision,
          writes: [
            { kind: "put", key, expected, value: UNDELIVERED_SEND_TOMBSTONE },
          ],
        },
        { windowId: admission.windowId },
      );
    } catch {
      return "uncertain";
    }
    let notified = true;
    try {
      notify(answer);
    } catch {
      notified = false;
    }
    if (
      answer.response.kind === "written" &&
      answer.response.revision === admission.clearRevision &&
      answer.response.outcomes[0] === "written"
    )
      return notified ? "committed" : "committed-notify-failed";
    return answer.response.kind === "undecided" || !notified
      ? "uncertain"
      : "held";
  }

  invalidate(keys: readonly string[], wholeStore: boolean): void {
    this.slots.invalidate(keys, wholeStore);
  }

  cancel(
    document: ProofDocument,
    frame: object,
    pendingId: string,
    token: string,
  ): void {
    this.slots.take(document, frame, pendingId, token);
  }

  dispose(): void {
    this.slots.dispose();
  }
}
