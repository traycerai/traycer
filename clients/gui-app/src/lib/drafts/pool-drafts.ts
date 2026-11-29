import {
  capturePoolDraftViewer,
  readPoolDraftScope,
  type PoolDraftViewer,
} from "./pool-draft-client";
import { useCallback, useEffect, useMemo, useSyncExternalStore } from "react";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import {
  hasReadyRemoteSession,
  subscribeRemoteSessionReadiness,
} from "@traycer-clients/shared/host-transport/remote/active-remote-sessions";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { DraftDocument } from "@traycer/protocol/host";
import type { DraftSelection } from "@/stores/composer/composer-draft-store";
import {
  applyWholeDraftHostTombstone,
  persistLandingDraftDesktopProjection,
  useLandingDraftStore,
} from "@/stores/home/landing-draft-store";
import { isEmptyLandingDraftContent } from "@/lib/composer/landing-draft-empty";
import { forgetBlobUnsupportedHost } from "./draft-blob-transport";
import { draftPreviewText } from "./draft-inventory";
import {
  drainPoolDraftEdit,
  markPoolDraftEditDeleted,
  parkPoolDraftEdit,
} from "./pool-draft-edits";
import { samePoolDraftIdentity } from "./pool-draft-edit-record";
import { drainWholeLandingDraftEdits } from "./whole-landing-draft-mirror";
import { flushAcceptedWholeDraftDeletes } from "./save-unsent-whole-draft";
import { landingDraftsAreReady } from "./stash-migration";
import type { CloudChatSummary } from "@traycer/protocol/host/epic/cloud-chat";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";
import {
  registerOpenedPoolDraftImages,
  resolvePoolDraftHead,
  type PoolDraftIdentity,
  type PoolDraftOpen,
  type PoolDraftRow,
} from "./pool-draft-read";

export type {
  PoolDraftIdentity,
  PoolDraftOpen,
  PoolDraftRow,
} from "./pool-draft-read";

interface PoolDraftList {
  readonly rows: readonly PoolDraftRow[];
  readonly refresh: () => Promise<void>;
}
export { samePoolDraftIdentity } from "./pool-draft-edit-record";
export { usePoolDraftEdit } from "./pool-draft-edits";

const EMPTY: readonly PoolDraftRow[] = [];
const HEAD_READ_CONCURRENCY = 4;
const listeners = new Set<() => void>();
let list: {
  readonly viewer: PoolDraftViewer;
  readonly rows: readonly PoolDraftRow[];
} | null = null;
let pendingList: {
  readonly viewer: PoolDraftViewer;
  readonly controller: AbortController;
  readonly done: Promise<void>;
} | null = null;
let openEpoch = 0;
let viewers = 0;

function publishList(next: typeof list): void {
  if (list === next) return;
  list = next;
  for (const listener of listeners) listener();
}

function abandonListRead(): void {
  pendingList?.controller.abort();
  pendingList = null;
}

function resetCloudReads(): void {
  openEpoch += 1;
  abandonListRead();
  publishList(null);
}

useAuthStore.subscribe((current, previous) => {
  if (
    current.contextMetadata?.userId !== previous.contextMetadata?.userId ||
    authorizesCloudCapability(current.status) !==
      authorizesCloudCapability(previous.status)
  )
    resetCloudReads();
});

let wasConnected = hasReadyRemoteSession(POOL_HOST_ID);
let hasConnected = wasConnected;
subscribeRemoteSessionReadiness(() => {
  const connected = hasReadyRemoteSession(POOL_HOST_ID);
  if (wasConnected && !connected) resetCloudReads();
  if (!wasConnected && connected) {
    if (hasConnected) forgetBlobUnsupportedHost(POOL_HOST_ID);
    hasConnected = true;
  }
  wasConnected = connected;
});

