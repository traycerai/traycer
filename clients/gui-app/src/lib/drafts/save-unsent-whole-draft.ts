import { webCryptoSha256Hex } from "@traycer-clients/shared/cloud-chat/bytes";
import { createHostCloudChatReadPort } from "@/lib/chats/cloud-chat-read-port";
import { readCloudWholeDraftDigest } from "./cloud-draft-reader";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { readProcessHostRpcTierPlan } from "@traycer-clients/shared/host-client/host-rpc-routing";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { ContextType } from "@traycer/protocol/common/json-content-serializer";
import {
  mentionPlainTextFromAttrs,
  slashCommandLabelFromAttrs,
} from "@traycer/protocol/common/composer-plain-text";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import { spendScopeKeysEqual } from "@traycer/protocol/host/provider-profile-inheritance";
import type { ProviderProfile } from "@traycer/protocol/host/provider-schemas";
import { validate as isUuid } from "uuid";
import {
  draftComposerHeadSchemaV11,
  isHostPathMention,
  projectDraftRunSettingsV11,
  type DraftComposerHeadV11,
  type DraftEnvironmentProfileBinding,
  type DraftRunSettingsV11,
} from "@traycer/protocol/persistence/draft/schemas";
import {
  DRAFT_HEAD_DIALECT,
  DRAFT_HEAD_SCHEMA_VERSION_V11,
} from "@traycer/protocol/persistence/draft/version";
import { collectAnnotationImageHashes } from "@/lib/browser-view/annotation/browser-annotation-record";
import { putImageBytesAtHash } from "@/lib/composer/landing-image-store";
import { stringValue } from "@/lib/composer/tiptap-json-content";
import {
  currentDraftBlobOwnerId,
  invalidateDraftBlobConfirmations,
  putDraftBlobs,
} from "@/lib/drafts/draft-blob-transport";
import { blobHashesFromContent } from "@/lib/drafts/draft-write-codec";
import {
  resolveDraftImageBytes,
  type DraftImageByteTarget,
} from "@/lib/drafts/resolve-draft-image-bytes";
import { materializeInlineImages } from "@/lib/drafts/unrecorded-prompt-handoff";
import { resolvePoolTierHostClient } from "@/lib/host/binding-host-client";
import { readNegotiatedMethodVersion } from "@/lib/host/read-negotiated-method-version";
import { getAppHostClientSnapshot } from "@/lib/host/runtime";
import { readProviderProfiles } from "@/lib/commands/actions/resolve-cloned-chat-settings";
import { queryClient } from "@/lib/query-client";
import { providersListQueryKey } from "@/lib/query-keys/providers-query-keys";
import { guiHarnessIdToProviderId } from "@/lib/provider-ordering";
import {
  emptyLandingDraftWorkspaceSnapshot,
  useLandingDraftStore,
} from "@/stores/home/landing-draft-store";
import { draftRuntimeRegistry } from "@/stores/home/draft-runtime-registry";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";
import {
  acceptedWholeDraftHead,
  admitWholeDraftProjection,
  pendingWholeDraftAcceptances,
  recordWholeDraftAcceptance,
  settleWholeDraftAcceptance,
  wholeDraftMatchesAcceptance,
  type AcceptedWholeDraftReceipt,
} from "./landing-draft-retirement";
import {
  usePendingSandboxSendStore,
  type PendingSandboxSend,
} from "@/stores/sandboxes/pending-sandbox-send-store";

import {
  selectInitialChatHandoff,
  useInitialChatHandoffStore,
  type InitialChatHandoffScope,
} from "@/stores/epics/initial-chat-handoff-store";

const freshRead = {
  retry: false,
  gcTime: 0,
  staleTime: 0,
  networkMode: "always",
} as const;

