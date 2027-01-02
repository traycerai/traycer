import {
  createEpicRequestSchemaV18,
  createEpicResponseSchemaV18,
  listTasksResponseSchemaV114,
  getTaskContextsResponseSchemaV18,
  discoverTaskRequestSchema,
  discoverTaskResponseSchema,
  createChatResponseSchemaV17,
  createChatResponseSchemaV18,
  createEpicResponseSchemaV16,
  createEpicResponseSchemaV17,
  createChatRequestSchemaV14,
  createChatRequestSchemaV15,
  createChatRequestSchemaV16,
  createChatRequestSchemaV18,
  createEpicRequestSchemaV14,
  createEpicRequestSchemaV15,
  updateChatRunSettingsRequestSchemaV13,
} from "./unary-schemas";
import {
  getChatRunSettingsResponseSchemaV42,
  getChatRunSettingsBatchResponseSchemaV22,
} from "./chat-records";
import {
  hydrateChatRequestSchema,
  hydrateChatResponseSchema,
} from "./chat-hydration";
import {
  defineRpcContract,
  defineUpgradePath,
} from "@traycer/protocol/framework/index";
import {
  batchDeleteRequestSchema,
  batchDeleteResponseSchema,
  batchDeleteResponseSchemaPre11,
  batchUpdateEpicRolesRequestSchema,
  batchUpdateEpicRolesResponseSchema,
  createArtifactRequestSchema,
  createArtifactRequestSchemaPreHtml,
  createArtifactResponseSchema,
  createArtifactResponseSchemaV12,
  createChatRequestSchema,
  createChatRequestSchemaV11,
  createChatRequestSchemaV12,
  createChatRequestSchemaV13,
  createChatResponseSchema,
  createChatResponseSchemaV12,
  continueSubagentRequestSchema,
  continueSubagentResponseSchema,
  createCommentThreadRequestSchema,
  createCommentThreadRequestSchemaPreCanvasPoint,
  createCommentThreadRequestSchemaPreNoteId,
  createCommentThreadRequestSchemaPreAnchor,
  createCommentThreadRequestSchemaPreHtml,
  createCommentThreadRequestSchemaPreIds,
  createCommentThreadResponseSchema,
  createCommentThreadResponseSchemaPreIds,
  createEpicRequestSchema,
  createEpicRequestSchemaV12,
  createEpicRequestSchemaV13,
  createEpicResponseSchema,
  createEpicResponseSchemaPre11,
  createEpicResponseSchemaV12,
  deleteArtifactRequestSchema,
  deleteArtifactResponseSchema,
  deleteArtifactResponseSchemaV11,
  deleteChatGroupRequestSchema,
  deleteChatGroupResponseSchema,
  deleteChatRequestSchema,
  deleteChatResponseSchema,
  deleteChatResponseSchemaV10,
  deleteChatResponseSchemaV11,
  deleteCommentRequestSchema,
  deleteCommentRequestSchemaPreHtml,
  deleteCommentResponseSchema,
  deleteCommentThreadRequestSchema,
  deleteCommentThreadRequestSchemaPreHtml,
  deleteCommentThreadResponseSchema,
  editCommentRequestSchema,
  editCommentRequestSchemaPreHtml,
  editCommentResponseSchema,
  epicMentionArtifactsRequestSchema,
  epicMentionArtifactsResponseSchema,
  epicMentionEpicsRequestSchema,
  epicMentionEpicsResponseSchema,
  epicMentionReviewsResponseSchema,
  epicMentionSpecsResponseSchema,
  epicMentionStoriesResponseSchema,
  epicMentionTicketsResponseSchema,
  finishArtifactImageRequestSchema,
  finishArtifactImageResponseSchema,
  getArtifactShareRequestSchema,
  getArtifactShareResponseSchema,
  grantEpicAccessRequestSchema,
  grantEpicAccessResponseSchema,
  grantEpicAccessResponseSchemaV13,
  listCommentThreadsRequestSchema,
  listCommentThreadsRequestSchemaPreHtml,
  listCommentThreadsResponseSchema,
  listCommentThreadsResponseSchemaPreAnchor,
  listCommentThreadsResponseSchemaPreCanvasPoint,
  listCommentThreadsResponseSchemaPreNoteId,
  listCommentThreadsResponseSchemaPreBesideQuote,
  listCommentThreadsResponseSchemaPreBoardSpot,
  listEpicCollaboratorsRequestSchema,
  listEpicCollaboratorsResponseSchema,
  listEpicCollaboratorsResponseSchemaPre11,
  listEpicCollaboratorsResponseSchemaPre12,
  getTaskContextsRequestSchema,
  getTaskContextsResponseSchemaPre18,
  getTaskContextsResponseSchemaPre16,
  getTaskContextsResponseSchemaPre17,
  listTasksRequestSchema,
  listTasksRequestSchemaPre113,
  listTasksResponseSchemaPre114,
  listTasksResponseSchemaPre112,
  prepareArtifactImageRequestSchema,
  prepareArtifactImageResponseSchema,
  removeEpicRepoRequestSchema,
  removeEpicRepoResponseSchema,
  resolveArtifactByPathRequestSchema,
  resolveArtifactByPathResponseSchema,
  resolveArtifactByPathResponseSchemaPreHtml,
  searchArtifactsRequestSchema,
  searchArtifactsRequestSchemaPreHtml,
  searchArtifactsResponseSchema,
  searchArtifactsResponseSchemaPreHtml,
  renameArtifactRequestSchema,
  renameArtifactResponseSchema,
  renameArtifactResponseSchemaV11,
  renameChatRequestSchema,
  renameChatResponseSchema,
  reparentArtifactRequestSchema,
  reparentArtifactResponseSchema,
  reparentArtifactResponseSchemaV11,
  reparentChatRequestSchema,
  reparentChatRequestSchemaV10,
  reparentChatResponseSchema,
  replyToCommentThreadRequestSchema,
  replyToCommentThreadRequestSchemaPreHtml,
  replyToCommentThreadResponseSchema,
  recordEpicViewedRequestSchema,
  recordEpicViewedResponseSchema,
  revokeEpicCollaboratorRequestSchema,
  revokeEpicCollaboratorResponseSchema,
  chatPublicationStateRequestSchema,
  chatPublicationStateResponseSchema,
  setChatArchivedRequestSchema,
  setChatArchivedResponseSchema,
  setChatArchivedResponseSchemaV10,
  setCommentThreadResolvedRequestSchema,
  setCommentThreadResolvedRequestSchemaPreHtml,
  setCommentThreadResolvedResponseSchema,
  listPinnedTasksRequestSchema,
  listPinnedTasksResponseSchema,
  reorderPinnedTasksRequestSchema,
  reorderPinnedTasksResponseSchema,
  setEpicPinnedRequestSchema,
  setEpicPinnedResponseSchema,
  setEpicPinnedResponseSchemaPre11,
  updateArtifactShareRequestSchema,
  updateArtifactShareResponseSchema,
  updateArtifactStatusRequestSchema,
  updateArtifactStatusResponseSchema,
  updateArtifactStatusResponseSchemaV11,
  updateChatProfileRequestSchema,
  updateChatProfileResponseSchema,
  updateChatRunSettingsResponseSchema,
  updateEpicRequestSchema,
  updateEpicResponseSchema,
} from "@traycer/protocol/host/epic/unary-schemas";
import type {
  ListEpicCollaboratorsResponse,
  ListEpicCollaboratorsResponsePre11,
} from "@traycer/protocol/host/epic/unary-schemas";
import {
  epicSubscribeV10,
  epicSubscribeV11,
  epicSubscribeV12,
  epicSubscribeV13,
  epicSubscribeV14,
  epicSubscribeV15,
  epicSubscribeV16,
} from "@traycer/protocol/host/epic/subscribe";
import {
  listTaskHostsRequestSchema,
  listTaskHostsResponseSchema,
} from "@traycer/protocol/host/task-host-summary";
import {
  getChatTitleRequestSchema,
  getChatTitleResponseSchema,
  listCloudChatPayloadsRequestSchema,
  listCloudChatPayloadsResponseSchema,
  listCloudChatsRequestSchema,
  readCloudChatPartRequestSchema,
  readCloudChatPartResponseSchema,
  readCloudChatPayloadRequestSchema,
  readCloudChatPayloadResponseSchema,
  resolveCloudChatHeadRequestSchema,
  resolveCloudChatHeadResponseSchema,
  setChatSharingDefaultRequestSchema,
  setChatSharingDefaultResponseSchema,
  setCloudChatVisibilityRequestSchema,
  setCloudChatVisibilityResponseSchema,
} from "@traycer/protocol/host/epic/cloud-chat";
import {
  getArtifactTitlesRequestSchema,
  getArtifactTitlesResponseSchema,
} from "@traycer/protocol/host/epic/artifact-titles";
import {
  listCloudChatsResponseV13Schema,
  listCloudChatsResponseV14Schema,
  listCloudChatsResponseV15Schema,
  listCloudChatsResponseV16Schema,
  listCloudChatsResponseV17Schema,
  resolveCloudChatHeadResponseV13Schema,
  setCloudChatVisibilityResponseV12Schema,
} from "@traycer/protocol/host/epic/cloud-chat-kind";
import {
  listChatPublicationTargetsRequestSchema,
  listChatPublicationTargetsResponseSchema,
} from "@traycer/protocol/host/epic/chat-publication-identity";
import {
  chatBackupStatusRequestSchema,
  chatBackupStatusResponseSchema,
  chatBackupStatusResponseV11Schema,
} from "@traycer/protocol/host/epic/chat-backup-status";
import {
  chatReplicaReadRequestSchema,
  chatReplicaReadResponseSchema,
} from "@traycer/protocol/host/epic/chat-replica-read";
import {
  CHAT_RECORD_SELECT_LIST_MINOR,
  CHAT_RECORD_UNARCHIVED_LIST_MINOR,
  CHAT_RECORD_WITHOUT_AGENTS_LIST_MINOR,
  listChatRecordsRequestV13Schema,
  listChatRecordsRequestV117Schema,
  listChatRecordsRequestV118Schema,
  listChatRecordsRequestV119Schema,
  listChatRecordsResponseV17Schema,
  listChatRecordsResponseV18Schema,
  listChatRecordsResponseV110Schema,
  listChatRecordsResponseV111Schema,
  listChatRecordsResponseV112Schema,
  listChatRecordsResponseV113Schema,
  listChatRecordsResponseV114Schema,
  listChatRecordsResponseV115Schema,
  listChatRecordsResponseV116Schema,
  listChatRecordsResponseV117Schema,
  listChatRecordsResponseV118Schema,
  listChatRecordsResponseV119Schema,
  getChatRunSettingsRequestSchema,
  getChatRunSettingsBatchRequestSchema,
} from "@traycer/protocol/host/epic/chat-records";
import {
  setChatAppearanceRequestSchema,
  setChatAppearanceResponseSchema,
} from "@traycer/protocol/host/epic/chat-appearance";
import {
  setChatDescriptionRequestSchema,
  setChatDescriptionResponseSchema,
} from "@traycer/protocol/host/epic/chat-description";
import {
  readThreadStartsRequestSchema,
  readThreadStartsResponseSchema,
  readThreadStartsResponseSchemaV10,
} from "@traycer/protocol/host/epic/thread-starts";
import {
  epicIndexDeleteSubtreeRequestSchema,
  epicIndexDeleteSubtreeResponseSchema,
} from "@traycer/protocol/host/epic/index-delete";
import {
  epicIndexReadRequestSchema,
  epicIndexReadResultSchema,
} from "@traycer/protocol/host/epic/index-read";
import {
  epicIndexCanExportSelectionRequestSchema,
  epicIndexCanExportSelectionResponseSchema,
  epicIndexFirstOpenableRequestSchema,
  epicIndexFirstOpenableResponseSchema,
  epicIndexResolvePathsRequestSchema,
  epicIndexResolvePathsResponseSchema,
  epicIndexSearchTitlesRequestSchema,
  epicIndexSearchTitlesResponseSchema,
  epicIndexSummarizeSubtreesRequestSchema,
  epicIndexSummarizeSubtreesResponseSchema,
} from "@traycer/protocol/host/epic/index-questions";
import {
  readChatAttachmentRequestSchema,
  readChatAttachmentRequestSchemaPre11,
  readChatAttachmentResponseSchema,
} from "@traycer/protocol/host/epic/chat-attachment";
import {
  readChatFileRequestSchema,
  readChatFileResponseSchema,
} from "@traycer/protocol/host/epic/chat-file";
import {
  artifactVersionsGetBlobRequestSchema,
  artifactVersionsGetBlobResponseSchema,
  artifactVersionsListRequestSchema,
  artifactVersionsListResponseSchema,
  artifactVersionsRestoreRequestSchema,
  artifactVersionsRestoreResponseSchema,
  deletedArtifactsListRequestSchema,
  deletedArtifactsListResponseSchema,
  deletedArtifactsListResponseSchemaV10,
  deletedArtifactsListRequestSchemaV20,
  deletedArtifactsListResponseSchemaV20,
  deletedArtifactsReadRequestSchema,
  deletedArtifactsReadResponseSchema,
  deletedArtifactsReadRequestSchemaV20,
  deletedArtifactsReadResponseSchemaV20,
  deletedArtifactsReviveRequestSchema,
  deletedArtifactsReviveResponseSchema,
  deletedArtifactsReviveRequestSchemaV20,
  deletedArtifactsReviveResponseSchemaV20,
  deletedArtifactsReviveRequestSchemaV21,
  deletedArtifactsReviveResponseSchemaV21,
  artifactVersionSettingsGetRequestSchema,
  artifactVersionSettingsGetResponseSchema,
  artifactVersionSettingsSetEnabledRequestSchema,
  artifactVersionSettingsSetRetentionPolicyRequestSchema,
  artifactVersionSettingsClearHistoryRequestSchema,
  artifactVersionSettingsCommandResponseSchema,
} from "@traycer/protocol/host/epic/artifact-versions";
import {
  refusedChangesDismissRequestSchema,
  refusedChangesDismissResponseSchema,
} from "@traycer/protocol/host/epic/refused-changes";
import {
  fetchArtifactAttachmentRequestSchema,
  fetchArtifactAttachmentResponseSchema,
} from "@traycer/protocol/host/epic/artifact-attachment";
import {
  attachEnvironmentRequestSchema,
  attachEnvironmentRequestSchemaV20,
  attachEnvironmentResponseSchema,
  attachEnvironmentResponseSchemaV20,
} from "@traycer/protocol/host/epic/environment-attachment";
import {
  localHistoryReadRequestSchema,
  localHistoryReadResponseSchema,
  localHistoryReadResponseSchemaPre11,
} from "@traycer/protocol/host/epic/local-history";

