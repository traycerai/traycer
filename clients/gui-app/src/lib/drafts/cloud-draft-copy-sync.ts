import { webCryptoSha256Hex } from "@traycer-clients/shared/cloud-chat/bytes";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { isUnservedMethodCode } from "@traycer-clients/shared/host-client/host-rpc-routing";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import type { WholeDraftMutation } from "@traycer/protocol/host/drafts/contracts";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import type { ChatRunSettingsPreUltracode } from "@traycer/protocol/persistence/epic/foundation";
import type {
  DraftComposerHeadV11,
  DraftRunSettingsV11,
} from "@traycer/protocol/persistence/draft/schemas";
import type { CloudChatSummary } from "@traycer/protocol/host/epic/cloud-chat";
import { createHostCloudChatReadPort } from "@/lib/chats/cloud-chat-read-port";
import { containsPendingInlineImageNode } from "@/lib/composer/image-atoms";
import { isEmptyLandingDraftContent } from "@/lib/composer/landing-draft-empty";
import { landingDraftsReady } from "@/lib/composer/landing-image-gc";
import { getImageBytes } from "@/lib/composer/landing-image-store";
import type { HostRpcRegistry } from "@/lib/host";
import { appLogger, describeLogError } from "@/lib/logger";
import { mapWithConcurrency } from "@/lib/map-with-concurrency";
import { ownValue } from "@/lib/own-value";
import { pendingPhoneDraftWrite } from "@/lib/persist/phone-draft-commits";
import { allocateLandingDraftId } from "@/lib/persist/landing-sends-port";
import type { DraftSelection } from "@/stores/composer/composer-draft-store";
import {
  catchUpNewChatBox,
  fillNewChatBox,
  findNewChatByDraftId,
  newChatBoxHasWork,
  newChatBoxIsFree,
  savedNewChatDrafts,
} from "@/stores/epics/new-conversation-modal-store";
import { EMPTY_LANDING_DRAFT_CONTENT } from "@/stores/home/landing-draft-content";
import {
  emptyLandingDraftWorkspaceSnapshot,
  savedLandingDrafts,
  takeLaterLandingText,
  useLandingDraftStore,
} from "@/stores/home/landing-draft-store";
import {
  pendingSandboxSendArrived,
  pendingSandboxSendWithdrawalState,
  usePendingSandboxSendStore,
} from "@/stores/sandboxes/pending-sandbox-send-store";
import {
  cloudCopyVersion,
  cloudDraftCopyIsFinished,
  copiedLandingDraft,
  copiedNewChatDraft,
  copiedQueuedMessage,
  findCloudDraftCopy,
  finishCloudDraftCopy,
  newCloudDraftCopy,
  readCloudDraftCopies,
  readCloudDraftCopy,
  removeCloudDraftCopy,
  replaceCloudDraftCopy,
  reopenCloudDraftCopy,
  withCloudDraftCopy,
  withCloudDraftCopyTable,
  writeCloudDraftCopy,
  type CloudDraftCopy,
  type CopiedDraft,
  type SavedNewChatDraft,
} from "./cloud-draft-copies";
import { mintSendableComposerDraftId } from "./draft-ids";
import { recoverCloudDraftImages } from "./cloud-draft-image-recovery";
import { readWholeCloudDraft } from "./cloud-draft-reader";
import {
  invalidateDraftBlobConfirmations,
  putDraftBlobsWithProgress,
} from "./draft-blob-transport";
import { draftsCloudScopeId } from "./draft-mirror-coordinator";
import { draftMirrorRequestLifetime } from "./draft-mirror-write-lifetime";
import {
  blobHashesFromContent,
  cloudDraftHead,
  landingTarget,
  newChatTarget,
} from "./draft-write-codec";
import { landingDraftIsRetired } from "./landing-draft-retirement";

const HEAD_READ_CONCURRENCY = 8;
/** The server takes 1 MiB in one call. */
const MAX_HEAD_BYTES = 1_000_000;

/** The cloud store, for the one person it answers. */
export interface CloudDraftCopyPeer {
  readonly userId: string;
  readonly client: HostClient<HostRpcRegistry>;
  /** That person is still signed in, with the same local data. */
  readonly current: () => boolean;
  /** Ends with `current`, so that no write leaves for anybody else. */
  readonly lifetime: AbortSignal;
  /** Reads the drafts scope again, after the server said it moved. */
  readonly refreshScope: () => void;
}

/** `unserved`: this cloud has no such call, so nothing more is asked of it. */
export type CloudDraftCopyResult = "done" | "retry" | "unserved";