function subscribeList(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function ownedPublishedDraft(
  row: CloudChatSummary,
  accountId: string,
  scopeId: string,
): boolean {
  return (
    row.isOwnedByViewer &&
    row.identity.taskId === scopeId &&
    row.identity.ownerUserId === accountId &&
    row.headSha256 !== null
  );
}

async function loadRows(
  viewer: PoolDraftViewer,
  signal: AbortSignal,
): Promise<readonly PoolDraftRow[] | null> {
  const scopeId = await readPoolDraftScope(viewer, signal);
  if (scopeId === null) return null;
  const { chats } = await viewer.client.requestWithSignal(
    "epic.listCloudChats",
    { taskId: scopeId },
    signal,
  );
  if (!viewer.current() || signal.aborted) return null;
  const listed = chats.filter((row) =>
    ownedPublishedDraft(row, viewer.accountId, scopeId),
  );
  const rows: PoolDraftRow[] = [];
  for (
    let offset = 0;
    offset < listed.length;
    offset += HEAD_READ_CONCURRENCY
  ) {
    if (!viewer.current()) return null;
    const resolved = await Promise.all(
      listed.slice(offset, offset + HEAD_READ_CONCURRENCY).map((item) =>
        resolvePoolDraftHead(
          viewer,
          {
            accountId: viewer.accountId,
            scopeId,
            draftId: item.identity.chatId,
            ownerHostId: item.ownerHostId,
          },
          signal,
        ).catch(() => null),
      ),
    );
    for (const head of resolved) {
      if (head === null || head === "missing") continue;
      if (
        !isEmptyLandingDraftContent(head.row.row.content) ||
        (head.kind === "whole" && head.head.portable.annotations.length > 0)
      )
        rows.push(head.row);
    }
  }
  return (await readPoolDraftScope(viewer, signal)) === scopeId ? rows : null;
}

function refreshList(accountId: string, reuse: boolean): Promise<void> {
  if (
    reuse &&
    pendingList?.viewer.accountId === accountId &&
    pendingList.viewer.current()
  )
    return pendingList.done;
  abandonListRead();
  const viewer = capturePoolDraftViewer(accountId);
  if (viewer === null) {
    publishList(null);
    return Promise.resolve();
  }
  const controller = new AbortController();
  const done = loadRows(viewer, controller.signal)
    .catch(() => null)
    .then((rows) => {
      if (pendingList?.controller !== controller) return;
      pendingList = null;
      if (!viewer.current()) return;
      publishList(rows === null ? null : { viewer, rows });
    });
  pendingList = { viewer, controller, done };
  return done;
}

export function usePoolDraftList(
  account: string | null,
  shown: boolean,
): PoolDraftList {
  const acknowledged = useSyncExternalStore(
    subscribeList,
    () =>
      shown &&
      account !== null &&
      list?.viewer.accountId === account &&
      list.viewer.current()
        ? list.rows
        : EMPTY,
    () => EMPTY,
  );
  const pending = useLandingDraftStore((state) => state.poolChatDraftEdits);
  const rows = useMemo(
    () =>
      acknowledged.flatMap((row) => {
        const edit = pending.find(({ identity }) =>
          samePoolDraftIdentity(identity, row.identity),
        );
        if (edit?.deleted) return [];
        return [
          edit === undefined
            ? row
            : withVisibleContent(row, edit.content, edit.stamp),
        ];
      }),
    [acknowledged, pending],
  );
  const refresh = useCallback(
    () =>
      shown && account !== null
        ? refreshList(account, false)
        : Promise.resolve(),
    [account, shown],
  );
  useEffect(() => {
    if (!shown || account === null) return;
    viewers += 1;
    void refreshList(account, true);
    const viewer = capturePoolDraftViewer(account);
    let showing = true;
    if (viewer !== null)
      void landingDraftsAreReady()
        .then((ready) => {
          if (ready && showing && viewer.current())
            return drainPoolDraftEdits(account);
          return undefined;
        })
        .catch(() => undefined);
    return () => {
      showing = false;
      viewers -= 1;
      if (viewers === 0) {
        abandonListRead();
        publishList(null);
      }
    };
  }, [account, shown]);
  return { rows, refresh };
}

async function readOpenHead(
  viewer: PoolDraftViewer,
  identity: PoolDraftIdentity,
  signal: AbortSignal | undefined,
  epoch: number,
): Promise<PoolDraftOpen | null> {
  const head = await resolvePoolDraftHead(viewer, identity, signal);
  if (head === null || head === "missing") return null;
  const scope = await readPoolDraftScope(viewer, signal);
  if (scope !== identity.scopeId || openEpoch !== epoch || !viewer.current())
    return null;
  registerOpenedPoolDraftImages(viewer, head);
  return head;
}

export async function readPoolDraft(
  identity: PoolDraftIdentity,
  signal: AbortSignal,
): Promise<PoolDraftOpen | null> {
  const viewer = capturePoolDraftViewer(identity.accountId);
  if (viewer === null) return null;
  try {
    const epoch = openEpoch;
    if ((await readPoolDraftScope(viewer, signal)) !== identity.scopeId)
      return null;
    return await readOpenHead(viewer, identity, signal, epoch);
  } catch {
    return null;
  }
}

export async function readPoolWholeDraftById(
  account: string,
  draftId: string,
): Promise<Extract<PoolDraftOpen, { kind: "whole" }> | null> {
  const viewer = capturePoolDraftViewer(account);
  if (viewer === null) return null;
  try {
    const epoch = openEpoch;
    const scopeId = await readPoolDraftScope(viewer, undefined);
    if (scopeId === null) return null;
    const head = await readOpenHead(
      viewer,
      {
        accountId: account,
        scopeId,
        draftId,
        ownerHostId: POOL_HOST_ID,
      },
      undefined,
      epoch,
    );
    return head?.kind === "whole" ? head : null;
  } catch {
    return null;
  }
}

export async function deletePoolDraft(
  row: Pick<PoolDraftRow, "identity" | "kind">,
): Promise<boolean> {
  const { identity } = row;
  const viewer = capturePoolDraftViewer(identity.accountId);
  if (viewer === null) return false;
  openEpoch += 1;
  abandonListRead();
  try {
    if ((await readPoolDraftScope(viewer, undefined)) !== identity.scopeId)
      return false;
    const removed =
      row.kind === "whole"
        ? await viewer.client
            .request("drafts.mutateWhole", {
              kind: "delete",
              draftId: identity.draftId,
              scopeId: identity.scopeId,
            })
            .then(
              (result) =>
                result.kind === "deleted" &&
                result.draftId === identity.draftId,
            )
        : await viewer.client
            .request("drafts.retract", {
              draftId: identity.draftId,
              scopeId: identity.scopeId,
            })
            .then((result) => result.retracted);
    const absent =
      !removed &&
      row.kind === "ordinary" &&
      (await resolvePoolDraftHead(viewer, identity, undefined)) === "missing";
    if (
      !(removed || absent) ||
      !viewer.current() ||
      (await readPoolDraftScope(viewer, undefined)) !== identity.scopeId ||
      !viewer.current()
    )
      return false;
    if (row.kind === "whole") {
      applyWholeDraftHostTombstone(
        identity.draftId,
        identity.accountId,
        identity.scopeId,
      );
    } else {
      markPoolDraftEditDeleted(identity);
    }
    invalidatePoolDraft(identity);
    await persistLandingDraftDesktopProjection();
    if (viewer.current() && viewers > 0)
      await refreshList(identity.accountId, false);
    return true;
  } catch {
    return false;
  }
}

function withVisibleContent(
  row: PoolDraftRow,
  content: JsonContent,
  stamp: number,
): PoolDraftRow {
  const fallback =
    row.row.kind === "chat" ? row.row.chatTitle : row.row.preview;
  return {
    ...row,
    row: {
      ...row.row,
      content,
      lastTouchedAt: stamp,
      preview: draftPreviewText(content, fallback),
    },
  };
}

export function invalidatePoolDraft(identity: PoolDraftIdentity): void {
  openEpoch += 1;
  abandonListRead();
  if (list?.viewer.accountId !== identity.accountId || !list.viewer.current())
    return;
  publishList({
    viewer: list.viewer,
    rows: list.rows.filter(
      (row) => !samePoolDraftIdentity(row.identity, identity),
    ),
  });
}

function removeDeletedPoolEdit(identity: PoolDraftIdentity): void {
  invalidatePoolDraft(identity);
  if (viewers > 0) void refreshList(identity.accountId, false);
}

function acknowledgePoolEdit(
  identity: PoolDraftIdentity,
  draft: DraftDocument,
): void {
  if (
    draft.kind !== "chat-composer" ||
    list?.viewer.accountId !== identity.accountId ||
    !list.viewer.current()
  )
    return;
  publishList({
    viewer: list.viewer,
    rows: list.rows.map((row) =>
      samePoolDraftIdentity(row.identity, identity) &&
      draft.lastTouchedAt > row.row.lastTouchedAt
        ? withVisibleContent(row, draft.portable.content, draft.lastTouchedAt)
        : row,
    ),
  });
  if (viewers > 0) void refreshList(identity.accountId, false);
}

export function savePoolDraftEdit(
  identity: PoolDraftIdentity,
  content: JsonContent,
  selection: DraftSelection | null,
  openedHeadStamp: number,
): void {
  try {
    const known = list?.rows.find((row) =>
      samePoolDraftIdentity(row.identity, identity),
    );
    if (
      parkPoolDraftEdit(
        identity,
        content,
        selection,
        Math.max(openedHeadStamp, known?.row.lastTouchedAt ?? 0),
      )
    )
      void drainPoolDraftEdit(
        identity,
        acknowledgePoolEdit,
        removeDeletedPoolEdit,
      );
  } catch {
    // A local write failure leaves the editor text in place for retry.
  }
}

export async function drainPoolDraftEdits(account: string): Promise<void> {
  const viewer = capturePoolDraftViewer(account);
  if (viewer === null) return;
  const stored = useLandingDraftStore.getState().poolChatDraftEdits;
  await Promise.all([
    drainWholeLandingDraftEdits(account),
    flushAcceptedWholeDraftDeletes(undefined, undefined),
    ...stored
      .filter((edit) => edit.identity.accountId === account && !edit.deleted)
      .map(({ identity }) =>
        drainPoolDraftEdit(
          identity,
          acknowledgePoolEdit,
          removeDeletedPoolEdit,
        ),
      ),
  ]);
}
