// Each audited occurrence is pinned by file, count, and surrounding text. Edits that preserve that text while changing behavior require review. Alias re-exports, runtime composition, and escaped spellings are outside the census.
import {
  globSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import ts from "typescript";
import { beforeAll, describe, expect, it } from "vitest";

type DispatchSite = {
  readonly id: number;
  readonly name: string;
  readonly source: string;
  readonly evidence: string;
  readonly relatedEvidence?: ReadonlyArray<string>;
  readonly route: string;
  readonly exceptionReason: string | null;
  readonly relatedSourceEvidence?: ReadonlyArray<{
    readonly source: string;
    readonly evidence: string;
  }>;
};

type SourceFile = { readonly path: string; readonly contents: string };
const appRoot = resolve(import.meta.dirname, "../../../../");
const floatingCreateMarker = "createThread.mutateAsync(submission)";
const floatingCreateCall =
  /\bcreateThread\s*\.\s*mutateAsync\s*\(\s*submission\s*,?\s*\)/g;

const sidebarDeleteMarker = "deleteArtifact.mutateAsync({";
const sidebarDeleteCall = /\bdeleteArtifact\s*\.\s*mutateAsync\s*\(\s*\{/g;

const censusRows: ReadonlyArray<{
  readonly firstId: number;
  readonly route: string;
  readonly exceptionReason?: string;
  readonly sites: ReadonlyArray<{
    readonly name: string;
    readonly source: string;
    readonly evidence: string;
    readonly relatedEvidence?: ReadonlyArray<string>;
    readonly relatedSourceEvidence?: ReadonlyArray<{
      readonly source: string;
      readonly evidence: string;
    }>;
  }>;
}> = [
  {
    firstId: 1,
    route: "history-row-peer",
    sites: [
      {
        name: "Desktop History Pin",
        source: "src/components/epics/use-history-row-actions.ts",
        evidence: "historyRowPeerId(hostId, servingPeerId, row, false)",
      },
      {
        name: "Phone History Pin",
        source: "src/components/epics/mobile/mobile-history-row.tsx",
        evidence: "onSetPinned(item.epicId, !item.isPinned);",
      },
      {
        name: "Start Page Current tasks Pin",
        source: "src/components/home/current-tasks-section.tsx",
        evidence: "fromPinnedList(item) ? pinnedPeerId : listPeerId,",
      },
    ],
  },
  {
    firstId: 4,
    route: "accepted-history-rows",
    sites: [
      {
        name: "Desktop History row Delete",
        source: "src/components/epics/use-history-selection.ts",
        evidence:
          "historyRowPeerId(listPeerId, peerId, pendingRows.get(id), false)",
        relatedEvidence: ["const deleteMutation = useEpicBatchDelete()"],
      },
      {
        name: "Desktop History bulk Delete",
        source: "src/components/epics/use-history-selection.ts",
        evidence: "acceptedRows: pendingRows",
      },
      {
        name: "Phone History row Delete",
        source: "src/components/epics/mobile/mobile-history-row.tsx",
        evidence: "onRequestDelete([item.epicId]);",
      },
    ],
  },
  {
    firstId: 7,
    route: "computer-worktree-census-and-cleanup",
    sites: [
      {
        name: "Worktree census",
        source: "src/components/epics/use-history-selection.ts",
        evidence:
          "useTaskDeleteWorktreeCandidates(worktreeDeleteIds, worktreeHostId)",
      },
      {
        name: "Post-delete worktree cleanup",
        source: "src/lib/epics/run-worktree-cleanup.ts",
        evidence: "export function runWorktreeCleanup(",
      },
    ],
  },
  {
    firstId: 9,
    route: "task-session-peer",
    exceptionReason:
      "With a pool, a pinned tab with no live session unpins through the peer answering epic.listPinned.",
    sites: [
      {
        name: "Open-task Pin",
        source: "src/components/layout/tabs/tab-strip-controller.tsx",
        evidence: "setEpicPinned(",
        relatedEvidence: [
          "const setEpicPinned = useTaskPinWithUndo();",
          "{ epicId, pinned, isLocalHome, hostId }, displayName",
          "? resolvePoolTaskPinHostId(",
          "return pinnedPeerId !== null && addressedReading.hostId === pinnedPeerId",
        ],
      },
    ],
  },
  {
    firstId: 10,
    route: "original-pin-requester",
    exceptionReason:
      "The tab strip and side strip each supply the peer for the write.",
    sites: [
      {
        name: "Task Pin and Unpin",
        source: "src/components/layout/tabs/use-task-pin-with-undo.ts",
        evidence: "void mutateAsync(variables).then(\n",
        relatedEvidence: [
          "const { mutate, mutateAsync } = useEpicSetPinned();",
          "epicPinDispatchAdmitted(variables, hostClient.getActiveHostId())",
        ],
      },
    ],
  },
  {
    firstId: 11,
    route: "history-row-requester",
    exceptionReason:
      "History title edits resolve the requester from the current row and list scope.",
    sites: [
      {
        name: "Desktop History Rename",
        source: "src/components/epics/history-page-row.tsx",
        evidence: "useHistoryTitleRename(",
        relatedSourceEvidence: [
          {
            source: "src/components/epics/history-list-row.tsx",
            evidence: "useHistoryTitleRename(",
          },
          {
            source: "src/components/epics/history-title-rename.tsx",
            evidence: "renameEpicTitle({",
          },
          {
            source: "src/components/epics/history-title-rename.tsx",
            evidence: "export function useHistoryTitleRename(",
          },
          {
            source: "src/components/epics/history-title-rename.tsx",
            evidence: "useHistoryTitleRename(",
          },
          {
            source: "src/components/epics/use-history-row-actions.ts",
            evidence: "return resolveHistoryTitleRequester(",
          },
          {
            source: "src/lib/epic-title-requester.ts",
            evidence: "export function resolveHistoryTitleRequester(",
          },
          {
            source: "src/lib/epic-title-requester.ts",
            evidence: ": resolveHistoryTitleRequester(",
          },
          {
            source: "src/lib/epic-title-requester.ts",
            evidence: "const requester = resolveHistoryTitleRequester(",
          },
        ],
      },
      {
        name: "Phone History Rename",
        source: "src/components/epics/mobile/mobile-history-row.tsx",
        evidence: "useHistoryTitleRename(",
      },
    ],
  },
  {
    firstId: 13,
    route: "task-session-queue",
    sites: [
      {
        name: "Desktop tab Rename",
        source: "src/components/layout/tabs/use-strip-tab-item.ts",
        evidence: "submitWriteCommand({",
      },
      {
        name: "Phone header Rename",
        source:
          "src/components/epic-canvas/mobile/epic-mobile-header-actions.tsx",
        evidence: "submitWriteCommand({",
      },
    ],
  },
  {
    firstId: 15,
    route: "task-session-sharing-client",
    sites: [
      {
        name: "Desktop Sharing",
        source:
          "src/components/epic-canvas/panels/epic-sharing/use-controller.ts",
        evidence: "grantAccess.mutate(",
      },
      {
        name: "Phone Sharing",
        source: "src/components/epic-canvas/mobile/switcher-panel-embed.tsx",
        evidence: "<SharingPanel epicId={epicId} sidebarTabId={null} />",
      },
    ],
  },
  {
    firstId: 17,
    route: "task-session-comment-client",
    sites: [
      {
        name: "Desktop sidebar thread actions",
        source: "src/components/epic-canvas/sidebar/epic-sidebar.tsx",
        evidence: "<CommentSidebarPanel\n",
      },
      {
        name: "Phone switcher thread actions",
        source: "src/components/epic-canvas/mobile/switcher-comments-list.tsx",
        evidence: "<CommentSidebarPanel\n",
      },
    ],
  },
  {
    firstId: 19,
    route: "task-session-comment-creation",
    sites: [
      {
        name: "Rich-document selection thread creation",
        source: "src/components/epic-canvas/renderers/collab-tile-body.tsx",
        evidence: "<FloatingDraftPopover\n          {...draft}",
        relatedEvidence: [
          "hostClient: tabHostClient,\n            artifactId: node.id,\n            tileId,",
          "canUseServer: canUseComments",
          "canSubmit: mayUseComments",
        ],
        relatedSourceEvidence: [
          {
            source: "src/components/comments/floating-draft-popover.tsx",
            evidence: "!permitsSubmit(canUseServer, canSubmit)",
          },
          {
            source: "src/components/comments/floating-draft-popover.tsx",
            evidence:
              "const submission = draftSubmission(current, {\n        epicId,\n        artifactType,\n        artifactId,\n        content,",
          },
          {
            source: "src/components/comments/floating-draft-popover.tsx",
            evidence: floatingCreateMarker,
          },
        ],
      },
      {
        name: "Canvas anchored thread creation",
        source: "src/components/canvas-artifact/canvas-selection-provider.tsx",
        evidence:
          "renderCommentDraft: (canvas) => (\n        <AnchoredDraftPopover",
      },
    ],
  },
  {
    firstId: 21,
    route: "task-session-artifact-create",
    sites: [
      {
        name: "Desktop root artifact create",
        source: "src/components/epic-canvas/sidebar/epic-sidebar.tsx",
        evidence: "const createArtifact = useEpicCreateArtifact();",
      },
      {
        name: "Nested tree artifact create",
        source:
          "src/components/epic-canvas/sidebar/epic-sidebar-artifact-tree.tsx",
        evidence: "const createArtifact = useEpicCreateArtifact();",
      },
      {
        name: "Phone switcher artifact create",
        source:
          "src/components/epic-canvas/mobile/use-switcher-create-artifact.ts",
        evidence: "const createArtifact = useEpicCreateArtifact();",
      },
    ],
  },
  {
    firstId: 24,
    route: "task-session-queue",
    sites: [
      {
        // The tree's row and the task panel's Artifacts tab share one hook.
        name: "Tree artifact Rename",
        source:
          "src/components/epic-canvas/sidebar/use-artifact-rename-delete.ts",
        evidence: "useEpicRenameArtifact(nodeId, true)",
        relatedEvidence: [
          ".mutateAsync({ epicId, artifactId: nodeId, title: trimmed, openedOn })",
        ],
      },
      {
        name: "Canvas tab Rename",
        source: "src/components/epic-canvas/canvas/use-rename-canvas-tab.ts",
        evidence: "useEpicRenameArtifact(null, true)",
      },
      {
        name: "Phone switcher Rename",
        source: "src/components/epic-canvas/mobile/use-switcher-rename.ts",
        evidence:
          ".mutateAsync({\n            epicId,\n            artifactId: nodeId,\n            title: trimmed,\n            openedOn: sentArtifact?.openedOn,\n          })",
        relatedEvidence: ["useEpicRenameArtifact(null, true)"],
      },
      {
        name: "Automatic document heading follow Rename",
        source:
          "src/components/epic-canvas/renderers/use-artifact-doc-title-follow.ts",
        evidence: "persistRename({ epicId, artifactId, title })",
      },
    ],
  },
  {
    firstId: 28,
    route: "task-session-reparent",
    sites: [
      {
        name: "Root/sidebar drag reparent",
        source: "src/components/epic-canvas/dnd/root-dnd-commits.ts",
        evidence:
          'kind: "reparent-artifact",\n      artifactId: input.sourceNodeId,',
        relatedEvidence: ["submitWriteCommand({"],
      },
    ],
  },
  {
    firstId: 29,
    route: "task-session-queue",
    sites: [
      {
        name: "Story status control",
        source: "src/components/epic-canvas/renderers/story-tile.tsx",
        evidence: "updateStatus.mutate({",
      },
      {
        name: "Ticket status control",
        source: "src/components/epic-canvas/renderers/ticket-tile.tsx",
        evidence: "updateStatus.mutate({",
      },
    ],
  },
  {
    firstId: 31,
    route: "task-session-queue-artifact-delete",
    sites: [
      {
        name: "Whole-list artifact row Delete",
        source: "src/hooks/epic/use-artifact-row-delete.ts",
        evidence: "deleteArtifact.mutate(",
      },
      {
        name: "Sidebar batch artifact Delete",
        source: "src/components/epic-canvas/sidebar/epic-sidebar.tsx",
        evidence: sidebarDeleteMarker,
        relatedEvidence: [
          "const deleteArtifact = useEpicDeleteArtifactInBatch();",
        ],
      },
      {
        name: "Phone switcher artifact Delete",
        source: "src/components/epic-canvas/mobile/switcher-row-actions.tsx",
        evidence: "else if (isArtifact) remove();",
      },
    ],
  },
  {
    firstId: 34,
    route: "task-session-image-finish",
    sites: [
      {
        name: "Editor image paste",
        source: "src/hooks/artifacts/use-artifact-image-paste.ts",
        evidence: "operations.commit",
        relatedEvidence: [
          "await prepareBytes(client, bytes)",
          "await prepareBytes(client, image.bytes)",
        ],
      },
    ],
  },
  {
    firstId: 35,
    route: "task-session-stream",
    sites: [
      {
        name: "Document stream update",
        source: "../shared/host-transport/artifact-stream-client.ts",
        evidence:
          "applyUpdate(\n    docGuid: string,\n    updateBytes: Uint8Array,\n    placed: ArtifactPlacing | null,\n    expires: number | null,\n  ): void | false {",
      },
      {
        name: "Canvas stream update",
        source: "../shared/host-transport/artifact-stream-client.ts",
        evidence:
          "applyUpdate(\n    docGuid: string,\n    updateBytes: Uint8Array,\n    placed: ArtifactPlacing | null,\n    expires: number | null,\n  ): void | false {",
      },
    ],
  },
  {
    firstId: 37,
    route: "task-session-queue",
    sites: [
      {
        name: "Epic sidebar column Rename",
        source: "src/components/epic-canvas/sidebar/epic-sidebar-column.tsx",
        evidence: "submitWriteCommand({",
      },
    ],
  },
  {
    firstId: 38,
    route: "tab-requester-exception",
    exceptionReason:
      "Without a live task session, the desktop tab uses its named host or resolves the current History row evidence.",
    sites: [
      {
        name: "Desktop tab direct Rename fallback",
        source: "src/components/layout/tabs/use-strip-tab-item.ts",
        evidence: '.request("epic.updateTitle",',
        relatedEvidence: ["resolveTaskTabTitleRequester({"],
      },
    ],
  },
  {
    firstId: 39,
    route: "tab-requester-exception",
    exceptionReason:
      "Without a live task session, the phone header resolves its pinned tab or History row requester.",
    sites: [
      {
        name: "Phone header direct Rename fallback",
        source:
          "src/components/epic-canvas/mobile/epic-mobile-header-actions.tsx",
        evidence: "updateTitle.mutateAsync({",
        relatedEvidence: ["resolveTaskTabTitleRequester({"],
      },
    ],
  },
  {
    firstId: 40,
    route: "task-session-image-finish",
    sites: [
      {
        name: "Editor image paste abort",
        source: "src/hooks/artifacts/use-artifact-image-paste.ts",
        evidence: "await operations.abort(",
      },
      {
        name: "Session image abort dispatch",
        source: "src/hooks/artifacts/use-artifact-image-operations.ts",
        evidence: "finish(target, artifactId, operationId, null)",
      },
    ],
  },
  {
    firstId: 42,
    route: "pinned-list-peer",
    sites: [
      {
        name: "Side strip pinned row Unpin",
        source: "src/components/layout/tabs/side-strip/task-list.tsx",
        evidence: "setEpicPinned(",
        relatedEvidence: [
          "const setEpicPinned = useTaskPinWithUndo();",
          "{ epicId, pinned: false, isLocalHome, hostId: dispatchHostId }",
          "isLocal || readProcessHostRpcTierPlan().pool !== null",
        ],
      },
    ],
  },
  {
    firstId: 43,
    route: "original-pin-requester",
    exceptionReason: "Undo keeps the peer of the original Pin write.",
    sites: [
      {
        name: "Task Pin and Unpin Undo",
        source: "src/components/layout/tabs/use-task-pin-with-undo.ts",
        evidence: "mutate(undo);",
        relatedEvidence: [
          "const undo = { ...variables, pinned: !variables.pinned };",
          "epicPinDispatchAdmitted(undo, hostClient.getActiveHostId())",
        ],
      },
    ],
  },
  {
    firstId: 44,
    route: "task-session-index-delete",
    exceptionReason:
      "A paged Delete sends the chosen id to the task’s serving computer under the same replay key.",
    sites: [
      {
        name: "Indexed artifact Delete",
        source: "src/hooks/epic/use-epic-index-artifact-delete.ts",
        evidence: "writePressFor: ({ press }) => press,",
        relatedEvidence: [
          "guardHostDispatch(new AbortController().signal, canSend)",
          "const deleteRequester = client.createRequesterForHostId(hostId);",
        ],
      },
    ],
  },
  {
    firstId: 45,
    route: "history-row-peer",
    sites: [
      {
        name: "Phone task list Pin",
        source: "src/components/layout/shell/sidebar-task-row-menu.tsx",
        evidence: "onSetPinned={actions.setPinned}",
      },
    ],
  },
  {
    firstId: 46,
    route: "accepted-history-rows",
    sites: [
      {
        name: "Phone task list Delete",
        source: "src/components/layout/shell/sidebar-task-row-menu.tsx",
        evidence: "actions.requestDelete([item.epicId])",
      },
    ],
  },
  {
    firstId: 47,
    route: "history-row-requester",
    exceptionReason:
      "History title edits resolve the requester from the current row and list scope.",
    sites: [
      {
        name: "Phone task list Rename",
        source: "src/components/layout/shell/sidebar-task-row-menu.tsx",
        evidence: "title.commit(next)",
      },
    ],
  },
];

const dispatchSites: readonly DispatchSite[] = censusRows.flatMap((row) =>
  row.sites.map((site, index) => ({
    ...site,
    id: row.firstId + index,
    route: row.route,
    exceptionReason: row.exceptionReason ?? null,
  })),
);

const dispatchExceptions = [
  {
    name: "History navigation from the phone task list",
    source: "src/components/layout/shell/sidebar-task-history.tsx",
    evidence: "openEpicFromList(navigate, item.epicId",
    reason: "This opens a History route and dispatches no write RPC.",
  },
] as const;

const t7WriteMethods = [
  "epic.batchDelete",
  "epic.batchUpdateRoles",
  "epic.createArtifact",
  "epic.createCommentThread",
  "epic.deleteArtifact",
  "epic.deleteComment",
  "epic.deleteCommentThread",
  "epic.editComment",
  "epic.finishArtifactImage",
  "epic.grantAccess",
  "epic.prepareArtifactImage",
  "epic.renameArtifact",
  "epic.reparentArtifact",
  "epic.replyToCommentThread",
  "epic.revokeCollaborator",
  "epic.setCommentThreadResolved",
  "epic.setPinned",
  "epic.updateArtifactShare",
  "epic.updateArtifactStatus",
  "epic.updateTitle",
] as const;

const auditedMethods: ReadonlySet<string> = new Set(t7WriteMethods);
const oneOfEach = Object.fromEntries(
  t7WriteMethods.map((method) => [method, 1]),
);
const pinVersionProbe =
  'const version = useHostNegotiatedMethodVersion(client, "epic.setPinned");';
const methodCensus: readonly (readonly [
  path: string,
  classification: string,
  counts: Readonly<Record<string, number>>,
  nonSendingMarkers?: readonly string[],
])[] = [
  [
    "src/stores/epics/open-epic/runtime/epic-write-command-dispatch.ts",
    "Task session queue, including carried writes",
    {
      "epic.renameArtifact": 1,
      "epic.deleteArtifact": 1,
      "epic.reparentArtifact": 1,
      "epic.updateArtifactStatus": 1,
      "epic.updateTitle": 1,
    },
  ],
  [
    "src/hooks/epic/use-epic-collaborator-mutations.ts",
    "Task session Sharing",
    {
      "epic.grantAccess": 1,
      "epic.batchUpdateRoles": 1,
      "epic.revokeCollaborator": 1,
    },
  ],
  [
    "src/hooks/epic/use-epic-update-artifact-share-mutation.ts",
    "Task session artifact sharing",
    { "epic.updateArtifactShare": 2 },
  ],
  [
    "src/stores/epics/open-epic/store.ts",
    "Private replacement preparation and activation",
    {},
    [
      '"command/adopt-replacement",\n                { phase: "prepare", commands: rows }',
      '"command/adopt-replacement",\n                  cancelled\n                    ? { phase: "cancel" }\n                    : { phase: "activate", proven }',
    ],
  ],
  [
    "src/stores/epics/open-epic/runtime/epic-replica-runtime.ts",
    "One worker sender for fresh and carried commands",
    {},
    ["await writeCommandSender.send("],
  ],
  [
    "src/lib/registries/epic-session-handle-factory.ts",
    "One main-thread dispatch for worker commands",
    {},
    ["const send = dispatchEpicWriteCommand("],
  ],
  [
    "src/lib/artifacts/artifact-delete-replay.ts",
    "Timeout error metadata for a handed-off Delete",
    { "epic.deleteArtifact": 1 },
    ['method: "epic.deleteArtifact",'],
  ],
  [
    "src/hooks/epic/use-epic-node-mutations.ts",
    "Artifact session and queue",
    {
      "epic.createArtifact": 2,
      "epic.deleteArtifact": 1,
      "epic.updateArtifactStatus": 1,
      "epic.renameArtifact": 1,
    },
  ],
  [
    "src/hooks/epic/use-epic-index-artifact-delete.ts",
    "Addressed indexed Delete on the serving session",
    { "epic.deleteArtifact": 1 },
  ],
  [
    "src/hooks/epic/use-epic-set-pinned-mutation.ts",
    "History row and tab session",
    { "epic.setPinned": 3 },
  ],
  [
    "src/hooks/epic/use-epic-batch-delete-mutation.ts",
    "History routing",
    { "epic.batchDelete": 6 },
  ],
  [
    "src/hooks/epic/use-epic-title-mutation.ts",
    "Addressed title requester",
    { "epic.updateTitle": 3 },
  ],
  [
    "src/hooks/artifacts/use-artifact-image-operations.ts",
    "Task session image operations",
    {
      "epic.prepareArtifactImage": 3,
      "epic.finishArtifactImage": 3,
    },
  ],
  [
    "src/hooks/comments/use-comment-thread-mutations.ts",
    "Task session comment mutations",
    {
      "epic.createCommentThread": 2,
      "epic.replyToCommentThread": 1,
      "epic.editComment": 1,
      "epic.deleteComment": 1,
      "epic.setCommentThreadResolved": 1,
      "epic.deleteCommentThread": 1,
    },
  ],
  [
    "src/lib/comments/pending-comment-sender.ts",
    "Task session comment sends that outlive their surface",
    { "epic.createCommentThread": 1 },
  ],
  [
    "src/components/layout/tabs/use-strip-tab-item.ts",
    "Tab-requester exception and press failure label",
    { "epic.updateTitle": 2 },
    ['onWritePress(write, "epic.updateTitle", null, () =>'],
  ],
  [
    "src/hooks/epic/use-epic-send-queued-invites-mutation.ts",
    "Mention: press failure labels for composed task session Sharing mutations",
    { "epic.batchUpdateRoles": 1, "epic.grantAccess": 1 },
    [
      'write,\n            "epic.batchUpdateRoles",\n            null,',
      'write,\n            "epic.grantAccess",\n            null,',
    ],
  ],
  [
    "../shared/host-client/host-rpc-routing.ts",
    "Mention: routing policy declarations",
    oneOfEach,
    t7WriteMethods.map((method) => `"${method}": "addressed-peer",`),
  ],
  [
    "src/components/comments/anchored-draft-popover.tsx",
    "Mention: reads negotiated version",
    { "epic.createCommentThread": 1 },
    ['readNegotiatedMethodVersion(hostId, "epic.createCommentThread")'],
  ],
  [
    "src/hooks/epic/use-epic-pin-local-home-support.ts",
    "Mention: reads negotiated version",
    { "epic.setPinned": 1 },
    [pinVersionProbe],
  ],
  [
    "src/hooks/epic/use-epic-artifact-share-query.ts",
    "Mention: reads negotiated support",
    { "epic.updateArtifactShare": 1 },
    ['useHostSupportsMethod(hostId, "epic.updateArtifactShare")'],
  ],
  [
    "src/hooks/comments/use-frame-comments-enabled.ts",
    "Mention: reads negotiated version",
    { "epic.createCommentThread": 1 },
    [
      'useHostNegotiatedMethodVersion(\n    client,\n    "epic.createCommentThread",\n  )',
    ],
  ],
  [
    "src/components/epic-canvas/sidebar/epic-sidebar.tsx",
    "Mention: names the method for a failure label",
    { "epic.deleteArtifact": 1 },
    ['toHostRpcError(reason, "epic.deleteArtifact")'],
  ],
  [
    "src/lib/host-rpc-policy/host-method-policy-table.ts",
    "Mention: scheduling policy declarations",
    oneOfEach,
    t7WriteMethods.map((method) => `"${method}": {`),
  ],
  [
    "src/lib/query-keys/epic-mutation-keys.ts",
    "Mention: names mutation-cache keys",
    {
      "epic.batchDelete": 1,
      "epic.setPinned": 1,
      "epic.prepareArtifactImage": 1,
      "epic.finishArtifactImage": 1,
      "epic.deleteArtifact": 1,
    },
    [
      'batchDelete: () => ["epic.batchDelete"] as const,',
      'setPinned: () => ["epic.setPinned"] as const,',
      'prepareArtifactImage: () => ["epic.prepareArtifactImage"] as const,',
      'finishArtifactImage: () => ["epic.finishArtifactImage"] as const,',
      'deleteArtifact: () => ["epic.deleteArtifact"] as const,',
    ],
  ],
];

function readProductionSourceFiles(clientsRoot: string): SourceFile[] {
  // Protocol definitions live outside clients/. Omit tests, their fixtures,
  // and generated output so only production client sources enter the census.
  return globSync("**/*.{ts,tsx,mts,cts,js,jsx,mjs,cjs}", {
    cwd: clientsRoot,
    exclude: [
      "**/__tests__",
      "**/browser-tests",
      "**/test-support",
      "**/test-fixtures",
      "**/fixtures",
      "**/*.test.*",
      "**/*.spec.*",
      "**/node_modules",
      "**/dist",
      "**/coverage",
    ],
  }).map((file) => {
    const absolutePath = join(clientsRoot, file);
    return {
      path: relative(join(clientsRoot, "gui-app"), absolutePath).replaceAll(
        "\\",
        "/",
      ),
      contents: readFileSync(absolutePath, "utf8"),
    };
  });
}

function markerCounts(source: string, marker: string): number {
  if (marker === floatingCreateMarker)
    return [...source.matchAll(floatingCreateCall)].length;
  if (marker === sidebarDeleteMarker)
    return [...source.matchAll(sidebarDeleteCall)].length;
  let count = 0;
  for (
    let foundAt = source.indexOf(marker);
    foundAt !== -1;
    foundAt = source.indexOf(marker, foundAt + marker.length)
  ) {
    count += 1;
  }
  return count;
}

const expectedMarkers = new Set<string>();
// Keep detecting direct intent literals after all audited producers use admission.
const dispatchMarkers = new Set<string>(["enqueueWriteCommand({"]);
for (const site of [...dispatchSites, ...dispatchExceptions]) {
  const related = "relatedEvidence" in site ? (site.relatedEvidence ?? []) : [];
  for (const marker of [site.evidence, ...related]) {
    expectedMarkers.add(`${site.source}\0${marker}`);
    dispatchMarkers.add(marker);
  }
  const relatedSources =
    "relatedSourceEvidence" in site ? (site.relatedSourceEvidence ?? []) : [];
  for (const marker of relatedSources) {
    expectedMarkers.add(`${marker.source}\0${marker.evidence}`);
    dispatchMarkers.add(marker.evidence);
  }
}
for (const [path, , , markers] of methodCensus) {
  for (const marker of markers ?? []) {
    expectedMarkers.add(`${path}\0${marker}`);
    dispatchMarkers.add(marker);
  }
}

function unclassifiedSourceMarkers(
  files: ReadonlyMap<string, ScannedSource>,
): string[] {
  const actual = new Map<string, number>();
  for (const [file, source] of files) {
    for (const [marker, count] of source.markers)
      actual.set(`${file}\0${marker}`, count);
  }
  return [...new Set([...expectedMarkers, ...actual.keys()])]
    .filter(
      (key) => (expectedMarkers.has(key) ? 1 : 0) !== (actual.get(key) ?? 0),
    )
    .map((key) => {
      const [source, evidence] = key.split("\0");
      const expectedCount = expectedMarkers.has(key) ? 1 : 0;
      return `${source}: ${JSON.stringify(evidence)} (expected ${expectedCount}, found ${actual.get(key) ?? 0})`;
    })
    .sort();
}

function assertCompleteSourceCensus(
  files: ReadonlyMap<string, ScannedSource>,
): void {
  const differences = unclassifiedSourceMarkers(files);
  if (differences.length > 0) {
    throw new Error(
      `Unclassified T7 dispatch source markers:\n${differences.join("\n")}`,
    );
  }
  const mentions = unclassifiedMethodMentions(files);
  if (mentions.length > 0) {
    throw new Error(`Unclassified T7 method mentions:\n${mentions.join("\n")}`);
  }
}

function namedLocalExports(ast: ts.SourceFile): ReadonlySet<string> {
  const namedExports = new Set<string>();
  for (const statement of ast.statements) {
    if (
      !ts.isExportDeclaration(statement) ||
      statement.moduleSpecifier !== undefined
    )
      continue;
    const clause = statement.exportClause;
    if (clause !== undefined && ts.isNamedExports(clause)) {
      for (const element of clause.elements) {
        namedExports.add((element.propertyName ?? element.name).text);
      }
    }
  }
  return namedExports;
}

function collectExportedMethods(
  ast: ts.SourceFile,
  methods: Map<string, string>,
): void {
  const namedExports = namedLocalExports(ast);
  for (const statement of ast.statements) {
    if (!ts.isVariableStatement(statement)) continue;
    const exported =
      statement.modifiers?.some(
        (modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword,
      ) === true;
    for (const declaration of statement.declarationList.declarations) {
      if (!ts.isIdentifier(declaration.name)) continue;
      if (!exported && !namedExports.has(declaration.name.text)) continue;
      let value = declaration.initializer;
      while (
        value !== undefined &&
        (ts.isAsExpression(value) ||
          ts.isSatisfiesExpression(value) ||
          ts.isParenthesizedExpression(value))
      ) {
        value = value.expression;
      }
      if (
        value !== undefined &&
        ts.isStringLiteralLike(value) &&
        auditedMethods.has(value.text)
      ) {
        methods.set(declaration.name.text, value.text);
      }
    }
  }
}

function methodReferences(
  ast: ts.SourceFile,
  exported: ReadonlyMap<string, string>,
): ReadonlyMap<string, string> {
  const aliases = new Map(exported);
  for (const statement of ast.statements) {
    if (!ts.isImportDeclaration(statement)) continue;
    const bindings = statement.importClause?.namedBindings;
    if (bindings === undefined || !ts.isNamedImports(bindings)) continue;
    for (const { propertyName, name } of bindings.elements) {
      if (propertyName === undefined) continue;
      const method = exported.get(propertyName.text);
      if (method !== undefined) aliases.set(name.text, method);
    }
  }
  return aliases;
}

interface ScannedSource {
  readonly contents: string;
  readonly markers: ReadonlyMap<string, number>;
  readonly methods: ReadonlyMap<string, number>;
}

function parseSource(file: SourceFile): ts.SourceFile {
  return ts.createSourceFile(
    file.path,
    file.contents,
    ts.ScriptTarget.Latest,
    true,
  );
}

function scanSource(
  file: SourceFile,
  parsed: ts.SourceFile | undefined,
  exported: ReadonlyMap<string, string>,
): ScannedSource {
  const markers = new Map<string, number>();
  for (const marker of dispatchMarkers) {
    const count = markerCounts(file.contents, marker);
    if (count > 0) markers.set(marker, count);
  }
  const methods = new Map<string, number>();
  const needsAst =
    /["'`]epic\./.test(file.contents) ||
    [...exported.keys()].some((name) => file.contents.includes(name));
  const ast = parsed ?? (needsAst ? parseSource(file) : null);
  if (ast !== null) countMethods(ast, methodReferences(ast, exported), methods);
  return { contents: file.contents, markers, methods };
}

function countMethods(
  ast: ts.SourceFile,
  references: ReadonlyMap<string, string>,
  methods: Map<string, number>,
): void {
  const visit = (node: ts.Node): void => {
    const parent = node.parent;
    let method: string | undefined;
    if (ts.isStringLiteralLike(node)) {
      method = node.text;
    } else if (
      ts.isIdentifier(node) &&
      !ts.isImportSpecifier(parent) &&
      (!ts.isVariableDeclaration(parent) || parent.name !== node)
    ) {
      method = references.get(node.text);
    }
    if (method !== undefined && auditedMethods.has(method)) {
      methods.set(method, (methods.get(method) ?? 0) + 1);
    }
    ts.forEachChild(node, visit);
  };
  visit(ast);
}

interface SourceInventory {
  readonly sources: ReadonlyMap<string, ScannedSource>;
  readonly exported: ReadonlyMap<string, string>;
}

function buildInventory(files: readonly SourceFile[]): SourceInventory {
  const parsed = new Map<string, ts.SourceFile>();
  const exported = new Map<string, string>();
  for (const file of files) {
    if (!/["'`]epic\./.test(file.contents)) continue;
    const ast = parseSource(file);
    parsed.set(file.path, ast);
    collectExportedMethods(ast, exported);
  }
  const sources = new Map(
    files.map((file) => [
      file.path,
      scanSource(file, parsed.get(file.path), exported),
    ]),
  );
  return { sources, exported };
}

function injectSource(
  inventory: SourceInventory,
  file: SourceFile,
): ReadonlyMap<string, ScannedSource> {
  const sources = new Map(inventory.sources);
  sources.set(file.path, scanSource(file, undefined, inventory.exported));
  return sources;
}

function unclassifiedMethodMentions(
  files: ReadonlyMap<string, ScannedSource>,
): string[] {
  const actual = new Map<string, number>();
  for (const [file, source] of files) {
    for (const [method, count] of source.methods)
      actual.set(`${file}\0${method}`, count);
  }

  const expected = new Map<string, number>();
  for (const [file, , counts] of methodCensus) {
    for (const [method, count] of Object.entries(counts)) {
      expected.set(`${file}\0${method}`, count);
    }
  }
  return [...new Set([...expected.keys(), ...actual.keys()])]
    .filter((key) => (expected.get(key) ?? 0) !== (actual.get(key) ?? 0))
    .map((key) => {
      const [file, method] = key.split("\0");
      return `${file}: ${method} (expected ${expected.get(key) ?? 0}, found ${actual.get(key) ?? 0})`;
    })
    .sort();
}

describe("T7 task-write dispatch census", () => {
  let inventory: SourceInventory;
  beforeAll(() => {
    inventory = buildInventory(
      readProductionSourceFiles(resolve(appRoot, "..")),
    );
  });

  it("generates one source-checkable entry for each audited send marker", () => {
    expect(dispatchSites.map((site) => site.id)).toEqual(
      Array.from({ length: 47 }, (_, index) => index + 1),
    );

    for (const site of dispatchSites) {
      const source = inventory.sources.get(site.source);
      expect(source?.markers.get(site.evidence), `${site.name} source`).toBe(1);
      if (
        [
          "history-row-requester",
          "tab-requester-exception",
          "original-pin-requester",
          "task-session-index-delete",
        ].includes(site.route)
      ) {
        expect(site.exceptionReason, site.name).not.toBeNull();
      }
    }
  });

  it("keeps each audited non-dispatch exception tied to its source and reason", () => {
    for (const exception of dispatchExceptions) {
      const source = inventory.sources.get(exception.source)?.contents;
      expect(source, exception.name).toContain(exception.evidence);
      expect(exception.reason.trim(), exception.name).not.toBe("");
    }
  });

  it("scans production src for every dispatch marker and rejects an unclassified site", () => {
    expect(unclassifiedSourceMarkers(inventory.sources)).toEqual([]);
    expect(unclassifiedMethodMentions(inventory.sources)).toEqual([]);

    const marker = dispatchSites.find(
      (site) => site.name === "Desktop History Pin",
    );
    if (marker === undefined)
      throw new Error("History Pin census marker is missing");
    expect(() =>
      assertCompleteSourceCensus(
        injectSource(inventory, {
          path: "src/__unclassified_dispatch__.tsx",
          contents: marker.evidence,
        }),
      ),
    ).toThrow(/Unclassified T7 dispatch source markers/);
  });

  it("rejects removing or duplicating the sidebar batch delete across line breaks", () => {
    const path = "src/components/epic-canvas/sidebar/epic-sidebar.tsx";
    const contents = inventory.sources.get(path)?.contents;
    if (contents === undefined) throw new Error("Missing sidebar source");
    const check = (changed: string) =>
      assertCompleteSourceCensus(
        injectSource(inventory, { path, contents: changed }),
      );
    expect(() => check(contents.replace(sidebarDeleteCall, "other({"))).toThrow(
      /epic-sidebar\.tsx: "deleteArtifact\.mutateAsync\(\{" \(expected 1, found 0\)/,
    );
    expect(() => check(contents + "\ndeleteArtifact.mutateAsync({});")).toThrow(
      /epic-sidebar\.tsx: "deleteArtifact\.mutateAsync\(\{" \(expected 1, found 2\)/,
    );
  });

  it.each(["void submission", "createThread.mutateAsync(otherSubmission)"])(
    "rejects replacing the floating thread create with %s",
    (replacement) => {
      const path = "src/components/comments/floating-draft-popover.tsx";
      const contents = inventory.sources.get(path)?.contents;
      if (contents === undefined)
        throw new Error("Missing floating draft source");
      const changed = contents.replace(floatingCreateCall, replacement);
      expect(changed).not.toBe(contents);
      expect(() =>
        assertCompleteSourceCensus(
          injectSource(inventory, { path, contents: changed }),
        ),
      ).toThrow(
        /floating-draft-popover\.tsx: "createThread\.mutateAsync\(submission\)" \(expected 1, found 0\)/,
      );
    },
  );

  it.each([
    'client.requestWithOptions("epic.setPinned", params, options);',
    'const method = "epic.setPinned"; client.request(method, params);',
    'useHostMutation({ client, method: "epic.setPinned" });',
  ])(
    "rejects a new method mention regardless of call shape: %s",
    (contents) => {
      expect(() =>
        assertCompleteSourceCensus(
          injectSource(inventory, {
            path: "src/components/new-pin-control.tsx",
            contents,
          }),
        ),
      ).toThrow(/Unclassified T7 method mentions:[\s\S]*new-pin-control/);
    },
  );

  it("rejects another occurrence in an already classified source file", () => {
    const path = "src/components/layout/tabs/use-strip-tab-item.ts";
    const contents = inventory.sources.get(path)?.contents;
    if (contents === undefined) throw new Error("Missing tab strip source");
    expect(() =>
      assertCompleteSourceCensus(
        injectSource(inventory, {
          path,
          contents:
            contents +
            '\nclient.requestWithOptions("epic.updateTitle", params, options);',
        }),
      ),
    ).toThrow(
      /use-strip-tab-item\.ts: epic\.updateTitle \(expected 2, found 3\)/,
    );
  });

  it("detects a direct enqueue bypass at gated producers", () => {
    const gatedSources = [
      "src/components/epic-canvas/dnd/root-dnd-commits.ts",
      "src/components/epic-canvas/sidebar/epic-sidebar-column.tsx",
      "src/components/layout/tabs/use-strip-tab-item.ts",
      "src/components/epic-canvas/mobile/epic-mobile-header-actions.tsx",
    ];
    for (const path of gatedSources) {
      const source = inventory.sources.get(path)?.contents;
      if (source === undefined) throw new Error(`Missing ${path}`);
      expect(source, path).not.toMatch(/\.enqueueWriteCommand\s*\(\s*\{/);
      expect(source, path).toContain("submitWriteCommand({");
    }

    const reparentPath = gatedSources[0];
    const reparent = inventory.sources.get(reparentPath)?.contents;
    if (reparent === undefined) throw new Error(`Missing ${reparentPath}`);
    const injectedBypass = reparent.replace(
      "submitWriteCommand({",
      "enqueueWriteCommand({",
    );
    expect(injectedBypass).not.toBe(reparent);
    expect(injectedBypass).toMatch(/\.enqueueWriteCommand\s*\(\s*\{/);
    expect(() =>
      assertCompleteSourceCensus(
        injectSource(inventory, {
          path: reparentPath,
          contents: injectedBypass,
        }),
      ),
    ).toThrow(/Unclassified T7 dispatch source markers/);
  });

  it("keeps History and no-handle title routes outside the task session queue", () => {
    for (const path of [
      "src/components/epics/epics-list-panel.tsx",
      "src/components/epics/use-history-row-actions.ts",
      "src/components/epics/history-list-row.tsx",
      "src/components/epics/history-page-row.tsx",
      "src/components/epics/use-history-selection.ts",
      "src/components/epics/mobile/mobile-history-row.tsx",
      "src/components/layout/shell/sidebar-task-row-menu.tsx",
      "src/components/epics/history-title-rename.tsx",
      "src/hooks/epic/use-epic-title-mutation.ts",
      "src/lib/epic-title-requester.ts",
    ]) {
      const source = inventory.sources.get(path)?.contents;
      if (source === undefined) throw new Error(`Missing ${path}`);
      expect(source, path).not.toMatch(
        /(?:submitWriteCommand|enqueueWriteCommand|occupiedWriteFields|readWriteFieldBusy|useWriteFieldBusy)/,
      );
    }

    const stripPath = "src/components/layout/tabs/use-strip-tab-item.ts";
    const strip = inventory.sources.get(stripPath)?.contents;
    if (strip === undefined) throw new Error(`Missing ${stripPath}`);
    const desktopRoute = "const client = resolveTaskTabTitleRequester({";
    expect(strip).toContain(`return;
      }
      ${desktopRoute}`);
    const desktopFallbackStart = strip.indexOf(desktopRoute);
    const desktopFallbackEnd = strip.indexOf(
      "    },\n    // The overlay reveals",
      desktopFallbackStart,
    );
    if (desktopFallbackStart === -1 || desktopFallbackEnd === -1)
      throw new Error("Desktop no-handle rename fallback was not found");
    const desktopFallback = strip.slice(
      desktopFallbackStart,
      desktopFallbackEnd,
    );
    expect(desktopFallback).toContain('.request("epic.updateTitle",');
    expect(desktopFallback).not.toMatch(
      /(?:submitWriteCommand|enqueueWriteCommand|occupiedWriteFields|readWriteFieldBusy|useWriteFieldBusy)/,
    );

    const mobilePath =
      "src/components/epic-canvas/mobile/epic-mobile-header-actions.tsx";
    const mobile = inventory.sources.get(mobilePath)?.contents;
    if (mobile === undefined) throw new Error(`Missing ${mobilePath}`);
    const mobileRoute = "const requester = resolveTaskTabTitleRequester({";
    expect(mobile).toContain(`return;
      }
      ${mobileRoute}`);
    const mobileFallbackStart = mobile.indexOf(mobileRoute);
    const mobileFallbackEnd = mobile.indexOf(
      "\n    },\n    [epicId",
      mobileFallbackStart,
    );
    if (mobileFallbackStart === -1 || mobileFallbackEnd === -1)
      throw new Error("Phone no-handle rename fallback was not found");
    const mobileFallback = mobile.slice(mobileFallbackStart, mobileFallbackEnd);
    expect(mobileFallback).toContain(".mutateAsync({\n          requester,");
    expect(mobileFallback).not.toMatch(
      /(?:submitWriteCommand|enqueueWriteCommand|occupiedWriteFields|readWriteFieldBusy|useWriteFieldBusy)/,
    );
  });

  it("rejects an imported method constant used in an unclassified source file", () => {
    expect(() =>
      assertCompleteSourceCensus(
        injectSource(inventory, {
          path: "src/components/new-image-finish.ts",
          contents:
            'import { FINISH_ARTIFACT_IMAGE_METHOD as finish } from "@/hooks/artifacts/use-artifact-image-operations"; client.request(finish, params);',
        }),
      ),
    ).toThrow(
      /new-image-finish\.ts: epic\.finishArtifactImage \(expected 0, found 1\)/,
    );
  });

  it("rejects moving a negotiated version probe into a mutation method field", () => {
    const path = "src/hooks/epic/use-epic-pin-local-home-support.ts";
    const contents = inventory.sources.get(path)?.contents;
    if (contents === undefined)
      throw new Error("Missing local-home pin source");
    const sources = injectSource(inventory, {
      path,
      contents: contents.replace(
        pinVersionProbe,
        'const mutation = useHostMutation({ client, method: "epic.setPinned" });',
      ),
    });
    expect(unclassifiedMethodMentions(sources)).toEqual([]);
    expect(() => assertCompleteSourceCensus(sources)).toThrow(
      /Unclassified T7 dispatch source markers:[\s\S]*use-epic-pin-local-home-support\.ts:.*\(expected 1, found 0\)/,
    );
  });

  it("discovers audited methods in other clients on disk", () => {
    const root = mkdtempSync(join(tmpdir(), "t7-dispatch-"));
    try {
      const outsideApp = join(root, "desktop", "src");
      mkdirSync(outsideApp, { recursive: true });
      writeFileSync(
        join(outsideApp, "new-pin.ts"),
        'const method = "epic.setPinned";',
      );
      const files = readProductionSourceFiles(root);
      expect(files).toHaveLength(1);
      const [file] = files;
      expect(() =>
        assertCompleteSourceCensus(injectSource(inventory, file)),
      ).toThrow(
        /Unclassified T7 method mentions:[\s\S]*\.\.\/desktop\/src\/new-pin\.ts: epic\.setPinned \(expected 0, found 1\)/,
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("keeps queue, stream, row-peer and named-host routes represented", () => {
    const routes = new Set(dispatchSites.map((site) => site.route));
    expect(routes).toEqual(
      new Set([
        "history-row-peer",
        "pinned-list-peer",
        "accepted-history-rows",
        "computer-worktree-census-and-cleanup",
        "task-session-peer",
        "history-row-requester",
        "original-pin-requester",
        "tab-requester-exception",
        "task-session-sharing-client",
        "task-session-comment-client",
        "task-session-comment-creation",
        "task-session-artifact-create",
        "task-session-queue",
        "task-session-reparent",
        "task-session-queue-artifact-delete",
        "task-session-index-delete",
        "task-session-image-finish",
        "task-session-stream",
      ]),
    );
  });
});