// The History page. The line starts at 1.11, the minor every peer that passes
// the compatibility epoch speaks.
export const epicListTasksV111 = defineRpcContract({
  method: "epic.listTasks",
  schemaVersion: { major: 1, minor: 11 } as const,
  requestSchema: listTasksRequestSchemaPre113,
  responseSchema: listTasksResponseSchemaPre112,
});

export const epicListTasksV112 = defineRpcContract({
  method: "epic.listTasks",
  schemaVersion: { major: 1, minor: 12 } as const,
  requestSchema: listTasksRequestSchemaPre113,
  responseSchema: listTasksResponseSchemaPre114,
});

export const epicListTasksUpgradeV111ToV112 = defineUpgradePath<
  typeof epicListTasksV111,
  typeof epicListTasksV112
>({
  from: epicListTasksV111.schemaVersion,
  to: epicListTasksV112.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});

export const epicListTasksV113 = defineRpcContract({
  method: "epic.listTasks",
  schemaVersion: { major: 1, minor: 13 } as const,
  requestSchema: listTasksRequestSchema,
  responseSchema: listTasksResponseSchemaPre114,
});

export const epicListTasksUpgradeV112ToV113 = defineUpgradePath<
  typeof epicListTasksV112,
  typeof epicListTasksV113
>({
  from: epicListTasksV112.schemaVersion,
  to: epicListTasksV113.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});

// Personal cloud preference. Optional/non-floor so clients retain the released
// unary handshake against older hosts and receive E_HOST_UNSUPPORTED only when
// they try to change a pin.
export const epicSetPinnedV10 = defineRpcContract({
  method: "epic.setPinned",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: setEpicPinnedRequestSchema,
  responseSchema: setEpicPinnedResponseSchemaPre11,
});

// `epic.setPinned@1.1` states the durability `home` of the epic it just
// pinned. Request is unchanged from 1.0.
//
// The released line is cloud-only by CONSTRUCTION, not by declaration: the
// host's only arm writes to the cloud, so a local-homed epic 404s. A host that
// grows a local arm therefore changes what a success MEANS, and a `@1.0`
// response has no room to say so. The client gating its pin control on this
// minor is what keeps the two facts - "this host can pin a local-homed epic"
// and "this response tells me which store took it" - from being negotiated
// separately and disagreeing.
export const epicSetPinnedV11 = defineRpcContract({
  method: "epic.setPinned",
  schemaVersion: { major: 1, minor: 1 } as const,
  requestSchema: setEpicPinnedRequestSchema,
  responseSchema: setEpicPinnedResponseSchema,
});

export const epicSetPinnedUpgradeV10ToV11 = defineUpgradePath<
  typeof epicSetPinnedV10,
  typeof epicSetPinnedV11
>({
  from: epicSetPinnedV10.schemaVersion,
  to: epicSetPinnedV11.schemaVersion,
  upgradeRequest: (request) => request,
  // `home` stays ABSENT rather than becoming `"cloud"`. A `@1.0` host's
  // success does happen to be a cloud write today, but synthesizing the marker
  // here would hand a client the same unearned certainty the minor exists to
  // remove, and it would survive a host that later serves the pin locally on a
  // still-`@1.0`-negotiated connection.
  upgradeResponse: (response) => response,
});

// Ordered list of the viewer's pinned tasks with the current pin version.
// Optional/non-floor so older hosts keep the released handshake.
export const epicListPinnedV10 = defineRpcContract({
  method: "epic.listPinned",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: listPinnedTasksRequestSchema,
  responseSchema: listPinnedTasksResponseSchema,
});

// Saves a full pin order against the viewer's expected pin version.
// Optional/non-floor so older hosts keep the released handshake.
export const epicReorderPinnedV10 = defineRpcContract({
  method: "epic.reorderPinned",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: reorderPinnedTasksRequestSchema,
  responseSchema: reorderPinnedTasksResponseSchema,
});

// Personal cloud recency. Optional/non-floor so older hosts remain compatible;
// route activation silently skips the write when the capability is absent.
export const epicRecordViewedV10 = defineRpcContract({
  method: "epic.recordViewed",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: recordEpicViewedRequestSchema,
  responseSchema: recordEpicViewedResponseSchema,
});

// Batch resolve task ids to their list rows, for titles and context. Optional
// (non-floor): a host without it fails only this call with E_HOST_UNSUPPORTED.
// The line starts at 1.5, the minor every peer that passes the compatibility
// epoch speaks.
export const epicGetTaskContextsV15 = defineRpcContract({
  method: "epic.getTaskContexts",
  schemaVersion: { major: 1, minor: 5 } as const,
  requestSchema: getTaskContextsRequestSchema,
  responseSchema: getTaskContextsResponseSchemaPre16,
});

// `@1.6` adds the `ownerEnvironmentIdByTaskId` sibling map beside the frozen
// `tasks` record so context-resolved tasks carry authoritative ownership.
export const epicGetTaskContextsV16 = defineRpcContract({
  method: "epic.getTaskContexts",
  schemaVersion: { major: 1, minor: 6 } as const,
  requestSchema: getTaskContextsRequestSchema,
  responseSchema: getTaskContextsResponseSchemaPre17,
});

// `@1.7` adds `syncPendingTaskIds`: the found tasks whose first upload from the
// answering computer has not finished.
export const epicGetTaskContextsV17 = defineRpcContract({
  method: "epic.getTaskContexts",
  schemaVersion: { major: 1, minor: 7 } as const,
  requestSchema: getTaskContextsRequestSchema,
  responseSchema: getTaskContextsResponseSchemaPre18,
});

export const epicGetTaskContextsUpgradeV15ToV16 = defineUpgradePath<
  typeof epicGetTaskContextsV15,
  typeof epicGetTaskContextsV16
>({
  from: epicGetTaskContextsV15.schemaVersion,
  to: epicGetTaskContextsV16.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});

export const epicGetTaskContextsUpgradeV16ToV17 = defineUpgradePath<
  typeof epicGetTaskContextsV16,
  typeof epicGetTaskContextsV17
>({
  from: epicGetTaskContextsV16.schemaVersion,
  to: epicGetTaskContextsV17.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});

// `epic.create@1.0` - host-side entry point for the CloudData epic create
// mutation. The host request accepts local workspace paths before they are
// stamped with the persisted device ID; the resolver normalizes those before
// calling the stricter CloudData HTTP contract.
export const epicCreateV10 = defineRpcContract({
  method: "epic.create",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: createEpicRequestSchema,
  responseSchema: createEpicResponseSchemaPre11,
});

/**
 * `epic.create@1.1` - the create refusal, carried as data.
 *
 * The host's local-store create refusal was THROWN and flattened to an
 * `RPC_ERROR` string. `LOCAL_STORE_UNAVAILABLE` is not an `RPC_ERROR_CODES`
 * member, so the client could not recover the remedy from prose and could only
 * surface the sentence - no Repair action, no branch on the cause. This minor
 * gives the refusal the same treatment the open path already gives it
 * (`SnapshotFetchError.localStoreRemedy`) and `host.rebindLocalStore` already
 * gives its own refusal.
 *
 * The response grows by an optional key rather than gaining a `status` union
 * arm; `createEpicResponseSchema`'s own note has the reasoning, and the short
 * version is that a shape change on a floor method costs a major whose
 * downgrade could not represent a refusal anyway.
 */
export const epicCreateV11 = defineRpcContract({
  method: "epic.create",
  schemaVersion: { major: 1, minor: 1 } as const,
  requestSchema: createEpicRequestSchema,
  responseSchema: createEpicResponseSchema,
});

export const epicCreateUpgradeV10ToV11 = defineUpgradePath<
  typeof epicCreateV10,
  typeof epicCreateV11
>({
  from: epicCreateV10.schemaVersion,
  to: epicCreateV11.schemaVersion,
  upgradeRequest: (request) => request,
  // No synthesized `refusal`. A `@1.0` host that could not create THREW, and
  // that error is already travelling its own path; manufacturing a refusal
  // here would invent a `kind` and a `remedy` this host never said, and the
  // client would offer a Repair action on a guess.
  upgradeResponse: (response) => response,
});

/**
 * `epic.create@1.2` - images by reference, and the worktree off the response
 * path.
 *
 * Two optional REQUEST fields, both on new instances forked down to the
 * initial-message leaf (`createEpicRequestSchemaV12`, and the freeze argument
 * in `unary-schemas.ts`) - but they are not the same KIND of field, and the
 * distinction matters to anyone setting them.
 *
 * `chat.initialMessage.attachmentsByHash` STATES A PROPERTY OF THE DOCUMENT:
 * that its `imageAttachment` nodes are hash-only, so the host must resolve
 * them from the requester's draft blob tier before the commit point. Both
 * create surfaces derive it from the content they are dispatching rather than
 * electing it, so it is never a caller-chosen mode.
 *
 * `chat.deferWorktreeProvisioning` IS the caller-chosen one: a caller that
 * owns a resend and a setup card opts out of a synchronous `git worktree add`
 * inside the response.
 *
 * One RESPONSE change: `refusal` is re-typed onto `epicCreateRefusalKindSchemaV12`,
 * which adds `missing-attachment-bytes`. A value added to the released enum
 * would be a BLOCKING same-version change on a host→client slot - every `@1.1`
 * client fails the whole response parse on a kind it does not know - so the
 * kind arrives with this minor, on this minor's own instances, and the host
 * emits it only at a negotiated minor that can carry it.
 */
export const epicCreateV12 = defineRpcContract({
  method: "epic.create",
  schemaVersion: { major: 1, minor: 2 } as const,
  requestSchema: createEpicRequestSchemaV12,
  responseSchema: createEpicResponseSchemaV12,
});

// Absent `@1.2` flags mean no upload by hash and a wait for the worktree.
// `@1.1` names no sending machine, so add `sentFromHostId: null` to an
// initial message. Responses pass through because `@1.2` accepts all
// `@1.1` refusal kinds.
export const epicCreateUpgradeV11ToV12 = defineUpgradePath<
  typeof epicCreateV11,
  typeof epicCreateV12
>({
  from: epicCreateV11.schemaVersion,
  to: epicCreateV12.schemaVersion,
  upgradeRequest: (request) => ({
    ...request,
    chat:
      request.chat === null || request.chat === undefined
        ? request.chat
        : {
            ...request.chat,
            initialMessage:
              request.chat.initialMessage === null
                ? null
                : { ...request.chat.initialMessage, sentFromHostId: null },
          },
  }),
  upgradeResponse: (response) => response,
});

/**
 * `epic.create@1.3` - the epic's owner: `owner` names the person
 * or one of their teams, `null` the person. The request is a stripping object,
 * so the field is additive and rides a minor; the response is `@1.2`'s,
 * unchanged.
 */
export const epicCreateV13 = defineRpcContract({
  method: "epic.create",
  schemaVersion: { major: 1, minor: 3 } as const,
  requestSchema: createEpicRequestSchemaV13,
  responseSchema: createEpicResponseSchemaV12,
});

// A `@1.2` caller named no owner, which is the person: the upgrade fills the
// honest `null`. The response is the same instance both sides.
export const epicCreateUpgradeV12ToV13 = defineUpgradePath<
  typeof epicCreateV12,
  typeof epicCreateV13
>({
  from: epicCreateV12.schemaVersion,
  to: epicCreateV13.schemaVersion,
  upgradeRequest: (request) => ({ ...request, owner: null }),
  upgradeResponse: (response) => response,
});

// `epic.batchDelete@1.0` - host-side entry point for the CloudData
// task batch-delete mutation (POST /api/tasks/batch-delete). Accepts a
// mixed list of epic and phase ids; returns per-id success/error details.
// Single-row deletions reuse this contract by passing a one-element `ids`
// array, so there is no parallel single-id host RPC.
export const epicBatchDeleteV10 = defineRpcContract({
  method: "epic.batchDelete",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: batchDeleteRequestSchema,
  responseSchema: batchDeleteResponseSchemaPre11,
});

// `@1.1` states the durability `home` each deletion landed in, per id. The
// request is unchanged. See `unary-schemas.ts` for why the tombstone SCOPE is
// unanswerable without it, and why a batch needs the marker per row rather
// than per response.
export const epicBatchDeleteV11 = defineRpcContract({
  method: "epic.batchDelete",
  schemaVersion: { major: 1, minor: 1 } as const,
  requestSchema: batchDeleteRequestSchema,
  responseSchema: batchDeleteResponseSchema,
});

export const epicBatchDeleteUpgradeV10ToV11 = defineUpgradePath<
  typeof epicBatchDeleteV10,
  typeof epicBatchDeleteV11
>({
  from: epicBatchDeleteV10.schemaVersion,
  to: epicBatchDeleteV11.schemaVersion,
  upgradeRequest: (request) => request,
  // `home` stays ABSENT on every upgraded row. The marker licenses an
  // ACCOUNT-WIDE tombstone, which is the destructive direction, and a `@1.0`
  // host produced no evidence for it - so absence must keep meaning "scope
  // this to the host that issued the delete", exactly as a released client
  // already reads it.
  upgradeResponse: (response) => ({
    results: response.results.map((result) => ({ ...result })),
  }),
});

export const epicRemoveRepoV10 = defineRpcContract({
  method: "epic.removeRepo",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: removeEpicRepoRequestSchema,
  responseSchema: removeEpicRepoResponseSchema,
});

export const epicMentionEpicsV10 = defineRpcContract({
  method: "epic.mentionEpics",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: epicMentionEpicsRequestSchema,
  responseSchema: epicMentionEpicsResponseSchema,
});

export const epicMentionSpecsV10 = defineRpcContract({
  method: "epic.mentionSpecs",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: epicMentionArtifactsRequestSchema,
  responseSchema: epicMentionSpecsResponseSchema,
});

export const epicMentionTicketsV10 = defineRpcContract({
  method: "epic.mentionTickets",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: epicMentionArtifactsRequestSchema,
  responseSchema: epicMentionTicketsResponseSchema,
});

export const epicMentionStoriesV10 = defineRpcContract({
  method: "epic.mentionStories",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: epicMentionArtifactsRequestSchema,
  responseSchema: epicMentionStoriesResponseSchema,
});

export const epicMentionReviewsV10 = defineRpcContract({
  method: "epic.mentionReviews",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: epicMentionArtifactsRequestSchema,
  responseSchema: epicMentionReviewsResponseSchema,
});

/**
 * HTML artifacts, canvases and files joined the `@` picker after the released
 * floor was frozen, so they ride one optional method (registered with
 * `degrade: { kind: "unsupported" }`): a host that predates it simply lists
 * none, and the picker still shows the four markdown kinds.
 */
export const epicMentionArtifactsV10 = defineRpcContract({
  method: "epic.mentionArtifacts",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: epicMentionArtifactsRequestSchema,
  responseSchema: epicMentionArtifactsResponseSchema,
});

/**
 * The task's hosts, each with its owner principal and whether the reading
 * host's principal reaches it: a pass-through of traycer-server's task host
 * list with the request's own credential. Optional (non-floor): a host without
 * it degrades `unsupported`, and the client shows no host list.
 */
