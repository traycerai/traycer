import type { JsonContent } from "@traycer/protocol/common/registry";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";
import { isFieldRecord } from "./preference-field-edits";
import { z } from "zod";
import { v5 as uuidv5 } from "uuid";
import {
  authoredDraftEditSchema,
  draftTakeAddressSchema,
  draftTakeSourceSchema,
  type DraftTakeAddress,
} from "./draft-take-operations";

const idSchema = z.string().min(1).max(256);
// Negotiated on the existing desktop retirement read. An older renderer
// never asks for proofs and an older main receives its original request.
export const landingReturnSchema = z
  .strictObject({
    kind: z.literal("landing-return-v1"),
    draftId: idSchema,
    hostId: idSchema,
    storeId: z.uuid(),
    revision: z.int().nonnegative(),
    attempt: z
      .strictObject({
        revision: z.int().positive(),
        digest: z.string().regex(/^[0-9a-f]{64}$/),
      })
      .optional(),
  })
  .refine(
    (row) =>
      (row.revision > 0 || row.attempt !== undefined) &&
      (!row.attempt ||
        row.revision === 0 ||
        row.attempt.revision === row.revision + 1),
  );
export type LandingReturn = z.infer<typeof landingReturnSchema>;

const landingFingerprintSchema = z.string().min(1).max(64);
export const landingDeleteProofSchema = z.strictObject({
  // A legacy owner may upgrade. An outstanding save can leave either its
  // exact successor or the last acknowledged base on the server.
  baseRevision: z.int().positive().optional(),
  baseDigest: z.string().length(64).optional(),
  route: z.enum(["legacy", "foreign", "cloud"]).optional(),
  boundRevision: z.int().positive().optional(),
  contentDigest: z.string().length(64).optional(),
  storeId: z.uuid().nullable(),
  expectedRevision: z.int().positive().nullable(),
  operationId: z.uuid(),
  outstandingDigest: z.string().min(1).max(128).optional(),
  contentFingerprint: landingFingerprintSchema,
});
export type LandingDeleteProof = z.infer<typeof landingDeleteProofSchema>;

/** Only an unnumbered replica needs to learn a new revision from a read.
 * Otherwise the choice is limited to the versions saved with this Send. */
export function canBindLandingRevision(
  proof: LandingDeleteProof,
  revision: number,
): boolean {
  if (proof.boundRevision !== undefined) return false;
  if (proof.route === "foreign")
    return proof.expectedRevision === null && !!proof.baseDigest;
  if (proof.outstandingDigest)
    return (
      revision === proof.expectedRevision || revision === proof.baseRevision
    );
  return proof.route === "legacy" && revision === proof.expectedRevision;
}

export const sentLandingSchema = z.strictObject({
  hostId: idSchema,
  accountId: idSchema,
  landing: landingDeleteProofSchema,
});
export type SentLanding = z.infer<typeof sentLandingSchema>;

const deleteTargetSchema = z.strictObject({
  landing: landingDeleteProofSchema.optional(),
  hostId: idSchema,
  accountId: idSchema,
  retract: z.literal(true).optional(),
});

export const desktopDraftDeliverySchema = z.strictObject({
  draftId: idSchema,
  target: deleteTargetSchema,
  sourceChatId: idSchema.optional(),
  source: draftTakeSourceSchema.optional(),
  sandboxSendId: idSchema.optional(),
});

export type DesktopDraftDelivery = z.infer<typeof desktopDraftDeliverySchema>;

const chatScopeFields = {
  hostId: idSchema,
  accountId: idSchema,
  epicId: idSchema,
  chatId: idSchema,
};
export const displacedDraftRecoverySchema = z.strictObject({
  scope: z.strictObject(chatScopeFields),
  actionId: idSchema,
  complete: z.boolean(),
});
export type DisplacedDraftRecovery = z.infer<
  typeof displacedDraftRecoverySchema
>;

