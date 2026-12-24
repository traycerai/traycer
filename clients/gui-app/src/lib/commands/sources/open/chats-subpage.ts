/**
 * Shared chat-partition hook for the pane opener's **Bots**, **Threads**, and
 * **Workers** sub-pages.
 *
 * Reads the same two sources as the sidebar (`useActiveEpicProjection` and
 * `useCloudChatList`), classifies local rows with `settledTaskChatRole` and
 * cloud rows with `cloudChatRoles` (before unfolding folded viewer copies),
 * resolves thread parents within the same task and owner (mapping published
 * aliases back to local bot identities), and exposes
 * `OpenerChatPartitionProvider` so root deep search computes one partition and
 * shares its slices across all three chat pickers.
 *
 * The `open:chats:*` leaf ids are load-bearing beyond routing: the palette maps
 * that prefix to the `open_chat` analytics command
 * (`palette-cmdk-controller.ts`), so every chat row keeps its existing id.
 */
import {
  createContext,
  createElement,
  use,
  useMemo,
  type ReactNode,
} from "react";
import { v4 as uuidv4 } from "uuid";
import type { RpcErrorCode } from "@traycer/protocol/framework/index";
import type { ChatAppearance } from "@traycer/protocol/host/epic/chat-appearance";
import type { CloudChatSummary } from "@traycer/protocol/host/epic/cloud-chat";
import type { CloudChatSummaryV13 } from "@traycer/protocol/host/epic/cloud-chat-kind";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { readHostDirectoryEntry } from "@traycer-clients/shared/host-client/host-connection-registry";
import { isUnservedMethodCode } from "@traycer-clients/shared/host-client/host-rpc-routing";
import { cloudChatRoles } from "@/components/task-bots/task-panel/cloud-chat-roles";
import { hostNameFromLabel } from "@/hooks/agent/use-host-reachability";
import {
  publicationTargetMap,
  useChatPublicationTargets,
} from "@/hooks/chats/use-chat-publication-targets";
import { useCloudChatList } from "@/hooks/chats/use-cloud-chat-queries";
import { SharedTaskCollaboratorsContext } from "@/hooks/epic/task-shared-reads-context";
import {
  useEpicCollaboratorsQuery,
  type EpicCollaboratorView,
} from "@/hooks/epics/use-epic-collaborators-query";
import { useHostClientForHostId } from "@/hooks/host/use-host-client-for-host-id";
import { useHostDirectoryList } from "@/hooks/host/use-host-directory-list-query";
import { agentActivityTiers } from "@/lib/agent-activity";
import {
  chatTitleKind,
  statedChatTitleKind,
} from "@/lib/bots-in-tasks/chat-title-kind";
import {
  classifiableChat,
  settledTaskChatRole,
  taskArtifactIds,
  type TaskChatRole,
} from "@/lib/bots-in-tasks/classify-task-chat";
import { taskChatCensus } from "@/lib/bots-in-tasks/task-chat-census";
import {
  cloudChatOpensLive,
  makeChatOpenTileRef,
  makeCloudChatOpenTileRef,
} from "@/lib/chats/chat-open-tile-ref";
import { readChatOwnerPoolState } from "@/lib/chats/chat-owner-pool-state";
import { ChatServingWitnessContext } from "@/lib/chats/chat-serving-witness";
import { hostRefusesEpicStore } from "@/lib/chats/host-older-than-data-refusals";
import { TEAM_COMPUTER_LABEL } from "@/lib/chats/locked-row-copy";
import { teamSandboxOwnerIdentity } from "@/lib/chats/team-sandbox-owner-identity";
import {
  cloudChatLastActiveAt,
  cloudChatRowKey,
  selectUnfoldedCloudChats,
} from "@/lib/chats/unified-chat-list";
import { openTileIntoTargetGroup } from "@/lib/commands/actions";
import {
  openerActionLeaf,
  openerExistingLeaf,
} from "@/lib/commands/sources/open/open-leaf";
import {
  useActiveEpicHandle,
  useActiveEpicHostId,
  useActiveEpicProjection,
} from "@/lib/commands/sources/open/use-active-epic-projection";
import type {
  CommandContext,
  CommandItem,
  OpenerChatParentMeta,
  OpenerChatRowMeta,
} from "@/lib/commands/types";
import { displayTitle } from "@/lib/display-title";
import { useHostBinding, type HostRpcRegistry } from "@/lib/host";
import { UNKNOWN_HOST_PLACEHOLDER } from "@/lib/host/constants";
import type { HostDirectoryService } from "@/lib/host/host-directory-service";
import { useEpicAgentActivity } from "@/stores/agent-activity-store";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";
import type { EpicCanvasTileRef } from "@/stores/epics/canvas/types";
import { useNewConversationModalOpenStore } from "@/stores/epics/new-conversation-modal-open-store";
import { projectTreeSlice } from "@/stores/epics/open-epic/projection-helpers";
import type { OpenEpicState } from "@/stores/epics/open-epic/store";

