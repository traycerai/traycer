import { webCryptoSha256Hex } from "@traycer-clients/shared/cloud-chat/bytes";
import { createHostCloudChatReadPort } from "@/lib/chats/cloud-chat-read-port";
import { readCloudWholeDraftDigest } from "./cloud-draft-reader";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import type { HostRequester } from "@traycer-clients/shared/host-client/host-client";
import type { HostRpcRegistry } from "@traycer/protocol/host";
import type { CloudChatIdentity } from "@traycer/protocol/host/epic/cloud-chat";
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
import { readNegotiatedMethodVersion } from "@/lib/host/read-negotiated-method-version";
import { getAppHostClientSnapshot } from "@/lib/host/runtime";
import { readProviderProfiles } from "@/lib/commands/actions/resolve-cloned-chat-settings";
import { queryClient } from "@/lib/query-client";
import { providersListQueryKey } from "@/lib/query-keys/providers-query-keys";
import { guiHarnessIdToProviderId } from "@/lib/provider-ordering";
import {
  emptyLandingDraftWorkspaceSnapshot,
  useLandingDraftStore,
  type LandingDraftTab,
} from "@/stores/home/landing-draft-store";
import { draftRuntimeRegistry } from "@/stores/home/draft-runtime-registry";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";
import {
  acceptedWholeDraftHead,
  acceptedWholeDraftScope,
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

import {
  capturePoolDraftViewer,
  getPoolDraftClient,
  poolDraftBlobClient,
} from "./pool-draft-client";

const freshRead = {
  retry: false,
  gcTime: 0,
  staleTime: 0,
  networkMode: "always",
} as const;

export function wholeDraftSaveClient() {
  return readNegotiatedMethodVersion(POOL_HOST_ID, "drafts.mutateWhole")
    ? getPoolDraftClient()
    : null;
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
  if (userId === null || wholeDraftSaveClient() === null) return;
  const viewer = capturePoolDraftViewer(userId);
  if (viewer === null) return;
  const { client } = viewer;
  let scopeId = listedScopeId;
  for (const proof of pendingWholeDraftAcceptances(userId, draftId)) {
    if (!viewer.current()) return;
    const expectedHeadSha256 = acceptedWholeDraftHead(proof.witness);
    const acceptedScopeId = acceptedWholeDraftScope(proof.witness);
    if (expectedHeadSha256 === undefined || acceptedScopeId === undefined) {
      settleWholeDraftAcceptance(proof, "settled");
      continue;
    }
    try {
      await queryClient
        .getMutationCache()
        .build(queryClient, {
          scope: { id: proof.key },
          mutationFn: async () => {
            if (!viewer.current() || !mayRetireAcceptedHead(proof)) return;
            if (scopeId === undefined) {
              scopeId = null;
              const listed = await client.request("drafts.list", {});
              scopeId = listed.scopeId ?? null;
            }
            if (scopeId !== acceptedScopeId) return;
            const digest = await readCloudWholeDraftDigest({
              identity: {
                taskId: scopeId,
                chatId: proof.draftId,
                ownerUserId: userId,
              },
              port: createHostCloudChatReadPort(
                client,
                viewer.current,
                undefined,
              ),
              sha256Hex: webCryptoSha256Hex,
            });
            if (
              !viewer.current() ||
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
              scopeId,
            });
            if (
              viewer.current() &&
              result.kind === "deleted" &&
              result.draftId === proof.draftId
            )
              settleWholeDraftAcceptance(proof, "deleted");
          },
        })
        .execute(undefined);
    } catch {
      // The next Drafts drain rechecks the scope and head.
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

function keepWholeDraftProjection(
  draft: LandingDraftTab,
  head: DraftComposerHeadV11,
  sha256: string,
): boolean {
  return (
    draft.generation > draft.syncedGeneration ||
    draft.lastTouchedAt > head.lastTouchedAt ||
    (draft.lastTouchedAt === head.lastTouchedAt &&
      draft.wholeDraftHeadSha256 !== undefined &&
      draft.wholeDraftHeadSha256 >= sha256)
  );
}

export function installAcknowledgedWholeDraft(
  draftId: string,
  head: DraftComposerHeadV11,
  projection: {
    readonly sha256: string;
    readonly settings: ChatRunSettings | null;
    readonly scopeId: string | null | undefined;
  },
): boolean {
  const { sha256, settings, scopeId } = projection;
  const landing = useLandingDraftStore.getState();
  const current = landing.drafts.find((draft) => draft.id === draftId);
  if (current !== undefined) {
    if (
      current.wholeDraftAnnotations === undefined ||
      current.wholeDraftOwnerUserId !== currentDraftBlobOwnerId()
    )
      return false;

    const currentScope = current.wholeDraftScopeId;
    const rebinding =
      typeof scopeId === "string" &&
      currentScope !== undefined &&
      currentScope !== scopeId;
    // An edit made without verified scope cannot adopt a replacement identity.
    if (rebinding && current.generation > current.syncedGeneration)
      return false;

    const replacedScope = rebinding && currentScope !== null;
    if (!replacedScope && keepWholeDraftProjection(current, head, sha256)) {
      if (
        typeof scopeId === "string" &&
        current.wholeDraftHeadSha256 === sha256 &&
        currentScope !== scopeId
      )
        useLandingDraftStore.setState((state) => ({
          drafts: state.drafts.map((draft) =>
            draft === current
              ? { ...draft, wholeDraftScopeId: scopeId }
              : draft,
          ),
        }));
      return true;
    }
  }
  return landing.installLandingDraft({
    id: draftId,
    replaceWholeDraft: current,
    wholeDraftAnnotations: head.portable.annotations,
    wholeDraftHeadSha256: sha256,
    wholeDraftScopeId: scopeId,
    content: head.portable.content,
    selection: head.portable.selection,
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

/**
 * A whole save also returns NOT_FOUND for missing image custody. Only the
 * exact head reader can establish absence, and only in the viewer's live scope.
 */
async function confirmWholeDraftMissing(
  client: HostRequester<HostRpcRegistry>,
  identity: CloudChatIdentity,
  stillCurrent: () => boolean,
): Promise<boolean> {
  const mayVerify = () =>
    stillCurrent() &&
    currentDraftBlobOwnerId() === identity.ownerUserId &&
    authorizesCloudCapability(useAuthStore.getState().status);
  try {
    const port = createHostCloudChatReadPort(client, mayVerify, undefined);
    const reply = await port.resolveHead(identity);
    if (
      reply.outcome.status !== "missing" ||
      reply.chat !== null ||
      !mayVerify()
    )
      return false;

    // A missing answer in a retired personal scope says nothing about the
    // current scope. Recheck scope after the read before retiring the edit.
    const scope = await client.request("drafts.list", {});
    return scope.scopeId === identity.taskId && mayVerify();
  } catch {
    return false;
  }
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
  if (userId === null || wholeDraftSaveClient() === null) return null;
  const viewer = capturePoolDraftViewer(userId);
  if (viewer === null || !stillCurrent()) return null;
  const current = () => viewer.current() && stillCurrent();
  const { client } = viewer;
  const { draftId, head } = save;
  const hashes = head.portable.blobHashes.filter(
    (hash) => save.publishedHashes?.has(hash) !== true,
  );
  return queryClient
    .getMutationCache()
    .build(queryClient, {
      mutationFn: async () => {
        const stored = new Set(
          await putDraftBlobs(
            POOL_HOST_ID,
            poolDraftBlobClient(viewer),
            hashes,
            userId,
          ),
        );
        if (!current() || hashes.some((hash) => !stored.has(hash))) return null;
        if (save.edit !== undefined) {
          const scope = await client.request("drafts.list", {});
          if (!current()) return null;
          if (scope.scopeId !== save.edit.scopeId) {
            if (scope.scopeId !== undefined) save.edit.onStaleScope();
            return null;
          }
        }
        const receipt = await client
          .request("drafts.mutateWhole", {
            kind: "save",
            draftId,
            head,
            ...(save.edit === undefined
              ? {}
              : { editScopeId: save.edit.scopeId }),
          })
          .catch(async (error: unknown) => {
            if (!(error instanceof HostRpcError)) return null;
            if (error.code === "CHAT_PUBLICATION_STALE_AUTHORITY") {
              invalidateDraftBlobConfirmations(POOL_HOST_ID, hashes);
              if (save.edit !== undefined && current())
                save.edit.onStaleScope();
            } else if (error.code === "NOT_FOUND") {
              invalidateDraftBlobConfirmations(POOL_HOST_ID, hashes);
              if (
                save.edit !== undefined &&
                current() &&
                (await confirmWholeDraftMissing(
                  client,
                  {
                    taskId: save.edit.scopeId,
                    chatId: draftId,
                    ownerUserId: userId,
                  },
                  current,
                )) &&
                current()
              )
                save.edit.onDeleted();
            }
            return null;
          });
        if (
          !current() ||
          receipt?.kind !== "saved" ||
          receipt.draftId !== draftId
        )
          return null;
        return {
          outcome: receipt.outcome,
          head: receipt.outcome === "kept" ? receipt.head : head,
        };
      },
    })
    .execute(undefined);
}
