import { createHash } from "node:crypto";
import { z } from "zod";
import { pendingLandingWakeSchema } from "@traycer-clients/shared/pending-landing-return-operations";
import {
  pendingSandboxSendActionId,
  pendingSandboxSendChatId,
  pendingSandboxSendMessageId,
} from "@traycer-clients/shared/sandboxes/pending-sandbox-send-ids";
import {
  isFieldRecord,
  type PreferenceFieldRecord,
} from "@traycer-clients/shared/preference-field-edits";
import {
  createChatRequestSchemaV15,
  type CreateChatInitialMessageV15,
} from "@traycer/protocol/host/epic/unary-schemas";
import { sniffImageMimeType } from "@/lib/attachments/image-mime-signature";
import { jsonValuesEqual } from "@/lib/json-values-equal";
import {
  pendingLandingChatCards,
  pendingLandingConfirmedUnclaimedRecord,
} from "@/lib/sandboxes/pending-landing-issue-record";
import { parseStagedTarget } from "@/lib/sandboxes/returned-sandbox-target";
import { pendingLandingIntroAdmitted } from "@/lib/sandboxes/pending-landing-marker";
import { pendingLandingTargetValid } from "@/lib/sandboxes/pending-landing-return-record";
import type { PendingLandingSourceRef } from "@/lib/sandboxes/pending-landing-source-ref";
import {
  pendingLandingCrops,
  type PendingLandingCrop,
} from "./pending-landing-content-match";

export interface PendingLandingDriverRecord {
  readonly raw: Readonly<Record<string, unknown>>;
  readonly source: PendingLandingSourceRef;
  /** `null` only for an unclaimed record whose stage is gone, proved for its return. */
  readonly stage: Readonly<Record<string, unknown>> | null;
  readonly state: "unclaimed" | "claimed";
}

const cropId = z.uuidv4();

/** Crop atoms retain both the card's hash and the canonical inline bytes. */
function preparedCropMatches(
  crop: PendingLandingCrop,
  node: unknown,
  ids: Set<string>,
): boolean {
  if (!isFieldRecord(node) || !isFieldRecord(node.attrs)) return false;
  const { id, b64content } = node.attrs;
  if (
    typeof id !== "string" ||
    !cropId.safeParse(id).success ||
    ids.has(id) ||
    typeof b64content !== "string"
  )
    return false;
  const bytes = Buffer.from(b64content, "base64");
  const mimeType = sniffImageMimeType(bytes);
  if (
    mimeType === null ||
    bytes.toString("base64") !== b64content ||
    createHash("sha256").update(bytes).digest("hex") !== crop.hash
  )
    return false;
  ids.add(id);
  return jsonValuesEqual(node, {
    type: "imageAttachment",
    attrs: {
      id,
      fileName: crop.fileName,
      mimeType,
      size: bytes.byteLength,
      b64content,
      hash: crop.hash,
    },
  });
}

/** Only the transport appends crops. Match that suffix separately from the editor tree. */
function preparedMessageMatches(
  raw: PreferenceFieldRecord,
  message: CreateChatInitialMessageV15,
): boolean {
  const cards = pendingLandingChatCards(raw.request);
  if (cards === null || !jsonValuesEqual(cards, message.browserAnnotations))
    return false;
  const crops = pendingLandingCrops(cards);
  const ids = new Set<string>();
  if (crops.length === 0)
    return preparedContentMatches(
      raw.content,
      message.content,
      message.attachmentsByHash === true,
      ids,
    );
  // Inline hashed crops force all original images down the inline path too.
  if (message.attachmentsByHash !== undefined || !isFieldRecord(raw.content))
    return false;
  const { content, ...root } = message.content;
  if (content === undefined || content.length < crops.length) return false;
  const start = content.length - crops.length;
  if (
    !crops.every((crop, i) =>
      preparedCropMatches(crop, content[start + i], ids),
    )
  )
    return false;
  const hasChildren = Object.hasOwn(raw.content, "content");
  if (!hasChildren && start !== 0) return false;
  const original = hasChildren
    ? { ...root, content: content.slice(0, start) }
    : root;
  return preparedContentMatches(raw.content, original, false, ids);
}

