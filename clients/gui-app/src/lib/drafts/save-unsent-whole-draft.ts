import { draftRuntimeRegistry } from "@/stores/home/draft-runtime-registry";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { readProcessHostRpcTierPlan } from "@traycer-clients/shared/host-client/host-rpc-routing";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { ContextType } from "@traycer/protocol/common/json-content-serializer";
import {
  mentionPlainTextFromAttrs,
  slashCommandLabelFromAttrs,
} from "@traycer/protocol/common/composer-plain-text";
import type { JsonContent } from "@traycer/protocol/common/registry";
import {
  draftComposerHeadSchemaV11,
  isHostPathMention,
  projectDraftRunSettingsV11,
  type DraftComposerHeadV11,
} from "@traycer/protocol/persistence/draft/schemas";
import {
  DRAFT_HEAD_DIALECT,
  DRAFT_HEAD_SCHEMA_VERSION_V11,
} from "@traycer/protocol/persistence/draft/version";
import { stringValue } from "@/lib/composer/tiptap-json-content";
import {
  currentDraftBlobOwnerId,
  type DraftBlobClient,
  invalidateDraftBlobConfirmations,
  putDraftBlobs,
  readWholeDraftBlobs,
} from "@/lib/drafts/draft-blob-transport";
import { resolvePoolTierHostClient } from "@/lib/host/binding-host-client";
import { readNegotiatedMethodVersion } from "@/lib/host/read-negotiated-method-version";
import { getAppHostClientSnapshot } from "@/lib/host/runtime";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";

import { landingDraftContentFingerprint } from "@traycer-clients/shared/landing-send-operations";
import { subscribeNegotiatedManifests } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { queryClient } from "@/lib/query-client";
import { startImageRestore } from "@/lib/composer/landing-image-store";
import { tryReserveLandingImageResidency } from "@/lib/composer/landing-image-budget";
import { appLogger, describeLogError } from "@/lib/logger";
import { persistKey } from "@/lib/persist";
import {
  recordMapStorageKey,
  recordMapStoragePrefix,
} from "@/lib/persist/keys";
import {
  emptyLandingDraftWorkspaceSnapshot,
  landingDraftImageHashes,
  useLandingDraftStore,
  type LandingDraftTab,
} from "@/stores/home/landing-draft-store";
import {
  landingDraftIsRetired,
  landingDraftMayRestore,
} from "./landing-draft-retirement";
import { z } from "zod";

function wholeDraftSaveClient() {
  if (readProcessHostRpcTierPlan().pool === null) return null;
  const client = getAppHostClientSnapshot();
  if (
    client === null ||
    !authorizesCloudCapability(useAuthStore.getState().status) ||
    !readNegotiatedMethodVersion(POOL_HOST_ID, "drafts.mutateWhole")
  )
    return null;
  return resolvePoolTierHostClient(client);
}

/** Keep the words a dead machine reference displayed, in the same position. */
function portableContent(node: JsonContent): JsonContent {
  const label = localReferenceLabel(node);
  if (label !== null) return { type: "text", text: label };
  return node.content === undefined
    ? node
    : { ...node, content: node.content.map(portableContent) };
}

function localReferenceLabel(node: JsonContent): string | null {
  const attrs = node.attrs;
  if (node.type === "fileAttachment")
    return stringValue(attrs?.fileName) ?? "File";
  if (
    node.type === "mention" &&
    (isHostPathMention(node) || attrs?.contextType === ContextType.Attachment)
  )
    return (
      stringValue(attrs?.label) ?? (mentionPlainTextFromAttrs(attrs) || "File")
    );
  return node.type === "slashCommand" && attrs?.path
    ? slashCommandLabelFromAttrs(attrs) || "/command"
    : null;
}

function wholeHeadForSend(draft: LandingDraftTab): DraftComposerHeadV11 | null {
  const runSettings = projectDraftRunSettingsV11(
    draft.settings === null
      ? null
      : { ...draft.settings, profileId: null, profileBinding: undefined },
    null,
    null,
  );
  if (runSettings.status !== "ready") return null;
  const content = portableContent(draft.content);
  const annotations = draft.wholeDraftAnnotations;
  const blobHashes = landingDraftImageHashes({ ...draft, content });
  const requestedAt = draft.lastTouchedAt;
  const head = draftComposerHeadSchemaV11.safeParse({
    dialect: DRAFT_HEAD_DIALECT,
    schemaVersion: DRAFT_HEAD_SCHEMA_VERSION_V11,
    kind: "draft",
    surfaceKind: "landing",
    lastTouchedAt: requestedAt,
    target: { epicId: null, chatId: null, blockId: null },
    hostLocal: { hostId: POOL_HOST_ID, workspace: null },
    portable: {
      content,
      selection: null,
      runSettings: runSettings.settings,
      composerMode: "chat",
      blobHashes,
      closed: true,
      annotations,
    },
  });
  return head.success ? head.data : null;
}