export function chatRecoveryDraftId(actionId: string): string {
  return uuidv5(`chat-teardown:${actionId}:recovered`, uuidv5.URL);
}

/** Replay of the same window close must name the same independent draft. */
export function closingDraftCopyId(
  windowId: string,
  draftId: string,
  editId: string | undefined,
  content: unknown,
): string {
  return uuidv5(
    canonicalJson(["closing-draft", windowId, draftId, editId, content]),
    uuidv5.URL,
  );
}

const queueEditDraftProofSchema = z.strictObject({
  messageId: idSchema,
  fingerprint: z.string().regex(/^[a-f0-9]{64}$/),
});
export type QueueEditDraftProof = z.infer<typeof queueEditDraftProofSchema>;
const queueEditDraftEvidenceSchema = queueEditDraftProofSchema.partial({
  fingerprint: true,
});
export type QueueEditDraftEvidence = z.infer<
  typeof queueEditDraftEvidenceSchema
>;

export function queueEditDraftFingerprint(canonicalContent: string): string {
  return bytesToHex(sha256(utf8ToBytes(canonicalContent)));
}

export function chatDraftSubmissionFingerprint(submission: {
  readonly content: JsonContent;
  readonly browserAnnotations: readonly unknown[];
  readonly settings: unknown;
  readonly worktreeIntent: unknown;
  readonly deliveryPolicy: string;
  readonly accountContext: unknown;
}): string {
  return queueEditDraftFingerprint(
    canonicalJson({
      ...submission,
      content: draftSubmissionContent(submission.content),
    }),
  );
}

function draftSubmissionContent(node: JsonContent): JsonContent {
  if (node.type === "imageAttachment" && node.attrs !== undefined) {
    const { b64content, byHashEligible: _transport, ...attrs } = node.attrs;
    if (typeof b64content === "string") {
      try {
        const bytes = Uint8Array.from(atob(b64content), (byte) =>
          byte.charCodeAt(0),
        );
        return {
          ...node,
          attrs: { ...attrs, hash: bytesToHex(sha256(bytes)) },
        };
      } catch {
        return node;
      }
    }
    if (typeof attrs.hash === "string") return { ...node, attrs };
  }
  return node.content === undefined
    ? node
    : { ...node, content: node.content.map(draftSubmissionContent) };
}

export const chatDraftSendSchema = z.strictObject({
  ...chatScopeFields,
  /** The edit action ID when queueEdit is set, otherwise the new message ID. */
  messageId: idSchema,
  clientActionId: idSchema.optional(),
  retriesActionId: idSchema.optional(),
  submissionFingerprint: queueEditDraftProofSchema.shape.fingerprint.optional(),
  /** Permitted downgraded wire submission (Focused steer -> after_turn when the session lacks steering). */
  fallbackSubmissionFingerprint:
    queueEditDraftProofSchema.shape.fingerprint.optional(),
  queueEdit: z.literal(true).optional(),
  queueEditProof: queueEditDraftEvidenceSchema.optional(),
  sandboxReservation: idSchema.optional(),
  drafts: z.array(desktopDraftDeliverySchema),
});
export type ChatDraftSend = z.infer<typeof chatDraftSendSchema>;
export type ChatDraftSendScope = Pick<
  ChatDraftSend,
  keyof typeof chatScopeFields
>;

/**
 * The slot a programmatic restore observed before it merged into it: the row
 * it read, by id and edit, or no row.
 */
const draftRestoreExpectationSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("row"),
    draftId: idSchema,
    editId: idSchema.nullable(),
    replaceDeleted: z.literal(true).optional(),
  }),
  z.strictObject({ kind: z.literal("empty") }),
]);
export type DraftRestoreExpectation = z.infer<
  typeof draftRestoreExpectationSchema
>;

/**
 * What a restore claims: one prompt of one chat, restored once on this
 * device. A `message-delivery` restore owes the host an acknowledgement, and
 * a `refused-send` or `handoff-follow-ups` restore owes its handoff the
 * release of what it wrote; a `setup-interruption` restore owes nothing.
 */
