import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { webCryptoSha256Hex } from "@traycer-clients/shared/cloud-chat/bytes";
import {
  draftComposerHeadSchemaV11,
  projectDraftRunSettingsV11,
  type DraftComposerHeadV11,
} from "@traycer/protocol/persistence/draft/schemas";
import { collectAnnotationImageHashes } from "@/lib/browser-view/annotation/browser-annotation-record";
import { createHostCloudChatReadPort } from "@/lib/chats/cloud-chat-read-port";
import { containsPendingInlineImageNode } from "@/lib/composer/image-atoms";
import { queryClient } from "@/lib/query-client";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";
import {
  applyWholeDraftHostTombstone,
  persistLandingDraftDesktopProjection,
  setWholeLandingDraftEditListener,
  restoreParkedWholeDraftEdits,
  useLandingDraftStore,
  type LandingDraftTab,
} from "@/stores/home/landing-draft-store";
import {
  readCloudWholeDraft,
  type CloudWholeDraftHead,
  wholeDraftHeadDigest,
} from "./cloud-draft-reader";
import { currentDraftBlobOwnerId } from "./draft-blob-transport";
import {
  admitWholeDraftProjection,
  wholeDraftWasDeleted,
} from "./landing-draft-retirement";
import { blobHashesFromContent } from "./draft-write-codec";
import {
  capturePoolDraftViewer,
  readPoolDraftScope,
  type PoolDraftViewer,
} from "./pool-draft-client";
import {
  restoreWholeDraftRunSettings,
  saveUnsentWholeDraft,
  wholeDraftSaveClient,
  wholeLandingDraft,
} from "./save-unsent-whole-draft";

function wholeDraftWriteScope(draftId: string) {
  return { id: `whole-landing-draft:${draftId}` };
}

function stillOwnsDrafts(userId: string): boolean {
  return (
    currentDraftBlobOwnerId() === userId &&
    authorizesCloudCapability(useAuthStore.getState().status)
  );
}

export async function deleteWholeLandingDraft(
  draftId: string,
): Promise<boolean> {
  const userId = currentDraftBlobOwnerId();
  if (userId === null || wholeDraftSaveClient() === null) return false;
  const viewer = capturePoolDraftViewer(userId);
  if (viewer === null) return false;
  return queryClient
    .getMutationCache()
    .build(queryClient, {
      scope: wholeDraftWriteScope(draftId),
      mutationFn: async () => {
        const draft = wholeLandingDraft(draftId);
        if (draft?.wholeDraftOwnerUserId !== userId) return false;
        const scopeId = await readPoolDraftScope(viewer, undefined);
        if (
          scopeId === null ||
          (draft.wholeDraftScopeId !== undefined &&
            draft.wholeDraftScopeId !== scopeId) ||
          !viewer.current()
        )
          return false;
        const result = await viewer.client.request("drafts.mutateWhole", {
          kind: "delete",
          draftId,
        });
        if (
          result.kind !== "deleted" ||
          result.draftId !== draftId ||
          (await readPoolDraftScope(viewer, undefined)) !== scopeId ||
          !viewer.current()
        )
          return false;
        useLandingDraftStore.getState().applyHostDelete(draftId);
        return true;
      },
    })
    .execute(undefined)
    .catch(() => false);
}

function draftIsDirty(draft: LandingDraftTab): boolean {
  return (
    draft.wholeDraftAnnotations !== undefined &&
    draft.wholeDraftDeleted !== true &&
    draft.generation > draft.syncedGeneration &&
    !containsPendingInlineImageNode(draft.content)
  );
}

const wholeSaves = new Map<
  string,
  { readonly viewer: PoolDraftViewer; readonly done: Promise<void> }
>();

function queueWholeLandingEdit(userId: string, draftId: string): Promise<void> {
  const key = JSON.stringify([userId, draftId]);
  const running = wholeSaves.get(key);
  if (running !== undefined) {
    return running.viewer.current()
      ? running.done
      : running.done.then(() => queueWholeLandingEdit(userId, draftId));
  }
  const viewer = capturePoolDraftViewer(userId);
  if (viewer === null || wholeDraftSaveClient() === null)
    return Promise.resolve();
  const job = Promise.resolve()
    .then(async () => {
      let mayRetryScope = true;
      for (
        let draft = wholeLandingDraft(draftId);
        draft !== undefined;
        draft = wholeLandingDraft(draftId)
      ) {
        if (draft.wholeDraftOwnerUserId !== userId || !draftIsDirty(draft))
          return;
        if (settleKnownWholeEditDeletion(draft, userId)) return;
        const scopeId = await readPoolDraftScope(viewer, undefined);
        if (scopeId === null || !viewer.current()) return;
        const attempt = { stale: false };
        await flushWholeLandingDrafts(
          () => (viewer.current() && !attempt.stale ? scopeId : null),
          new Set([draftId]),
          () => {
            attempt.stale = true;
          },
          applyWholeDraftHostTombstone,
        );
        if (attempt.stale && mayRetryScope) {
          mayRetryScope = false;
          continue;
        }
        if (wholeLandingDraft(draftId)?.generation === draft.generation) return;
      }
    })
    .catch(() => undefined)
    .finally(() => wholeSaves.delete(key));
  wholeSaves.set(key, { viewer, done: job });
  return job;
}