export const epicListTaskHostsV10 = defineRpcContract({
  method: "epic.listTaskHosts",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: listTaskHostsRequestSchema,
  responseSchema: listTaskHostsResponseSchema,
});

// `epic.listCollaborators@1.0` - host-side entry point for the
// CloudData epic-collaborators query, on the hand-frozen released row.
export const epicListCollaboratorsV10 = defineRpcContract({
  method: "epic.listCollaborators",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: listEpicCollaboratorsRequestSchema,
  responseSchema: listEpicCollaboratorsResponseSchemaPre11,
});

// `epic.listCollaborators@1.1` adds `environmentId` to each row (Tracy Bots):
// the environment whose principal owns the task, on that Owner row only.
export const epicListCollaboratorsV11 = defineRpcContract({
  method: "epic.listCollaborators",
  schemaVersion: { major: 1, minor: 1 } as const,
  requestSchema: listEpicCollaboratorsRequestSchema,
  responseSchema: listEpicCollaboratorsResponseSchemaPre12,
});

/**
 * A 1.0 host knows no environment owner: each of its rows upgrades with
 * `environmentId: null`, which renders as today's plain team share.
 */
function upgradeCollaboratorListV10ToV11(
  response: ListEpicCollaboratorsResponsePre11,
): ListEpicCollaboratorsResponse {
  return {
    ...response,
    collaborators: response.collaborators.map((entry) => ({
      ...entry,
      environmentId: null,
    })),
  };
}

export const epicListCollaboratorsUpgradeV10ToV11 = defineUpgradePath<
  typeof epicListCollaboratorsV10,
  typeof epicListCollaboratorsV11
>({
  from: epicListCollaboratorsV10.schemaVersion,
  to: epicListCollaboratorsV11.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: upgradeCollaboratorListV10ToV11,
});

export const epicListCollaboratorsV12 = defineRpcContract({
  method: "epic.listCollaborators",
  schemaVersion: { major: 1, minor: 2 } as const,
  requestSchema: listEpicCollaboratorsRequestSchema,
  responseSchema: listEpicCollaboratorsResponseSchema,
});

export const epicListCollaboratorsUpgradeV11ToV12 = defineUpgradePath<
  typeof epicListCollaboratorsV11,
  typeof epicListCollaboratorsV12
>({
  from: epicListCollaboratorsV11.schemaVersion,
  to: epicListCollaboratorsV12.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});

// Artifact mutations - resolver bodies added in subsequent tickets.
export const epicCreateArtifactV10 = defineRpcContract({
  method: "epic.createArtifact",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: createArtifactRequestSchemaPreHtml,
  responseSchema: createArtifactResponseSchema,
});

/** 1.1 adds the new artifact kinds; 1.0 keeps its frozen schemas. */
export const epicCreateArtifactV11 = defineRpcContract({
  method: "epic.createArtifact",
  schemaVersion: { major: 1, minor: 1 } as const,
  requestSchema: createArtifactRequestSchema,
  responseSchema: createArtifactResponseSchema,
});
export const epicCreateArtifactUpgradeV10ToV11 = defineUpgradePath<
  typeof epicCreateArtifactV10,
  typeof epicCreateArtifactV11
>({
  from: epicCreateArtifactV10.schemaVersion,
  to: epicCreateArtifactV11.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});

export const epicCreateArtifactV12 = defineRpcContract({
  method: "epic.createArtifact",
  schemaVersion: { major: 1, minor: 2 } as const,
  requestSchema: createArtifactRequestSchema,
  responseSchema: createArtifactResponseSchemaV12,
});
export const epicCreateArtifactUpgradeV11ToV12 = defineUpgradePath<
  typeof epicCreateArtifactV11,
  typeof epicCreateArtifactV12
>({
  from: epicCreateArtifactV11.schemaVersion,
  to: epicCreateArtifactV12.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => ({ ...response, committedSeq: null }),
});

export const epicDeleteArtifactV10 = defineRpcContract({
  method: "epic.deleteArtifact",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: deleteArtifactRequestSchema,
  responseSchema: deleteArtifactResponseSchema,
});

export const epicDeleteArtifactV11 = defineRpcContract({
  method: "epic.deleteArtifact",
  schemaVersion: { major: 1, minor: 1 } as const,
  requestSchema: deleteArtifactRequestSchema,
  responseSchema: deleteArtifactResponseSchemaV11,
});
export const epicDeleteArtifactUpgradeV10ToV11 = defineUpgradePath<
  typeof epicDeleteArtifactV10,
  typeof epicDeleteArtifactV11
>({
  from: epicDeleteArtifactV10.schemaVersion,
  to: epicDeleteArtifactV11.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => ({ ...response, committedSeq: null }),
});

export const epicUpdateArtifactStatusV10 = defineRpcContract({
  method: "epic.updateArtifactStatus",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: updateArtifactStatusRequestSchema,
  responseSchema: updateArtifactStatusResponseSchema,
});

export const epicUpdateArtifactStatusV11 = defineRpcContract({
  method: "epic.updateArtifactStatus",
  schemaVersion: { major: 1, minor: 1 } as const,
  requestSchema: updateArtifactStatusRequestSchema,
  responseSchema: updateArtifactStatusResponseSchemaV11,
});
export const epicUpdateArtifactStatusUpgradeV10ToV11 = defineUpgradePath<
  typeof epicUpdateArtifactStatusV10,
  typeof epicUpdateArtifactStatusV11
>({
  from: epicUpdateArtifactStatusV10.schemaVersion,
  to: epicUpdateArtifactStatusV11.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => ({ ...response, committedSeq: null }),
});

export const epicRenameArtifactV10 = defineRpcContract({
  method: "epic.renameArtifact",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: renameArtifactRequestSchema,
  responseSchema: renameArtifactResponseSchema,
});

export const epicRenameArtifactV11 = defineRpcContract({
  method: "epic.renameArtifact",
  schemaVersion: { major: 1, minor: 1 } as const,
  requestSchema: renameArtifactRequestSchema,
  responseSchema: renameArtifactResponseSchemaV11,
});
export const epicRenameArtifactUpgradeV10ToV11 = defineUpgradePath<
  typeof epicRenameArtifactV10,
  typeof epicRenameArtifactV11
>({
  from: epicRenameArtifactV10.schemaVersion,
  to: epicRenameArtifactV11.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => ({ ...response, committedSeq: null }),
});

export const epicReparentArtifactV10 = defineRpcContract({
  method: "epic.reparentArtifact",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: reparentArtifactRequestSchema,
  responseSchema: reparentArtifactResponseSchema,
});

export const epicReparentArtifactV11 = defineRpcContract({
  method: "epic.reparentArtifact",
  schemaVersion: { major: 1, minor: 1 } as const,
  requestSchema: reparentArtifactRequestSchema,
  responseSchema: reparentArtifactResponseSchemaV11,
});
export const epicReparentArtifactUpgradeV10ToV11 = defineUpgradePath<
  typeof epicReparentArtifactV10,
  typeof epicReparentArtifactV11
>({
  from: epicReparentArtifactV10.schemaVersion,
  to: epicReparentArtifactV11.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => ({ ...response, committedSeq: null }),
});

// Chat mutations - resolver bodies added in subsequent tickets.
export const epicCreateChatV10 = defineRpcContract({
  method: "epic.createChat",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: createChatRequestSchema,
  responseSchema: createChatResponseSchema,
});

// v1.1 widens `forkSource` to a discriminated union (chat-sync-v2 ticket 34B1):
// the existing precise-boundary shape, tagged `boundary: "assistantMessage"`,
// beside a new `boundary: "latest"` variant that names only the source chat -
// the host resolves the boundary itself via `buildLatestCheckpointForkSeed`.
// Keep the released `epic.createChat@1.0` shape frozen. See
// `createChatForkSourceSchemaV11` in `unary-schemas.ts`.
export const epicCreateChatV11 = defineRpcContract({
  method: "epic.createChat",
  schemaVersion: { major: 1, minor: 1 } as const,
  requestSchema: createChatRequestSchemaV11,
  responseSchema: createChatResponseSchema,
});

// A v1.0 request's `forkSource` (when present) is always the precise-boundary
// shape - it is the ONLY shape v1.0 could ever send - so the upgrade tags it
// `boundary: "assistantMessage"` and leaves every other field untouched.
// `null`/`undefined` pass through unchanged (no fork requested). The response
// is identical between the two minors.
//
// `sourceOwnerUserId` is filled with the honest `null` - "the client genuinely
// does not know who owns this" - which the host reads as "no hint" and falls
// back to its own registry facts exactly as before. A v1.0 caller has no owner
// hint to give: the field did not exist on its fork source at all.
export const epicCreateChatUpgradeV10ToV11 = defineUpgradePath<
  typeof epicCreateChatV10,
  typeof epicCreateChatV11
>({
  from: epicCreateChatV10.schemaVersion,
  to: epicCreateChatV11.schemaVersion,
  upgradeRequest: (request) => ({
    ...request,
    forkSource:
      request.forkSource === null || request.forkSource === undefined
        ? request.forkSource
        : // Named fields, not `{boundary, ...request.forkSource}`: a spread
          // AFTER the tag is only safe because a v1.0 request's `forkSource`
          // never carries its own `boundary` key today, a fact that requires
          // reading `unary-schemas.ts` to know - constructed explicitly here
          // so it stays correct even if that stops being true.
          {
            boundary: "assistantMessage" as const,
            sourceChatId: request.forkSource.sourceChatId,
            assistantMessageId: request.forkSource.assistantMessageId,
            interviewBlockId: request.forkSource.interviewBlockId,
            carriedInterviews: request.forkSource.carriedInterviews,
            sourceOwnerUserId: null,
          },
  }),
  upgradeResponse: (response) => response,
});

/**
 * `epic.createChat@1.2` - the `epic.create@1.2` pair of request fields, and the
 * first `refusal` this method has ever carried.
 *
 * The request is `createChatRequestSchemaV11` extended (never the `@1.0` base,
 * or `@1.1`'s widened `forkSource` would be silently re-narrowed); the response
 * grows an optional `refusal` over the same `@1.2` refusal instance
 * `epic.create@1.2` uses, because the two methods now share the failure mode
 * that produces it.
 *
 * A `refusal` on THIS method needs the emission gate even more than
 * `epic.create`'s did: `@1.0` and `@1.1` have no such key, so a stripped
 * refusal leaves `{ chatId }` - a body that reads as a chat that exists. The
 * host emits it only at a negotiated minor >= 2 and throws below that.
 */
export const epicCreateChatV12 = defineRpcContract({
  method: "epic.createChat",
  schemaVersion: { major: 1, minor: 2 } as const,
  requestSchema: createChatRequestSchemaV12,
  responseSchema: createChatResponseSchemaV12,
});

// The response upgrade is the identity, for the same reason as
// `epicCreateUpgradeV11ToV12`'s: it only GAINS an optional key a `@1.1` host
// never set. The request upgrade fills the one `@1.2` key that is not an
// additive optional: a `@1.1` caller's initial message names no machine, so
// its `sentFromHostId` is the honest `null`. `attachmentsByHash` and
// `deferWorktreeProvisioning` stay absent, which already means `false`.
export const epicCreateChatV13 = defineRpcContract({
  method: "epic.createChat",
  schemaVersion: { major: 1, minor: 3 } as const,
  requestSchema: createChatRequestSchemaV13,
  responseSchema: createChatResponseSchemaV12,
});

// Both upgrades are the identity: `@1.3` only gains an optional request key a
// `@1.2` caller never sends, and its response is `@1.2`'s.
export const epicCreateChatUpgradeV12ToV13 = defineUpgradePath<
  typeof epicCreateChatV12,
  typeof epicCreateChatV13
>({
  from: epicCreateChatV12.schemaVersion,
  to: epicCreateChatV13.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});

export const epicCreateChatUpgradeV11ToV12 = defineUpgradePath<
  typeof epicCreateChatV11,
  typeof epicCreateChatV12
>({
  from: epicCreateChatV11.schemaVersion,
  to: epicCreateChatV12.schemaVersion,
  upgradeRequest: (request) => ({
    ...request,
    initialMessage:
      request.initialMessage === null || request.initialMessage === undefined
        ? request.initialMessage
        : { ...request.initialMessage, sentFromHostId: null },
  }),
  upgradeResponse: (response) => response,
});

export const epicRenameChatV10 = defineRpcContract({
  method: "epic.renameChat",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: renameChatRequestSchema,
  responseSchema: renameChatResponseSchema,
});

// Optional (non-floor) capability: narrow profile-only settings update - the
// host patches its own authoritative persisted tuple. See the schema doc in
// `unary-schemas.ts` for why no sibling model/harness update exists.
export const epicUpdateChatProfileV10 = defineRpcContract({
  method: "epic.updateChatProfile",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: updateChatProfileRequestSchema,
  responseSchema: updateChatProfileResponseSchema,
});

export const epicDeleteChatV10 = defineRpcContract({
  method: "epic.deleteChat",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: deleteChatRequestSchema,
  responseSchema: deleteChatResponseSchemaV10,
});

export const epicDeleteChatV11 = defineRpcContract({
  method: "epic.deleteChat",
  schemaVersion: { major: 1, minor: 1 } as const,
  requestSchema: deleteChatRequestSchema,
  responseSchema: deleteChatResponseSchemaV11,
});

// v1.2 adds `outcome`: whether the receiving host enacted the delete on its own
// record (`applied`) or, not being the owner, wrote it to the cloud row for the
// owner to finish (`requested`). See `agentRecordWriteOutcomeSchema`.
export const epicDeleteChatV12 = defineRpcContract({
  method: "epic.deleteChat",
  schemaVersion: { major: 1, minor: 2 } as const,
  requestSchema: deleteChatRequestSchema,
  responseSchema: deleteChatResponseSchema,
});

export const epicDeleteChatUpgradeV10ToV11 = defineUpgradePath<
  typeof epicDeleteChatV10,
  typeof epicDeleteChatV11
>({
  from: epicDeleteChatV10.schemaVersion,
  to: epicDeleteChatV11.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => ({ ...response, publicationChatId: null }),
});

// A peer on 1.1 or earlier has no non-owner branch: it only ever enacts the
// delete on its own record, so its answer is `applied`.
export const epicDeleteChatUpgradeV11ToV12 = defineUpgradePath<
  typeof epicDeleteChatV11,
  typeof epicDeleteChatV12
>({
  from: epicDeleteChatV11.schemaVersion,
  to: epicDeleteChatV12.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => ({ ...response, outcome: "applied" }),
});

// Optional (non-floor) capability: a chat and everything under it in one
// request. A new name, not a field on `epic.deleteChat`: a client strips a
// field an older host does not know, and that host would then delete the one
// chat, answer success and leave its workers behind.
export const epicDeleteChatGroupV10 = defineRpcContract({
  method: "epic.deleteChatGroup",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: deleteChatGroupRequestSchema,
  responseSchema: deleteChatGroupResponseSchema,
});