export const chatDraftRestoreClaimSchema = z.strictObject({
  ...chatScopeFields,
  kind: z.enum([
    "message-delivery",
    "setup-interruption",
    "refused-send",
    "handoff-follow-ups",
  ]),
  id: idSchema,
});
export type ChatDraftRestoreClaim = z.infer<typeof chatDraftRestoreClaimSchema>;

/** A restore with this prefix consumes the matching chat send in the same write. */
export const UNSENT_EDIT_PREFIX = "unsent:";

export function sameChatDraftRestoreClaim(
  left: ChatDraftRestoreClaim,
  right: ChatDraftRestoreClaim,
): boolean {
  return (
    left.accountId === right.accountId &&
    left.hostId === right.hostId &&
    left.epicId === right.epicId &&
    left.chatId === right.chatId &&
    left.kind === right.kind &&
    left.id === right.id
  );
}

/** Time allowed for an outstanding create or an edit from an earlier process. */
export const HELD_LANDING_SEND_DEADLINE_MS = 90_000;

export interface ChatDraftTakeProjection {
  readonly scope: ChatDraftSendScope;
  readonly actionId: string;
  readonly messageId: string;
  readonly submitted: string;
  readonly returned: boolean;
  readonly resumed: boolean;
  readonly initialCreate: boolean;
  readonly queueEdit: boolean;
  readonly queueEditProof: QueueEditDraftEvidence | undefined;
  readonly resumedRecoveryReadyAt: number;
  readonly clearRevision: number;
}

export interface LandingSiblingRecovery {
  /** The saved copy has since left this window or changed independently. */
  readonly displaced?: true;
  readonly successorId: string;
  readonly savedFingerprint: string;
  readonly savedEditId: string | null;
  readonly kept: boolean;
}

/** Compare the source row, with image hashes and the chosen destination,
 * independently of the window, selection, and publication bookkeeping. */
export function closingDraftContent(row: unknown) {
  if (!isFieldRecord(row))
    throw new Error("Expected a projected landing draft");
  const {
    id: _id,
    ownershipEpoch: _epoch,
    mirrorHostId: _host,
    closedOnThisDevice: _here,
    closed: _closed,
    lastTouchedAt: _time,
    selection: _caret,
    localContentEditId: _editId,
    localContentEdit: _dirty,
    retainedEdit: _retained,
    authoredDigest: _digest,
    keptSource: _source,
    returnedMirror: _mirror,
    keepSubmittedContent: _returned,
    workspaceSeedPending: _seed,
    // A fresh host mirror lacks the window's computer hold and how it was chosen.
    heldComputerId: _heldComputer,
    computerChoice: _choice,
    sendDuringEdit: _send,
    ...projected
  } = row;
  const fields: Record<string, unknown> = { ...projected };
  if (isFieldRecord(fields.returnedSandbox)) {
    const {
      createTaskId: _task,
      createAccount: _account,
      ...destination
    } = fields.returnedSandbox;
    fields.returnedSandbox = { ...destination, clientRequestId: null };
  }
  const device = fields.deviceOnly;
  if (isFieldRecord(device) && isFieldRecord(device.intro)) {
    const { openedAt: _opened, ...intro } = device.intro;
    fields.deviceOnly = { ...device, intro };
  }
  return fields;
}

export function landingSiblingFingerprint(row: unknown): string {
  const fields = closingDraftContent(row);
  // A copy makes the source's implicit settings key explicit.
  if (isFieldRecord(row)) fields.runSettingsKey ??= row.id;
  return bytesToHex(sha256(utf8ToBytes(canonicalJson(fields))));
}