setWholeLandingDraftEditListener((draftId) => {
  const account = currentDraftBlobOwnerId();
  if (account === null) return;
  void queueWholeLandingEdit(account, draftId);
});

/** Replay kept whole edits without waiting for an editor or a mirror session. */
export async function drainWholeLandingDraftEdits(
  userId: string,
): Promise<void> {
  if (!stillOwnsDrafts(userId)) return;
  restoreParkedWholeDraftEdits();
  const edits = useLandingDraftStore
    .getState()
    .drafts.filter(
      (draft) => draft.wholeDraftOwnerUserId === userId && draftIsDirty(draft),
    );
  await Promise.all(edits.map(({ id }) => queueWholeLandingEdit(userId, id)));
}

export async function flushWholeLandingDrafts(
  readScope: () => string | null,
  wanted: ReadonlySet<string> | null,
  refreshScope: () => void,
  confirmedDelete: (draftId: string, userId: string, scopeId: string) => void,
): Promise<readonly string[]> {
  const userId = currentDraftBlobOwnerId();
  const client = wholeDraftSaveClient();
  if (client === null || userId === null || readScope() === null) return [];
  const viewer = capturePoolDraftViewer(userId);
  if (viewer === null) return [];
  restoreParkedWholeDraftEdits();
  const dirty = useLandingDraftStore
    .getState()
    .drafts.filter(
      (row) => draftIsDirty(row) && (wanted === null || wanted.has(row.id)),
    );
  const settled = await Promise.all(
    dirty.map((row) => {
      return queryClient
        .getMutationCache()
        .build(queryClient, {
          scope: wholeDraftWriteScope(row.id),
          mutationFn: async () => {
            const scopeId = readScope();
            if (scopeId === null) return false;
            const draft = wholeLandingDraft(row.id);
            if (
              draft === undefined ||
              !draftIsDirty(draft) ||
              draft.wholeDraftOwnerUserId !== userId ||
              !stillOwnsDrafts(userId)
            )
              return true;
            const admission = admitWholeDraftProjection(draft, userId);
            if (admission !== "admitted") return admission === "suppressed";
            if (settleKnownWholeEditDeletion(draft, userId)) return true;
            if (
              draft.wholeDraftScopeId !== undefined &&
              draft.wholeDraftScopeId !== scopeId
            )
              return false;
            const current = () => {
              const row = useLandingDraftStore
                .getState()
                .drafts.find(({ id }) => id === draft.id);
              return (
                viewer.current() &&
                readScope() === scopeId &&
                row?.wholeDraftOwnerUserId === userId &&
                (row.wholeDraftScopeId === undefined ||
                  row.wholeDraftScopeId === scopeId) &&
                row.wholeDraftDeleted !== true &&
                !wholeDraftWasDeleted(row.id, userId) &&
                admitWholeDraftProjection(draft, userId) === "admitted"
              );
            };
            const published = await readWholeEditHead(
              viewer,
              draft.id,
              scopeId,
              current,
            );
            if (!current()) return false;
            if (published === "missing") {
              if (
                draft.wholeDraftScopeId !== scopeId ||
                (await readPoolDraftScope(viewer, undefined)) !== scopeId ||
                !current()
              )
                return false;
              confirmedDelete(draft.id, userId, scopeId);
              await persistLandingDraftDesktopProjection();
              return true;
            }
            if (published === null) return false;
            useLandingDraftStore.setState((state) => ({
              drafts: state.drafts.map((row) =>
                row.id === draft.id && row.wholeDraftOwnerUserId === userId
                  ? { ...row, wholeDraftScopeId: scopeId }
                  : row,
              ),
            }));
            return saveWholeEdit(draft, published, {
              viewer,
              scopeId,
              current,
              refreshScope,
              confirmedDelete,
            });
          },
        })
        .execute(undefined)
        .catch(() => false);
    }),
  );
  return dirty.flatMap((row, index) => (settled[index] ? [] : [row.id]));
}

function settleKnownWholeEditDeletion(
  draft: LandingDraftTab,
  userId: string,
): boolean {
  if (!wholeDraftWasDeleted(draft.id, userId)) return false;
  useLandingDraftStore.setState((state) => ({
    drafts: state.drafts.map((row) =>
      row.id === draft.id && row.wholeDraftOwnerUserId === userId
        ? { ...row, wholeDraftDeleted: true as const }
        : row,
    ),
  }));
  return true;
}

interface WholeEditAuthority {
  readonly viewer: PoolDraftViewer;
  readonly scopeId: string;
  readonly current: () => boolean;
  readonly refreshScope: () => void;
  readonly confirmedDelete: (
    draftId: string,
    userId: string,
    scopeId: string,
  ) => void;
}