export const epicReparentChatV10 = defineRpcContract({
  method: "epic.reparentChat",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: reparentChatRequestSchemaV10,
  responseSchema: reparentChatResponseSchema,
});

// Older hosts must never interpret promotion as a generic parent clear.
export const epicReparentChatV11 = defineRpcContract({
  method: "epic.reparentChat",
  schemaVersion: { major: 1, minor: 1 } as const,
  requestSchema: reparentChatRequestSchema,
  responseSchema: reparentChatResponseSchema,
});

export const epicReparentChatUpgradeV10ToV11 = defineUpgradePath<
  typeof epicReparentChatV10,
  typeof epicReparentChatV11
>({
  from: epicReparentChatV10.schemaVersion,
  to: epicReparentChatV11.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});

// Optional (non-floor) capability: durable host-backed archive toggle for a
// chat or terminal-agent record. Registered with a `degrade: unsupported`
// strategy (see registry.ts) so an old host that lacks it fails only this
// call - it must never enter the released floor, which would be
// handshake-fatal for existing peers. See the schema doc in `unary-schemas.ts`.
export const epicSetChatArchivedV10 = defineRpcContract({
  method: "epic.setChatArchived",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: setChatArchivedRequestSchema,
  responseSchema: setChatArchivedResponseSchemaV10,
});

// v1.1 adds `outcome` (see `agentRecordWriteOutcomeSchema`). Still optional:
// the method keeps its `degrade: unsupported` registration.
export const epicSetChatArchivedV11 = defineRpcContract({
  method: "epic.setChatArchived",
  schemaVersion: { major: 1, minor: 1 } as const,
  requestSchema: setChatArchivedRequestSchema,
  responseSchema: setChatArchivedResponseSchema,
});

// A 1.0 peer only ever enacts the archive on its own record.
export const epicSetChatArchivedUpgradeV10ToV11 = defineUpgradePath<
  typeof epicSetChatArchivedV10,
  typeof epicSetChatArchivedV11
>({
  from: epicSetChatArchivedV10.schemaVersion,
  to: epicSetChatArchivedV11.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => ({ ...response, outcome: "applied" }),
});

/**
 * Optional (non-floor) capability - see the registry entry for why a new method
 * NAME may only ride the optional channel. Old source hosts simply do not
 * advertise it, the caller gets `E_HOST_UNSUPPORTED` for this call alone, and
 * the fork dialog treats that as "unknown" rather than as "unpublished".
 */
export const epicChatPublicationStateV10 = defineRpcContract({
  method: "epic.chatPublicationState",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: chatPublicationStateRequestSchema,
  responseSchema: chatPublicationStateResponseSchema,
});

/**
 * Optional (non-floor) capability: a new method NAME rides the optional
 * channel, so a host that predates it answers `E_HOST_UNSUPPORTED` for this
 * call alone and the handshake is untouched.
 */
export const epicAttachEnvironmentV10 = defineRpcContract({
  method: "epic.attachEnvironment",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: attachEnvironmentRequestSchema,
  responseSchema: attachEnvironmentResponseSchema,
});

/**
 * `epic.attachEnvironment@2.0`, the prepare without the cloud attachment;
 * `@1.0` stays registered beside it. Not an agent capability.
 */
export const epicAttachEnvironmentV20 = defineRpcContract({
  method: "epic.attachEnvironment",
  schemaVersion: { major: 2, minor: 0 } as const,
  requestSchema: attachEnvironmentRequestSchemaV20,
  responseSchema: attachEnvironmentResponseSchemaV20,
});

/**
 * Never run: `@2.0` has no downgrade, so a host refuses a `@1.0` caller and an app
 * meets a `@1.0`-only host as unsupported.
 */
export const epicAttachEnvironmentUpgradeV10ToV20 = defineUpgradePath<
  typeof epicAttachEnvironmentV10,
  typeof epicAttachEnvironmentV20
>({
  from: epicAttachEnvironmentV10.schemaVersion,
  to: epicAttachEnvironmentV20.schemaVersion,
  upgradeRequest: () => {
    throw new Error(
      "epic.attachEnvironment v1.0 requests cannot be upgraded to v2.0: v2.0 attaches nothing",
    );
  },
  upgradeResponse: () => {
    throw new Error(
      "epic.attachEnvironment v1.0 responses cannot be upgraded to v2.0: v1.0's attached is not v2.0's prepared",
    );
  },
});

/**
 * Optional (non-floor): the host's local History contribution, read with no
 * cloud call. See `local-history.ts`.
 */
export const epicLocalHistoryReadV10 = defineRpcContract({
  method: "epic.localHistory.read",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: localHistoryReadRequestSchema,
  responseSchema: localHistoryReadResponseSchemaPre11,
});

export const epicLocalHistoryReadV11 = defineRpcContract({
  method: "epic.localHistory.read",
  schemaVersion: { major: 1, minor: 1 } as const,
  requestSchema: localHistoryReadRequestSchema,
  responseSchema: localHistoryReadResponseSchema,
});

export const epicLocalHistoryReadUpgradeV10ToV11 = defineUpgradePath<
  typeof epicLocalHistoryReadV10,
  typeof epicLocalHistoryReadV11
>({
  from: epicLocalHistoryReadV10.schemaVersion,
  to: epicLocalHistoryReadV11.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});

export const epicPrepareArtifactImageV10 = defineRpcContract({
  method: "epic.prepareArtifactImage",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: prepareArtifactImageRequestSchema,
  responseSchema: prepareArtifactImageResponseSchema,
});

export const epicFinishArtifactImageV10 = defineRpcContract({
  method: "epic.finishArtifactImage",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: finishArtifactImageRequestSchema,
  responseSchema: finishArtifactImageResponseSchema,
});

// `epic.updateTitle@1.0` - uses the same updateEpicRequestSchema /
// updateEpicResponseSchema instances as cloudDataRpcRegistry["epic.update"]
// (enforced by epic-update-title-instance-identity.test.ts).
export const epicUpdateTitleV10 = defineRpcContract({
  method: "epic.updateTitle",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: updateEpicRequestSchema,
  responseSchema: updateEpicResponseSchema,
});

// Collaborator mutations. Each answers the collaborator list after the
// write; 1.1 carries the same `environmentId` row as
// `epic.listCollaborators@1.1`, so a client that writes the answer into its
// list cache keeps the Owner row. 1.0 answers the hand-frozen released row.
export const epicGrantAccessV10 = defineRpcContract({
  method: "epic.grantAccess",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: grantEpicAccessRequestSchema,
  responseSchema: listEpicCollaboratorsResponseSchemaPre11,
});

export const epicGrantAccessV11 = defineRpcContract({
  method: "epic.grantAccess",
  schemaVersion: { major: 1, minor: 1 } as const,
  requestSchema: grantEpicAccessRequestSchema,
  responseSchema: listEpicCollaboratorsResponseSchemaPre12,
});

export const epicGrantAccessUpgradeV10ToV11 = defineUpgradePath<
  typeof epicGrantAccessV10,
  typeof epicGrantAccessV11
>({
  from: epicGrantAccessV10.schemaVersion,
  to: epicGrantAccessV11.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: upgradeCollaboratorListV10ToV11,
});

export const epicGrantAccessV12 = defineRpcContract({
  method: "epic.grantAccess",
  schemaVersion: { major: 1, minor: 2 } as const,
  requestSchema: grantEpicAccessRequestSchema,
  responseSchema: grantEpicAccessResponseSchema,
});

export const epicGrantAccessUpgradeV11ToV12 = defineUpgradePath<
  typeof epicGrantAccessV11,
  typeof epicGrantAccessV12
>({
  from: epicGrantAccessV11.schemaVersion,
  to: epicGrantAccessV12.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});

// 1.3 adds `missedInviteIndices` to the answer. A 1.2 peer's answer upgrades
// without it, and a 1.2 caller's response schema strips it.
export const epicGrantAccessV13 = defineRpcContract({
  method: "epic.grantAccess",
  schemaVersion: { major: 1, minor: 3 } as const,
  requestSchema: grantEpicAccessRequestSchema,
  responseSchema: grantEpicAccessResponseSchemaV13,
});

export const epicGrantAccessUpgradeV12ToV13 = defineUpgradePath<
  typeof epicGrantAccessV12,
  typeof epicGrantAccessV13
>({
  from: epicGrantAccessV12.schemaVersion,
  to: epicGrantAccessV13.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});

export const epicBatchUpdateRolesV10 = defineRpcContract({
  method: "epic.batchUpdateRoles",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: batchUpdateEpicRolesRequestSchema,
  responseSchema: listEpicCollaboratorsResponseSchemaPre11,
});

export const epicBatchUpdateRolesV11 = defineRpcContract({
  method: "epic.batchUpdateRoles",
  schemaVersion: { major: 1, minor: 1 } as const,
  requestSchema: batchUpdateEpicRolesRequestSchema,
  responseSchema: listEpicCollaboratorsResponseSchemaPre12,
});

export const epicBatchUpdateRolesUpgradeV10ToV11 = defineUpgradePath<
  typeof epicBatchUpdateRolesV10,
  typeof epicBatchUpdateRolesV11
>({
  from: epicBatchUpdateRolesV10.schemaVersion,
  to: epicBatchUpdateRolesV11.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: upgradeCollaboratorListV10ToV11,
});

export const epicBatchUpdateRolesV12 = defineRpcContract({
  method: "epic.batchUpdateRoles",
  schemaVersion: { major: 1, minor: 2 } as const,
  requestSchema: batchUpdateEpicRolesRequestSchema,
  responseSchema: batchUpdateEpicRolesResponseSchema,
});

export const epicBatchUpdateRolesUpgradeV11ToV12 = defineUpgradePath<
  typeof epicBatchUpdateRolesV11,
  typeof epicBatchUpdateRolesV12
>({
  from: epicBatchUpdateRolesV11.schemaVersion,
  to: epicBatchUpdateRolesV12.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});

export const epicRevokeCollaboratorV10 = defineRpcContract({
  method: "epic.revokeCollaborator",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: revokeEpicCollaboratorRequestSchema,
  responseSchema: listEpicCollaboratorsResponseSchemaPre11,
});

export const epicRevokeCollaboratorV11 = defineRpcContract({
  method: "epic.revokeCollaborator",
  schemaVersion: { major: 1, minor: 1 } as const,
  requestSchema: revokeEpicCollaboratorRequestSchema,
  responseSchema: listEpicCollaboratorsResponseSchemaPre12,
});

export const epicRevokeCollaboratorUpgradeV10ToV11 = defineUpgradePath<
  typeof epicRevokeCollaboratorV10,
  typeof epicRevokeCollaboratorV11
>({
  from: epicRevokeCollaboratorV10.schemaVersion,
  to: epicRevokeCollaboratorV11.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: upgradeCollaboratorListV10ToV11,
});

export const epicRevokeCollaboratorV12 = defineRpcContract({
  method: "epic.revokeCollaborator",
  schemaVersion: { major: 1, minor: 2 } as const,
  requestSchema: revokeEpicCollaboratorRequestSchema,
  responseSchema: revokeEpicCollaboratorResponseSchema,
});

export const epicRevokeCollaboratorUpgradeV11ToV12 = defineUpgradePath<
  typeof epicRevokeCollaboratorV11,
  typeof epicRevokeCollaboratorV12
>({
  from: epicRevokeCollaboratorV11.schemaVersion,
  to: epicRevokeCollaboratorV12.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});

/**
 * How one artifact is shared outside its task, asked of the cloud. Optional
 * (non-floor): a host without it degrades `unsupported`, and the client offers
 * no sharing.
 */
export const epicGetArtifactShareV10 = defineRpcContract({
  method: "epic.getArtifactShare",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: getArtifactShareRequestSchema,
  responseSchema: getArtifactShareResponseSchema,
});

/**
 * Changes one artifact's share and answers the share after it. For the owner
 * of a personal task. A change that cannot be made is an `ARTIFACT_SHARE_*` or
 * `TASK_CHANGED` error, and nothing was changed.
 */
export const epicUpdateArtifactShareV10 = defineRpcContract({
  method: "epic.updateArtifactShare",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: updateArtifactShareRequestSchema,
  responseSchema: updateArtifactShareResponseSchema,
});

// Comment-thread mutations - gui-app authors threads against the same Y.Doc
// the host's TiptapCollabProvider owns. Resolvers wrap the existing
// `CommentThreadManager` mutation surface and return synchronous acks.

export const epicCreateCommentThreadV10 = defineRpcContract({
  method: "epic.createCommentThread",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: createCommentThreadRequestSchemaPreHtml,
  responseSchema: createCommentThreadResponseSchemaPreIds,
});

/** 1.1 adds the new artifact kinds; 1.0 keeps its frozen schemas. */
export const epicCreateCommentThreadV11 = defineRpcContract({
  method: "epic.createCommentThread",
  schemaVersion: { major: 1, minor: 1 } as const,
  requestSchema: createCommentThreadRequestSchemaPreAnchor,
  responseSchema: createCommentThreadResponseSchemaPreIds,
});
export const epicCreateCommentThreadUpgradeV10ToV11 = defineUpgradePath<
  typeof epicCreateCommentThreadV10,
  typeof epicCreateCommentThreadV11
>({
  from: epicCreateCommentThreadV10.schemaVersion,
  to: epicCreateCommentThreadV11.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});

/** 1.2 adds the element/text anchors; 1.1 keeps its frozen schemas. */
export const epicCreateCommentThreadV12 = defineRpcContract({
  method: "epic.createCommentThread",
  schemaVersion: { major: 1, minor: 2 } as const,
  requestSchema: createCommentThreadRequestSchemaPreCanvasPoint,
  responseSchema: createCommentThreadResponseSchemaPreIds,
});
export const epicCreateCommentThreadUpgradeV11ToV12 = defineUpgradePath<
  typeof epicCreateCommentThreadV11,
  typeof epicCreateCommentThreadV12
>({
  from: epicCreateCommentThreadV11.schemaVersion,
  to: epicCreateCommentThreadV12.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});

/**
 * 1.3 adds the canvas-point anchor; 1.2 keeps its frozen union. The GUI
 * refuses a point draft below 1.3 instead of sending a request the host's
 * discriminated union rejects.
 */
export const epicCreateCommentThreadV13 = defineRpcContract({
  method: "epic.createCommentThread",
  schemaVersion: { major: 1, minor: 3 } as const,
  requestSchema: createCommentThreadRequestSchemaPreIds,
  responseSchema: createCommentThreadResponseSchemaPreIds,
});
export const epicCreateCommentThreadUpgradeV12ToV13 = defineUpgradePath<
  typeof epicCreateCommentThreadV12,
  typeof epicCreateCommentThreadV13
>({
  from: epicCreateCommentThreadV12.schemaVersion,
  to: epicCreateCommentThreadV13.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});