/** Captured at Start dispatch. A move or rollback changes the owning incarnation. */
const confirmedLandingDraftSourceSchema = z.strictObject({
  sentLanding: sentLandingSchema.optional(),
  kind: z.enum(["row", "after-clear"]),
  submittedFingerprint: landingFingerprintSchema.optional(),
  ownershipEpoch: idSchema.nullable(),
  writeAdmissionId: z.number().int().positive(),
  clearRevision: z.number().int().nonnegative(),
});
export type ConfirmedLandingDraftSource = z.infer<
  typeof confirmedLandingDraftSourceSchema
>;

export const landingSendsRequestSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("landing-sibling"), draftId: idSchema }),
  z.strictObject({ kind: z.literal("list") }),
  z.strictObject({
    kind: z.literal("pending-composer-saves"),
    accountId: idSchema,
    address: draftTakeAddressSchema,
    draftId: idSchema,
  }),
  z.strictObject({
    kind: z.literal("claim-composer-save"),
    hostId: idSchema,
    revision: z.number().int().nonnegative(),
    cloud: z.boolean(),
    attempt: idSchema,
    release: z.boolean(),
    acceptedRevision: z.number().int().positive().nullable(),
    accountId: idSchema,
    address: draftTakeAddressSchema,
    draftId: idSchema,
    editId: idSchema.nullable(),
  }),
  z.strictObject({
    kind: z.literal("author-draft"),
    edit: authoredDraftEditSchema,
    accountId: idSchema,
  }),
  z.strictObject({
    kind: z.literal("restore-draft"),
    edit: authoredDraftEditSchema,
    accountId: idSchema,
    expected: draftRestoreExpectationSchema,
    /** Claimed durably with the saved row, once across every window. */
    claim: chatDraftRestoreClaimSchema.optional(),
  }),
  z.strictObject({
    kind: z.literal("read-claimed-draft"),
    claim: chatDraftRestoreClaimSchema,
  }),
  z.strictObject({
    kind: z.literal("acknowledge-draft-restore"),
    claim: chatDraftRestoreClaimSchema,
  }),
  z.strictObject({
    kind: z.literal("read-chat-draft-return"),
    scope: z.strictObject(chatScopeFields),
    messageId: idSchema,
    /** The send is a queue edit's, named by its action id. */
    queueEdit: z.literal(true).optional(),
    clientActionId: idSchema.optional(),
    /** Where the window last heard the draft went back, kept past the send. */
    returnedTo: z
      .strictObject({ address: draftTakeAddressSchema, draftId: idSchema })
      .optional(),
  }),
  z.strictObject({
    kind: z.literal("release-draft-slot"),
    expectedEditId: idSchema.optional(),
    expectedHostRevision: z.number().int().nonnegative().optional(),
    address: draftTakeAddressSchema,
    draftId: idSchema,
    clearRevision: z.number().int().nonnegative(),
    accountId: idSchema,
  }),
  z.strictObject({
    kind: z.literal("track-chat-draft-send"),
    send: chatDraftSendSchema,
  }),
  z.strictObject({
    kind: z.literal("confirm-chat-draft-sends"),
    scope: z.strictObject(chatScopeFields),
    messageIds: z.array(idSchema),
    queueEdit: z.literal(true).optional(),
  }),
  z.strictObject({
    kind: z.literal("refuse-chat-draft-send"),
    scope: z.strictObject(chatScopeFields),
    messageId: idSchema,
    clientActionId: idSchema.optional(),
    fromChat: z.literal(true).optional(),
    queueEdit: z.literal(true).optional(),
    savedHandBack: z.literal(true).optional(),
  }),
  z.strictObject({
    kind: z.literal("prepare-chat-image-retry"),
    scope: z.strictObject(chatScopeFields),
    messageId: idSchema,
    clientActionId: idSchema,
  }),
  z.strictObject({
    kind: z.literal("read-chat-draft-takes"),
    accountId: idSchema,
  }),
  z.strictObject({
    kind: z.literal("read-displaced-chat-drafts"),
    scope: z.strictObject(chatScopeFields),
  }),
  z.strictObject({
    kind: z.literal("queue-edit-proof-targets"),
    scope: z.strictObject(chatScopeFields),
  }),
  z.strictObject({
    kind: z.literal("finish-displaced-draft-return"),
    scope: z.strictObject(chatScopeFields),
    actionId: idSchema,
  }),
  z.strictObject({
    kind: z.literal("prepare-sandbox-draft-return"),
    sandboxSendId: idSchema,
    accountId: idSchema,
    address: draftTakeAddressSchema.nullable(),
  }),
  z.strictObject({
    kind: z.literal("finish-sandbox-draft-return"),
    sandboxSendId: idSchema,
    accountId: idSchema,
  }),
  z.strictObject({
    kind: z.literal("observe-queue-edit-drafts"),
    scope: z.strictObject(chatScopeFields),
    proofs: z.array(queueEditDraftProofSchema),
  }),
  z.strictObject({ kind: z.literal("retirement-view") }),
  z.strictObject({ kind: z.literal("allocate-draft") }),
  z.strictObject({
    kind: z.literal("retire-draft"),
    draftId: idSchema,
    clearRevision: z.number().int().nonnegative(),
    deleteTarget: deleteTargetSchema.nullable(),
    hostDeleted: z.boolean(),
    legacy: z.strictObject({ confirmedAt: z.number().nullable() }).optional(),
    /** A confirmed delivery can finish across a device Clear. */
    hostDelivered: z.literal(true).optional(),
    /** Account that submitted a confirmed Start send. */
    confirmedAccountId: idSchema.optional(),
    confirmedSource: confirmedLandingDraftSourceSchema.optional(),
  }),
  z.strictObject({
    kind: z.literal("check-drafts"),
    includeReturns: z.literal("landing-return-v1").optional(),
    draftIds: z
      .array(z.string())
      .transform((ids) => ids.filter((id) => idSchema.safeParse(id).success)),
  }),
  z.strictObject({
    kind: z.literal("check-draft"),
    includeReturns: z.literal("landing-return-v1").optional(),
    draftId: idSchema,
    writingTo: deleteTargetSchema.optional(),
  }),
  z.strictObject({
    kind: z.literal("check-recovery-draft"),
    draftId: idSchema,
    fingerprint: landingFingerprintSchema,
  }),
  /**
   * Main holds every write this window made before it heard of the
   * deliveries up to `revision`.
   */
  z.strictObject({
    kind: z.literal("ack"),
    revision: z.number().int().nonnegative(),
    takenDraftIds: z.array(idSchema).optional(),
  }),
  /** Bind a legacy delivery to the owner that offered back its draft. */
  z.strictObject({
    kind: z.literal("resolve-delete-target"),
    bind: z
      .strictObject({ operationId: z.uuid(), revision: z.int().positive() })
      .optional(),
    draftId: idSchema,
    hostId: idSchema,
    accountId: idSchema,
  }),
  /** The owning host confirmed the row deleted or absent. */
  z.strictObject({
    kind: z.literal("observe-taken-draft"),
    draftId: idSchema,
    hostId: idSchema,
    accountId: idSchema,
    hostRevision: z.number().int().positive(),
  }),
  z.strictObject({
    kind: z.literal("confirm-delete"),
    landing: landingDeleteProofSchema.optional(),
    draftId: idSchema,
    hostId: idSchema,
    accountId: idSchema,
    revision: z.number().int().positive(),
    retract: z.literal(true).optional(),
  }),
]);