type Answer =
  /** `complete` unless a picture that is in this browser did not get there. */
  | { readonly kind: "written"; readonly complete: boolean }
  /** The cloud holds a later text, from another device. */
  | { readonly kind: "kept" }
  /** The copy was deleted, or a picture is not in the cloud. */
  | { readonly kind: "missing" }
  /** Nothing in it is something the cloud can hold. */
  | { readonly kind: "unsendable" }
  | { readonly kind: "failed"; readonly result: "retry" | "unserved" };

async function mutate(
  peer: CloudDraftCopyPeer,
  mutation: WholeDraftMutation,
): Promise<Answer> {
  try {
    const result = await peer.client.requestWithOptions(
      "drafts.mutateWhole",
      mutation,
      {
        idempotencyKey: null,
        responseTimeoutMs: null,
        requiredHostMethodVersion: null,
        ...draftMirrorRequestLifetime(peer.lifetime),
      },
    );
    return result.kind === "saved" && result.outcome === "kept"
      ? { kind: "kept" }
      : { kind: "written", complete: true };
  } catch (error) {
    if (error instanceof HostRpcError) {
      if (error.code === "NOT_FOUND") return { kind: "missing" };
      if (error.code === "E_INVALID_ARGUMENT") return { kind: "unsendable" };
    }
    return { kind: "failed", result: failureOf(peer, error) };
  }
}

function failureOf(
  peer: CloudDraftCopyPeer,
  error: unknown,
): "retry" | "unserved" {
  const code = error instanceof HostRpcError ? error.code : null;
  if (code !== null && isUnservedMethodCode(code)) return "unserved";
  if (code === "CHAT_PUBLICATION_STALE_AUTHORITY") peer.refreshScope();
  appLogger.warn("[cloud-draft-copies] the cloud did not answer", {
    error: describeLogError(error),
  });
  return "retry";
}

/**
 * `null` when `copy` may be saved over. "kept" when another device saved it
 * after this browser last knew it: the cloud goes by time alone, so a save now
 * would lose that text.
 */
async function savedElsewhere(
  peer: CloudDraftCopyPeer,
  copy: CloudDraftCopy,
): Promise<Answer | null> {
  const taskId = draftsCloudScopeId(POOL_HOST_ID);
  if (taskId === null) {
    peer.refreshScope();
    return { kind: "failed", result: "retry" };
  }
  try {
    const read = await readWholeCloudDraft({
      identity: { taskId, chatId: copy.copyId, ownerUserId: peer.userId },
      port: createHostCloudChatReadPort(peer.client, peer.current, undefined),
      sha256Hex: webCryptoSha256Hex,
    });
    if (read.kind === "unpublished") return null;
    if (read.kind !== "ok") return { kind: "kept" };
    const { lastTouchedAt } = read.record;
    return lastTouchedAt === copy.savedAt || copy.sentAt.includes(lastTouchedAt)
      ? null
      : { kind: "kept" };
  } catch (error) {
    return { kind: "failed", result: failureOf(peer, error) };
  }
}

function savedDrafts(userId: string): ReadonlyArray<CopiedDraft> | null {
  const landing = savedLandingDrafts(userId);
  return landing === null
    ? null
    : [
        ...landing.map(copiedLandingDraft),
        ...(savedNewChatDrafts(userId) ?? []).map(copiedNewChatDraft),
        ...queuedMessages(userId),
      ];
}

/** Read from storage: this tab can hear late that another one delivered it. */
function messageIsQueued(sendId: string): boolean {
  return pendingSandboxSendWithdrawalState(sendId) !== "gone";
}

function queuedMessages(userId: string): ReadonlyArray<CopiedDraft> {
  const { sends } = usePendingSandboxSendStore.getState();
  return readCloudDraftCopies(userId).flatMap(({ draftId, taskId }) => {
    const send = ownValue(sends, draftId);
    return send === undefined || !messageIsQueued(draftId)
      ? []
      : [copiedQueuedMessage(send, taskId)];
  });
}

function draftOf(userId: string, draftId: string): CopiedDraft | undefined {
  return savedDrafts(userId)?.find((draft) => draft.id === draftId);
}

/** A picture still being read in is only in the open draft, not in its row. */
function readsPicture(draftId: string): boolean {
  const content =
    useLandingDraftStore.getState().drafts.find(({ id }) => id === draftId)
      ?.content ?? findNewChatByDraftId(draftId)?.patch.content;
  return (
    content !== undefined &&
    content !== null &&
    containsPendingInlineImageNode(content)
  );
}

