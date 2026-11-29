import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import type { PoolDraftViewer } from "./pool-draft-client";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { webCryptoSha256Hex } from "@traycer-clients/shared/cloud-chat/bytes";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { CloudChatSummary } from "@traycer/protocol/host/epic/cloud-chat";
import type {
  DraftComposerHeadV11,
  DraftHeadReaderRecord,
} from "@traycer/protocol/persistence/draft/schemas";
import { createHostCloudChatReadPort } from "@/lib/chats/cloud-chat-read-port";
import { LANDING_DRAFT_TITLE_FALLBACK } from "@/lib/composer/landing-draft-title";
import type { DraftSelection } from "@/stores/composer/composer-draft-store";
import {
  readCloudDraft,
  readCloudWholeDraft,
  type ReadCloudDraftOptions,
} from "./cloud-draft-reader";
import { recordCloudDraftImageSources } from "./cloud-draft-image-recovery";
import { draftPreviewText, type DraftInventoryRow } from "./draft-inventory";
import { admitWholeDraftProjection } from "./landing-draft-retirement";
import { restoreWholeDraftRunSettings } from "./save-unsent-whole-draft";
import { emptyLandingDraftWorkspaceSnapshot } from "@/stores/home/landing-draft-store";

import type { PoolDraftIdentity } from "./pool-draft-edit-record";

export type { PoolDraftIdentity } from "./pool-draft-edit-record";

export interface PoolDraftRow {
  readonly identity: PoolDraftIdentity;
  readonly row: DraftInventoryRow;
  readonly kind: "ordinary" | "whole";
}

export type PoolDraftOpen =
  | {
      readonly kind: "ordinary";
      readonly row: PoolDraftRow;
      readonly content: JsonContent;
      readonly selection: DraftSelection | null;
    }
  | {
      readonly kind: "whole";
      readonly row: PoolDraftRow;
      readonly head: DraftComposerHeadV11;
      readonly sha256: string;
      readonly settings: ChatRunSettings | null;
    };

export type ResolvedPoolDraft =
  | (Extract<PoolDraftOpen, { kind: "ordinary" }> & {
      readonly record: Extract<DraftHeadReaderRecord, { kind: "draft" }>;
    })
  | Extract<PoolDraftOpen, { kind: "whole" }>;

function inventoryRow(
  identity: PoolDraftIdentity,
  summary: CloudChatSummary,
  head:
    | Extract<DraftHeadReaderRecord, { kind: "draft" }>
    | DraftComposerHeadV11,
): DraftInventoryRow | null {
  const { portable, target, surfaceKind, lastTouchedAt } = head;
  const fields = {
    id: identity.draftId,
    content: portable.content,
    lastTouchedAt,
    open: false,
    foreign: true,
    ownerHostId: identity.ownerHostId,
  };
  if (surfaceKind === "landing") {
    return {
      ...fields,
      kind: "landing",
      preview: draftPreviewText(portable.content, LANDING_DRAFT_TITLE_FALLBACK),
    };
  }
  if (target.epicId === null) return null;
  if (surfaceKind !== "chat-composer" || target.chatId === null) return null;
  const chatTitle = summary.title ?? "Chat";
  return {
    ...fields,
    kind: "chat",
    chatId: target.chatId,
    chatTitle,
    epicId: target.epicId,
    epicTitle: "Task",
    preview: draftPreviewText(portable.content, chatTitle),
  };
}

export async function resolvePoolDraftHead(
  viewer: PoolDraftViewer,
  identity: PoolDraftIdentity,
  signal: AbortSignal | undefined,
): Promise<ResolvedPoolDraft | "missing" | null> {
  const wireIdentity = {
    taskId: identity.scopeId,
    chatId: identity.draftId,
    ownerUserId: identity.accountId,
  };
  const current = () =>
    viewer.current() &&
    viewer.accountId === identity.accountId &&
    !signal?.aborted;
  const port = createHostCloudChatReadPort(
    viewer.client,
    current,
    signal === undefined
      ? undefined
      : (params) =>
          viewer.client.requestWithSignal(
            "epic.resolveCloudChatHead",
            params,
            signal,
          ),
  );
  const resolved = await port.resolveHead(wireIdentity);
  if (!current()) return null;
  if (resolved.outcome.status === "missing" && resolved.chat === null)
    return "missing";
  const summary = resolved.chat;
  if (
    summary === null ||
    !summary.isOwnedByViewer ||
    summary.ownerHostId !== identity.ownerHostId ||
    summary.identity.chatId !== wireIdentity.chatId ||
    summary.identity.ownerUserId !== wireIdentity.ownerUserId ||
    summary.identity.taskId !== wireIdentity.taskId
  )
    return null;
  const options = {
    identity: wireIdentity,
    port: { ...port, resolveHead: () => Promise.resolve(resolved) },
    sha256Hex: webCryptoSha256Hex,
  };
  return identity.ownerHostId === POOL_HOST_ID
    ? resolveWholeInventoryRow(summary, identity, options, current)
    : resolveOrdinaryInventoryRow(summary, identity, options, current);
}

async function resolveWholeInventoryRow(
  summary: CloudChatSummary,
  identity: PoolDraftIdentity,
  options: ReadCloudDraftOptions,
  current: () => boolean,
): Promise<ResolvedPoolDraft | null> {
  const draft = await readCloudWholeDraft(options);
  if (draft?.head.surfaceKind !== "landing" || !current()) return null;
  const { portable } = draft.head;
  const settings = await restoreWholeDraftRunSettings(
    portable.runSettings,
    identity.accountId,
  );
  if (
    !current() ||
    admitWholeDraftProjection(
      {
        id: identity.draftId,
        content: portable.content,
        wholeDraftAnnotations: portable.annotations,
        wholeDraftScopeId: identity.scopeId,
        settings,
        composerMode: portable.composerMode,
        workspace: emptyLandingDraftWorkspaceSnapshot(),
        generation: 0,
        syncedGeneration: 0,
        wholeDraftHeadSha256: draft.sha256,
      },
      identity.accountId,
    ) !== "admitted"
  )
    return null;
  const row = inventoryRow(identity, summary, draft.head);
  if (row === null) return null;
  return {
    kind: "whole",
    row: { identity, kind: "whole", row },
    ...draft,
    settings,
  };
}

async function resolveOrdinaryInventoryRow(
  summary: CloudChatSummary,
  identity: PoolDraftIdentity,
  options: ReadCloudDraftOptions,
  current: () => boolean,
): Promise<ResolvedPoolDraft | null> {
  const result = await readCloudDraft(options);
  if (
    result.kind !== "ok" ||
    result.record.kind !== "draft" ||
    result.record.surfaceKind !== "chat-composer" ||
    result.record.hostLocal.hostId !== identity.ownerHostId ||
    !current()
  )
    return null;
  const { record } = result;
  const row = inventoryRow(identity, summary, record);
  if (row === null) return null;
  return {
    kind: "ordinary",
    row: { identity, kind: "ordinary", row },
    content: record.portable.content,
    selection: record.portable.selection,
    record,
  };
}

export function registerOpenedPoolDraftImages(
  viewer: PoolDraftViewer,
  draft: ResolvedPoolDraft,
): void {
  const { identity } = draft.row;
  const hashes = (draft.kind === "whole" ? draft.head : draft.record).portable
    .blobHashes;
  recordCloudDraftImageSources({
    identity: {
      taskId: identity.scopeId,
      chatId: identity.draftId,
      ownerUserId: identity.accountId,
    },
    hostId: POOL_HOST_ID,
    client: viewer.client,
    hashes,
  });
}