/**
 * 1.4 adds the caller's ids, the element id insert and the comment's id in the
 * answer; 1.3 keeps its frozen schemas.
 */
export const epicCreateCommentThreadV14 = defineRpcContract({
  method: "epic.createCommentThread",
  schemaVersion: { major: 1, minor: 4 } as const,
  requestSchema: createCommentThreadRequestSchemaPreNoteId,
  responseSchema: createCommentThreadResponseSchema,
});
export const epicCreateCommentThreadUpgradeV13ToV14 = defineUpgradePath<
  typeof epicCreateCommentThreadV13,
  typeof epicCreateCommentThreadV14
>({
  from: epicCreateCommentThreadV13.schemaVersion,
  to: epicCreateCommentThreadV14.schemaVersion,
  upgradeRequest: (request) => request,
  // Empty equals no id a caller sent, so it never confirms one.
  upgradeResponse: (response) => ({ ...response, commentId: "" }),
});

/** 1.5 adds the drawn item a canvas-point anchor is on; 1.4 stays frozen. */
export const epicCreateCommentThreadV15 = defineRpcContract({
  method: "epic.createCommentThread",
  schemaVersion: { major: 1, minor: 5 } as const,
  requestSchema: createCommentThreadRequestSchema,
  responseSchema: createCommentThreadResponseSchema,
});
export const epicCreateCommentThreadUpgradeV14ToV15 = defineUpgradePath<
  typeof epicCreateCommentThreadV14,
  typeof epicCreateCommentThreadV15
>({
  from: epicCreateCommentThreadV14.schemaVersion,
  to: epicCreateCommentThreadV15.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});

export const epicReplyToCommentThreadV10 = defineRpcContract({
  method: "epic.replyToCommentThread",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: replyToCommentThreadRequestSchemaPreHtml,
  responseSchema: replyToCommentThreadResponseSchema,
});

/** 1.1 adds the new artifact kinds; 1.0 keeps its frozen schemas. */
export const epicReplyToCommentThreadV11 = defineRpcContract({
  method: "epic.replyToCommentThread",
  schemaVersion: { major: 1, minor: 1 } as const,
  requestSchema: replyToCommentThreadRequestSchema,
  responseSchema: replyToCommentThreadResponseSchema,
});
export const epicReplyToCommentThreadUpgradeV10ToV11 = defineUpgradePath<
  typeof epicReplyToCommentThreadV10,
  typeof epicReplyToCommentThreadV11
>({
  from: epicReplyToCommentThreadV10.schemaVersion,
  to: epicReplyToCommentThreadV11.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});

export const epicEditCommentV10 = defineRpcContract({
  method: "epic.editComment",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: editCommentRequestSchemaPreHtml,
  responseSchema: editCommentResponseSchema,
});

/** 1.1 adds the new artifact kinds; 1.0 keeps its frozen schemas. */
export const epicEditCommentV11 = defineRpcContract({
  method: "epic.editComment",
  schemaVersion: { major: 1, minor: 1 } as const,
  requestSchema: editCommentRequestSchema,
  responseSchema: editCommentResponseSchema,
});
export const epicEditCommentUpgradeV10ToV11 = defineUpgradePath<
  typeof epicEditCommentV10,
  typeof epicEditCommentV11
>({
  from: epicEditCommentV10.schemaVersion,
  to: epicEditCommentV11.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});

export const epicDeleteCommentV10 = defineRpcContract({
  method: "epic.deleteComment",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: deleteCommentRequestSchemaPreHtml,
  responseSchema: deleteCommentResponseSchema,
});

/** 1.1 adds the new artifact kinds; 1.0 keeps its frozen schemas. */
export const epicDeleteCommentV11 = defineRpcContract({
  method: "epic.deleteComment",
  schemaVersion: { major: 1, minor: 1 } as const,
  requestSchema: deleteCommentRequestSchema,
  responseSchema: deleteCommentResponseSchema,
});
export const epicDeleteCommentUpgradeV10ToV11 = defineUpgradePath<
  typeof epicDeleteCommentV10,
  typeof epicDeleteCommentV11
>({
  from: epicDeleteCommentV10.schemaVersion,
  to: epicDeleteCommentV11.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});

export const epicSetCommentThreadResolvedV10 = defineRpcContract({
  method: "epic.setCommentThreadResolved",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: setCommentThreadResolvedRequestSchemaPreHtml,
  responseSchema: setCommentThreadResolvedResponseSchema,
});

/** 1.1 adds the new artifact kinds; 1.0 keeps its frozen schemas. */
export const epicSetCommentThreadResolvedV11 = defineRpcContract({
  method: "epic.setCommentThreadResolved",
  schemaVersion: { major: 1, minor: 1 } as const,
  requestSchema: setCommentThreadResolvedRequestSchema,
  responseSchema: setCommentThreadResolvedResponseSchema,
});
export const epicSetCommentThreadResolvedUpgradeV10ToV11 = defineUpgradePath<
  typeof epicSetCommentThreadResolvedV10,
  typeof epicSetCommentThreadResolvedV11
>({
  from: epicSetCommentThreadResolvedV10.schemaVersion,
  to: epicSetCommentThreadResolvedV11.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});

export const epicDeleteCommentThreadV10 = defineRpcContract({
  method: "epic.deleteCommentThread",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: deleteCommentThreadRequestSchemaPreHtml,
  responseSchema: deleteCommentThreadResponseSchema,
});

/** 1.1 adds the new artifact kinds; 1.0 keeps its frozen schemas. */
export const epicDeleteCommentThreadV11 = defineRpcContract({
  method: "epic.deleteCommentThread",
  schemaVersion: { major: 1, minor: 1 } as const,
  requestSchema: deleteCommentThreadRequestSchema,
  responseSchema: deleteCommentThreadResponseSchema,
});
export const epicDeleteCommentThreadUpgradeV10ToV11 = defineUpgradePath<
  typeof epicDeleteCommentThreadV10,
  typeof epicDeleteCommentThreadV11
>({
  from: epicDeleteCommentThreadV10.schemaVersion,
  to: epicDeleteCommentThreadV11.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});

export const epicListCommentThreadsV10 = defineRpcContract({
  method: "epic.listCommentThreads",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: listCommentThreadsRequestSchemaPreHtml,
  responseSchema: listCommentThreadsResponseSchemaPreAnchor,
});

/** 1.1 adds the new artifact kinds; 1.0 keeps its frozen schemas. */
export const epicListCommentThreadsV11 = defineRpcContract({
  method: "epic.listCommentThreads",
  schemaVersion: { major: 1, minor: 1 } as const,
  requestSchema: listCommentThreadsRequestSchema,
  responseSchema: listCommentThreadsResponseSchemaPreAnchor,
});
export const epicListCommentThreadsUpgradeV10ToV11 = defineUpgradePath<
  typeof epicListCommentThreadsV10,
  typeof epicListCommentThreadsV11
>({
  from: epicListCommentThreadsV10.schemaVersion,
  to: epicListCommentThreadsV11.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});

/** 1.2 adds the anchor data fields; 1.1 keeps its frozen schemas. */
export const epicListCommentThreadsV12 = defineRpcContract({
  method: "epic.listCommentThreads",
  schemaVersion: { major: 1, minor: 2 } as const,
  requestSchema: listCommentThreadsRequestSchema,
  responseSchema: listCommentThreadsResponseSchemaPreCanvasPoint,
});
export const epicListCommentThreadsUpgradeV11ToV12 = defineUpgradePath<
  typeof epicListCommentThreadsV11,
  typeof epicListCommentThreadsV12
>({
  from: epicListCommentThreadsV11.schemaVersion,
  to: epicListCommentThreadsV12.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});

/**
 * 1.3 adds the canvas-point anchor kind, which is response VALUE growth
 * over 1.2's frozen enum: the host projects a point thread to a
 * whole-artifact anchor for pre-1.3 callers.
 */
export const epicListCommentThreadsV13 = defineRpcContract({
  method: "epic.listCommentThreads",
  schemaVersion: { major: 1, minor: 3 } as const,
  requestSchema: listCommentThreadsRequestSchema,
  responseSchema: listCommentThreadsResponseSchemaPreNoteId,
});
export const epicListCommentThreadsUpgradeV12ToV13 = defineUpgradePath<
  typeof epicListCommentThreadsV12,
  typeof epicListCommentThreadsV13
>({
  from: epicListCommentThreadsV12.schemaVersion,
  to: epicListCommentThreadsV13.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});

/** 1.4 adds the drawn item a canvas-point anchor is on; 1.3 stays frozen. */
export const epicListCommentThreadsV14 = defineRpcContract({
  method: "epic.listCommentThreads",
  schemaVersion: { major: 1, minor: 4 } as const,
  requestSchema: listCommentThreadsRequestSchema,
  responseSchema: listCommentThreadsResponseSchemaPreBesideQuote,
});
export const epicListCommentThreadsUpgradeV13ToV14 = defineUpgradePath<
  typeof epicListCommentThreadsV13,
  typeof epicListCommentThreadsV14
>({
  from: epicListCommentThreadsV13.schemaVersion,
  to: epicListCommentThreadsV14.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});

/** 1.5 adds the words beside the quote of an artifact anchor; 1.4 stays frozen. */
export const epicListCommentThreadsV15 = defineRpcContract({
  method: "epic.listCommentThreads",
  schemaVersion: { major: 1, minor: 5 } as const,
  requestSchema: listCommentThreadsRequestSchema,
  responseSchema: listCommentThreadsResponseSchemaPreBoardSpot,
});
export const epicListCommentThreadsUpgradeV14ToV15 = defineUpgradePath<
  typeof epicListCommentThreadsV14,
  typeof epicListCommentThreadsV15
>({
  from: epicListCommentThreadsV14.schemaVersion,
  to: epicListCommentThreadsV15.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});

/** 1.6 adds the board a canvas-point anchor is on; 1.5 stays frozen. */
export const epicListCommentThreadsV16 = defineRpcContract({
  method: "epic.listCommentThreads",
  schemaVersion: { major: 1, minor: 6 } as const,
  requestSchema: listCommentThreadsRequestSchema,
  responseSchema: listCommentThreadsResponseSchema,
});
export const epicListCommentThreadsUpgradeV15ToV16 = defineUpgradePath<
  typeof epicListCommentThreadsV15,
  typeof epicListCommentThreadsV16
>({
  from: epicListCommentThreadsV15.schemaVersion,
  to: epicListCommentThreadsV16.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});

// `epic.resolveArtifactByPath@1.0` - read-only local Y.Doc index walk mapping an
// artifact `index.md` path to `{ artifactId, kind }` (root-prefix-agnostic, so
// cross-machine links resolve). No editor gate - viewers may read.
export const epicResolveArtifactByPathV10 = defineRpcContract({
  method: "epic.resolveArtifactByPath",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: resolveArtifactByPathRequestSchema,
  responseSchema: resolveArtifactByPathResponseSchemaPreHtml,
});

/** 1.1 adds the new artifact kinds; 1.0 keeps its frozen schemas. */
export const epicResolveArtifactByPathV11 = defineRpcContract({
  method: "epic.resolveArtifactByPath",
  schemaVersion: { major: 1, minor: 1 } as const,
  requestSchema: resolveArtifactByPathRequestSchema,
  responseSchema: resolveArtifactByPathResponseSchema,
});
export const epicResolveArtifactByPathUpgradeV10ToV11 = defineUpgradePath<
  typeof epicResolveArtifactByPathV10,
  typeof epicResolveArtifactByPathV11
>({
  from: epicResolveArtifactByPathV10.schemaVersion,
  to: epicResolveArtifactByPathV11.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});

// `epic.searchArtifacts@1.0` - Epic-scoped artifact title/path/body search over
// the epic's on-disk Markdown mirror + authoritative Y.Doc metadata. Optional
// (non-floor): an old host lacks it in its optional manifest and returns
// E_HOST_UNSUPPORTED for this call only, so the sidebar degrades to no search.
export const epicSearchArtifactsV10 = defineRpcContract({
  method: "epic.searchArtifacts",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: searchArtifactsRequestSchemaPreHtml,
  responseSchema: searchArtifactsResponseSchemaPreHtml,
});

/** 1.1 adds the new artifact kinds; 1.0 keeps its frozen schemas. */
export const epicSearchArtifactsV11 = defineRpcContract({
  method: "epic.searchArtifacts",
  schemaVersion: { major: 1, minor: 1 } as const,
  requestSchema: searchArtifactsRequestSchema,
  responseSchema: searchArtifactsResponseSchema,
});
export const epicSearchArtifactsUpgradeV10ToV11 = defineUpgradePath<
  typeof epicSearchArtifactsV10,
  typeof epicSearchArtifactsV11
>({
  from: epicSearchArtifactsV10.schemaVersion,
  to: epicSearchArtifactsV11.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});

// ---- Cloud chat reads (host as byte pipe) ------------------------------ //
//
// Five methods, none on `RELEASED_FLOOR_METHOD_NAMES`, all registered with
// `degrade: { kind: "unsupported" }` in `registry.ts` - a new method NAME is
// handshake-fatal against a released peer, so the whole surface rides the
// optional-capability channel.
//
// Missing-peer behavior is a designed state rather than a backstop: a host
// without these answers `E_HOST_UNSUPPORTED`, and the client's contract is to
// HIDE the cloud-chat surface (an absent list section, a dialog that states the
// refusal in place) instead of rendering a failure. "This host cannot reach
// cloud chats" is not an error a user can act on except by updating the host,
// which is what the surface says.
//
// The split into five is the read pipeline itself, and each call is one step a
// client cannot do for itself: list the rows, get the opaque head, pull ONE part
// by digest, learn which payloads are fetchable, pull one payload. Everything
// between those steps - gating on the head's version, checking each part's
// length and digest, assembling in head order, presenting - happens in the
// client, on bytes the host moved without reading. See `cloud-chat.ts`.

// Each row states what the chat is (`chatKind`, `threadOf`), so the task panel
// can list a teammate's bots and threads by kind.
export const epicListCloudChatsV13 = defineRpcContract({
  method: "epic.listCloudChats",
  schemaVersion: { major: 1, minor: 3 } as const,
  requestSchema: listCloudChatsRequestSchema,
  responseSchema: listCloudChatsResponseV13Schema,
});

// `@1.4` adds `firstMessageAt` and `anchorMessageId` to each row, optional
// keys a `@1.3` peer's schema strips. Request unchanged.
export const epicListCloudChatsV14 = defineRpcContract({
  method: "epic.listCloudChats",
  schemaVersion: { major: 1, minor: 4 } as const,
  requestSchema: listCloudChatsRequestSchema,
  responseSchema: listCloudChatsResponseV14Schema,
});

/**
 * A `@1.3` peer's rows do not say whether anything was sent in the chat or
 * what it was started from, so each upgrades with `firstMessageAt` and
 * `anchorMessageId` ABSENT, never `null`: absent reads as not known.
 */
export const epicListCloudChatsUpgradeV13ToV14 = defineUpgradePath<
  typeof epicListCloudChatsV13,
  typeof epicListCloudChatsV14