function headOf(
  draft: Pick<
    CopiedDraft,
    "taskId" | "content" | "selection" | "settings" | "closed"
  >,
  lastTouchedAt: number,
  leftOutImages: ReadonlySet<string>,
): DraftComposerHeadV11 | null {
  return cloudDraftHead({
    ...(draft.taskId === null
      ? { surfaceKind: "landing", target: landingTarget() }
      : { surfaceKind: "new-chat", target: newChatTarget(draft.taskId) }),
    lastTouchedAt,
    content: draft.content,
    selection: draft.selection,
    runSettings: draft.settings,
    closed: draft.closed,
    leftOutImages,
  });
}

/**
 * Notes the copies whose text a computer now holds or whose message arrived,
 * and moves a copy along with a draft that was given a new id.
 */
function settleCopies(
  userId: string,
  drafts: ReadonlyArray<CopiedDraft>,
): void {
  const copies = readCloudDraftCopies(userId);
  for (const copy of copies) {
    if (cloudDraftCopyIsFinished(userId, copy.copyId)) continue;
    if (pendingSandboxSendArrived(copy.draftId)) {
      finishCloudDraftCopy(userId, copy.copyId, "finished");
      continue;
    }
    const draft = drafts.find((entry) => entry.id === copy.draftId);
    if (draft !== undefined) {
      if (draft.held) finishCloudDraftCopy(userId, copy.copyId, "acknowledged");
      continue;
    }
    const fork = drafts.find((entry) => entry.supersedes === copy.draftId);
    if (
      fork !== undefined &&
      !copies.some((entry) => entry.draftId === fork.id)
    )
      writeCloudDraftCopy(userId, {
        ...copy,
        draftId: fork.id,
        savedVersion: null,
      });
  }
}

/** The drafts whose text the cloud does not have and no computer can take. */
function dueDrafts(
  userId: string,
  drafts: ReadonlyArray<CopiedDraft>,
  mayStillSave: (draft: CopiedDraft) => boolean,
): ReadonlyArray<CopiedDraft> {
  const copies = readCloudDraftCopies(userId);
  return drafts.filter((draft) => {
    const copy = copies.find((entry) => entry.draftId === draft.id);
    return (
      draft.takesCopy(copy !== undefined) &&
      (copy?.savedVersion !== cloudCopyVersion(draft) ||
        copy.sentAt.length > 0) &&
      mayStillSave(draft)
    );
  });
}

/** Whether a pass has something to save, asked before there is a connection. */
export function cloudDraftCopiesAreDue(
  userId: string,
  mayStillSave: (draft: CopiedDraft) => boolean,
): boolean {
  return dueDrafts(userId, savedDrafts(userId) ?? [], mayStillSave).length > 0;
}

/**
 * One pass: deletes the copies that are finished and, while no computer takes
 * drafts, saves the drafts that changed.
 */
export async function syncCloudDraftCopies(
  peer: CloudDraftCopyPeer,
  mayStillSave: (draft: CopiedDraft) => boolean,
): Promise<CloudDraftCopyResult> {
  const { userId } = peer;
  const drafts = savedDrafts(userId);
  if (drafts === null || !peer.current()) return "retry";
  settleCopies(userId, drafts);
  const finished = readCloudDraftCopies(userId).filter((copy) =>
    cloudDraftCopyIsFinished(userId, copy.copyId),
  );
  const results = await Promise.all([
    ...finished.map((copy) => deleteCopy(peer, copy.copyId)),
    ...dueDrafts(userId, drafts, mayStillSave).map((draft) =>
      saveDraft(peer, draft, mayStillSave),
    ),
  ]);
  // Only now: a text that goes on here is in the cloud before the one it
  // came from goes.
  results.push(
    ...(await Promise.all(
      readCloudDraftCopies(userId)
        .filter(goesOnInOwnCopy)
        .map(({ copyId }) => leaveSource(peer, copyId)),
    )),
  );
  if (results.includes("unserved")) return "unserved";
  return results.includes("retry") ? "retry" : "done";
}

/** The text read back from another browser's copy was edited and saved here. */
function goesOnInOwnCopy(copy: CloudDraftCopy): boolean {
  return (
    copy.from !== null && copy.savedAt !== null && copy.savedVersion !== null
  );
}

function leaveSource(
  peer: CloudDraftCopyPeer,
  copyId: string,
): Promise<CloudDraftCopyResult> {
  const { userId } = peer;
  return withCloudDraftCopy(copyId, async () => {
    const copy = readCloudDraftCopy(userId, copyId);
    if (!peer.current() || copy === null || !goesOnInOwnCopy(copy))
      return "done";
    const answer = await emptySource(peer, copy);
    if (answer?.kind === "failed") return answer.result;
    const now = readCloudDraftCopy(userId, copyId);
    if (peer.current() && now !== null)
      writeCloudDraftCopy(userId, { ...now, from: null });
    return "done";
  });
}