async function saveWholeEdit(
  draft: LandingDraftTab,
  published: CloudWholeDraftHead,
  authority: WholeEditAuthority,
): Promise<boolean> {
  const { viewer, scopeId, current, refreshScope, confirmedDelete } = authority;
  const userId = viewer.accountId;
  const head = await wholeLandingEditHead(draft, published.head, userId);
  if (head === null || !(await persistWholeEdit(draft, current))) return false;
  const receipt = { deleted: false };
  const result = await saveUnsentWholeDraft(
    {
      draftId: draft.id,
      head,
      publishedHashes: new Set(published.head.portable.blobHashes),
      edit: {
        scopeId,
        onStaleScope: refreshScope,
        onDeleted: () => {
          confirmedDelete(draft.id, userId, scopeId);
          receipt.deleted = true;
        },
      },
    },
    userId,
    current,
  );
  if (receipt.deleted) {
    await persistLandingDraftDesktopProjection();
    return true;
  }
  if (result === null || !current()) return false;
  const currentScope = await readPoolDraftScope(viewer, undefined);
  if (currentScope !== scopeId) {
    if (currentScope !== null) refreshScope();
    return false;
  }
  await acknowledgeWholeLandingEdit(draft, result.head, userId, current);
  return current();
}

async function readWholeEditHead(
  viewer: PoolDraftViewer,
  draftId: string,
  scopeId: string,
  current: () => boolean,
): Promise<CloudWholeDraftHead | "missing" | null> {
  const identity = {
    taskId: scopeId,
    chatId: draftId,
    ownerUserId: viewer.accountId,
  };
  const port = createHostCloudChatReadPort(viewer.client, current, undefined);
  const reply = await port.resolveHead(identity);
  if (!current()) return null;
  if (reply.outcome.status === "missing" && reply.chat === null)
    return "missing";
  if (
    !reply.chat?.isOwnedByViewer ||
    reply.chat.ownerHostId !== POOL_HOST_ID ||
    reply.chat.identity.taskId !== scopeId ||
    reply.chat.identity.chatId !== draftId ||
    reply.chat.identity.ownerUserId !== viewer.accountId
  )
    return null;
  const head = await readCloudWholeDraft({
    identity,
    port: { ...port, resolveHead: () => Promise.resolve(reply) },
    sha256Hex: webCryptoSha256Hex,
  });
  return head?.head.surfaceKind === "landing" ? head : null;
}

async function persistWholeEdit(
  draft: LandingDraftTab,
  stillCurrent: () => boolean,
): Promise<boolean> {
  if (!stillCurrent()) return false;
  await persistLandingDraftDesktopProjection();
  return (
    stillCurrent() &&
    wholeLandingDraft(draft.id)?.generation === draft.generation
  );
}

async function wholeLandingEditHead(
  draft: LandingDraftTab,
  published: DraftComposerHeadV11,
  userId: string,
): Promise<DraftComposerHeadV11 | null> {
  const annotations = draft.wholeDraftAnnotations ?? [];
  const publishedSettings = await restoreWholeDraftRunSettings(
    published.portable.runSettings,
    userId,
  );
  let runSettings = published.portable.runSettings;
  if (JSON.stringify(draft.settings) !== JSON.stringify(publishedSettings)) {
    if (draft.settings === null) {
      runSettings = null;
    } else {
      const projected = projectDraftRunSettingsV11(
        { ...draft.settings, profileId: null, profileBinding: undefined },
        null,
        null,
      );
      if (projected.status !== "ready") return null;
      runSettings = projected.settings;
    }
  }
  const head = draftComposerHeadSchemaV11.safeParse({
    ...published,
    lastTouchedAt: draft.lastTouchedAt,
    portable: {
      ...published.portable,
      content: draft.content,
      selection: draft.selection,
      composerMode: draft.composerMode,
      runSettings,
      annotations,
      blobHashes: [
        ...new Set([
          ...blobHashesFromContent(draft.content),
          ...collectAnnotationImageHashes(annotations),
        ]),
      ],
    },
  });
  return head.success ? head.data : null;
}

async function acknowledgeWholeLandingEdit(
  written: LandingDraftTab,
  head: DraftComposerHeadV11,
  userId: string,
  stillCurrent: () => boolean,
): Promise<void> {
  const [digest, settings] = await Promise.all([
    wholeDraftHeadDigest(head, webCryptoSha256Hex),
    restoreWholeDraftRunSettings(head.portable.runSettings, userId),
  ]);
  if (digest === null || !stillCurrent()) return;
  useLandingDraftStore.setState((state) => ({
    drafts: state.drafts.map((draft) => {
      if (
        draft.id !== written.id ||
        draft.wholeDraftOwnerUserId !== userId ||
        draft.wholeDraftAnnotations === undefined ||
        draft.wholeDraftDeleted === true ||
        draft.syncedGeneration >= written.generation
      )
        return draft;
      const response = {
        wholeDraftHeadSha256: digest,
        syncedGeneration: written.generation,
      };
      if (draft.generation > written.generation)
        return { ...draft, ...response };
      return {
        ...draft,
        ...response,
        content: head.portable.content,
        selection: head.portable.selection,
        lastTouchedAt: head.lastTouchedAt,
        composerMode: head.portable.composerMode,
        settings,
        wholeDraftAnnotations: head.portable.annotations,
      };
    }),
  }));
}