>({
  from: epicListCloudChatsV13.schemaVersion,
  to: epicListCloudChatsV14.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});

// Adds positive evidence of writing without a known time. Request unchanged.
export const epicListCloudChatsV15 = defineRpcContract({
  method: "epic.listCloudChats",
  schemaVersion: { major: 1, minor: 5 } as const,
  requestSchema: listCloudChatsRequestSchema,
  responseSchema: listCloudChatsResponseV15Schema,
});

export const epicListCloudChatsUpgradeV14ToV15 = defineUpgradePath<
  typeof epicListCloudChatsV14,
  typeof epicListCloudChatsV15
>({
  from: epicListCloudChatsV14.schemaVersion,
  to: epicListCloudChatsV15.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});

// `@1.6` adds `ownVisibility` to each row and the viewer's `sharingDefault`
// beside them, optional keys a `@1.5` peer's schema strips. Request unchanged.
export const epicListCloudChatsV16 = defineRpcContract({
  method: "epic.listCloudChats",
  schemaVersion: { major: 1, minor: 6 } as const,
  requestSchema: listCloudChatsRequestSchema,
  responseSchema: listCloudChatsResponseV16Schema,
});

/**
 * A `@1.5` peer's answer does not say what each chat chose for itself or what
 * the viewer's default is, so it upgrades with `ownVisibility` and
 * `sharingDefault` ABSENT: a server that does not say.
 */
export const epicListCloudChatsUpgradeV15ToV16 = defineUpgradePath<
  typeof epicListCloudChatsV15,
  typeof epicListCloudChatsV16
>({
  from: epicListCloudChatsV15.schemaVersion,
  to: epicListCloudChatsV16.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});

// `@1.7` states each row's `publicId`, a key a `@1.6` peer's schema strips.
// Request unchanged.
export const epicListCloudChatsV17 = defineRpcContract({
  method: "epic.listCloudChats",
  schemaVersion: { major: 1, minor: 7 } as const,
  requestSchema: listCloudChatsRequestSchema,
  responseSchema: listCloudChatsResponseV17Schema,
});

/** A `@1.6` peer's rows carry no `publicId`; each upgrades to `null`. */
export const epicListCloudChatsUpgradeV16ToV17 = defineUpgradePath<
  typeof epicListCloudChatsV16,
  typeof epicListCloudChatsV17
>({
  from: epicListCloudChatsV16.schemaVersion,
  to: epicListCloudChatsV17.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => ({
    ...response,
    chats: response.chats.map((row) => ({ ...row, publicId: null })),
  }),
});

export const epicResolveCloudChatHeadV12 = defineRpcContract({
  method: "epic.resolveCloudChatHead",
  schemaVersion: { major: 1, minor: 2 } as const,
  requestSchema: resolveCloudChatHeadRequestSchema,
  responseSchema: resolveCloudChatHeadResponseSchema,
});

// Carries `chatKind`, `threadOf` and `oldHistory` on the resolved summary so a
// published copy tile opened directly has the same stated facts as a list row.
export const epicResolveCloudChatHeadV13 = defineRpcContract({
  method: "epic.resolveCloudChatHead",
  schemaVersion: { major: 1, minor: 3 } as const,
  requestSchema: resolveCloudChatHeadRequestSchema,
  responseSchema: resolveCloudChatHeadResponseV13Schema,
});

export const epicResolveCloudChatHeadUpgradeV12ToV13 = defineUpgradePath<
  typeof epicResolveCloudChatHeadV12,
  typeof epicResolveCloudChatHeadV13
>({
  from: epicResolveCloudChatHeadV12.schemaVersion,
  to: epicResolveCloudChatHeadV13.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});
// The title a reference to a chat is drawn with, read by task and chat id.
// Its own optional method: a peer without it answers `E_HOST_UNSUPPORTED` and
// the reference keeps the text it was written with.
export const epicGetChatTitleV10 = defineRpcContract({
  method: "epic.getChatTitle",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: getChatTitleRequestSchema,
  responseSchema: getChatTitleResponseSchema,
});

// The titles of artifacts in any of the caller's tasks, for a list that holds
// only their ids. Its own optional method: a peer without it answers
// `E_HOST_UNSUPPORTED` and the list shows no titles.
export const epicGetArtifactTitlesV10 = defineRpcContract({
  method: "epic.getArtifactTitles",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: getArtifactTitlesRequestSchema,
  responseSchema: getArtifactTitlesResponseSchema,
});

export const epicReadCloudChatPartV10 = defineRpcContract({
  method: "epic.readCloudChatPart",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: readCloudChatPartRequestSchema,
  responseSchema: readCloudChatPartResponseSchema,
});

export const epicListCloudChatPayloadsV10 = defineRpcContract({
  method: "epic.listCloudChatPayloads",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: listCloudChatPayloadsRequestSchema,
  responseSchema: listCloudChatPayloadsResponseSchema,
});

export const epicReadCloudChatPayloadV10 = defineRpcContract({
  method: "epic.readCloudChatPayload",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: readCloudChatPayloadRequestSchema,
  responseSchema: readCloudChatPayloadResponseSchema,
});

// Like cloud-chat reads, visibility mutations use `taskId` and are optional
// (`degrade: unsupported`).

export const epicSetCloudChatVisibilityV11 = defineRpcContract({
  method: "epic.setCloudChatVisibility",
  schemaVersion: { major: 1, minor: 1 } as const,
  requestSchema: setCloudChatVisibilityRequestSchema,
  responseSchema: setCloudChatVisibilityResponseSchema,
});

// `@1.2` answers the flipped chat as a `@1.5` list row and adds
// `changedChats`, every chat whose effective visibility the flip moved (a
// private bot takes its threads and workers with it). A `@1.1` peer's schema
// strips both. Request unchanged.
export const epicSetCloudChatVisibilityV12 = defineRpcContract({
  method: "epic.setCloudChatVisibility",
  schemaVersion: { major: 1, minor: 2 } as const,
  requestSchema: setCloudChatVisibilityRequestSchema,
  responseSchema: setCloudChatVisibilityResponseV12Schema,
});

/**
 * A `@1.1` host's answer upgrades with `changedChats` ABSENT, a host that
 * does not report what else moved, and with the `chat` row's newer keys
 * absent.
 */
export const epicSetCloudChatVisibilityUpgradeV11ToV12 = defineUpgradePath<
  typeof epicSetCloudChatVisibilityV11,
  typeof epicSetCloudChatVisibilityV12
>({
  from: epicSetCloudChatVisibilityV11.schemaVersion,
  to: epicSetCloudChatVisibilityV12.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});

export const epicSetChatSharingDefaultV10 = defineRpcContract({
  method: "epic.setChatSharingDefault",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: setChatSharingDefaultRequestSchema,
  responseSchema: setChatSharingDefaultResponseSchema,
});

// ---- Publication identity (a host-LOCAL read, not a cloud read) -------- //
//
// Deliberately not one of the five above. Those forward cloud bytes the host
// may not interpret and are registered unconditionally; this answers from the
// host's own fork-redirect rows and exists only where a chat-sync publisher is
// installed, so it degrades independently. See `chat-publication-identity.ts`
// for what the mapping is and why folding a cloud list on `chatId` equality is
// wrong exactly once - at a fork - in both directions at the same time.
export const epicListChatPublicationTargetsV10 = defineRpcContract({
  method: "epic.listChatPublicationTargets",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: listChatPublicationTargetsRequestSchema,
  responseSchema: listChatPublicationTargetsResponseSchema,
});

export const epicChatBackupStatusV10 = defineRpcContract({
  method: "epic.chatBackupStatus",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: chatBackupStatusRequestSchema,
  responseSchema: chatBackupStatusResponseSchema,
});

export const epicChatBackupStatusV11 = defineRpcContract({
  method: "epic.chatBackupStatus",
  schemaVersion: { major: 1, minor: 1 } as const,
  requestSchema: chatBackupStatusRequestSchema,
  responseSchema: chatBackupStatusResponseV11Schema,
});

/**
 * A `@1.0` host names every chat, and the `@1.1` answer only those `behind` or
 * halted. It states no `updatedAt`.
 */
export const epicChatBackupStatusUpgradeV10ToV11 = defineUpgradePath<
  typeof epicChatBackupStatusV10,
  typeof epicChatBackupStatusV11
>({
  from: epicChatBackupStatusV10.schemaVersion,
  to: epicChatBackupStatusV11.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: ({ chats }) => ({
    chats: chats.filter(
      ({ status, halted }) => status === "behind" || halted !== null,
    ),
  }),
});

// Doc-replica fallback for a chat with no cloud publication and an
// unreachable owner. Optional, like the publication-identity read above: an
// older host answers `E_HOST_UNSUPPORTED` and the client keeps today's
// "Not published yet" notice.
export const epicChatReplicaReadV10 = defineRpcContract({
  method: "epic.chatReplicaRead",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: chatReplicaReadRequestSchema,
  responseSchema: chatReplicaReadResponseSchema,
});

// The store-backed chat RECORD channel (chat-sync-v2 ticket 49). Optional, and
// local like the two reads above it: it answers out of the host's own chat
// registry, so a host that predates it has no second place to serve it from.
// `@1.7` says on each row whether the host is still converting it from a
// terminal agent (`pendingMove`).
export const epicListChatRecordsV17 = defineRpcContract({
  method: "epic.listChatRecords",
  schemaVersion: { major: 1, minor: 7 } as const,
  requestSchema: listChatRecordsRequestV13Schema,
  responseSchema: listChatRecordsResponseV17Schema,
});

// `@1.8` says on each row the chat's public id when the host knows it. Request
// unchanged from `@1.3`; the row gains one required key, which an older peer's
// schema strips.
export const epicListChatRecordsV18 = defineRpcContract({
  method: "epic.listChatRecords",
  schemaVersion: { major: 1, minor: 8 } as const,
  requestSchema: listChatRecordsRequestV13Schema,
  responseSchema: listChatRecordsResponseV18Schema,
});

// Same shape as 1.8; the client re-evaluates creator-scoped origin on viewer changes.
export const epicListChatRecordsV19 = defineRpcContract({
  method: "epic.listChatRecords",
  schemaVersion: { major: 1, minor: 9 } as const,
  requestSchema: listChatRecordsRequestV13Schema,
  responseSchema: listChatRecordsResponseV18Schema,
});
export const epicListChatRecordsUpgradeV18ToV19 = defineUpgradePath<
  typeof epicListChatRecordsV18,
  typeof epicListChatRecordsV19
>({
  from: epicListChatRecordsV18.schemaVersion,
  to: epicListChatRecordsV19.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});

/**
 * A `@1.7` host's rows carry no `publicId`. The upgraded row states `null`,
 * the row having none to match; a client that keeps "an older host" apart from
 * "no known public id" reads the negotiated minor, not this value.
 */
export const epicListChatRecordsUpgradeV17ToV18 = defineUpgradePath<
  typeof epicListChatRecordsV17,
  typeof epicListChatRecordsV18
>({
  from: epicListChatRecordsV17.schemaVersion,
  to: epicListChatRecordsV18.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) =>
    response.kind === "unchanged"
      ? response
      : {
          ...response,
          chats: response.chats.map((row) => ({ ...row, publicId: null })),
        },
});

// `@1.10` says on each row what the chat is as a bot: its appearance, the bot
// it is a thread of, and its kind. Request unchanged from `@1.3`; every added
// row key is optional, which a `@1.9` peer's schema strips.
export const epicListChatRecordsV110 = defineRpcContract({
  method: "epic.listChatRecords",
  schemaVersion: { major: 1, minor: 10 } as const,
  requestSchema: listChatRecordsRequestV13Schema,
  responseSchema: listChatRecordsResponseV110Schema,
});

/** A `@1.9` host's rows carry no bot facts, and absent is the honest answer for it. */
export const epicListChatRecordsUpgradeV19ToV110 = defineUpgradePath<
  typeof epicListChatRecordsV19,
  typeof epicListChatRecordsV110
>({
  from: epicListChatRecordsV19.schemaVersion,
  to: epicListChatRecordsV110.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});

// `@1.11` adds the bot's `description` to the bot facts. Request unchanged
// from `@1.3`; the added row key is optional, which a `@1.10` peer's schema
// strips.
export const epicListChatRecordsV111 = defineRpcContract({
  method: "epic.listChatRecords",
  schemaVersion: { major: 1, minor: 11 } as const,
  requestSchema: listChatRecordsRequestV13Schema,
  responseSchema: listChatRecordsResponseV111Schema,
});

/** A `@1.10` host's rows carry no description, and absent is the honest answer for it. */
export const epicListChatRecordsUpgradeV110ToV111 = defineUpgradePath<
  typeof epicListChatRecordsV110,
  typeof epicListChatRecordsV111
>({
  from: epicListChatRecordsV110.schemaVersion,
  to: epicListChatRecordsV111.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});

// `@1.12` adds `external`, the external conversation a thread belongs to.
// Request unchanged from `@1.3`; the added row key is optional, which a
// `@1.11` peer's schema strips.
export const epicListChatRecordsV112 = defineRpcContract({
  method: "epic.listChatRecords",
  schemaVersion: { major: 1, minor: 12 } as const,
  requestSchema: listChatRecordsRequestV13Schema,
  responseSchema: listChatRecordsResponseV112Schema,
});

/** A `@1.11` host's rows carry no external conversation. */
export const epicListChatRecordsUpgradeV111ToV112 = defineUpgradePath<
  typeof epicListChatRecordsV111,
  typeof epicListChatRecordsV112
>({
  from: epicListChatRecordsV111.schemaVersion,
  to: epicListChatRecordsV112.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});

// `@1.13` adds `ownerEpoch`, each row's transfer watermark. Request unchanged
// from `@1.3`; the added key is required on the wire and a `@1.12` peer's
// schema strips it.
export const epicListChatRecordsV113 = defineRpcContract({
  method: "epic.listChatRecords",
  schemaVersion: { major: 1, minor: 13 } as const,
  requestSchema: listChatRecordsRequestV13Schema,
  responseSchema: listChatRecordsResponseV113Schema,
});

/**
 * A `@1.12` host's rows state no watermark, so each upgrades with `null`: the
 * pre-T7 host's answer, which a client records nothing from.
 */
export const epicListChatRecordsUpgradeV112ToV113 = defineUpgradePath<
  typeof epicListChatRecordsV112,
  typeof epicListChatRecordsV113
>({
  from: epicListChatRecordsV112.schemaVersion,
  to: epicListChatRecordsV113.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) =>
    response.kind === "snapshot"
      ? {
          ...response,
          chats: response.chats.map((chat) => ({ ...chat, ownerEpoch: null })),
        }
      : response,
});