/**
 * Empties the copy another browser made. Not a delete, which the cloud does
 * whatever it holds by then: this save is one step later than the text read
 * here, and every save of that browser is two, so a text it saved meanwhile
 * stays. `null` when there is no such copy.
 */
async function emptySource(
  peer: CloudDraftCopyPeer,
  { from, taskId }: CloudDraftCopy,
): Promise<Answer | null> {
  if (from === null) return null;
  const head = headOf(
    {
      taskId,
      content: EMPTY_LANDING_DRAFT_CONTENT,
      selection: null,
      settings: null,
      closed: true,
    },
    from.savedAt + 1,
    new Set(),
  );
  return head === null
    ? { kind: "unsendable" }
    : withCloudDraftCopy(from.copyId, () =>
        mutate(peer, { kind: "save", draftId: from.copyId, head }),
      );
}

async function saveDraft(
  peer: CloudDraftCopyPeer,
  { id: draftId, taskId }: CopiedDraft,
  mayStillSave: (draft: CopiedDraft) => boolean,
): Promise<CloudDraftCopyResult> {
  const { userId } = peer;
  // The picture's arrival is a change of its own, and starts the next pass.
  if (readsPicture(draftId)) return "done";
  // Its row is behind: it may be sent already.
  if (pendingPhoneDraftWrite(draftId) !== null) return "retry";
  // The entry before the upload: a copy nobody remembers would come back as a
  // second draft.
  const copyId = await withCloudDraftCopyTable(userId, () => {
    if (!peer.current() || landingDraftIsRetired(draftId)) return null;
    const held = readCloudDraftCopies(userId).find(
      (copy) => copy.draftId === draftId,
    );
    if (held !== undefined) return held.copyId;
    const copy = newCloudDraftCopy({ draftId, taskId });
    return writeCloudDraftCopy(userId, copy) ? copy.copyId : null;
  });
  if (copyId === null) return "done";
  return withCloudDraftCopy(copyId, async () => {
    // Another tab may have saved, sent or discarded it meanwhile.
    const copy = readCloudDraftCopy(userId, copyId);
    const draft = draftOf(userId, draftId);
    if (
      !peer.current() ||
      copy === null ||
      copy.draftId !== draftId ||
      cloudDraftCopyIsFinished(userId, copyId) ||
      draft === undefined ||
      pendingPhoneDraftWrite(draftId) !== null ||
      landingDraftIsRetired(draftId) ||
      !mayStillSave(draft) ||
      !draft.takesCopy(true) ||
      (cloudCopyVersion(draft) === copy.savedVersion &&
        copy.sentAt.length === 0)
    )
      return "done";
    return sendDraft(peer, copy, draft);
  });
}

async function sendDraft(
  peer: CloudDraftCopyPeer,
  copy: CloudDraftCopy,
  draft: CopiedDraft,
): Promise<CloudDraftCopyResult> {
  const { userId } = peer;
  // Later than the text it follows, whatever this device's clock says, and
  // than an `emptySource` for that text.
  const savedAt = Math.max(
    draft.lastTouchedAt,
    Math.max(copy.savedAt ?? 0, ...copy.sentAt) + 2,
  );
  const answer =
    (await savedElsewhere(peer, copy)) ??
    (await sendWithPictures(peer, copy, draft, savedAt));
  if (!peer.current()) return "done";
  switch (answer.kind) {
    case "failed":
      return answer.result;
    case "unsendable":
      return "done";
    case "missing":
      // An id that was never saved cannot have been deleted.
      if (copy.savedAt !== null) startNewCopy(userId, copy);
      return "retry";
    case "kept":
      // What is typed here is not in the cloud's text, so both stay: that one
      // comes back from the listing as a draft of its own.
      startNewCopy(userId, copy);
      return "retry";
    case "written": {
      // Read again: the draft can have a new id by now.
      const now = readCloudDraftCopy(userId, copy.copyId);
      if (now !== null)
        writeCloudDraftCopy(userId, {
          ...now,
          savedVersion: answer.complete ? cloudCopyVersion(draft) : null,
          savedAt,
          sentAt: [],
        });
      return answer.complete ? "done" : "retry";
    }
  }
}