export function wholeDraftSaveClient() {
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

export function wholeLandingDraft(draftId: string | null | undefined) {
  if (draftId === null || draftId === undefined) return undefined;
  draftRuntimeRegistry.flush(draftId);
  const row = useLandingDraftStore
    .getState()
    .drafts.find((draft) => draft.id === draftId);
  return row?.wholeDraftAnnotations === undefined ? undefined : row;
}

export function wholeDraftSubmissionIsSuppressed(
  draftId: string | undefined | null,
): boolean {
  const row = wholeLandingDraft(draftId);
  const userId = currentDraftBlobOwnerId();
  return (
    row !== undefined &&
    userId !== null &&
    admitWholeDraftProjection(row, userId) !== "admitted"
  );
}

/** The acceptance outlives the handoff map and suppresses only the submitted head. */
export function retireSentWholeDraft(
  draftId: string | undefined,
  witness: string | undefined,
  userId: string | null,
  actionId: string | null,
): boolean {
  if (draftId === undefined || witness === undefined || userId === null)
    return true;
  if (actionId === null || currentDraftBlobOwnerId() !== userId) return false;
  const row = wholeLandingDraft(draftId);
  const localHeadDiffers =
    row !== undefined && !wholeDraftMatchesAcceptance(row, witness);
  if (
    !recordWholeDraftAcceptance({
      draftId,
      userId,
      actionId,
      witness,
      localHeadDiffers,
    })
  )
    return false;
  if (row !== undefined && !localHeadDiffers) {
    draftRuntimeRegistry.close(draftId);
    try {
      useLandingDraftStore.setState((state) => ({
        drafts: state.drafts.filter((draft) => draft.id !== draftId),
        activeDraftId:
          state.activeDraftId === draftId ? null : state.activeDraftId,
      }));
    } catch {
      // Whole projections are volatile; their acceptance is already durable.
    }
  }
  void flushAcceptedWholeDraftDeletes(draftId, undefined);
  return true;
}

export async function flushAcceptedWholeDraftDeletes(
  draftId: string | undefined,
  listedScopeId: string | null | undefined,
): Promise<void> {
  const userId = currentDraftBlobOwnerId();
  const client = wholeDraftSaveClient();
  if (userId === null || client === null) return;
  let scopeId = listedScopeId;
  for (const proof of pendingWholeDraftAcceptances(userId, draftId)) {
    const expectedHeadSha256 = acceptedWholeDraftHead(proof.witness);
    if (expectedHeadSha256 === undefined) continue;
    try {
      await queryClient
        .getMutationCache()
        .build(queryClient, {
          scope: { id: proof.key },
          mutationFn: async () => {
            if (
              currentDraftBlobOwnerId() !== userId ||
              !mayRetireAcceptedHead(proof)
            )
              return;
            if (scopeId === undefined) {
              scopeId = null;
              const listed = await client.request("drafts.list", {});
              scopeId = listed.scopeId ?? null;
            }
            if (scopeId === null) return;
            const digest = await readCloudWholeDraftDigest({
              identity: {
                taskId: scopeId,
                chatId: proof.draftId,
                ownerUserId: userId,
              },
              port: createHostCloudChatReadPort(
                client,
                () =>
                  currentDraftBlobOwnerId() === userId &&
                  authorizesCloudCapability(useAuthStore.getState().status),
                undefined,
              ),
              sha256Hex: webCryptoSha256Hex,
            });
            if (
              currentDraftBlobOwnerId() !== userId ||
              !mayRetireAcceptedHead(proof) ||
              digest === null
            )
              return;
            if (digest !== expectedHeadSha256) {
              settleWholeDraftAcceptance(proof, "settled");
              return;
            }
            const result = await client.request("drafts.mutateWhole", {
              kind: "delete",
              draftId: proof.draftId,
            });
            if (result.kind === "deleted" && result.draftId === proof.draftId)
              settleWholeDraftAcceptance(proof, "deleted");
          },
        })
        .execute(undefined);
    } catch {
      // An unreadable or unconfirmed head leaves the witness for the next mirror read.
    }
  }
}

function mayRetireAcceptedHead(proof: AcceptedWholeDraftReceipt): boolean {
  const { draftId, witness } = proof;
  const current = wholeLandingDraft(draftId);
  if (current !== undefined && !wholeDraftMatchesAcceptance(current, witness)) {
    settleWholeDraftAcceptance(proof, "settled");
    return false;
  }
  return (
    pendingWholeDraftAcceptances(proof.userId, draftId).some(
      (pending) => pending.key === proof.key,
    ) &&
    !Object.values(usePendingSandboxSendStore.getState().sends).some(
      (send) => send.returnRequested?.save?.draftId === draftId,
    )
  );
}

/** Only verified delivery can leave a retirement obligation for projection admission. */
export function settleAcceptedWholeDraftHandoff(
  scope: InitialChatHandoffScope,
  chatId: string,
): boolean {
  const store = useInitialChatHandoffStore.getState();
  const handoff = selectInitialChatHandoff(store, scope);
  if (handoff?.chatId !== chatId) return true;
  if (
    retireSentWholeDraft(
      handoff.sourceWholeDraftId,
      handoff.sourceWholeDraftWitness,
      handoff.userId,
      handoff.clientActionId,
    )
  ) {
    if (handoff.status === "accepted") store.finishAcceptedWholeDraft(handoff);
    return true;
  }
  store.holdAcceptedWholeDraft(scope, chatId);
  return false;
}

/** Keep the words a dead machine reference displayed, in the same position. */
function portableContent(node: JsonContent): JsonContent {
  const label = localReferenceLabel(node);
  if (label !== null) return { type: "text", text: label };
  return node.content === undefined
    ? node
    : { ...node, content: node.content.map(portableContent) };
}

export function contentHasLocalDraftReference(node: JsonContent): boolean {
  return (
    localReferenceLabel(node) !== null ||
    (node.content ?? []).some(contentHasLocalDraftReference)
  );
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

function wholeHeadForSend(
  send: PendingSandboxSend,
  content: JsonContent,
  binding: DraftEnvironmentProfileBinding | null,
  requestedAt: number,
): DraftComposerHeadV11 | null {
  const { request } = send;
  if (request.kind !== "chat" && request.kind !== "message") return null;
  const annotations = [...(request.browserAnnotations ?? [])];
  const blobHashes = [
    ...new Set([
      ...blobHashesFromContent(content),
      ...collectAnnotationImageHashes(annotations),
    ]),
  ];
  const { profileBinding: _, ...settings } = send.settings;
  const projected = projectDraftRunSettingsV11(send.settings, null, binding);
  const runSettings =
    projected.status === "ready"
      ? projected
      : projectDraftRunSettingsV11(
          { ...settings, profileId: null },
          null,
          null,
        );
  if (runSettings.status !== "ready") return null;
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

async function readShareableProfiles(
  hostId: string | null,
  harnessId: ChatRunSettings["harnessId"],
  ownerUserId: string,
): Promise<ReadonlyArray<ProviderProfile>> {
  const providerId = guiHarnessIdToProviderId(harnessId);
  const app = getAppHostClientSnapshot();
  const current = () =>
    currentDraftBlobOwnerId() === ownerUserId &&
    authorizesCloudCapability(useAuthStore.getState().status);
  if (app === null || hostId === null || providerId === null || !current())
    return [];
  const profiles = await queryClient.fetchQuery({
    queryKey: [...providersListQueryKey(hostId), ownerUserId, providerId],
    queryFn: () =>
      readProviderProfiles(app.createRequesterForHostId(hostId), providerId),
    ...freshRead,
  });
  return current() ? (profiles ?? []) : [];
}

async function confirmedProfileBinding(
  send: PendingSandboxSend,
  hostId: string | null,
): Promise<DraftEnvironmentProfileBinding | null> {
  const { profileId, profileBinding, harnessId } = send.settings;
  if (send.userId === null || profileId === null) return null;
  const profiles = await readShareableProfiles(hostId, harnessId, send.userId);
  const profile = profiles.find(
    (candidate) =>
      candidate.profileId === profileId &&
      candidate.kind === "managed" &&
      candidate.presence?.kind === "admitted" &&
      (profileBinding === undefined ||
        (profileBinding.kind === "key" &&
          candidate.credentialIdentity?.kind === "spend-scoped" &&
          spendScopeKeysEqual(
            profileBinding.key,
            candidate.credentialIdentity.spendScopeKey,
          ))),
  );
  const id = profile?.environmentProfileId;
  return id && isUuid(id)
    ? { kind: "environment-profile", environmentProfileId: id }
    : null;
}

/** A portable binding is applied only through a profile admitted on this host. */
export async function restoreWholeDraftRunSettings(
  portable: DraftRunSettingsV11 | null,
  userId: string | null,
): Promise<ChatRunSettings | null> {
  if (portable === null) return null;
  const { profileBinding, ...settings } = portable;
  if (profileBinding === undefined || userId === null) return settings;
  const hostId = getAppHostClientSnapshot()?.getActiveHostId() ?? null;
  const profiles = await readShareableProfiles(
    hostId,
    settings.harnessId,
    userId,
  );
  const profile = profiles.find(
    (candidate) =>
      candidate.environmentProfileId === profileBinding.environmentProfileId &&
      candidate.kind === "managed" &&
      candidate.presence?.kind === "admitted",
  );
  if (profile?.credentialIdentity?.kind !== "spend-scoped") return settings;
  return {
    ...settings,
    profileId: profile.profileId,
    profileBinding: {
      kind: "key",
      key: profile.credentialIdentity.spendScopeKey,
    },
  };
}

export async function prepareUnsentWholeDraft(
  send: PendingSandboxSend,
  source: DraftImageByteTarget,
  requestedAt: number,
  staging: {
    readonly stillCurrent: () => boolean;
    readonly rootInlineImages: (hashes: readonly string[]) => boolean;
  },
): Promise<DraftComposerHeadV11 | null> {
  const { stillCurrent, rootInlineImages } = staging;
  const images = await materializeInlineImages(portableContent(send.content));
  if (!stillCurrent() || images.dropped > 0) return null;
  const binding = await confirmedProfileBinding(send, source.hostId);
  const head = wholeHeadForSend(send, images.content, binding, requestedAt);
  if (head === null || !stillCurrent()) return null;

  // A second renderer can see these roots before it can see any new bytes.
  const inlineHashes = head.portable.blobHashes.filter((hash) =>
    images.bytesByHash.has(hash),
  );
  if (!rootInlineImages(inlineHashes)) return null;
  try {
    for (const hash of head.portable.blobHashes) {
      const bytes =
        images.bytesByHash.get(hash)?.bytes ??
        (await resolveDraftImageBytes(hash, source));
      if (
        bytes === null ||
        !stillCurrent() ||
        !(await putImageBytesAtHash(hash, bytes))
      )
        return null;
    }
  } catch {
    return null;
  }
  return stillCurrent() ? head : null;
}

export function installAcknowledgedWholeDraft(
  draftId: string,
  head: DraftComposerHeadV11,
  projection: {
    readonly sha256: string;
    readonly settings: ChatRunSettings | null;
    readonly scopeId: string | undefined;
  },
): boolean {
  const { sha256, settings, scopeId } = projection;
  const landing = useLandingDraftStore.getState();
  const current = landing.drafts.find((draft) => draft.id === draftId);
  // The acknowledged revision can refresh an older projection, never a local edit.
  if (
    current !== undefined &&
    (current.wholeDraftAnnotations === undefined ||
      current.generation > current.syncedGeneration ||
      current.lastTouchedAt > head.lastTouchedAt ||
      (current.lastTouchedAt === head.lastTouchedAt &&
        current.wholeDraftHeadSha256 !== undefined &&
        current.wholeDraftHeadSha256 >= sha256))
  )
    return true;
  return landing.installLandingDraft({
    id: draftId,
    replaceWholeDraft: current,
    wholeDraftAnnotations: head.portable.annotations,
    wholeDraftHeadSha256: sha256,
    wholeDraftScopeId: scopeId,
    content: head.portable.content,
    selection: null,
    lastTouchedAt: head.lastTouchedAt,
    settings,
    composerMode: head.portable.composerMode,
    workspace: emptyLandingDraftWorkspaceSnapshot(),
    closed: true,
    returnedSandbox: null,
    namedHostId: null,
    durability: "saved",
  });
}

export interface WholeDraftSaveResult {
  readonly outcome: "written" | "replayed" | "kept";
  readonly head: DraftComposerHeadV11;
}

export async function saveUnsentWholeDraft(
  save: {
    readonly draftId: string;
    readonly head: DraftComposerHeadV11;
    readonly publishedHashes?: ReadonlySet<string>;
    readonly edit?: {
      readonly scopeId: string;
      readonly onStaleScope: () => void;
      readonly onDeleted: () => void;
    };
  },
  userId: string | null,
  stillCurrent: () => boolean,
): Promise<WholeDraftSaveResult | null> {
  const client = wholeDraftSaveClient();
  if (client === null || userId === null || !stillCurrent()) return null;
  const { draftId, head } = save;
  const hashes = head.portable.blobHashes.filter(
    (hash) => save.publishedHashes?.has(hash) !== true,
  );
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
          .request("drafts.mutateWhole", {
            kind: "save",
            draftId,
            head,
            ...(save.edit === undefined
              ? {}
              : { editScopeId: save.edit.scopeId }),
          })
          .catch((error: unknown) => {
            if (!(error instanceof HostRpcError)) return null;
            if (
              error.code === "CHAT_PUBLICATION_STALE_AUTHORITY" ||
              error.code === "NOT_FOUND"
            )
              invalidateDraftBlobConfirmations(POOL_HOST_ID, hashes);
            if (save.edit !== undefined && stillCurrent()) {
              if (error.code === "NOT_FOUND") save.edit.onDeleted();
              if (error.code === "CHAT_PUBLICATION_STALE_AUTHORITY")
                save.edit.onStaleScope();
            }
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