/** Match the exact host-prepared image representation against its source hashes. */
function preparedContentMatches(
  source: unknown,
  prepared: unknown,
  byHash: boolean,
  cropIds: ReadonlySet<string>,
): boolean {
  const representations = new Map<string, "inline" | "hash">();
  const visit = (left: unknown, right: unknown): boolean => {
    if (
      !isFieldRecord(left) ||
      !isFieldRecord(right) ||
      left.type !== right.type
    )
      return false;
    const keys = Object.keys(left);
    if (
      keys.length !== Object.keys(right).length ||
      keys.some((key) => !Object.hasOwn(right, key))
    )
      return false;
    if (left.type === "imageAttachment") {
      if (
        !isFieldRecord(left.attrs) ||
        !isFieldRecord(right.attrs) ||
        (typeof left.attrs.id === "string" && cropIds.has(left.attrs.id)) ||
        typeof left.attrs.hash !== "string" ||
        !/^[a-f0-9]{64}$/.test(left.attrs.hash) ||
        (left.attrs.b64content !== null && left.attrs.b64content !== undefined)
      )
        return false;
      const hash = left.attrs.hash;
      let representation: "inline" | "hash";
      if (typeof right.attrs.b64content === "string") {
        if (Object.hasOwn(right.attrs, "hash")) return false;
        const bytes = Buffer.from(right.attrs.b64content, "base64");
        if (
          bytes.toString("base64") !== right.attrs.b64content ||
          createHash("sha256").update(bytes).digest("hex") !== hash
        )
          return false;
        const {
          hash: _hash,
          b64content: _oldBytes,
          ...originalAttrs
        } = left.attrs;
        const { b64content: _bytes, ...inlineAttrs } = right.attrs;
        if (!jsonValuesEqual(originalAttrs, inlineAttrs)) return false;
        representation = "inline";
      } else {
        if (
          (left.attrs.byHashEligible !== true &&
            left.attrs.byHashEligible !== "true") ||
          !jsonValuesEqual(left.attrs, right.attrs)
        )
          return false;
        representation = "hash";
      }
      const previous = representations.get(hash);
      if (previous !== undefined && previous !== representation) return false;
      representations.set(hash, representation);
    }
    for (const key of keys) {
      if (left.type === "imageAttachment" && key === "attrs") continue;
      if (key === "content") {
        const leftChildren = left.content;
        const rightChildren = right.content;
        if (
          !Array.isArray(leftChildren) ||
          !Array.isArray(rightChildren) ||
          leftChildren.length !== rightChildren.length ||
          !leftChildren.every((child, index) =>
            visit(child, rightChildren[index]),
          )
        )
          return false;
      } else if (!jsonValuesEqual(left[key], right[key])) return false;
    }
    return true;
  };
  return (
    visit(source, prepared) &&
    [...representations.values()].some((value) => value === "hash") === byHash
  );
}

/**
 * A sending claim may hold either one unanswered wake or a definite wake
 * refusal. The initial claim still requires just input, status and delivery.
 */
function claimedDispatchShape(
  dispatch: Readonly<Record<string, unknown>>,
): boolean {
  const keys = Object.keys(dispatch);
  if (keys.length === 3)
    return keys.every(
      (key) => key === "input" || key === "status" || key === "delivery",
    );
  if (Object.hasOwn(dispatch, "wakeUnconfirmed"))
    return (
      keys.length === 4 &&
      dispatch.status === "sending" &&
      pendingLandingWakeSchema.safeParse(dispatch.wakeUnconfirmed).success
    );
  if (
    dispatch.blocker !== "wake" ||
    dispatch.status !== "sending" ||
    keys.length > 5
  )
    return false;
  if (
    keys.length === 5 &&
    (typeof dispatch.wakeFailureCode !== "string" ||
      dispatch.wakeFailureCode.length === 0)
  )
    return false;
  return keys.every(
    (key) =>
      key === "input" ||
      key === "status" ||
      key === "delivery" ||
      key === "blocker" ||
      (keys.length === 5 && key === "wakeFailureCode"),
  );
}