async function sendWithPictures(
  peer: CloudDraftCopyPeer,
  copy: CloudDraftCopy,
  draft: CopiedDraft,
  savedAt: number,
): Promise<Answer> {
  const { userId, client } = peer;
  const hashes = blobHashesFromContent(draft.content);
  const upload = async (): Promise<ReadonlySet<string>> => {
    const held = new Set(
      await putDraftBlobsWithProgress({
        hostId: POOL_HOST_ID,
        client,
        hashes,
        ownerUserId: userId,
        writeSignal: peer.lifetime,
        onProgress: null,
      }),
    );
    return new Set(hashes.filter((hash) => !held.has(hash)));
  };
  const send = (leftOutImages: ReadonlySet<string>): Promise<Answer> => {
    const head = headOf(draft, savedAt, leftOutImages);
    return head === null ||
      new Blob([JSON.stringify(head)]).size > MAX_HEAD_BYTES
      ? Promise.resolve({ kind: "unsendable" })
      : mutate(peer, { kind: "save", draftId: copy.copyId, head });
  };
  if (!peer.current()) return { kind: "failed", result: "retry" };
  await upload();
  if (!isStillDue(peer, copy.copyId, draft))
    return { kind: "failed", result: "retry" };
  const now = readCloudDraftCopy(userId, copy.copyId);
  if (
    !peer.current() ||
    now === null ||
    !writeCloudDraftCopy(userId, { ...now, sentAt: [...now.sentAt, savedAt] })
  )
    return { kind: "failed", result: "retry" };
  const answer = await send(new Set());
  if (answer.kind !== "missing" || !peer.current()) return answer;
  invalidateDraftBlobConfirmations(POOL_HOST_ID, hashes);
  const notUploaded = await upload();
  if (!isStillDue(peer, copy.copyId, draft))
    return { kind: "failed", result: "retry" };
  const second = await send(new Set());
  if (second.kind !== "missing" || notUploaded.size === 0) return second;
  // The text does not wait for a picture that is gone or cannot be uploaded.
  const without = await send(notUploaded);
  const bytes = await Promise.all(
    [...notUploaded].map((hash) => getImageBytes(hash)),
  );
  return without.kind === "written"
    ? { kind: "written", complete: bytes.every((held) => held === undefined) }
    : without;
}

/** Nobody sent, discarded or edited `draft` during an upload. */
function isStillDue(
  peer: CloudDraftCopyPeer,
  copyId: string,
  draft: CopiedDraft,
): boolean {
  const { userId } = peer;
  const latest = draftOf(userId, draft.id);
  return (
    peer.current() &&
    readCloudDraftCopy(userId, copyId) !== null &&
    !cloudDraftCopyIsFinished(userId, copyId) &&
    latest !== undefined &&
    cloudCopyVersion(latest) === cloudCopyVersion(draft)
  );
}

/** A draft that was sent, discarded or given a new copy meanwhile needs none. */
function startNewCopy(userId: string, copy: CloudDraftCopy): void {
  const now = readCloudDraftCopy(userId, copy.copyId);
  if (cloudDraftCopyIsFinished(userId, copy.copyId))
    removeCloudDraftCopy(userId, copy.copyId);
  else if (now !== null) replaceCloudDraftCopy(userId, now);
}

function deleteCopy(
  peer: CloudDraftCopyPeer,
  copyId: string,
): Promise<CloudDraftCopyResult> {
  const { userId } = peer;
  return withCloudDraftCopy(copyId, async () => {
    const copy = readCloudDraftCopy(userId, copyId);
    if (
      !peer.current() ||
      copy === null ||
      !cloudDraftCopyIsFinished(userId, copyId)
    )
      return "done";
    // Its row is behind: a sent draft would look like one typed on.
    if (pendingPhoneDraftWrite(copy.draftId) !== null) return "retry";
    const draft = draftOf(userId, copy.draftId);
    if (draft !== undefined && !landingDraftIsRetired(draft.id)) {
      const kept = await keptForNow(peer, copy, draft);
      if (kept !== null) return kept;
    }
    const source = await emptySource(peer, copy);
    if (source?.kind === "failed") return source.result;
    const answer = await mutate(peer, { kind: "delete", draftId: copyId });
    if (answer.kind === "failed") return answer.result;
    if (
      peer.current() &&
      (answer.kind === "written" || answer.kind === "missing")
    )
      removeCloudDraftCopy(userId, copyId);
    return "done";
  });
}

/**
 * Whether the copy of a draft that is still here must stay although a computer
 * acknowledged it, as the answer of this pass; `null` when it may be deleted.
 */