// A receipt belongs only to a row born whole. Opening a tab or changing its
// selection cannot republish an older copy over a save on another device.
// `at` is the time of the head that was saved or installed. A local time can
// move without a save, and only a save outranks another device's later one.
const receiptSchema = z.object({
  draftId: z.uuid(),
  owner: z.string(),
  stamp: z.string().nullable(),
  at: z.number().nullable(),
});
const receiptKey = persistKey("whole-draft-receipts");

// An unreadable receipt is neither a match nor absent: its row is not saved,
// replaced or removed until the receipt can be read again.
function receiptFor(
  draftId: string,
): z.infer<typeof receiptSchema> | null | "unreadable" {
  const raw = localStorage.getItem(recordMapStorageKey(receiptKey, draftId));
  if (raw === null) return null;
  const receipt = receiptSchema.safeParse(parseReceiptJson(raw));
  return receipt.success ? receipt.data : "unreadable";
}
function parseReceiptJson(raw: string): unknown {
  try {
    const value: unknown = JSON.parse(raw);
    return value;
  } catch {
    return null;
  }
}
function recordReceipt(
  draftId: string,
  owner: string,
  stamp: string | null,
  at: number | null,
): void {
  localStorage.setItem(
    recordMapStorageKey(receiptKey, draftId),
    JSON.stringify({ draftId, owner, stamp, at }),
  );
  checkAwaitedSave(draftId);
}

// Drafts whose local copy held unsaved changes when another device's head was
// refused, with what runs once the copy matches its last save again: an undo,
// or the save of those changes.
const awaitedSaves = new Map<string, () => void>();
let stopAwaitingSaves: (() => void) | null = null;

function checkAwaitedSave(draftId: string): void {
  const then = awaitedSaves.get(draftId);
  if (then === undefined) return;
  const row = rowFor(draftId);
  const receipt = receiptFor(draftId);
  if (
    row !== undefined &&
    (receipt === null ||
      receipt === "unreadable" ||
      receipt.stamp !== stampFor(row))
  )
    return;
  awaitedSaves.delete(draftId);
  if (awaitedSaves.size === 0) {
    stopAwaitingSaves?.();
    stopAwaitingSaves = null;
  }
  if (row !== undefined) then();
}

/**
 * Runs `then` once, when the whole draft's local copy matches its last save
 * again. Dropped if the draft goes first.
 */
export function whenWholeDraftMatchesSave(
  draftId: string,
  then: () => void,
): void {
  awaitedSaves.set(draftId, then);
  stopAwaitingSaves ??= useLandingDraftStore.subscribe(() => {
    for (const id of [...awaitedSaves.keys()]) checkAwaitedSave(id);
  });
}
function rowFor(draftId: string) {
  return useLandingDraftStore
    .getState()
    .drafts.find((row) => row.id === draftId);
}
function stampFor(row: LandingDraftTab) {
  return landingDraftContentFingerprint([
    row.content,
    row.wholeDraftAnnotations,
    row.settings,
  ]);
}

/**
 * `held`: the local copy has changes not saved yet, so the head waits until
 * the copy matches its last save again.
 */
function mayReplaceWholeDraft(
  before: LandingDraftTab | undefined,
  owner: string,
  head: DraftComposerHeadV11,
  answeredStamp: string | null,
): "replace" | "refuse" | "held" {
  if (before === undefined)
    return answeredStamp === null ? "replace" : "refuse";
  if (
    before.wholeDraftAnnotations === undefined ||
    before.wholeDraftOwnerId !== owner
  )
    return "refuse";
  const stamp = stampFor(before);
  // Only the reply to this exact edit can replace a dirty local copy.
  if (answeredStamp !== null)
    return answeredStamp === stamp && before.lastTouchedAt <= head.lastTouchedAt
      ? "replace"
      : "refuse";
  const receipt = receiptFor(before.id);
  if (receipt === "unreadable") return "refuse";
  if (receipt?.stamp !== stamp) return "held";
  return (receipt.at ?? before.lastTouchedAt) < head.lastTouchedAt
    ? "replace"
    : "refuse";
}