/** The optional presence, observation, Retry and Stop fields a driver adds to a record. */
function driverMetadataValid(
  value: PreferenceFieldRecord,
  stopAllowed: boolean,
): boolean {
  if (
    Object.hasOwn(value, "createdSandbox") &&
    (!isFieldRecord(value.createdSandbox) ||
      Object.keys(value.createdSandbox).length !== 2 ||
      typeof value.createdSandbox.sandboxId !== "string" ||
      value.createdSandbox.sandboxId.trim().length === 0 ||
      typeof value.createdSandbox.rowSeen !== "boolean")
  )
    return false;
  if (
    Object.hasOwn(value, "observationRequestedAt") &&
    (typeof value.observationRequestedAt !== "number" ||
      !Number.isFinite(value.observationRequestedAt))
  )
    return false;
  // The Retry a claim already took; main's retry-driver wrote it.
  if (
    Object.hasOwn(value, "retryHandledId") &&
    (typeof value.retryHandledId !== "string" ||
      value.retryHandledId.trim().length === 0)
  )
    return false;
  const stopping =
    Object.hasOwn(value, "stopRequested") ||
    Object.hasOwn(value, "stopRequestedAt") ||
    Object.hasOwn(value, "stopStage");
  return (
    !stopping ||
    (stopAllowed &&
      value.stopRequested === true &&
      typeof value.stopRequestedAt === "number" &&
      Number.isFinite(value.stopRequestedAt) &&
      isFieldRecord(value.stopStage))
  );
}

function withoutDriverMetadata(
  value: PreferenceFieldRecord,
): PreferenceFieldRecord {
  const {
    createdSandbox: _createdSandbox,
    observationRequestedAt: _observationRequestedAt,
    retryHandledId: _retryHandledId,
    stopRequested: _stopRequested,
    stopRequestedAt: _stopRequestedAt,
    stopStage: _stopStage,
    ...rest
  } = value;
  return rest;
}

/**
 * Strictly identify one marked pending send and its handed stage. Only an
 * `unissued` proof (writes that never claim) may prove an unclaimed record
 * whose stage failed; a claim never can.
 */