const EMPTY_IDS: ReadonlyArray<string> = [];
const EMPTY_CLOUD_CHATS: ReadonlyArray<CloudChatSummaryV13> = [];
const EMPTY_COLLABORATORS: ReadonlyArray<EpicCollaboratorView> = [];
const EMPTY_RECORD_LIST_STATE = {
  chatPublicationRedirectRevision: null,
  chatPublicationRedirectRevisionSupported: null,
  chatRecordListAuthoritative: false,
  chatRecordListFailed: false,
};

export interface OpenerChatPartition {
  readonly bots: ReadonlyArray<CommandItem>;
  readonly threads: ReadonlyArray<CommandItem>;
  readonly workers: ReadonlyArray<CommandItem>;
}

const EMPTY_PARTITION: OpenerChatPartition = {
  bots: [],
  threads: [],
  workers: [],
};

const OpenerChatPartitionContext =
  createContext<OpenerChatPartition>(EMPTY_PARTITION);

type OpenerChatKind = OpenerChatRowMeta["kind"];

interface ClassifiedChat {
  readonly key: string;
  readonly source: "local" | "cloud";
  readonly kind: OpenerChatKind;
  readonly chatId: string;
  readonly nodeId: string;
  readonly cloudTaskId: string;
  readonly ownerUserId: string | null;
  readonly ownerKey: string;
  readonly ownedByViewer: boolean;
  readonly rawTitle: string;
  readonly displayLabel: string;
  readonly appearance: ChatAppearance | null;
  readonly ownerLabel: string | null;
  readonly hostBadge: string | null;
  readonly archived: boolean;
  readonly activity: "turn" | "background" | "idle";
  readonly threadOf: string | null;
  readonly createdAt: number;
  readonly cloudLastActiveAt: number;
  readonly baseItem: CommandItem;
}

interface PartitionInputs {
  readonly ctx: CommandContext;
  readonly projection: OpenEpicState | null;
  readonly allCloudRows: ReadonlyArray<CloudChatSummaryV13>;
  readonly publicationChatIdByChatId: ReadonlyMap<string, string>;
  readonly collaboratorRows: ReadonlyArray<EpicCollaboratorView>;
  readonly activeHostId: string | null;
  readonly defaultHostId: string;
  readonly hostLabelById: ReadonlyMap<string, string>;
  readonly servingWitnessPresent: boolean;
  readonly directory: HostDirectoryService | null;
  readonly activity: ReadonlyMap<string, "turn" | "background">;
  readonly readLoading: boolean;
  readonly readFailed: boolean;
}