export type LandingSendsRequest = z.infer<typeof landingSendsRequestSchema>;

/** A draft delivery main still keeps evidence of. */
export interface LandingDelivery {
  /** Retain the submitted version even when cleanup has settled. */
  readonly keptEdits?: readonly {
    readonly successorId: string;
    readonly digest: string;
    readonly retired: boolean;
  }[];
  readonly sentLanding?: SentLanding;
  readonly draftId: string;
  readonly revision: number;
  /** Null until the draft owner is known, or after confirmation. */
  readonly deleteTarget: LandingDraftDeleteTarget | null;
  /** Every live window has drained its writes for the delivered id. */
  readonly final: boolean;
  /** The draft was removed when the send took custody. */
  readonly taken?: true;
}

export interface LandingDraftDeleteTarget {
  readonly landing?: LandingDeleteProof | undefined;
  readonly hostId: string;
  readonly accountId: string;
  /** Retract a superseded cloud row when its owner is unknown. */
  readonly retract?: true | undefined;
}

/** What every window hears after each change. */
export interface LandingSendsView {
  /** Changes when main’s chat draft takes or recoverable prompts change. */
  readonly displacedDraftRevision?: number;
  /** An unreadable import index holds older deliveries. */
  readonly coverage: "complete" | "fresh-only";
  /** IDs retained after host deletion to fence stale account-directory heads. */
  readonly retiredDraftIds: readonly string[];
  /** Rises with each delivery; a window acknowledges up to it. */
  readonly deliveryRevision: number;
  readonly deliveries: readonly LandingDelivery[];
}

