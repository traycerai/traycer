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
  restoreParkedWholeDraftEdits,
  useLandingDraftStore,
  type LandingDraftTab,
} from "@/stores/home/landing-draft-store";
import {
  readCloudWholeDraft,
  wholeDraftHeadDigest,
} from "./cloud-draft-reader";
import { currentDraftBlobOwnerId } from "./draft-blob-transport";
import {
  admitWholeDraftProjection,
  wholeDraftWasDeleted,
} from "./landing-draft-retirement";
import { blobHashesFromContent } from "./draft-write-codec";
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
  const client = wholeDraftSaveClient();
  if (client === null || userId === null) return false;
  return queryClient
    .getMutationCache()
    .build(queryClient, {
      scope: wholeDraftWriteScope(draftId),
      mutationFn: async () => {
        if (
          !stillOwnsDrafts(userId) ||
          wholeLandingDraft(draftId) === undefined
        )
          return false;
        const result = await client.request("drafts.mutateWhole", {
          kind: "delete",
          draftId,
        });
        if (
          result.kind !== "deleted" ||
          result.draftId !== draftId ||
          !stillOwnsDrafts(userId)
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

export async function flushWholeLandingDrafts(
  readScope: () => string | null,
  wanted: ReadonlySet<string> | null,
  refreshScope: () => void,
  confirmedDelete: (draftId: string, userId: string, scopeId: string) => void,
): Promise<readonly string[]> {
  const userId = currentDraftBlobOwnerId();
  const client = wholeDraftSaveClient();
  if (client === null || userId === null || readScope() === null) return [];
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
            if (wholeDraftWasDeleted(draft.id, userId)) {
              useLandingDraftStore.setState((state) => ({
                drafts: state.drafts.map((row) =>
                  row.id === draft.id
                    ? { ...row, wholeDraftDeleted: true as const }
                    : row,
                ),
              }));
              return true;
            }
            const current = () => {
              const row = useLandingDraftStore
                .getState()
                .drafts.find(({ id }) => id === draft.id);
              return (
                stillOwnsDrafts(userId) &&
                readScope() === scopeId &&
                row?.wholeDraftOwnerUserId === userId &&
                row.wholeDraftDeleted !== true &&
                !wholeDraftWasDeleted(row.id, userId) &&
                admitWholeDraftProjection(draft, userId) === "admitted"
              );
            };
            const published = await readCloudWholeDraft({
              identity: {
                taskId: scopeId,
                ownerUserId: userId,
                chatId: row.id,
              },
              port: createHostCloudChatReadPort(client, current, undefined),
              sha256Hex: webCryptoSha256Hex,
            });
            if (published === null || !current()) return false;
            useLandingDraftStore.setState((state) => ({
              drafts: state.drafts.map((row) =>
                row.id === draft.id && row.wholeDraftOwnerUserId === userId
                  ? { ...row, wholeDraftScopeId: scopeId }
                  : row,
              ),
            }));
            const head = await wholeLandingEditHead(
              draft,
              published.head,
              userId,
            );
            if (head === null || !current()) return false;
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
            if (receipt.deleted) return true;
            if (result === null || !current()) return false;
            await acknowledgeWholeLandingEdit(
              draft,
              result.head,
              userId,
              current,
            );
            return current();
          },
        })
        .execute(undefined)
        .catch(() => false);
    }),
  );
  return dirty.flatMap((row, index) => (settled[index] ? [] : [row.id]));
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
