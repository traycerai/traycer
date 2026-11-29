import {
  capturePoolDraftViewer,
  poolDraftBlobClient,
  readPoolDraftScope,
  type PoolDraftViewer,
} from "./pool-draft-client";
import { useEffect, useSyncExternalStore } from "react";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { DraftDocument, DraftWrite } from "@traycer/protocol/host";
import { draftsUpsertRequestSchema } from "@traycer/protocol/host/drafts/schemas";
import { containsPendingInlineImageNode } from "@/lib/composer/image-atoms";
import { useHostDirectoryEntry } from "@/hooks/host/use-host-directory-entry";
import { getHostBindingSnapshot } from "@/lib/host/runtime";
import {
  admitsLocalPlane,
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";
import type { DraftSelection } from "@/stores/composer/composer-draft-store";
import {
  persistLandingDraftDesktopProjection,
  useLandingDraftStore,
} from "@/stores/home/landing-draft-store";
import {
  currentDraftBlobOwnerId,
  invalidateDraftBlobConfirmations,
  putDraftBlobs,
} from "./draft-blob-transport";
import {
  canEditOrdinaryDraftThroughPool,
  isDraftUpdateRequired,
} from "./draft-capability";
import {
  samePoolDraftIdentity,
  type PoolChatDraftEdit,
  type PoolDraftIdentity,
} from "./pool-draft-edit-record";
import { resolvePoolDraftHead } from "./pool-draft-read";
import { blobHashesFromContent } from "./draft-write-codec";

type EditAcknowledged = (
  identity: PoolDraftIdentity,
  draft: DraftDocument,
) => void;
type EditDeleted = (identity: PoolDraftIdentity) => void;
const writes = new Map<
  string,
  { readonly viewer: PoolDraftViewer; readonly done: Promise<void> }
>();
interface PoolEditFeedback {
  readonly refusedVersion?: string;
  readonly scopeReplaced?: boolean;
  readonly acknowledged?: {
    readonly content: JsonContent;
    readonly selection: DraftSelection | null;
    readonly revision: number;
  };
}
const feedback = new Map<string, PoolEditFeedback>();
const openEdits = new Map<string, number>();
const listeners = new Set<() => void>();

function publishFeedback(
  identity: PoolDraftIdentity,
  change: Partial<PoolEditFeedback>,
): void {
  const key = keyFor(identity);
  feedback.set(key, { ...feedback.get(key), ...change });
  for (const listener of listeners) listener();
}

useAuthStore.subscribe((next, previous) => {
  if (
    next.contextMetadata?.userId === previous.contextMetadata?.userId &&
    authorizesCloudCapability(next.status) ===
      authorizesCloudCapability(previous.status)
  )
    return;
  feedback.clear();
  for (const listener of listeners) listener();
});

function keyFor(identity: PoolDraftIdentity): string {
  return JSON.stringify([
    identity.accountId,
    identity.scopeId,
    identity.draftId,
    identity.ownerHostId,
  ]);
}

function editFor(identity: PoolDraftIdentity): PoolChatDraftEdit | undefined {
  return useLandingDraftStore
    .getState()
    .poolChatDraftEdits.find((edit) =>
      samePoolDraftIdentity(edit.identity, identity),
    );
}

function setEdit(
  identity: PoolDraftIdentity,
  edit: PoolChatDraftEdit | null,
): void {
  useLandingDraftStore.setState((state) => {
    const otherEdits = state.poolChatDraftEdits.filter(
      (entry) => !samePoolDraftIdentity(entry.identity, identity),
    );
    return {
      poolChatDraftEdits: edit === null ? otherEdits : [...otherEdits, edit],
    };
  });
}

export function parkPoolDraftEdit(
  identity: PoolDraftIdentity,
  content: JsonContent,
  selection: DraftSelection | null,
  lastSeenStamp: number,
): boolean {
  const auth = useAuthStore.getState();
  if (
    !admitsLocalPlane(auth.status) ||
    auth.contextMetadata?.userId !== identity.accountId
  )
    return false;
  const previous = editFor(identity);
  const acknowledged = feedback.get(keyFor(identity))?.acknowledged;
  setEdit(identity, {
    kind: "pool-chat-edit",
    identity,
    content,
    selection,
    stamp: Math.max(
      Date.now(),
      lastSeenStamp + 1,
      (previous?.stamp ?? 0) + 1,
      (acknowledged?.revision ?? 0) + 1,
    ),
    deleted: previous?.deleted ?? false,
  });
  return true;
}

export function markPoolDraftEditDeleted(identity: PoolDraftIdentity): void {
  const edit = editFor(identity);
  if (edit !== undefined && !edit.deleted)
    setEdit(identity, { ...edit, deleted: true });
}

function subscribeFeedback(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function usePoolDraftEdit(identity: PoolDraftIdentity) {
  const viewer = useAuthStore((state) =>
    admitsLocalPlane(state.status) ? state.contextMetadata?.userId : undefined,
  );
  const edit = useLandingDraftStore((state) =>
    viewer === identity.accountId
      ? state.poolChatDraftEdits.find((candidate) =>
          samePoolDraftIdentity(candidate.identity, identity),
        )
      : undefined,
  );
  const key = keyFor(identity);
  useEffect(() => {
    if (viewer !== identity.accountId) return;
    openEdits.set(key, (openEdits.get(key) ?? 0) + 1);
    return () => {
      const count = (openEdits.get(key) ?? 1) - 1;
      if (count > 0) {
        openEdits.set(key, count);
        return;
      }
      openEdits.delete(key);
      const receipt = feedback.get(key);
      if (receipt?.acknowledged !== undefined)
        feedback.set(key, { ...receipt, acknowledged: undefined });
    };
  }, [identity.accountId, key, viewer]);
  const ownerVersion = useHostDirectoryEntry(identity.ownerHostId)?.version;
  const receipt = useSyncExternalStore(
    subscribeFeedback,
    () =>
      viewer === identity.accountId
        ? feedback.get(keyFor(identity))
        : undefined,
    () => undefined,
  );
  const buffer = edit ?? receipt?.acknowledged;
  if (buffer === undefined) return null;
  return {
    content: buffer.content,
    selection: buffer.selection,
    deleted: edit?.deleted ?? false,
    revision: edit?.stamp ?? receipt?.acknowledged?.revision ?? 0,
    scopeReplaced: receipt?.scopeReplaced === true,
    refusedForVersion:
      ownerVersion !== undefined && receipt?.refusedVersion === ownerVersion,
  };
}

async function persistPendingEdit(): Promise<void> {
  const { poolChatDraftEdits } = useLandingDraftStore.getState();
  // Web writes the snapshot synchronously. Desktop confirms the same snapshot
  // through its per-window bridge before the cloud write can leave.
  useLandingDraftStore.setState({ poolChatDraftEdits });
  await persistLandingDraftDesktopProjection();
}

async function confirmMissing(
  viewer: PoolDraftViewer,
  identity: PoolDraftIdentity,
  deleted: EditDeleted,
): Promise<void> {
  if (
    (await readPoolDraftScope(viewer, undefined)) !== identity.scopeId ||
    !viewer.current()
  )
    return;
  markPoolDraftEditDeleted(identity);
  await persistLandingDraftDesktopProjection();
  if (viewer.current()) deleted(identity);
}

function ownerVersionFor(identity: PoolDraftIdentity): string | null {
  return (
    getHostBindingSnapshot()?.directory.findById(identity.ownerHostId)
      ?.version ?? null
  );
}

async function verifiesEditScope(
  viewer: PoolDraftViewer,
  identity: PoolDraftIdentity,
): Promise<boolean> {
  const scope = await readPoolDraftScope(viewer, undefined);
  if (scope === null || !viewer.current()) return false;
  const matches = scope === identity.scopeId;
  if ((feedback.get(keyFor(identity))?.scopeReplaced ?? false) === matches)
    publishFeedback(identity, { scopeReplaced: !matches });
  return matches;
}

interface PreparedPoolDraftEdit {
  readonly draft: DraftWrite;
  readonly uploaded: readonly string[];
  readonly ownerVersion: string;
}

async function prepareEdit(
  viewer: PoolDraftViewer,
  edit: PoolChatDraftEdit,
  deleted: EditDeleted,
): Promise<PreparedPoolDraftEdit | null> {
  const { identity } = edit;
  if (!(await verifiesEditScope(viewer, identity))) return null;
  const exact = await resolvePoolDraftHead(viewer, identity, undefined);
  if (exact === "missing") {
    await confirmMissing(viewer, identity, deleted);
    return null;
  }
  if (
    exact?.kind !== "ordinary" ||
    exact.record.surfaceKind !== "chat-composer"
  )
    return null;

  await persistPendingEdit();
  if (editFor(identity) !== edit || !viewer.current()) return null;
  const { record } = exact;
  const blobHashes = blobHashesFromContent(edit.content);
  const prior = new Set(record.portable.blobHashes);
  const uploaded = blobHashes.filter((hash) => !prior.has(hash));
  const confirmed = new Set(
    await putDraftBlobs(
      POOL_HOST_ID,
      poolDraftBlobClient(viewer),
      uploaded,
      viewer.accountId,
    ),
  );
  if (uploaded.some((hash) => !confirmed.has(hash))) return null;
  if (
    !(await verifiesEditScope(viewer, identity)) ||
    editFor(identity) !== edit
  )
    return null;
  const ownerVersion = ownerVersionFor(identity);
  if (
    ownerVersion === null ||
    !canEditOrdinaryDraftThroughPool(ownerVersion) ||
    feedback.get(keyFor(identity))?.refusedVersion === ownerVersion
  )
    return null;
  const request = draftsUpsertRequestSchema.safeParse({
    draft: {
      draftId: identity.draftId,
      kind: "chat-composer",
      target: record.target,
      lastTouchedAt: edit.stamp,
      revision: 0,
      workspace: null,
      supersedes: null,
      portable: {
        ...record.portable,
        content: edit.content,
        selection: edit.selection,
        blobHashes,
      },
    },
  });
  return request.success
    ? { draft: request.data.draft, uploaded, ownerVersion }
    : null;
}

function settleAcknowledgedEdit(
  edit: PoolChatDraftEdit,
  draft: DraftDocument,
  acknowledged: EditAcknowledged,
): void {
  const { identity } = edit;
  const current = editFor(identity);
  if (
    current === undefined ||
    current.deleted ||
    draft.kind !== "chat-composer" ||
    draft.draftId !== identity.draftId ||
    draft.ownerHostId !== identity.ownerHostId
  )
    return;
  acknowledged(identity, draft);
  if (current !== edit) return;
  if (openEdits.has(keyFor(identity))) {
    publishFeedback(identity, {
      acknowledged: {
        content: draft.portable.content,
        selection: draft.portable.selection,
        revision: Math.max(draft.lastTouchedAt, edit.stamp + 1),
      },
    });
  }
  setEdit(identity, null);
}

async function dispatchEdit(
  viewer: PoolDraftViewer,
  edit: PoolChatDraftEdit,
  acknowledged: EditAcknowledged,
  deleted: EditDeleted,
): Promise<void> {
  const { identity } = edit;
  const prepared = await prepareEdit(viewer, edit, deleted);
  if (prepared === null || !viewer.current() || editFor(identity) !== edit)
    return;
  try {
    const { draft } = await viewer.client.request("drafts.upsert", {
      draft: prepared.draft,
      scopeId: identity.scopeId,
    });
    if (await verifiesEditScope(viewer, identity))
      settleAcknowledgedEdit(edit, draft, acknowledged);
  } catch (error: unknown) {
    if (!viewer.current()) return;
    if (
      error instanceof HostRpcError &&
      error.code === "CHAT_PUBLICATION_STALE_AUTHORITY"
    ) {
      await verifiesEditScope(viewer, identity);
      return;
    }
    if (
      isDraftUpdateRequired(error) &&
      prepared.ownerVersion === ownerVersionFor(identity)
    ) {
      if (await verifiesEditScope(viewer, identity))
        publishFeedback(identity, { refusedVersion: prepared.ownerVersion });
    } else if (error instanceof HostRpcError && error.code === "NOT_FOUND") {
      invalidateDraftBlobConfirmations(POOL_HOST_ID, prepared.uploaded);
      const recheck = await resolvePoolDraftHead(viewer, identity, undefined);
      if (recheck === "missing")
        await confirmMissing(viewer, identity, deleted);
    }
  }
}

export function drainPoolDraftEdit(
  identity: PoolDraftIdentity,
  acknowledged: EditAcknowledged,
  deleted: EditDeleted,
): Promise<void> {
  const key = keyFor(identity);
  const running = writes.get(key);
  if (running !== undefined) {
    return running.viewer.current()
      ? running.done
      : running.done.then(() =>
          drainPoolDraftEdit(identity, acknowledged, deleted),
        );
  }
  const viewer = capturePoolDraftViewer(identity.accountId);
  if (viewer === null || currentDraftBlobOwnerId() !== identity.accountId)
    return Promise.resolve();
  const job = Promise.resolve()
    .then(async () => {
      for (
        let edit = editFor(identity);
        edit !== undefined;
        edit = editFor(identity)
      ) {
        if (
          edit.deleted ||
          !viewer.current() ||
          containsPendingInlineImageNode(edit.content)
        )
          return;
        // oxlint-disable-next-line react-doctor/async-await-in-loop -- Each save settles before the next edit is read and dispatched.
        await dispatchEdit(viewer, edit, acknowledged, deleted);
        if (editFor(identity) === edit) return;
      }
    })
    .catch(() => undefined)
    .finally(() => writes.delete(key));
  writes.set(key, { viewer, done: job });
  return job;
}