async function keptForNow(
  peer: CloudDraftCopyPeer,
  copy: CloudDraftCopy,
  draft: CopiedDraft,
): Promise<CloudDraftCopyResult | null> {
  // Typed on after the computer acknowledged: wait for the next one.
  if (!draft.held) {
    // An explicit finish can precede its queued row removal in another tab.
    return reopenCloudDraftCopy(peer.userId, copy.copyId) ? "done" : "retry";
  }
  // The computer may have taken the text before this browser had its
  // pictures, and then the cloud is the only place that has them.
  const pictures = copy.from?.copyId ?? copy.copyId;
  if (!(await holdsPictures(peer, pictures, draft))) return "done";
  // The computer has this browser's text, not one another device saved.
  const elsewhere = await savedElsewhere(peer, copy);
  if (!peer.current()) return "done";
  if (elsewhere === null) return null;
  if (elsewhere.kind === "failed") return elsewhere.result;
  removeCloudDraftCopy(peer.userId, copy.copyId);
  return "done";
}

async function holdsPictures(
  peer: CloudDraftCopyPeer,
  copyId: string,
  draft: CopiedDraft,
): Promise<boolean> {
  const hashes = blobHashesFromContent(draft.content);
  const missing = async (): Promise<readonly string[]> => {
    const bytes = await Promise.all(hashes.map((hash) => getImageBytes(hash)));
    return hashes.filter((_, index) => bytes[index] === undefined);
  };
  const absent = await missing();
  if (absent.length === 0) return true;
  const taskId = draftsCloudScopeId(POOL_HOST_ID);
  if (taskId === null) return false;
  await recoverCloudDraftImages({
    identity: { taskId, chatId: copyId, ownerUserId: peer.userId },
    hostId: POOL_HOST_ID,
    client: peer.client,
    hashes: absent,
  });
  return (await missing()).length === 0;
}

/** The heads already read since the page loaded, by copy id. */
const readHeads = new Map<string, string>();
/** The ones among them that are gone, or nothing for this browser. */
const uselessHeads = new Set<string>();

export function resetCloudDraftCopySyncForTests(): void {
  readHeads.clear();
  uselessHeads.clear();
}

/** Brings the drafts of a cloud listing back into this browser. */
export async function restoreCloudDraftCopies(
  peer: CloudDraftCopyPeer,
  listed: ReadonlyArray<CloudChatSummary>,
): Promise<CloudDraftCopyResult> {
  const results = await mapWithConcurrency(
    listed.filter(
      (row) =>
        row.ownerHostId === POOL_HOST_ID &&
        row.identity.ownerUserId === peer.userId &&
        row.headSha256 !== null,
    ),
    HEAD_READ_CONCURRENCY,
    (row) =>
      withCloudDraftCopy(row.identity.chatId, () =>
        restoreCopy(peer, row),
      ).catch((error: unknown): CloudDraftCopyResult => {
        appLogger.warn("[cloud-draft-copies] a draft was not brought back", {
          error: describeLogError(error),
        });
        return "retry";
      }),
  );
  return results.includes("retry") ? "retry" : "done";
}

async function restoreCopy(
  peer: CloudDraftCopyPeer,
  row: CloudChatSummary,
): Promise<CloudDraftCopyResult> {
  const { userId, client } = peer;
  const { identity, headSha256 } = row;
  const copyId = identity.chatId;
  if (savedLandingDrafts(userId) === null || !landingDraftsReady())
    return "retry";
  const before = findCloudDraftCopy(userId, copyId);
  const head = `${copyId}:${headSha256}`;
  if (uselessHeads.has(head) || textWasSentOff(userId, before)) return "done";
  if (isLetGo(before, copyId)) return "retry";
  const box = before === null ? null : waitedForBox(userId, before);
  if (
    box === null
      ? before !== null && readHeads.get(copyId) === headSha256
      : boxIsTaken(userId, box)
  )
    return "done";
  const cloud = await readCloudText(peer, row);
  if (cloud === null) {
    uselessHeads.add(head);
    return "done";
  }
  const { taskId } = cloud;
  if (taskId !== null && savedNewChatDrafts(userId) === null) return "retry";
  const taken = await withCloudDraftCopyTable(userId, () => {
    if (!peer.current()) return "retry";
    if (taskId !== null && !catchUpNewChatBox(taskId)) return "later";
    const drafts = savedDrafts(userId);
    if (drafts === null) return "retry";
    const copy = findCloudDraftCopy(userId, copyId);
    // Also when that happened while the head was read.
    if (textWasSentOff(userId, copy) || (before !== null && copy === null))
      return "later";
    const draft = drafts.find((entry) => entry.id === copy?.draftId);
    if (copy !== null && draft !== undefined)
      return takeLater(userId, copy, draft, cloud);
    const next = entryFor(copy, cloud);
    if (taskId !== null) return fillBox(userId, next, taskId, cloud);
    if (copy !== null) {
      // It has a new id, which the next pass notes.
      if (drafts.some((entry) => entry.supersedes === copy.draftId))
        return "retry";
      if (draftEndedElsewhere(copy.draftId)) return "taken";
    }
    return installCopy(userId, next, cloud) ? "taken" : "retry";
  });
  if (taken === "retry") return "retry";
  if (taken === "later") return "done";
  if (headSha256 !== null) readHeads.set(copyId, headSha256);
  // Now that a draft names them, the pictures stay in this browser. One that
  // does not arrive is asked for again when the draft is shown.
  void recoverCloudDraftImages({
    identity,
    hostId: POOL_HOST_ID,
    client,
    hashes: cloud.blobHashes,
  });
  return "done";
}