/**
 * `refused` is final for this head: the draft was sent or deleted here, the
 * head is not a whole landing draft, or the local copy is not one this head
 * may replace (another owner's, an ordinary draft, newer, or a receipt that
 * cannot be read).
 * `raced` is not about the head: the listing, the account or the local row
 * moved while the head was being read, so a later read may install it.
 * `held`: the local copy has unsaved changes; the head may replace it once
 * the copy matches its last save again (`whenWholeDraftMatchesSave`).
 */
type WholeDraftInstall = "installed" | "refused" | "raced" | "held";

export async function installPoolWholeDraft(input: {
  readonly poolClient: DraftBlobClient;
  readonly draftId: string;
  readonly head: DraftComposerHeadV11;
  readonly owner: string;
  readonly signal: AbortSignal;
  readonly answeredStamp: string | null;
  readonly stillCurrent: () => boolean;
}): Promise<WholeDraftInstall> {
  const { draftId, head, owner, signal, stillCurrent } = input;
  const stopped = (): WholeDraftInstall | null => {
    if (!landingDraftMayRestore(draftId)) return "refused";
    return !signal.aborted &&
      stillCurrent() &&
      owner === currentDraftBlobOwnerId() &&
      authorizesCloudCapability(useAuthStore.getState().status)
      ? null
      : "raced";
  };
  if (head.hostLocal.hostId !== POOL_HOST_ID || head.surfaceKind !== "landing")
    return "refused";
  const early = stopped();
  if (early !== null) return early;
  if (rowFor(draftId)?.wholeDraftAnnotations !== undefined)
    draftRuntimeRegistry.prepareHostDocument(draftId);
  const before = rowFor(draftId);
  const decision = mayReplaceWholeDraft(
    before,
    owner,
    head,
    input.answeredStamp,
  );
  if (decision === "refuse") return "refused";
  if (decision === "held") return "held";
  const images = await readWholeDraftBlobs({
    client: input.poolClient,
    hashes: head.portable.blobHashes,
    signal,
  });
  const afterRead = stopped();
  if (afterRead !== null) return afterRead;
  if (images === null) throw new Error("Whole draft images unavailable");
  const reservation = tryReserveLandingImageResidency(
    Array.from(images, ([hash, image]) => ({
      hash,
      bytes: image.bytes.byteLength,
    })),
  );
  if (reservation === null)
    throw new Error("Whole draft images exceed available storage");
  const restore = startImageRestore();
  try {
    // Hold the entire batch until even the slowest write settles. One failed
    // image leaves the head uninstalled and eligible for the next read.
    const stored = await Promise.allSettled(
      Array.from(images, async ([hash, image], index) => {
        const saved = await restore.putAtHash(hash, image.bytes);
        if (saved) reservation.settleStored(index, hash);
        return saved;
      }),
    );
    if (stored.some((result) => result.status === "rejected" || !result.value))
      throw new Error("Could not store whole draft image");
    const afterStore = stopped();
    if (afterStore !== null) return afterStore;
    if (before !== undefined) draftRuntimeRegistry.prepareHostDocument(draftId);
    if (rowFor(draftId) !== before) return "raced";
    return installWholeRow(draftId, head, owner, before);
  } finally {
    restore.end();
    reservation.release();
  }
}

function installWholeRow(
  draftId: string,
  head: DraftComposerHeadV11,
  owner: string,
  before: LandingDraftTab | undefined,
): WholeDraftInstall {
  const { portable } = head;
  const fields = {
    content: portable.content,
    selection: portable.selection,
    lastTouchedAt: head.lastTouchedAt,
    settings:
      portable.runSettings === null
        ? null
        : { ...portable.runSettings, profileBinding: undefined },
    wholeDraftOwnerId: owner,
    wholeDraftAnnotations: portable.annotations,
  };
  if (before !== undefined) {
    useLandingDraftStore.setState((state) => ({
      drafts: state.drafts.map((row) =>
        row === before
          ? {
              ...row,
              ...fields,
              generation: row.generation + 1,
              localContentGeneration: row.generation + 1,
            }
          : row,
      ),
    }));
    draftRuntimeRegistry.applyHostDocument(
      draftId,
      fields.content,
      fields.selection,
      true,
    );
  } else if (
    !useLandingDraftStore.getState().installLandingDraft({
      ...fields,
      id: draftId,
      workspace: emptyLandingDraftWorkspaceSnapshot(),
      closed: true,
      returnedSandbox: null,
      namedHostId: null,
      durability: "saved",
    })
  )
    return "refused";
  const installed = rowFor(draftId);
  if (installed === undefined) return "raced";
  recordReceipt(draftId, owner, stampFor(installed), head.lastTouchedAt);
  return "installed";
}