// `@1.14` adds `firstMessageAt`, an optional row key a `@1.13` peer's schema
// strips. Request unchanged from `@1.3`.
export const epicListChatRecordsV114 = defineRpcContract({
  method: "epic.listChatRecords",
  schemaVersion: { major: 1, minor: 14 } as const,
  requestSchema: listChatRecordsRequestV13Schema,
  responseSchema: listChatRecordsResponseV114Schema,
});

/**
 * A `@1.13` host's rows do not say when a message was first accepted, so each
 * upgrades with the key ABSENT, never `null`: absent reads as written.
 */
export const epicListChatRecordsUpgradeV113ToV114 = defineUpgradePath<
  typeof epicListChatRecordsV113,
  typeof epicListChatRecordsV114
>({
  from: epicListChatRecordsV113.schemaVersion,
  to: epicListChatRecordsV114.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});

// Adds positive evidence of writing without a known time. Request unchanged.
export const epicListChatRecordsV115 = defineRpcContract({
  method: "epic.listChatRecords",
  schemaVersion: { major: 1, minor: 15 } as const,
  requestSchema: listChatRecordsRequestV13Schema,
  responseSchema: listChatRecordsResponseV115Schema,
});

export const epicListChatRecordsUpgradeV114ToV115 = defineUpgradePath<
  typeof epicListChatRecordsV114,
  typeof epicListChatRecordsV115
>({
  from: epicListChatRecordsV114.schemaVersion,
  to: epicListChatRecordsV115.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});

// `@1.16` adds the required `parentKind`, what the chat's parent is. Request
// unchanged from `@1.3`; a `@1.15` peer's schema strips the added key.
export const epicListChatRecordsV116 = defineRpcContract({
  method: "epic.listChatRecords",
  schemaVersion: { major: 1, minor: 16 } as const,
  requestSchema: listChatRecordsRequestV13Schema,
  responseSchema: listChatRecordsResponseV116Schema,
});

/** A `@1.15` host has not confirmed what any row's parent is. */
export const epicListChatRecordsUpgradeV115ToV116 = defineUpgradePath<
  typeof epicListChatRecordsV115,
  typeof epicListChatRecordsV116
>({
  from: epicListChatRecordsV115.schemaVersion,
  to: epicListChatRecordsV116.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) =>
    response.kind === "snapshot"
      ? {
          ...response,
          chats: response.chats.map((chat) => ({
            ...chat,
            parentKind: "unconfirmed" as const,
          })),
        }
      : response,
});

// `@1.17` adds `select`, which reads rows by id (`chat-records.ts`). Rows are
// unchanged from `@1.16`.
export const epicListChatRecordsV117 = defineRpcContract({
  method: "epic.listChatRecords",
  schemaVersion: { major: 1, minor: CHAT_RECORD_SELECT_LIST_MINOR } as const,
  requestSchema: listChatRecordsRequestV117Schema,
  responseSchema: listChatRecordsResponseV117Schema,
});

/** A `@1.16` request is the whole read, and so is its answer. */
export const epicListChatRecordsUpgradeV116ToV117 = defineUpgradePath<
  typeof epicListChatRecordsV116,
  typeof epicListChatRecordsV117
>({
  from: epicListChatRecordsV116.schemaVersion,
  to: epicListChatRecordsV117.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});

// `@1.18` adds the `without-agents` select and `appliedSelect`, which answers
// it (`chat-records.ts`). Rows are unchanged from `@1.16`.
export const epicListChatRecordsV118 = defineRpcContract({
  method: "epic.listChatRecords",
  schemaVersion: {
    major: 1,
    minor: CHAT_RECORD_WITHOUT_AGENTS_LIST_MINOR,
  } as const,
  requestSchema: listChatRecordsRequestV118Schema,
  responseSchema: listChatRecordsResponseV118Schema,
});

/** A `@1.17` request never asks for `without-agents`. */
export const epicListChatRecordsUpgradeV117ToV118 = defineUpgradePath<
  typeof epicListChatRecordsV117,
  typeof epicListChatRecordsV118
>({
  from: epicListChatRecordsV117.schemaVersion,
  to: epicListChatRecordsV118.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});

export const epicListChatRecordsV119 = defineRpcContract({
  method: "epic.listChatRecords",
  schemaVersion: {
    major: 1,
    minor: CHAT_RECORD_UNARCHIVED_LIST_MINOR,
  } as const,
  requestSchema: listChatRecordsRequestV119Schema,
  responseSchema: listChatRecordsResponseV119Schema,
});

/** A `@1.18` request never asks for the unarchived selection. */
export const epicListChatRecordsUpgradeV118ToV119 = defineUpgradePath<
  typeof epicListChatRecordsV118,
  typeof epicListChatRecordsV119
>({
  from: epicListChatRecordsV118.schemaVersion,
  to: epicListChatRecordsV119.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});

// Bounded windows and ids read from the selected task's artifact index.
export const epicIndexReadV10 = defineRpcContract({
  method: "epic.index.read",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: epicIndexReadRequestSchema,
  responseSchema: epicIndexReadResultSchema,
});

// The artifact index questions (`index-questions.ts`), answered by the
// computer serving the task's index. Optional and off the released floor: a
// host that predates them answers `E_HOST_UNSUPPORTED`, and still serves the
// whole index on `epic.state.subscribe@1`.
export const epicIndexResolvePathsV10 = defineRpcContract({
  method: "epic.index.resolvePaths",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: epicIndexResolvePathsRequestSchema,
  responseSchema: epicIndexResolvePathsResponseSchema,
});

export const epicIndexSearchTitlesV10 = defineRpcContract({
  method: "epic.index.searchTitles",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: epicIndexSearchTitlesRequestSchema,
  responseSchema: epicIndexSearchTitlesResponseSchema,
});

export const epicIndexSummarizeSubtreesV10 = defineRpcContract({
  method: "epic.index.summarizeSubtrees",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: epicIndexSummarizeSubtreesRequestSchema,
  responseSchema: epicIndexSummarizeSubtreesResponseSchema,
});

export const epicIndexCanExportSelectionV10 = defineRpcContract({
  method: "epic.index.canExportSelection",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: epicIndexCanExportSelectionRequestSchema,
  responseSchema: epicIndexCanExportSelectionResponseSchema,
});

export const epicIndexFirstOpenableV10 = defineRpcContract({
  method: "epic.index.firstOpenable",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: epicIndexFirstOpenableRequestSchema,
  responseSchema: epicIndexFirstOpenableResponseSchema,
});

// The checked delete (`index-delete.ts`): deletes an artifact and exactly the
// subtree `epic.index.summarizeSubtrees` tokened, or nothing. Off the released
// floor; a peer that predates it answers `E_HOST_UNSUPPORTED`.
export const epicIndexDeleteSubtreeV10 = defineRpcContract({
  method: "epic.index.deleteSubtree",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: epicIndexDeleteSubtreeRequestSchema,
  responseSchema: epicIndexDeleteSubtreeResponseSchema,
});

// Sets one chat's appearance (`chat-appearance.ts`). Optional and off the
// released floor: a host that predates it answers `E_HOST_UNSUPPORTED` and
// the caller keeps the appearance it derives from the chat's id.
export const epicSetChatAppearanceV10 = defineRpcContract({
  method: "epic.setChatAppearance",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: setChatAppearanceRequestSchema,
  responseSchema: setChatAppearanceResponseSchema,
});

// Sets one bot's description (`chat-description.ts`). Optional and off the
// released floor: a host that predates it answers `E_HOST_UNSUPPORTED` and
// the caller cannot edit the description there.
export const epicSetChatDescriptionV10 = defineRpcContract({
  method: "epic.setChatDescription",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: setChatDescriptionRequestSchema,
  responseSchema: setChatDescriptionResponseSchema,
});

// Whether each thread's starting message is still in its bot's chat
// (`thread-starts.ts`), answered by the host that owns the bot. Optional and
// off the released floor: a host that predates it answers
// `E_HOST_UNSUPPORTED`, and the caller treats every thread as `unknown`.
export const epicReadThreadStartsV10 = defineRpcContract({
  method: "epic.readThreadStarts",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: readThreadStartsRequestSchema,
  responseSchema: readThreadStartsResponseSchemaV10,
});

// `@1.1` adds each present start's own message, optional: a host that predates
// it sends none, and the app shows the thread without it.
export const epicReadThreadStartsV11 = defineRpcContract({
  method: "epic.readThreadStarts",
  schemaVersion: { major: 1, minor: 1 } as const,
  requestSchema: readThreadStartsRequestSchema,
  responseSchema: readThreadStartsResponseSchema,
});

export const epicReadThreadStartsUpgradeV10ToV11 = defineUpgradePath<
  typeof epicReadThreadStartsV10,
  typeof epicReadThreadStartsV11
>({
  from: epicReadThreadStartsV10.schemaVersion,
  to: epicReadThreadStartsV11.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});

// Brings an evicted chat's records back onto its host before a message is
// sent to it (`chat-hydration.ts`). Optional and off the released floor: a
// host that predates it does not evict chats.
export const epicHydrateChatV10 = defineRpcContract({
  method: "epic.hydrateChat",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: hydrateChatRequestSchema,
  responseSchema: hydrateChatResponseSchema,
});

// One chat image attachment's bytes, resolved by the VIEWER's tab host (local
// disk store first, cloud blob pass-through second). Optional and off the
// released floor like every other read above it: a host that predates it
// answers `E_HOST_UNSUPPORTED` and the client falls back to the epic
// doc-replica read, which is that host's only byte source anyway - so the
// degrade arm is today's behavior, not a degraded one. See
// `chat-attachment.ts` for why `chatId` is a required request field.
export const epicReadChatAttachmentV10 = defineRpcContract({
  method: "epic.readChatAttachment",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: readChatAttachmentRequestSchemaPre11,
  responseSchema: readChatAttachmentResponseSchema,
});

// `@1.1` adds the `plane: "local-only"` request selector so a caller holding
// no cloud verdict can ask for the DISK leg alone instead of having to skip
// the whole read. Response is unchanged: a disk miss is already `missing`,
// and that is the truthful answer for "not obtainable on the plane you asked
// about" as much as for "not obtainable at all".
export const epicReadChatAttachmentV11 = defineRpcContract({
  method: "epic.readChatAttachment",
  schemaVersion: { major: 1, minor: 1 } as const,
  requestSchema: readChatAttachmentRequestSchema,
  responseSchema: readChatAttachmentResponseSchema,
});

// One chat FILE attachment's bytes, and nothing else: the referencing node
// carries the name and media type. A sibling of the image read rather than a
// minor of it, because that read's media type is sniffed and it refuses
// non-images; see `chat-file.ts`.
export const epicReadChatFileV10 = defineRpcContract({
  method: "epic.readChatFile",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: readChatFileRequestSchema,
  responseSchema: readChatFileResponseSchema,
});

// Host-local artifact history. Every method is optional/non-floor: a client
// connected to a host that predates this family hides the History surfaces,
// while the rest of the Epic remains fully usable.
export const epicArtifactVersionsListV10 = defineRpcContract({
  method: "epic.artifactVersions.list",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: artifactVersionsListRequestSchema,
  responseSchema: artifactVersionsListResponseSchema,
});

export const epicArtifactVersionsGetBlobV10 = defineRpcContract({
  method: "epic.artifactVersions.getBlob",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: artifactVersionsGetBlobRequestSchema,
  responseSchema: artifactVersionsGetBlobResponseSchema,
});

export const epicArtifactVersionsRestoreV10 = defineRpcContract({
  method: "epic.artifactVersions.restore",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: artifactVersionsRestoreRequestSchema,
  responseSchema: artifactVersionsRestoreResponseSchema,
});

export const epicDeletedArtifactsListV10 = defineRpcContract({
  method: "epic.deletedArtifacts.list",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: deletedArtifactsListRequestSchema,
  responseSchema: deletedArtifactsListResponseSchemaV10,
});

// `epic.deletedArtifacts.list@1.1` adds the optional `kind` of each entry. A
// 1.0 answer names no kind, which the latest schema already accepts.
export const epicDeletedArtifactsListV11 = defineRpcContract({
  method: "epic.deletedArtifacts.list",
  schemaVersion: { major: 1, minor: 1 } as const,
  requestSchema: deletedArtifactsListRequestSchema,
  responseSchema: deletedArtifactsListResponseSchema,
});

export const epicDeletedArtifactsListUpgradeV10ToV11 = defineUpgradePath<
  typeof epicDeletedArtifactsListV10,
  typeof epicDeletedArtifactsListV11
>({
  from: epicDeletedArtifactsListV10.schemaVersion,
  to: epicDeletedArtifactsListV11.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});

export const epicDeletedArtifactsListV20 = defineRpcContract({
  method: "epic.deletedArtifacts.list",
  schemaVersion: { major: 2, minor: 0 } as const,
  requestSchema: deletedArtifactsListRequestSchemaV20,
  responseSchema: deletedArtifactsListResponseSchemaV20,
});

export const epicDeletedArtifactsListUpgradeV11ToV20 = defineUpgradePath<
  typeof epicDeletedArtifactsListV11,
  typeof epicDeletedArtifactsListV20
>({
  from: epicDeletedArtifactsListV11.schemaVersion,
  to: epicDeletedArtifactsListV20.schemaVersion,
  upgradeRequest: (request) => ({ ...request, cursor: null, limit: 50 }),
  upgradeResponse: (response) => ({
    source: "legacy",
    entries: response.entries,
    nextCursor: null,
  }),
});

export const epicDeletedArtifactsReadV10 = defineRpcContract({
  method: "epic.deletedArtifacts.read",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: deletedArtifactsReadRequestSchema,
  responseSchema: deletedArtifactsReadResponseSchema,
});

export const epicDeletedArtifactsReadV20 = defineRpcContract({
  method: "epic.deletedArtifacts.read",
  schemaVersion: { major: 2, minor: 0 } as const,
  requestSchema: deletedArtifactsReadRequestSchemaV20,
  responseSchema: deletedArtifactsReadResponseSchemaV20,
});

export const epicDeletedArtifactsReadUpgradeV10ToV20 = defineUpgradePath<
  typeof epicDeletedArtifactsReadV10,
  typeof epicDeletedArtifactsReadV20
>({
  from: epicDeletedArtifactsReadV10.schemaVersion,
  to: epicDeletedArtifactsReadV20.schemaVersion,
  upgradeRequest: (request) => ({ ...request, deleteId: null }),
  upgradeResponse: (response) => ({ ...response, source: "legacy" }),
});

export const epicDeletedArtifactsReviveV10 = defineRpcContract({
  method: "epic.deletedArtifacts.revive",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: deletedArtifactsReviveRequestSchema,
  responseSchema: deletedArtifactsReviveResponseSchema,
});

export const epicDeletedArtifactsReviveV20 = defineRpcContract({
  method: "epic.deletedArtifacts.revive",
  schemaVersion: { major: 2, minor: 0 } as const,
  requestSchema: deletedArtifactsReviveRequestSchemaV20,
  responseSchema: deletedArtifactsReviveResponseSchemaV20,
});