/**
 * The text of the cloud's copy `copyId` goes on in this browser's own, and the
 * next pass lets go of it. A text saved there since is a draft of its own.
 */
function isLetGo(copy: CloudDraftCopy | null, copyId: string): boolean {
  return copy !== null && copy.copyId !== copyId && goesOnInOwnCopy(copy);
}

/** The draft of `copy` was sent or discarded: its text does not come back. */
function textWasSentOff(userId: string, copy: CloudDraftCopy | null): boolean {
  return (
    copy !== null &&
    (cloudDraftCopyIsFinished(userId, copy.copyId) ||
      messageIsQueued(copy.draftId) ||
      pendingSandboxSendArrived(copy.draftId))
  );
}

/** `null` when the head is gone, not readable here, or of neither box. */
async function readCloudText(
  peer: CloudDraftCopyPeer,
  { identity }: CloudChatSummary,
): Promise<CloudText | null> {
  const read = await readWholeCloudDraft({
    identity,
    port: createHostCloudChatReadPort(peer.client, peer.current, undefined),
    sha256Hex: webCryptoSha256Hex,
  });
  if (read.kind !== "ok") return null;
  const { portable, lastTouchedAt, surfaceKind, target } = read.record;
  const taskId = surfaceKind === "new-chat" ? target.epicId : null;
  if (surfaceKind !== "landing" && taskId === null) return null;
  // Let go by the browser its text went on in (`emptySource`).
  if (isEmptyLandingDraftContent(portable.content)) return null;
  return {
    copyId: identity.chatId,
    taskId,
    content: portable.content,
    selection: portable.selection,
    settings: restoredSettings(portable.runSettings),
    lastTouchedAt,
    blobHashes: portable.blobHashes,
  };
}

/**
 * The agent pick of a cloud draft. One bound to an account this app cannot name
 * is left out: another account must not be taken for it.
 */
function restoredSettings(
  saved:
    | (ChatRunSettingsPreUltracode &
        Partial<Pick<DraftRunSettingsV11, "ultracode" | "profileBinding">>)
    | null,
): ChatRunSettings | null {
  if (saved === null) return null;
  const { profileBinding, ...settings } = saved;
  return profileBinding === undefined
    ? // As every draft read back from storage.
      { ...settings, ultracode: false }
    : null;
}

/**
 * `later`: a "new agent" box is in use, or the text was sent off. The next
 * change of the box, or its closing, starts another pass.
 */
type Taken = "taken" | "retry" | "later";

interface CloudText {
  readonly copyId: string;
  /** As in {@link CloudDraftCopy}. */
  readonly taskId: string | null;
  readonly blobHashes: readonly string[];
  readonly content: JsonContent;
  readonly selection: DraftSelection | null;
  readonly settings: ChatRunSettings | null;
  readonly lastTouchedAt: number;
}

/** The entry for a draft that holds the text `cloud`. */
function entryFor(
  copy: CloudDraftCopy | null,
  cloud: CloudText,
): CloudDraftCopy {
  const { copyId, lastTouchedAt: savedAt } = cloud;
  if (copy?.copyId === copyId) return { ...copy, savedAt, sentAt: [] };
  return {
    ...(copy ??
      newCloudDraftCopy({
        draftId: allocateLandingDraftId(),
        taskId: cloud.taskId,
      })),
    from: { copyId, savedAt },
  };
}

/** Deleted through its computer, or kept on this device alone since. */
function draftEndedElsewhere(draftId: string): boolean {
  return (
    landingDraftIsRetired(draftId) ||
    useLandingDraftStore.getState().drafts.some(({ id }) => id === draftId)
  );
}