interface WholeDraftSaveResult {
  readonly outcome: "written" | "replayed" | "kept";
  readonly head: DraftComposerHeadV11;
}

async function saveUnsentWholeDraft(
  client: DraftBlobClient,
  save: { readonly draftId: string; readonly head: DraftComposerHeadV11 },
  userId: string,
  stillCurrent: () => boolean,
): Promise<WholeDraftSaveResult | null> {
  if (!stillCurrent()) return null;
  const { draftId, head } = save;
  const hashes = head.portable.blobHashes;
  return queryClient
    .getMutationCache()
    .build(queryClient, {
      mutationFn: async () => {
        const stored = new Set(
          await putDraftBlobs(POOL_HOST_ID, client, hashes, userId),
        );
        if (!stillCurrent() || hashes.some((hash) => !stored.has(hash)))
          return null;
        const receipt = await client
          .request("drafts.mutateWhole", { kind: "save", draftId, head })
          .catch((error: unknown) => {
            if (
              error instanceof HostRpcError &&
              (error.code === "CHAT_PUBLICATION_STALE_AUTHORITY" ||
                error.code === "NOT_FOUND")
            )
              invalidateDraftBlobConfirmations(POOL_HOST_ID, hashes);
            return null;
          });
        if (receipt?.kind !== "saved" || receipt.draftId !== draftId)
          return null;
        return {
          outcome: receipt.outcome,
          head: receipt.outcome === "kept" ? receipt.head : head,
        };
      },
    })
    .execute(undefined);
}

// Only a newer directory that follows a positive listing can remove a
// clean copy. An empty cache or an offline return has no such evidence.
const listedWholeDrafts = new Map<
  string,
  { owner: string; seq: number; stamp: string }
>();

export function reconcilePoolWholeDrafts(
  listed: ReadonlyMap<string, ReadonlySet<string>>,
  seq: number,
): void {
  const owner = currentDraftBlobOwnerId();
  if (
    owner === null ||
    !authorizesCloudCapability(useAuthStore.getState().status)
  )
    return;
  const store = useLandingDraftStore.getState();
  for (const row of store.drafts) {
    if (!ownedWholeDraft(row, owner)) continue;
    const prior = listedWholeDrafts.get(row.id);
    if (prior !== undefined && prior.seq >= seq) continue;
    const stamp = stampFor(row);
    if (listed.get(row.id)?.has(POOL_HOST_ID)) {
      listedWholeDrafts.set(row.id, { owner, seq, stamp });
      continue;
    }
    if (
      prior?.owner !== owner ||
      prior.stamp !== stamp ||
      draftRuntimeRegistry.workInFlight(row.id)
    )
      continue;
    const receipt = receiptFor(row.id);
    if (receipt === "unreadable" || receipt?.stamp !== stamp) continue;
    store.applyHostDelete(row.id);
    listedWholeDrafts.delete(row.id);
    localStorage.removeItem(recordMapStorageKey(receiptKey, row.id));
  }
}

function ownedWholeDraft(row: LandingDraftTab, owner: string) {
  return (
    row.wholeDraftAnnotations !== undefined &&
    row.wholeDraftOwnerId === owner &&
    landingDraftMayRestore(row.id)
  );
}

async function flushWholeDrafts(signal: AbortSignal): Promise<boolean> {
  const owner = currentDraftBlobOwnerId();
  if (owner === null || wholeDraftSaveClient() === null) return true;
  const current = () =>
    !signal.aborted &&
    owner === currentDraftBlobOwnerId() &&
    authorizesCloudCapability(useAuthStore.getState().status);
  let complete = true;
  for (const row of useLandingDraftStore.getState().drafts) {
    if (!current()) return true;
    if (!ownedWholeDraft(row, owner)) continue;
    try {
      if (!(await flushWholeDraft(row, owner, signal, current)))
        complete = false;
    } catch (error: unknown) {
      complete = false;
      appLogger.warn("[drafts] whole draft save deferred", {
        error: describeLogError(error),
      });
    }
  }
  return (await flushWholeDeletes(owner, current)) && complete;
}