/** A presentation snapshot, ordered for the lifetime of this main process. */
export interface LandingDraftRetirementSnapshot {
  readonly revision: number;
  /** Null holds existing IDs while the retirement ledger is unread. */
  readonly retiredIds: readonly string[] | null;
  /** The revision that started the current unread period. */
  readonly heldSinceRevision?: number;
  /** Main-allocated IDs that can be used during this hold, across windows. */
  readonly freshIds?: readonly string[];
  /** IDs whose retirement is known but has yet to be saved. */
  readonly pendingIds?: readonly string[];
}

/** Where main put a refused send's draft back: the slot and its id there. */
export interface ChatDraftReturnDestination {
  readonly address: DraftTakeAddress;
  readonly draftId: string;
}

export interface PendingComposerSave {
  readonly revision: number;
  readonly hostId: string;
  readonly cloud: boolean;
  readonly content: unknown;
}
export type LandingSendsResponse =
  | {
      readonly kind: "landing-sibling";
      readonly recovery: LandingSiblingRecovery | null;
    }
  | {
      readonly kind: "pending-composer-saves";
      readonly saves: readonly PendingComposerSave[];
      readonly row: string | null;
    }
  | {
      readonly kind: "composer-save";
      readonly result: "claimed" | "busy" | "stale";
    }
  | {
      readonly kind: "draft-authored";
      readonly draftId: string;
      readonly saving?: unknown;
      readonly joined?: string | undefined;
    }
  | {
      readonly kind: "draft-restored";
      readonly draftId: string;
      readonly editId: string;
    }
  /** A later edit of the row the restore observed; `row` is that row now. */
  | {
      readonly kind: "draft-restore-conflict";
      readonly draftId: string;
      readonly editId: string | null;
      readonly row: string;
    }
  /**
   * A restore of the same claim was saved already; nothing was written.
   * `acknowledged` is false while the host has not been told it landed.
   */
  | {
      readonly kind: "draft-restore-claimed";
      readonly acknowledged: boolean;
      readonly restored?: { readonly draftId: string; readonly editId: string };
    }
  | { readonly kind: "claimed-draft-taken" }
  | { readonly kind: "draft-take-waiting" }
  | {
      readonly kind: "claimed-draft";
      readonly acknowledged: boolean;
      readonly restoredEditId: string;
      readonly draftId: string;
      readonly row: string;
    }
  | {
      readonly kind: "chat-draft-takes";
      readonly takes: readonly ChatDraftTakeProjection[];
    }
  /**
   * Where a refused send's draft stands now: still `held`, or settled since.
   * `gone` when main no longer tracks the send. `holdsReturn` says whether
   * the slot it went back to still holds that draft.
   */
  | {
      readonly kind: "chat-draft-return";
      readonly returned:
        | "slot"
        | "displaced"
        | "saved"
        | "cleared"
        | "held"
        | "gone";
      readonly returnedTo: ChatDraftReturnDestination | null;
      readonly holdsReturn: boolean;
    }
  | { readonly kind: "chat-draft-send-tracked" }
  | {
      readonly kind: "displaced-chat-drafts";
      readonly drafts: readonly {
        readonly actionId: string;
        readonly submitted: string;
      }[];
    }
  | {
      readonly kind: "chat-draft-send-settled";
      readonly returned?: "slot" | "displaced" | "saved" | "cleared" | "held";
      readonly returnedTo?: ChatDraftReturnDestination;
    }
  | {
      readonly kind: "queue-edit-proof-targets";
      readonly messageIds: readonly string[];
    }
  | {
      readonly kind: "draft-allocated";
      readonly draftId: string;
      readonly heldRevision: number | null;
    }
  | {
      readonly kind: "retirement-view";
      readonly landingReturns?: "landing-return-v1";
      readonly snapshot: LandingDraftRetirementSnapshot;
      /** Absent when the dev renderer reloads against an older main. */
      readonly deliveries?: LandingSendsView | null;
    }
  | {
      readonly kind: "drafts-checked";
      readonly returns?: readonly LandingReturn[];
      readonly allowedIds: readonly string[];
    }
  | {
      readonly kind: "draft-checked";
      readonly returns?: readonly LandingReturn[];
      readonly delivered: boolean;
    }
  | { readonly kind: "recovery-draft-checked"; readonly saved: boolean }
  | {
      readonly kind:
        | "listed"
        | "stale"
        | "acknowledged"
        | "draft-retired"
        | "delete-confirmed"
        | "delete-target-resolved";
      readonly view: LandingSendsView;
    }
  /** Nothing was saved; the same request may be sent again. */
  | { readonly kind: "unavailable"; readonly reason: string };