function compareStrings(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

function roleToOpenerKind(role: TaskChatRole | null): OpenerChatKind {
  if (role === "bot") return "bot";
  if (role === "thread") return "thread";
  if (role === "agent") return "worker";
  return "legacy-chat";
}

function pickerDisplayLabel(rawTitle: string, kind: OpenerChatKind): string {
  if (rawTitle.length > 0) return rawTitle;
  if (kind === "bot") return displayTitle("", "bot");
  if (kind === "thread") return displayTitle("", "thread");
  if (kind === "worker") return displayTitle("", "agent");
  return "Untitled chat";
}

function collaboratorDisplayName(
  rows: ReadonlyArray<EpicCollaboratorView>,
  userId: string | null,
): string | null {
  if (userId === null) return null;
  const row = rows.find((collaborator) => collaborator.userId === userId);
  if (row === undefined) return null;
  const name = row.displayName.trim();
  return name.length === 0 || name === userId ? null : name;
}

function ownerLabelFor(
  ownedByViewer: boolean,
  ownerUserId: string | null,
  collaboratorRows: ReadonlyArray<EpicCollaboratorView>,
): string | null {
  if (ownedByViewer) return null;
  if (ownerUserId !== null && ownerUserId.startsWith("env_")) {
    return TEAM_COMPUTER_LABEL;
  }
  return collaboratorDisplayName(collaboratorRows, ownerUserId) ?? "Teammate";
}

function nonEmptyString(value: string | null | undefined): string | null {
  if (value === undefined || value === null || value.length === 0) return null;
  return value;
}

/**
 * The node id a cloud-only row carries in the Workers tree (read back off the
 * leaf id). Keyed on the owner as well as the chat id: two owners can hold
 * chats with the same host-minted id under one task.
 */
function cloudOnlyChatNodeId(chat: CloudChatSummary): string {
  return `cloud:${chat.identity.ownerUserId}:${chat.identity.chatId}`;
}

const STATUS_NOTICE_LABELS: Readonly<
  Record<
    "loading" | "error" | "empty",
    Readonly<Record<"bots" | "threads" | "workers", string>>
  >
> = {
  loading: {
    bots: "Loading bots…",
    threads: "Loading threads…",
    workers: "Loading workers…",
  },
  error: {
    bots: "Couldn’t load bots.",
    threads: "Couldn’t load threads.",
    workers: "Couldn’t load workers.",
  },
  empty: {
    bots: "No bots yet.",
    threads: "No threads yet.",
    workers: "No workers yet.",
  },
};

function makeStatusNoticeItem(args: {
  readonly page: "bots" | "threads" | "workers";
  readonly status: "loading" | "error" | "empty";
}): CommandItem {
  const label = STATUS_NOTICE_LABELS[args.status][args.page];
  return {
    ...openerActionLeaf({
      id: `open:${args.page}:status:${args.status}`,
      label,
      keywords: [],
      run: () => undefined,
    }),
    disabled: true,
    statusNotice: args.status,
  };
}

function statusForEmpty(
  readLoading: boolean,
  readFailed: boolean,
): "loading" | "error" | "empty" {
  if (readLoading) return "loading";
  if (readFailed) return "error";
  return "empty";
}

function rowKeywords(
  row: ClassifiedChat,
  parentBot: OpenerChatParentMeta | null,
): ReadonlyArray<string> {
  const keywords: string[] = [row.displayLabel];
  if (row.rawTitle.length > 0 && row.rawTitle !== row.displayLabel) {
    keywords.push(row.rawTitle);
  }
  if (parentBot !== null) keywords.push(parentBot.label);
  if (row.ownerLabel !== null) keywords.push(row.ownerLabel);
  if (row.hostBadge !== null) keywords.push(row.hostBadge);
  if (row.archived) keywords.push("archived");
  if (row.kind === "legacy-chat") keywords.push("chat");
  else keywords.push(row.kind);
  return keywords;
}

function chatParentMeta(bot: ClassifiedChat): OpenerChatParentMeta {
  return {
    botChatId: bot.chatId,
    appearance: bot.appearance,
    label: bot.displayLabel,
  };
}

function materializeChatItem(
  row: ClassifiedChat,
  parentBot: OpenerChatParentMeta | null,
): CommandItem {
  const meta: OpenerChatRowMeta = {
    kind: row.kind,
    chatId: row.chatId,
    appearance: row.appearance,
    ownerLabel: row.ownerLabel,
    archived: row.archived,
    activity: row.activity,
    parentBot,
  };
  return {
    ...row.baseItem,
    label: row.displayLabel,
    keywords: rowKeywords(row, parentBot),
    openerChatRow: meta,
  };
}

function compareBots(left: ClassifiedChat, right: ClassifiedChat): number {
  if (left.createdAt !== right.createdAt) {
    return left.createdAt - right.createdAt;
  }
  const byId = compareStrings(left.chatId, right.chatId);
  if (byId !== 0) return byId;
  return compareStrings(left.ownerKey, right.ownerKey);
}

function compareNewestStarted(
  left: ClassifiedChat,
  right: ClassifiedChat,
): number {
  if (right.createdAt !== left.createdAt) {
    return right.createdAt - left.createdAt;
  }
  const byId = compareStrings(left.chatId, right.chatId);
  if (byId !== 0) return byId;
  return compareStrings(left.ownerKey, right.ownerKey);
}

function compareCloudWorkers(
  left: ClassifiedChat,
  right: ClassifiedChat,
): number {
  if (right.cloudLastActiveAt !== left.cloudLastActiveAt) {
    return right.cloudLastActiveAt - left.cloudLastActiveAt;
  }
  return compareStrings(left.key, right.key);
}

/** Classifies the task's own chats, as the open task snapshot lists them. */
function classifyLocalChats(
  inputs: PartitionInputs,
  badgeFor: (hostId: string | null) => string | null,
): ReadonlyArray<ClassifiedChat> {
  const { ctx, projection, collaboratorRows, defaultHostId, activity } = inputs;
  if (projection === null) return [];
  const classified: ClassifiedChat[] = [];
  const census = taskChatCensus(projection);
  for (const id of projection.chats.allIds) {
    const chat = projection.chats.byId[id];
    const role = settledTaskChatRole(classifiableChat(chat), census);
    const kind = roleToOpenerKind(role);
    const refName = displayTitle(chat.title, chatTitleKind(chat, census));
    const displayLabel = pickerDisplayLabel(chat.title, kind);
    const hostBadge = badgeFor(chat.hostId);
    const sandboxOwner = teamSandboxOwnerIdentity(chat.hostId, chat.userId);
    const baseItem = openerExistingLeaf(
      "chats",
      ctx,
      {
        id: chat.id,
        instanceId: uuidv4(),
        type: "chat",
        // Preserve existing tile ref name contract regardless of picker display fallback.
        name: refName,
        hostId: chat.hostId ?? defaultHostId,
        ...(sandboxOwner === undefined ? {} : { ownerUserId: sandboxOwner }),
      },
      hostBadge,
    );
    classified.push({
      key: `local:${chat.id}`,
      source: "local",
      kind,
      chatId: chat.id,
      nodeId: chat.id,
      cloudTaskId: ctx.activeEpicId ?? "",
      ownerUserId: chat.userId,
      ownerKey: chat.ownedByViewer ? "local" : `local:${chat.userId ?? ""}`,
      ownedByViewer: chat.ownedByViewer,
      rawTitle: chat.title,
      displayLabel,
      appearance: chat.appearance ?? null,
      ownerLabel: ownerLabelFor(
        chat.ownedByViewer,
        chat.userId,
        collaboratorRows,
      ),
      hostBadge,
      archived: chat.archivedAt !== null,
      activity: activity.get(chat.id) ?? "idle",
      threadOf: nonEmptyString(chat.threadOf),
      createdAt: chat.createdAt,
      cloudLastActiveAt: chat.updatedAt,
      baseItem,
    });
  }
  return classified;
}

/**
 * Classifies the cloud rows no local chat already shows: teammates' chats and
 * this viewer's chats from other hosts.
 */
function classifyCloudChats(
  inputs: PartitionInputs,
  badgeFor: (hostId: string | null) => string | null,
): ReadonlyArray<ClassifiedChat> {
  const {
    ctx,
    projection,
    allCloudRows,
    publicationChatIdByChatId,
    collaboratorRows,
    defaultHostId,
    servingWitnessPresent,
    directory,
  } = inputs;
  const localChatIds = projection?.chats.allIds ?? EMPTY_IDS;
  const classified: ClassifiedChat[] = [];
  // Classify cloud rows BEFORE unfolding folded viewer copies, using the full
  // authorized cloud response and live + deleted artifact ids (null before snapshot).
  const artifactIds =
    projection === null || !projection.snapshotLoaded
      ? null
      : taskArtifactIds(projection);
  const cloudRoles = cloudChatRoles({
    rows: allCloudRows,
    artifactIds,
    ownChatIds: localChatIds,
  });
  const unfoldedKeys = new Set(
    selectUnfoldedCloudChats({
      chats: allCloudRows,
      localChatIds,
      publicationChatIdByChatId,
    }).map((chat) => cloudChatRowKey(chat.identity)),
  );
  for (const chat of allCloudRows) {
    const rowKey = cloudChatRowKey(chat.identity);
    if (!unfoldedKeys.has(rowKey)) continue;
    const role = cloudRoles.get(rowKey) ?? null;
    const kind = roleToOpenerKind(role);
    const rawTitle = chat.title ?? "";
    const refName = displayTitle(rawTitle, statedChatTitleKind(chat));
    const displayLabel = pickerDisplayLabel(rawTitle, kind);
    const hostBadge = badgeFor(chat.ownerHostId);
    const nodeId = cloudOnlyChatNodeId(chat);
    const leaf = openerActionLeaf({
      // Keyed on the owner too: `open:chats:<chatId>` is a LOCAL row's id,
      // and a cloud row can share a host-minted chat id with one. The
      // prefix stays: it routes the `open_chat` analytics command.
      id: `open:chats:${nodeId}`,
      label: displayLabel,
      keywords: [displayLabel],
      run: () =>
        openTileIntoTargetGroup({
          tabId: ctx.activeTabId,
          groupId: ctx.targetGroupId,
          // Decided when the leaf RUNS, not when the list was built: the
          // owner can come or go while the palette is open.
          ref:
            poolChatOpenerRef({
              chat,
              name: refName,
              directory,
              readingHostId: defaultHostId,
              servingWitnessPresent,
            }) ??
            makeCloudChatOpenTileRef({
              chat,
              name: refName,
              opensLive: cloudChatOpensLive(
                readHostDirectoryEntry(chat.ownerHostId),
                servingWitnessPresent,
              ),
              sessionHostId: defaultHostId,
            }),
          dedupe: false,
          navigateNestedFocus: ctx.router.navigateNestedFocus,
        }),
    });
    const baseItem = hostBadge === null ? leaf : { ...leaf, hostBadge };
    classified.push({
      key: rowKey,
      source: "cloud",
      kind,
      chatId: chat.identity.chatId,
      nodeId,
      cloudTaskId: chat.identity.taskId,
      ownerUserId: chat.identity.ownerUserId,
      ownerKey: `cloud:${chat.identity.ownerUserId}`,
      ownedByViewer: chat.isOwnedByViewer,
      rawTitle,
      displayLabel,
      // Cloud payloads carry no customized appearance; never borrow a local look by bare id.
      appearance: null,
      ownerLabel: ownerLabelFor(
        chat.isOwnedByViewer,
        chat.identity.ownerUserId,
        collaboratorRows,
      ),
      hostBadge,
      archived: chat.isArchived,
      activity: "idle",
      threadOf: nonEmptyString(chat.threadOf),
      createdAt: chat.createdAt,
      cloudLastActiveAt: cloudChatLastActiveAt(chat),
      baseItem,
    });
  }
  return classified;
}

function partitionOpenerChats(inputs: PartitionInputs): OpenerChatPartition {
  const {
    ctx,
    projection,
    publicationChatIdByChatId,
    activeHostId,
    hostLabelById,
    readLoading,
    readFailed,
  } = inputs;

  const newBot = openerActionLeaf({
    id: "open:chats:new",
    label: "New bot",
    keywords: ["new", "bot", "chat", "agent", "worker", "create"],
    run: () => {
      if (ctx.activeEpicId === null || ctx.activeTabId === null) return;
      if (ctx.targetGroupId === null) return;
      useNewConversationModalOpenStore.getState().open({
        epicId: ctx.activeEpicId,
        tabId: ctx.activeTabId,
        placement: { kind: "tab", paneId: ctx.targetGroupId, index: null },
        parentId: null,
        hostId: null,
      });
    },
  });

  // A chat with no recorded hostId falls back to (and thus matches) the
  // epic's host, so only a real, differing hostId ever earns a badge.
  const badgeFor = (hostId: string | null): string | null =>
    activeHostId !== null && hostId !== null && hostId !== activeHostId
      ? chatHostBadgeLabel(hostLabelById, hostId)
      : null;

  const classified = [
    ...classifyLocalChats(inputs, badgeFor),
    ...classifyCloudChats(inputs, badgeFor),
  ];

  // ── Bots ────────────────────────────────────────────────────────────────
  const allBots = classified.filter((row) => row.kind === "bot");
  const activeBots = allBots.filter((row) => !row.archived).sort(compareBots);
  const archivedBots = allBots.filter((row) => row.archived).sort(compareBots);
  const orderedBots = [...activeBots, ...archivedBots];

  const botItems: CommandItem[] = [
    newBot,
    ...orderedBots.map((bot) => materializeChatItem(bot, null)),
  ];
  if (orderedBots.length === 0) {
    botItems.push(
      makeStatusNoticeItem({
        page: "bots",
        status: statusForEmpty(readLoading, readFailed),
      }),
    );
  }

  // ── Threads ─────────────────────────────────────────────────────────────
  const botRankByKey = new Map<string, number>();
  const localBotById = new Map<string, ClassifiedChat>();
  const localBotByPublishedId = new Map<string, ClassifiedChat>();
  const viewerCloudBotByChatId = new Map<string, ClassifiedChat>();
  const cloudBotByRowKey = new Map<string, ClassifiedChat>();
  const nonViewerLocalBotByOwnerAndId = new Map<string, ClassifiedChat>();

  orderedBots.forEach((bot, index) => {
    botRankByKey.set(bot.key, index);
    if (bot.source === "local") {
      if (bot.ownedByViewer) {
        localBotById.set(bot.chatId, bot);
        const publishedId =
          publicationChatIdByChatId.get(bot.chatId) ?? bot.chatId;
        localBotByPublishedId.set(publishedId, bot);
      } else {
        nonViewerLocalBotByOwnerAndId.set(
          `${bot.ownerUserId ?? ""}:${bot.chatId}`,
          bot,
        );
      }
    } else {
      cloudBotByRowKey.set(bot.key, bot);
      if (bot.ownedByViewer && !viewerCloudBotByChatId.has(bot.chatId)) {
        viewerCloudBotByChatId.set(bot.chatId, bot);
      }
    }
  });

  const resolveParentBot = (thread: ClassifiedChat): ClassifiedChat | null => {
    if (thread.threadOf === null) return null;
    if (thread.ownedByViewer) {
      if (thread.source === "cloud") {
        // Cloud threads reference bots in the published/cloud namespace.
        // Never fall back to bare `localBotById`: after a fork, a local clone
        // whose id collides with an unfolded cloud incumbent publishes under a
        // distinct target id and is indexed by that published id instead.
        return (
          localBotByPublishedId.get(thread.threadOf) ??
          viewerCloudBotByChatId.get(thread.threadOf) ??
          null
        );
      }
      return (
        localBotById.get(thread.threadOf) ??
        localBotByPublishedId.get(thread.threadOf) ??
        viewerCloudBotByChatId.get(thread.threadOf) ??
        null
      );
    }
    if (thread.source === "cloud" && thread.ownerUserId !== null) {
      return (
        cloudBotByRowKey.get(
          cloudChatRowKey({
            taskId: thread.cloudTaskId,
            ownerUserId: thread.ownerUserId,
            chatId: thread.threadOf,
          }),
        ) ?? null
      );
    }
    return (
      nonViewerLocalBotByOwnerAndId.get(
        `${thread.ownerUserId ?? ""}:${thread.threadOf}`,
      ) ?? null
    );
  };

  const sortThreads = (
    rows: ReadonlyArray<ClassifiedChat>,
  ): ReadonlyArray<CommandItem> => {
    const annotated = rows.map((thread) => {
      const parent = resolveParentBot(thread);
      const parentRank =
        parent === null
          ? Number.MAX_SAFE_INTEGER
          : (botRankByKey.get(parent.key) ?? Number.MAX_SAFE_INTEGER);
      const parentMeta: OpenerChatParentMeta =
        parent === null
          ? {
              botChatId: null,
              appearance: null,
              label: "Bot unavailable",
            }
          : chatParentMeta(parent);
      return { thread, parentRank, parentMeta };
    });
    annotated.sort((left, right) => {
      if (left.parentRank !== right.parentRank) {
        return left.parentRank - right.parentRank;
      }
      return compareNewestStarted(left.thread, right.thread);
    });
    return annotated.map(({ thread, parentMeta }) =>
      materializeChatItem(thread, parentMeta),
    );
  };

  const allThreads = classified.filter((row) => row.kind === "thread");
  const activeThreads = sortThreads(allThreads.filter((row) => !row.archived));
  const archivedThreads = sortThreads(allThreads.filter((row) => row.archived));
  const threadItems: CommandItem[] =
    activeThreads.length === 0 && archivedThreads.length === 0
      ? [
          makeStatusNoticeItem({
            page: "threads",
            status: statusForEmpty(readLoading, readFailed),
          }),
        ]
      : [...activeThreads, ...archivedThreads];

  // ── Workers ─────────────────────────────────────────────────────────────
  const tree =
    projection === null
      ? null
      : projectTreeSlice(projection.artifacts, projection.chats);
  const allWorkers = classified.filter(
    (row) => row.kind === "worker" || row.kind === "legacy-chat",
  );

  const localBotByNodeId = new Map(
    allBots
      .filter((bot) => bot.source === "local")
      .map((bot) => [bot.nodeId, bot]),
  );

  const buildWorkerSection = (
    archived: boolean,
  ): ReadonlyArray<CommandItem> => {
    const localRows = allWorkers.filter(
      (row) => row.source === "local" && row.archived === archived,
    );
    const localById = new Map<string, ClassifiedChat>(
      localRows.map((row) => [row.chatId, row]),
    );
    const emitted: {
      readonly row: ClassifiedChat;
      readonly ancestorIds: ReadonlyArray<string>;
      /** The bot it works for, on a row with no worker over it. */
      readonly bot: ClassifiedChat | null;
    }[] = [];
    const visited = new Set<string>();

    if (tree !== null) {
      const traverse = (
        nodeId: string,
        retainedAncestors: ReadonlyArray<string>,
        bot: ClassifiedChat | null,
      ): void => {
        const childIds = Object.hasOwn(tree.childrenByParent, nodeId)
          ? tree.childrenByParent[nodeId]
          : [];
        const retained = localById.get(nodeId);
        if (retained !== undefined && !visited.has(nodeId)) {
          visited.add(nodeId);
          emitted.push({ row: retained, ancestorIds: retainedAncestors, bot });
          const nextAncestors = [...retainedAncestors, nodeId];
          for (const childId of childIds)
            traverse(childId, nextAncestors, null);
        } else {
          // Hidden parent (artifact, bot, thread, or chat in the other archive
          // section): traverse through without adding to ancestry so children
          // promote to the nearest retained ancestor or to the root.
          for (const childId of childIds)
            traverse(
              childId,
              retainedAncestors,
              localBotByNodeId.get(nodeId) ?? bot,
            );
        }
      };
      for (const rootId of tree.rootIds) traverse(rootId, [], null);
    }
    for (const row of localRows) {
      if (!visited.has(row.chatId)) {
        visited.add(row.chatId);
        emitted.push({ row, ancestorIds: [], bot: null });
      }
    }

    const parentIdsWithChildren = new Set<string>();
    for (const entry of emitted) {
      if (entry.ancestorIds.length > 0) {
        parentIdsWithChildren.add(
          entry.ancestorIds[entry.ancestorIds.length - 1],
        );
      }
    }

    const localItems: CommandItem[] = emitted.map(
      ({ row, ancestorIds, bot }) => ({
        ...materializeChatItem(row, bot === null ? null : chatParentMeta(bot)),
        agentTreeRow: {
          nodeId: row.nodeId,
          depth: ancestorIds.length,
          ancestorIds,
          hasChildren: parentIdsWithChildren.has(row.nodeId),
          activity: row.activity,
        },
      }),
    );

    const cloudRows = allWorkers
      .filter((row) => row.source === "cloud" && row.archived === archived)
      .sort(compareCloudWorkers);
    const cloudItems: CommandItem[] = cloudRows.map((row) => ({
      ...materializeChatItem(row, null),
      agentTreeRow: {
        nodeId: row.nodeId,
        depth: 0,
        ancestorIds: [],
        hasChildren: false,
        activity: "idle",
      },
    }));

    return [...localItems, ...cloudItems];
  };

  const activeWorkerItems = buildWorkerSection(false);
  const archivedWorkerItems = buildWorkerSection(true);
  const workerItems: CommandItem[] =
    activeWorkerItems.length === 0 && archivedWorkerItems.length === 0
      ? [
          makeStatusNoticeItem({
            page: "workers",
            status: statusForEmpty(readLoading, readFailed),
          }),
        ]
      : [...activeWorkerItems, ...archivedWorkerItems];

  return {
    bots: botItems,
    threads: threadItems,
    workers: workerItems,
  };
}

function useOpenerCollaborators(
  epicId: string,
  sessionHostClient: HostClient<HostRpcRegistry> | null,
  cloudReadsEnabled: boolean,
): ReadonlyArray<EpicCollaboratorView> {
  const sharedCollaborators = use(SharedTaskCollaboratorsContext);
  const heldCollaborators =
    sharedCollaborators !== null && sharedCollaborators.epicId === epicId
      ? sharedCollaborators
      : null;
  const cloudAuthorized = useAuthStore((state) =>
    authorizesCloudCapability(state.status),
  );
  const collaboratorsQuery = useEpicCollaboratorsQuery(epicId, {
    client: heldCollaborators === null ? sessionHostClient : null,
    enabled: heldCollaborators === null && cloudAuthorized && cloudReadsEnabled,
    poll: undefined,
    staleTime: undefined,
  });
  return (
    (heldCollaborators === null
      ? collaboratorsQuery.data
      : heldCollaborators.collaborators
    )?.flatRows ?? EMPTY_COLLABORATORS
  );
}

function openerReadFlags(
  projection: OpenEpicState | null,
  cloudChats: {
    readonly isEnabled: boolean;
    readonly isPending: boolean;
    readonly isError: boolean;
    readonly error: { readonly code: RpcErrorCode } | null;
  },
): { readonly readLoading: boolean; readonly readFailed: boolean } {
  // A loaded snapshot is not yet the chat list: until `epic.listChatRecords`
  // answers (or exhausts its retries), an empty page is still loading.
  const projectionLoading =
    projection === null ||
    !projection.snapshotLoaded ||
    (!projection.chatRecordListAuthoritative &&
      !projection.chatRecordListFailed);
  const cloudQueryPending = cloudChats.isEnabled && cloudChats.isPending;
  const cloudQueryError =
    cloudChats.isEnabled &&
    cloudChats.isError &&
    (cloudChats.error === null || !isUnservedMethodCode(cloudChats.error.code));
  return {
    readLoading: projectionLoading || cloudQueryPending,
    readFailed: projection?.chatRecordListFailed === true || cloudQueryError,
  };
}

export function useChatsOpenerItems(ctx: CommandContext): OpenerChatPartition {
  // The host serving the active epic's projection: the fallback a chat with
  // no recorded host binds to, and the reference a cross-host badge is judged
  // against. Not the app-wide host - see `useActiveEpicHostId`.
  const activeHostId = useActiveEpicHostId(ctx.activeEpicId);
  const defaultHostId = activeHostId ?? UNKNOWN_HOST_PLACEHOLDER;
  const projection = useActiveEpicProjection(ctx.activeEpicId);
  // Whether the pool serves a sandbox's chat at rest - see
  // `useOwnerSandboxOpensLive`. Absent above the palette, every owner's
  // reachability decides alone, as in a build with no pool.
  const servingWitnessPresent = use(ChatServingWitnessContext) !== null;
  const directoryList = useHostDirectoryList();
  const directory = useHostBinding()?.directory ?? null;
  const hostLabelById = useMemo(
    () =>
      new Map(
        (directoryList.data ?? []).map((entry) => [entry.hostId, entry.label]),
      ),
    [directoryList.data],
  );

  // The cloud read is a byte pipe any reachable host can serve; it rides the
  // epic's own serving host, the same client the sidebar reads the list on,
  // so the TanStack cache entry is shared with it rather than split.
  const epicId = ctx.activeEpicId ?? "";
  const cloudReadsEnabled = epicId.length > 0 && activeHostId !== null;
  const sessionHostClient = useHostClientForHostId(activeHostId);
  const cloudChats = useCloudChatList({
    client: sessionHostClient,
    taskId: epicId,
    enabled: cloudReadsEnabled,
  });
  const rawCloudRows = cloudChats.data?.chats;
  const allCloudRows = rawCloudRows ?? EMPTY_CLOUD_CHATS;
  const localChatIds = projection?.chats.allIds ?? EMPTY_IDS;
  const recordListStore = useActiveEpicHandle(ctx.activeEpicId)?.store ?? null;
  const recordList = projection ?? EMPTY_RECORD_LIST_STATE;
  const publicationTargets = useChatPublicationTargets({
    client: sessionHostClient,
    epicId,
    chatIds: localChatIds,
    publicationRedirectRevision: recordList.chatPublicationRedirectRevision,
    publicationRedirectRevisionSupported:
      recordList.chatPublicationRedirectRevisionSupported,
    recordListStore,
    chatIdsAuthoritative: recordList.chatRecordListAuthoritative,
    chatRecordListFailed: recordList.chatRecordListFailed,
    enabled: cloudReadsEnabled,
  });
  const publicationChatIdByChatId = useMemo(
    () => publicationTargetMap(publicationTargets.data),
    [publicationTargets.data],
  );
  const collaboratorRows = useOpenerCollaborators(
    epicId,
    sessionHostClient,
    cloudReadsEnabled,
  );
  const epicAgentActivity = useEpicAgentActivity(ctx.activeEpicId);
  const activity = useMemo(
    () => agentActivityTiers(epicAgentActivity),
    [epicAgentActivity],
  );
  const { readLoading, readFailed } = openerReadFlags(projection, cloudChats);

  return useMemo(
    () =>
      partitionOpenerChats({
        ctx,
        projection,
        allCloudRows,
        publicationChatIdByChatId,
        collaboratorRows,
        activeHostId,
        defaultHostId,
        hostLabelById,
        servingWitnessPresent,
        directory,
        activity,
        readLoading,
        readFailed,
      }),
    [
      ctx,
      projection,
      allCloudRows,
      publicationChatIdByChatId,
      collaboratorRows,
      activeHostId,
      defaultHostId,
      hostLabelById,
      servingWitnessPresent,
      directory,
      activity,
      readLoading,
      readFailed,
    ],
  );
}

/**
 * Computes the shared chat partition once for a subtree (root deep search) so
 * Bots, Threads, and Workers read slices of one pass instead of running three
 * separate subscriptions and partitions.
 */
export function OpenerChatPartitionProvider(props: {
  readonly ctx: CommandContext;
  readonly children: ReactNode;
}): ReactNode {
  const partition = useChatsOpenerItems(props.ctx);
  return createElement(
    OpenerChatPartitionContext.Provider,
    { value: partition },
    props.children,
  );
}

export function useSharedOpenerChatPartition(): OpenerChatPartition {
  return use(OpenerChatPartitionContext);
}

export function poolChatOpenerRef(args: {
  readonly chat: CloudChatSummary;
  readonly name: string;
  readonly directory: HostDirectoryService | null;
  readonly readingHostId: string;
  readonly servingWitnessPresent: boolean;
}): EpicCanvasTileRef | null {
  const { chat, name, directory, readingHostId, servingWitnessPresent } = args;
  if (chat.headSha256 === null) return null;
  const ownerPoolState = readChatOwnerPoolState(chat.ownerHostId, directory);
  if (ownerPoolState === "legacy") return null;
  const owner = readHostDirectoryEntry(chat.ownerHostId);
  return makeChatOpenTileRef({
    taskId: chat.identity.taskId,
    chatId: chat.identity.chatId,
    ownerUserId: chat.identity.ownerUserId,
    ownerHostId: chat.ownerHostId,
    ownerIsUnreachable: !cloudChatOpensLive(owner, servingWitnessPresent),
    ownerRefusesStore: hostRefusesEpicStore({
      hostId: chat.ownerHostId,
      epicId: chat.identity.taskId,
      hostVersion: owner?.version ?? null,
    }),
    name,
    sessionHostId: readingHostId,
    ownerPoolState,
  });
}

/** "the host" when the directory has no (or a blank) label for it - never its id. */
function chatHostBadgeLabel(
  hostLabelById: ReadonlyMap<string, string>,
  hostId: string,
): string {
  return hostNameFromLabel(hostLabelById.get(hostId) ?? null, hostId);
}