async function flushWholeDraft(
  row: LandingDraftTab,
  owner: string,
  signal: AbortSignal,
  current: () => boolean,
): Promise<boolean> {
  const draftId = row.id;
  const stamp = stampFor(row);
  const prior = receiptFor(draftId);
  if (prior === "unreadable") throw new Error("Whole draft receipt unreadable");
  if (prior !== null && (prior.owner !== owner || prior.stamp === stamp))
    return true;
  const head = wholeHeadForSend(row);
  if (head === null) return true;
  // Unsettled while the save is out: a lost reply leaves the pool's copy
  // unknown, so a later flush saves whatever the row is then, a head listed
  // meanwhile is held, and a delete during the request is still owed.
  recordReceipt(draftId, owner, null, prior?.at ?? null);
  const unchanged = () =>
    current() && rowFor(draftId) === row && landingDraftMayRestore(draftId);
  const poolClient = wholeDraftSaveClient();
  if (poolClient === null) return false;
  const result = await saveUnsentWholeDraft(
    poolClient,
    { draftId, head },
    owner,
    unchanged,
  );
  // The receipt says what the pool now holds from this device: a save it
  // accepted is recorded even when the row has moved since, so a later undo
  // differs from it and is saved too.
  if (result !== null && result.outcome !== "kept")
    recordReceipt(draftId, owner, stamp, head.lastTouchedAt);
  if (!unchanged()) return true;
  if (result === null) return false;
  if (result.outcome === "kept") {
    const install = await installPoolWholeDraft({
      poolClient,
      draftId,
      head: result.head,
      owner,
      signal,
      answeredStamp: stamp,
      stillCurrent: unchanged,
    });
    return install === "installed";
  }
  return true;
}

async function flushWholeDeletes(owner: string, current: () => boolean) {
  const client = wholeDraftSaveClient();
  if (client === null) return false;
  let complete = true;
  const prefix = recordMapStoragePrefix(receiptKey);
  for (let index = localStorage.length - 1; index >= 0; index--) {
    if (!current()) break;
    const key = localStorage.key(index);
    if (!key?.startsWith(prefix)) continue;
    try {
      const receipt = receiptSchema.safeParse(
        JSON.parse(localStorage.getItem(key) ?? "null"),
      );
      if (!receipt.success || receipt.data.owner !== owner) continue;
      const { draftId } = receipt.data;
      if (
        key !== recordMapStorageKey(receiptKey, draftId) ||
        !landingDraftIsRetired(draftId)
      )
        continue;
      const result = await queryClient
        .getMutationCache()
        .build(queryClient, {
          mutationFn: async () =>
            current()
              ? client.request("drafts.mutateWhole", {
                  kind: "delete",
                  draftId,
                })
              : null,
        })
        .execute(undefined);
      if (current() && result?.kind === "deleted" && result.draftId === draftId)
        localStorage.removeItem(key);
      else complete = false;
    } catch (error: unknown) {
      complete = false;
      appLogger.warn("[drafts] whole draft deletion deferred", {
        error: describeLogError(error),
      });
    }
  }
  return complete;
}

/** A local save is independent of the pool's availability and method floor. */
export function watchWholeDrafts(): () => void {
  const scope = new AbortController();
  let edits = 0;
  let running = false;
  let retry = 0;
  let timer: number | undefined;
  const active = () => !scope.signal.aborted;
  const flush = async () => {
    if (running || scope.signal.aborted) return;
    const started = edits;
    running = true;
    let complete = false;
    try {
      complete = await flushWholeDrafts(scope.signal);
    } catch (error: unknown) {
      appLogger.warn("[drafts] whole draft sync deferred", {
        error: describeLogError(error),
      });
    } finally {
      running = false;
      if (active()) {
        if (started !== edits) schedule();
        else if (!complete && retry < 3)
          timer = window.setTimeout(() => void flush(), 2000 * 2 ** retry++);
      }
    }
  };
  function schedule() {
    edits += 1;
    retry = 0;
    window.clearTimeout(timer);
    if (!running) timer = window.setTimeout(() => void flush(), 250);
  }
  const unwatch = useLandingDraftStore.subscribe((state, previous) => {
    if (
      state.drafts !== previous.drafts &&
      (state.drafts.some((row) => row.wholeDraftAnnotations !== undefined) ||
        previous.drafts.some((row) => row.wholeDraftAnnotations !== undefined))
    )
      schedule();
  });
  const unwatchMethods = subscribeNegotiatedManifests(schedule);
  const unwatchAuth = useAuthStore.subscribe(schedule);
  window.addEventListener("online", schedule);
  schedule();
  return () => {
    scope.abort();
    listedWholeDrafts.clear();
    unwatch();
    unwatchMethods();
    unwatchAuth();
    window.removeEventListener("online", schedule);
    window.clearTimeout(timer);
  };
}