/** The task whose box `copy` waits for, `null` when its draft is here. */
function waitedForBox(userId: string, copy: CloudDraftCopy): string | null {
  return draftOf(userId, copy.draftId) === undefined ? copy.taskId : null;
}

function boxIsTaken(userId: string, taskId: string): boolean {
  const saved = savedNewChatDrafts(userId);
  return (
    saved === null ||
    saved.some(
      ({ epicId, patch }) => epicId === taskId && newChatBoxHasWork(patch),
    ) ||
    !newChatBoxIsFree(taskId)
  );
}

/**
 * Puts a copy in the "new agent" box of its task. With other text there, its
 * entry stays without a draft: it waits until the box is free.
 */
async function fillBox(
  userId: string,
  copy: CloudDraftCopy,
  taskId: string,
  cloud: CloudText,
): Promise<Taken> {
  const entry: CloudDraftCopy = {
    ...copy,
    draftId: mintSendableComposerDraftId(),
    savedVersion: cloudCopyVersion(cloud),
  };
  if (!writeCloudDraftCopy(userId, entry)) return "retry";
  if (boxIsTaken(userId, taskId)) return "taken";
  return putInBox(userId, { ...entry, taskId }, null, cloud);
}

/** Ends when the box's row is saved, so that the next tab finds it. */
async function putInBox(
  userId: string,
  entry: CloudDraftCopy & { readonly taskId: string },
  over: SavedNewChatDraft | null,
  cloud: CloudText,
): Promise<Taken> {
  const filled = fillNewChatBox(entry.taskId, over, entry.draftId, cloud);
  if (filled === null) return "later";
  const noted = writeCloudDraftCopy(userId, {
    ...entry,
    savedVersion: cloudCopyVersion(copiedNewChatDraft(filled)),
  });
  await pendingPhoneDraftWrite(entry.draftId);
  return noted ? "taken" : "retry";
}

/** Puts a copy this browser has no draft for into the Drafts list. */
function installCopy(
  userId: string,
  copy: CloudDraftCopy,
  cloud: CloudText,
): boolean {
  const entry: CloudDraftCopy = {
    ...copy,
    draftId: allocateLandingDraftId(),
    // Known before the draft is: nobody may take it for one that was edited.
    savedVersion: cloudCopyVersion(cloud),
  };
  if (!writeCloudDraftCopy(userId, entry)) return false;
  return (
    useLandingDraftStore.getState().installLandingDraft({
      content: cloud.content,
      selection: cloud.selection,
      settings: cloud.settings,
      lastTouchedAt: cloud.lastTouchedAt,
      id: entry.draftId,
      workspace: emptyLandingDraftWorkspaceSnapshot(),
      closed: true,
      returnedSandbox: null,
      namedHostId: null,
      durability: "saved",
    }) && noteTaken(userId, entry)
  );
}

/** Takes text another device saved later, when nothing was edited here since. */
function takeLater(
  userId: string,
  copy: CloudDraftCopy,
  draft: CopiedDraft,
  cloud: CloudText,
): Taken | Promise<Taken> {
  // An unanswered save is ours, even if the person has undone it locally.
  if (copy.copyId === cloud.copyId && copy.sentAt.includes(cloud.lastTouchedAt))
    return "retry";
  const known = copy.copyId === cloud.copyId ? copy : copy.from;
  if (
    cloud.lastTouchedAt <= (known?.savedAt ?? 0) ||
    cloudCopyVersion(draft) !== copy.savedVersion
  )
    return "taken";
  const held = headOf(draft, cloud.lastTouchedAt, new Set());
  // It holds a file the cloud's text does not have: both stay.
  if (
    JSON.stringify(held?.portable.content) !== JSON.stringify(draft.content)
  ) {
    startNewCopy(userId, copy);
    return "retry";
  }
  const next = entryFor(copy, cloud);
  if (draft.taskId === null)
    return takeLaterLandingText(draft.id, cloud) && noteTaken(userId, next)
      ? "taken"
      : "retry";
  const { taskId } = draft;
  const over = savedNewChatDrafts(userId)?.find(
    (saved) => saved.epicId === taskId && saved.draftId === draft.id,
  );
  if (over === undefined) return "retry";
  const draftId = mintSendableComposerDraftId();
  return putInBox(userId, { ...next, draftId, taskId }, over, cloud);
}

/** The draft of `copy` now holds the cloud's text, under its row's version. */
function noteTaken(userId: string, copy: CloudDraftCopy): boolean {
  const draft = draftOf(userId, copy.draftId);
  return (
    draft !== undefined &&
    writeCloudDraftCopy(userId, {
      ...copy,
      savedVersion: cloudCopyVersion(draft),
    })
  );
}