export function pendingLandingDriverRecord(
  text: string,
  stageText: string,
  id: string,
  accountId: string,
  clearRevision: number,
  unissued: boolean,
): PendingLandingDriverRecord | null {
  try {
    const value: unknown = JSON.parse(text);
    const stage: unknown = JSON.parse(stageText);
    if (
      !isFieldRecord(value) ||
      !isFieldRecord(stage) ||
      Object.hasOwn(stage, "retryRequest") ||
      stage.userId !== accountId ||
      stage.sendTaken !== true ||
      stage.ownerId !== null ||
      (stage.phase !== "staged" &&
        stage.phase !== "creating" &&
        stage.phase !== "handoff") ||
      (stage.failure !== null && !(unissued && isFieldRecord(stage.failure))) ||
      typeof stage.clientRequestId !== "string" ||
      stage.clientRequestId.trim().length === 0 ||
      (stage.createdHostId !== null &&
        typeof stage.createdHostId !== "string") ||
      (stage.createdSandboxId !== null &&
        typeof stage.createdSandboxId !== "string")
    )
      return null;
    const target = parseStagedTarget(stage.target);
    if (
      target === null ||
      !pendingLandingTargetValid(target) ||
      !jsonValuesEqual(target, stage.target)
    )
      return null;
    if (
      target.kind === "existing" &&
      ((stage.createdHostId !== null &&
        stage.createdHostId !== target.hostId) ||
        (stage.createdSandboxId !== null &&
          stage.createdSandboxId !== target.sandboxId) ||
        (stage.phase === "handoff" &&
          (stage.createdHostId !== target.hostId ||
            stage.createdSandboxId !== target.sandboxId)))
    )
      return null;
    // A Stop's intent: only an unissued proof (writes that never claim) sees it.
    if (!driverMetadataValid(value, unissued)) return null;
    const { dispatch, ...rest } = withoutDriverMetadata(value);
    const base = pendingLandingConfirmedUnclaimedRecord(
      JSON.stringify({ ...rest, dispatch: null }),
      id,
      accountId,
      clearRevision,
    );
    if (
      base === null ||
      !pendingLandingIntroAdmitted(value.intro, accountId) ||
      // A create's presence is recorded before the stage names it (legacy's
      // order), so an unclaimed record may hold it ahead of a creating stage.
      (isFieldRecord(value.createdSandbox) &&
        value.createdSandbox.sandboxId !== stage.createdSandboxId &&
        !(
          dispatch === null &&
          stage.createdSandboxId === null &&
          stage.phase === "creating"
        ))
    )
      return null;
    if (dispatch === null)
      return {
        raw: value,
        source: base.landingSource,
        stage,
        state: "unclaimed",
      };
    if (
      !isFieldRecord(dispatch) ||
      !claimedDispatchShape(dispatch) ||
      (dispatch.status !== "sending" && dispatch.status !== "uncertain") ||
      !isFieldRecord(dispatch.input) ||
      !isFieldRecord(dispatch.delivery) ||
      stage.phase !== "handoff" ||
      stage.failure !== null ||
      typeof stage.createdHostId !== "string" ||
      stage.createdHostId.trim().length === 0
    )
      return null;
    const parsed = createChatRequestSchemaV15.safeParse(dispatch.input);
    if (!parsed.success || !jsonValuesEqual(parsed.data, dispatch.input))
      return null;
    const input = parsed.data;
    const message = input.initialMessage;
    const delivery = dispatch.delivery;
    if (!isFieldRecord(value.settings) || !isFieldRecord(input.settings))
      return null;
    // A different resolved model needs independent catalog evidence; hold it here.
    if (!jsonValuesEqual(value.settings, input.settings)) return null;
    if (
      message === null ||
      message === undefined ||
      input.epicId !== value.epicId ||
      input.hostId !== stage.createdHostId ||
      input.parentId !== null ||
      input.title !== "" ||
      input.workspaceMode !== "folderless" ||
      input.worktreeIntent !== null ||
      input.forkSource !== undefined ||
      input.chatId !== pendingSandboxSendChatId(id) ||
      message.messageId !== pendingSandboxSendMessageId(id) ||
      message.clientActionId !== pendingSandboxSendActionId(id) ||
      message.sender.type !== "user" ||
      message.sender.userId !== accountId ||
      !jsonValuesEqual(input.settings, message.settings) ||
      (message.attachmentsByHash !== undefined &&
        message.attachmentsByHash !== true) ||
      !preparedMessageMatches(value, message) ||
      delivery.chatId !== input.chatId ||
      delivery.hostId !== input.hostId ||
      delivery.sandboxId !== (stage.createdSandboxId ?? "") ||
      typeof delivery.readySeconds !== "number" ||
      !Number.isSafeInteger(delivery.readySeconds) ||
      delivery.readySeconds < 0 ||
      Object.keys(delivery).length !== 4
    )
      return null;
    return { raw: value, source: base.landingSource, stage, state: "claimed" };
  } catch {
    return null;
  }
}

/**
 * An unclaimed marked record whose stage is gone (tombstoned), proved only
 * for its return, as legacy gives back a send whose stage was lost.
 */
export function pendingLandingStagelessDriverRecord(
  text: string,
  id: string,
  accountId: string,
  clearRevision: number,
): PendingLandingDriverRecord | null {
  try {
    const value: unknown = JSON.parse(text);
    if (!isFieldRecord(value) || value.dispatch !== null) return null;
    if (!driverMetadataValid(value, true)) return null;
    const base = pendingLandingConfirmedUnclaimedRecord(
      JSON.stringify(withoutDriverMetadata(value)),
      id,
      accountId,
      clearRevision,
    );
    if (base === null || !pendingLandingIntroAdmitted(value.intro, accountId))
      return null;
    return {
      raw: value,
      source: base.landingSource,
      stage: null,
      state: "unclaimed",
    };
  } catch {
    return null;
  }
}