/**
 * A fingerprint of a landing draft's content as main holds it (hash-only
 * editor JSON): equal for equal JSON whatever its key order.
 */
export function landingDraftContentFingerprint(content: unknown): string {
  const text = canonicalJson(content);
  // Two FNV-1a passes with different offsets: 64 bits, enough to tell one
  // version of a draft from another.
  let first = 0x811c9dc5;
  let second = 0x01000193 ^ 0x5bd1e995;
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    first = Math.imul(first ^ code, 0x01000193) >>> 0;
    second = Math.imul(second ^ code, 0x01000193) >>> 0;
  }
  return `${first.toString(16).padStart(8, "0")}${second
    .toString(16)
    .padStart(8, "0")}:${text.length.toString(16)}`;
}

export function parseMirroredDraftRow(
  serialized: unknown,
): Record<string, unknown> | null {
  if (typeof serialized !== "string") return null;
  try {
    const row: unknown = JSON.parse(serialized);
    return isFieldRecord(row) ? row : null;
  } catch {
    return null;
  }
}

/** Compare a renderer payload with a desktop copy carrying a draft edit ID. */
export function serializeUnstampedMirroredDraft(raw: unknown): string | null {
  const row = parseMirroredDraftRow(raw);
  if (row === null) return null;
  const { draftEditId: _edit, ...draft } = row;
  return JSON.stringify(draft);
}

function canonicalJson(value: unknown): string {
  if (value === null || value === undefined) return "null";
  if (typeof value === "number")
    return Number.isFinite(value) ? JSON.stringify(value) : "null";
  if (typeof value === "string" || typeof value === "boolean")
    return JSON.stringify(value);
  if (Array.isArray(value))
    return `[${value
      .filter((entry) => entry !== undefined)
      .map(canonicalJson)
      .join(",")}]`;
  if (typeof value === "object") {
    const entries = Object.entries(value)
      .filter(([, entry]) => entry !== undefined)
      .sort(([a], [b]) => compareKeys(a, b))
      .map(([key, entry]) => `${JSON.stringify(key)}:${canonicalJson(entry)}`);
    return `{${entries.join(",")}}`;
  }
  return "null";
}

/** Code-unit order: the same in every process, whatever its locale. */
function compareKeys(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}