export const epicDeletedArtifactsReviveV21 = defineRpcContract({
  method: "epic.deletedArtifacts.revive",
  schemaVersion: { major: 2, minor: 1 } as const,
  requestSchema: deletedArtifactsReviveRequestSchemaV21,
  responseSchema: deletedArtifactsReviveResponseSchemaV21,
});

export const epicDeletedArtifactsReviveUpgradeV20ToV21 = defineUpgradePath<
  typeof epicDeletedArtifactsReviveV20,
  typeof epicDeletedArtifactsReviveV21
>({
  from: epicDeletedArtifactsReviveV20.schemaVersion,
  to: epicDeletedArtifactsReviveV21.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});

export const epicDeletedArtifactsReviveUpgradeV10ToV20 = defineUpgradePath<
  typeof epicDeletedArtifactsReviveV10,
  typeof epicDeletedArtifactsReviveV20
>({
  from: epicDeletedArtifactsReviveV10.schemaVersion,
  to: epicDeletedArtifactsReviveV20.schemaVersion,
  upgradeRequest: (request) => ({ ...request, deleteId: null }),
  upgradeResponse: (response) => ({ ...response, source: "legacy" }),
});

export const epicRefusedChangesDismissV10 = defineRpcContract({
  method: "epic.refusedChanges.dismiss",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: refusedChangesDismissRequestSchema,
  responseSchema: refusedChangesDismissResponseSchema,
});

export const epicArtifactVersionSettingsGetV10 = defineRpcContract({
  method: "epic.artifactVersionSettings.get",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: artifactVersionSettingsGetRequestSchema,
  responseSchema: artifactVersionSettingsGetResponseSchema,
});

export const epicArtifactVersionSettingsSetEnabledV10 = defineRpcContract({
  method: "epic.artifactVersionSettings.setEnabled",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: artifactVersionSettingsSetEnabledRequestSchema,
  responseSchema: artifactVersionSettingsCommandResponseSchema,
});

export const epicArtifactVersionSettingsSetRetentionPolicyV10 =
  defineRpcContract({
    method: "epic.artifactVersionSettings.setRetentionPolicy",
    schemaVersion: { major: 1, minor: 0 } as const,
    requestSchema: artifactVersionSettingsSetRetentionPolicyRequestSchema,
    responseSchema: artifactVersionSettingsCommandResponseSchema,
  });

export const epicArtifactVersionSettingsClearHistoryV10 = defineRpcContract({
  method: "epic.artifactVersionSettings.clearHistory",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: artifactVersionSettingsClearHistoryRequestSchema,
  responseSchema: artifactVersionSettingsCommandResponseSchema,
});

export const epicReadChatAttachmentUpgradeV10ToV11 = defineUpgradePath<
  typeof epicReadChatAttachmentV10,
  typeof epicReadChatAttachmentV11
>({
  from: epicReadChatAttachmentV10.schemaVersion,
  to: epicReadChatAttachmentV11.schemaVersion,
  // No synthesized `plane`. An upgraded `@1.0` request asked for the released
  // two-leg chain, and narrowing it here would silently withhold the cloud
  // leg from a caller entitled to it - a blank image where one used to load.
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});

// Artifact attachment bytes remain canonical in the root document during the
// @2 rollout, but no longer travel on `epic.subscribe`. The artifact id is the
// authorization subject; the hash is only a content address. A `downloading`
// answer is bytes the host is still fetching.
export const epicFetchArtifactAttachmentV11 = defineRpcContract({
  method: "epic.fetchArtifactAttachment",
  schemaVersion: { major: 1, minor: 1 } as const,
  requestSchema: fetchArtifactAttachmentRequestSchema,
  responseSchema: fetchArtifactAttachmentResponseSchema,
});

// The three LANE stream contracts (`epic.state.subscribe`,
// `epic.status.subscribe`, `artifact.subscribe`) and the two lane unaries
// (`epic.getWorkspaceContext`, `epic.retryMigration`) live beside their schemas
// in `state-subscribe.ts` / `status-subscribe.ts` / `artifact-subscribe.ts` /
// `lane-unaries.ts` - the `tui-agent-records.ts` and `communication-graph.ts`
// arrangement, not this file's. They are exported through the epic index, not
// re-exported here, so `export *` consumers see exactly one binding.

// A native subagent's conversation carried on as its own chat, through
// session import (see `continueSubagentRequestSchema`).
export const epicContinueSubagentV10 = defineRpcContract({
  method: "epic.continueSubagent",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: continueSubagentRequestSchema,
  responseSchema: continueSubagentResponseSchema,
});

// `epic.continueSubagent@1.1` adds Antigravity CLI subagents (forked first so
// the original child session is never modified) with the same wire request and
// response schemas as 1.0. Clients gate the control on @1.1 for Antigravity
// cards so a 1.0 host is never asked to continue one.
export const epicContinueSubagentV11 = defineRpcContract({
  method: "epic.continueSubagent",
  schemaVersion: { major: 1, minor: 1 } as const,
  requestSchema: continueSubagentRequestSchema,
  responseSchema: continueSubagentResponseSchema,
});

export const epicContinueSubagentUpgradeV10ToV11 = defineUpgradePath<
  typeof epicContinueSubagentV10,
  typeof epicContinueSubagentV11
>({
  from: epicContinueSubagentV10.schemaVersion,
  to: epicContinueSubagentV11.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});

export {
  epicSubscribeV10,
  epicSubscribeV11,
  epicSubscribeV12,
  epicSubscribeV13,
  epicSubscribeV14,
  epicSubscribeV15,
  epicSubscribeV16,
};

export const epicCreateV14 = defineRpcContract({
  method: "epic.create",
  schemaVersion: { major: 1, minor: 4 } as const,
  requestSchema: createEpicRequestSchemaV14,
  responseSchema: createEpicResponseSchemaV12,
});
export const epicCreateUpgradeV13ToV14 = defineUpgradePath<
  typeof epicCreateV13,
  typeof epicCreateV14
>({
  from: epicCreateV13.schemaVersion,
  to: epicCreateV14.schemaVersion,
  upgradeRequest: (request) => createEpicRequestSchemaV14.parse(request),
  upgradeResponse: (response) => response,
});
export const epicCreateChatV14 = defineRpcContract({
  method: "epic.createChat",
  schemaVersion: { major: 1, minor: 4 } as const,
  requestSchema: createChatRequestSchemaV14,
  responseSchema: createChatResponseSchemaV12,
});
export const epicCreateChatUpgradeV13ToV14 = defineUpgradePath<
  typeof epicCreateChatV13,
  typeof epicCreateChatV14
>({
  from: epicCreateChatV13.schemaVersion,
  to: epicCreateChatV14.schemaVersion,
  upgradeRequest: (request) => createChatRequestSchemaV14.parse(request),
  upgradeResponse: (response) => response,
});

/**
 * `@1.5` of both creates: the first message carries the composer's
 * browser-annotation sidecar, as a `chat.subscribe` `send` frame does, so a
 * selection sent to a NEW chat arrives with the same card a send would carry.
 * The upgrades parse through the `@1.5` schema. The sidecar key stays absent
 * for a `@1.4` caller, which the host reads as no sidecar; the responses are
 * unchanged.
 */
export const epicCreateV15 = defineRpcContract({
  method: "epic.create",
  schemaVersion: { major: 1, minor: 5 } as const,
  requestSchema: createEpicRequestSchemaV15,
  responseSchema: createEpicResponseSchemaV12,
});
export const epicCreateUpgradeV14ToV15 = defineUpgradePath<
  typeof epicCreateV14,
  typeof epicCreateV15
>({
  from: epicCreateV14.schemaVersion,
  to: epicCreateV15.schemaVersion,
  upgradeRequest: (request) => createEpicRequestSchemaV15.parse(request),
  upgradeResponse: (response) => response,
});
export const epicCreateChatV15 = defineRpcContract({
  method: "epic.createChat",
  schemaVersion: { major: 1, minor: 5 } as const,
  requestSchema: createChatRequestSchemaV15,
  responseSchema: createChatResponseSchemaV12,
});
export const epicCreateChatUpgradeV14ToV15 = defineUpgradePath<
  typeof epicCreateChatV14,
  typeof epicCreateChatV15
>({
  from: epicCreateChatV14.schemaVersion,
  to: epicCreateChatV15.schemaVersion,
  upgradeRequest: (request) => createChatRequestSchemaV15.parse(request),
  upgradeResponse: (response) => response,
});

/**
 * `@1.6`: `thread` opens the new chat as a thread of a bot chat in the same
 * task, forked from the bot or one of its threads when it also names a
 * `forkSource`. The upgrade parses through the `@1.6` schema; a `@1.5`
 * caller never sends the key, which the host reads as a plain chat. The
 * response is unchanged.
 */
export const epicCreateChatV16 = defineRpcContract({
  method: "epic.createChat",
  schemaVersion: { major: 1, minor: 6 } as const,
  requestSchema: createChatRequestSchemaV16,
  responseSchema: createChatResponseSchemaV12,
});
export const epicCreateChatUpgradeV15ToV16 = defineUpgradePath<
  typeof epicCreateChatV15,
  typeof epicCreateChatV16
>({
  from: epicCreateChatV15.schemaVersion,
  to: epicCreateChatV16.schemaVersion,
  upgradeRequest: (request) => createChatRequestSchemaV16.parse(request),
  upgradeResponse: (response) => response,
});
export const epicCreateV16 = defineRpcContract({
  method: "epic.create",
  schemaVersion: { major: 1, minor: 6 } as const,
  requestSchema: createEpicRequestSchemaV15,
  responseSchema: createEpicResponseSchemaV16,
});
export const epicCreateUpgradeV15ToV16 = defineUpgradePath<
  typeof epicCreateV15,
  typeof epicCreateV16
>({
  from: epicCreateV15.schemaVersion,
  to: epicCreateV16.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});
export const epicCreateV17 = defineRpcContract({
  method: "epic.create",
  schemaVersion: { major: 1, minor: 7 } as const,
  requestSchema: createEpicRequestSchemaV15,
  responseSchema: createEpicResponseSchemaV17,
});
export const epicCreateUpgradeV16ToV17 = defineUpgradePath<
  typeof epicCreateV16,
  typeof epicCreateV17
>({
  from: epicCreateV16.schemaVersion,
  to: epicCreateV17.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});
export const epicCreateChatV17 = defineRpcContract({
  method: "epic.createChat",
  schemaVersion: { major: 1, minor: 7 } as const,
  requestSchema: createChatRequestSchemaV16,
  responseSchema: createChatResponseSchemaV17,
});
export const epicCreateChatUpgradeV16ToV17 = defineUpgradePath<
  typeof epicCreateChatV16,
  typeof epicCreateChatV17
>({
  from: epicCreateChatV16.schemaVersion,
  to: epicCreateChatV17.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});
export const epicCreateChatV18 = defineRpcContract({
  method: "epic.createChat",
  schemaVersion: { major: 1, minor: 8 } as const,
  requestSchema: createChatRequestSchemaV18,
  responseSchema: createChatResponseSchemaV18,
});
export const epicCreateChatUpgradeV17ToV18 = defineUpgradePath<
  typeof epicCreateChatV17,
  typeof epicCreateChatV18
>({
  from: epicCreateChatV17.schemaVersion,
  to: epicCreateChatV18.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});
export const epicCreateChatV19 = defineRpcContract({
  method: "epic.createChat",
  schemaVersion: { major: 1, minor: 9 } as const,
  requestSchema: createChatRequestSchemaV18,
  responseSchema: createChatResponseSchemaV18,
});
export const epicCreateChatUpgradeV18ToV19 = defineUpgradePath<
  typeof epicCreateChatV18,
  typeof epicCreateChatV19
>({
  from: epicCreateChatV18.schemaVersion,
  to: epicCreateChatV19.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});

// Optional (non-floor) capability: persists a chat's run settings without a
// send. See the schema doc in `unary-schemas.ts`. The line starts at 1.3, the
// minor every peer that passes the compatibility epoch speaks.
export const epicUpdateChatRunSettingsV13 = defineRpcContract({
  method: "epic.updateChatRunSettings",
  schemaVersion: { major: 1, minor: 3 } as const,
  requestSchema: updateChatRunSettingsRequestSchemaV13,
  responseSchema: updateChatRunSettingsResponseSchema,
});

// The per-chat run-settings tuple the record row deliberately does not carry.
// Optional and host-local: it answers out of this host's own chat store, and a
// client without it renders the harness mark the row already gave it. The
// method starts at 4.2, the version every peer that passes the compatibility
// epoch speaks; the batch below starts at 2.2 for the same reason.
export const epicGetChatRunSettingsV42 = defineRpcContract({
  method: "epic.getChatRunSettings",
  schemaVersion: { major: 4, minor: 2 } as const,
  requestSchema: getChatRunSettingsRequestSchema,
  responseSchema: getChatRunSettingsResponseSchemaV42,
});

export const epicGetChatRunSettingsBatchV22 = defineRpcContract({
  method: "epic.getChatRunSettingsBatch",
  schemaVersion: { major: 2, minor: 2 } as const,
  requestSchema: getChatRunSettingsBatchRequestSchema,
  responseSchema: getChatRunSettingsBatchResponseSchemaV22,
});

export const epicCreateV18 = defineRpcContract({
  method: "epic.create",
  schemaVersion: { major: 1, minor: 8 } as const,
  requestSchema: createEpicRequestSchemaV18,
  responseSchema: createEpicResponseSchemaV18,
});
export const epicCreateUpgradeV17ToV18 = defineUpgradePath<
  typeof epicCreateV17,
  typeof epicCreateV18
>({
  from: epicCreateV17.schemaVersion,
  to: epicCreateV18.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});

export const epicListTasksV114 = defineRpcContract({
  method: "epic.listTasks",
  schemaVersion: { major: 1, minor: 14 } as const,
  requestSchema: listTasksRequestSchema,
  responseSchema: listTasksResponseSchemaV114,
});
export const epicListTasksUpgradeV113ToV114 = defineUpgradePath<
  typeof epicListTasksV113,
  typeof epicListTasksV114
>({
  from: epicListTasksV113.schemaVersion,
  to: epicListTasksV114.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});

export const epicGetTaskContextsV18 = defineRpcContract({
  method: "epic.getTaskContexts",
  schemaVersion: { major: 1, minor: 8 } as const,
  requestSchema: getTaskContextsRequestSchema,
  responseSchema: getTaskContextsResponseSchemaV18,
});
export const epicGetTaskContextsUpgradeV17ToV18 = defineUpgradePath<
  typeof epicGetTaskContextsV17,
  typeof epicGetTaskContextsV18
>({
  from: epicGetTaskContextsV17.schemaVersion,
  to: epicGetTaskContextsV18.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});

export const epicDiscoverTaskV10 = defineRpcContract({
  method: "epic.discoverTask",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: discoverTaskRequestSchema,
  responseSchema: discoverTaskResponseSchema,
});
