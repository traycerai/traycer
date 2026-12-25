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
 * (`palette-cmdk-controller.ts`), so every chat row keeps its existing id, and
 * a row that opens no chat, such as a search's next page or retry, stays
 * outside it.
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
import type { ChatRecordSummaryV116 } from "@traycer/protocol/host/epic/chat-records";
import type { CloudChatSummaryV13 } from "@traycer/protocol/host/epic/cloud-chat-kind";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { readHostDirectoryEntry } from "@traycer-clients/shared/host-client/host-connection-registry";
import { isUnservedMethodCode } from "@traycer-clients/shared/host-client/host-rpc-routing";
import {
  cloudChatRoles,
  heldParentKindIn,
} from "@/components/task-bots/task-panel/cloud-chat-roles";
import { hostNameFromLabel } from "@/hooks/agent/use-host-reachability";
import {
  publicationTargetMap,
  useChatPublicationTargets,
} from "@/hooks/chats/use-chat-publication-targets";
import {
  useChatTitleSearch,
  useChatTitleSearchServed,
  type ChatTitleSearch,
  type ChatTitleSearchMore,
  type ChatTitleSearchScope,
} from "@/hooks/chats/use-chat-title-search";
import {
  useCloudChatList,
  useCloudChatViewerId,
} from "@/hooks/chats/use-cloud-chat-queries";
import { SharedTaskCollaboratorsContext } from "@/hooks/epic/task-shared-reads-context";
import {
  useEpicCollaboratorsQuery,
  type EpicCollaboratorView,
} from "@/hooks/epics/use-epic-collaborators-query";
import {
  useHostClientForHostId,
  useOptionalHostClientForHostId,
} from "@/hooks/host/use-host-client-for-host-id";
import { useHostDirectoryList } from "@/hooks/host/use-host-directory-list-query";
import { agentActivityTiers } from "@/lib/agent-activity";
import {
  chatTitleKind,
  statedChatTitleKind,
} from "@/lib/bots-in-tasks/chat-title-kind";
import {
  classifiableChat,
  settledTaskChatRole,
  type ClassifiableTaskChat,
  type TaskChatCensus,
  type TaskChatRole,
} from "@/lib/bots-in-tasks/classify-task-chat";
import {
  chatSearchCensus,
  chatSearchSlice,
  heldChatIsRow,
  isBotByCensusAlone,
  titleContains,
} from "@/lib/bots-in-tasks/chat-search-slice";
import { taskChatCensus } from "@/lib/bots-in-tasks/task-chat-census";
import {
  cloudChatOpensLive,
  makeChatOpenTileRef,
  makeCloudChatOpenTileRef,
} from "@/lib/chats/chat-open-tile-ref";
import { readChatOwnerPoolState } from "@/lib/chats/chat-owner-pool-state";
import { hostRefusesEpicStore } from "@/lib/chats/host-older-than-data-refusals";
import { TEAM_COMPUTER_LABEL } from "@/lib/chats/locked-row-copy";
import { publishedChatOwner } from "@/lib/chats/published-chat-owner";
import {
  cloudChatLastActiveAt,
  cloudChatRowKey,
  selectUnfoldedCloudChats,
} from "@/lib/chats/unified-chat-list";
import { openTileIntoTargetGroup } from "@/lib/commands/actions";
import { usePaletteLiveQuery } from "@/lib/commands/palette-query-context";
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
import { useIsAssistantTask } from "@/hooks/epic/use-is-assistant-task";
import { useNewConversationModalOpenStore } from "@/stores/epics/new-conversation-modal-open-store";
import {
  chatProjectionFromAnswer,
  projectTreeSlice,
} from "@/stores/epics/open-epic/projection-helpers";
import type { OpenEpicState } from "@/stores/epics/open-epic/store";
import type { ChatProjection } from "@/stores/epics/open-epic/types";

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

const OpenerChatsContext = createContext<OpenerChats | null>(null);

type OpenerChatKind = OpenerChatRowMeta["kind"];

interface ClassifiedChat {
  readonly key: string;
  readonly source: "local" | "cloud";
  readonly kind: OpenerChatKind;
  readonly chatId: string;
  readonly nodeId: string;
  readonly cloudTaskId: string;
  readonly ownerUserId: string | null;
  /** The host the chat lives on, where the row names one. */
  readonly hostId: string | null;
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
  readonly assistantTask: boolean;
  readonly projection: OpenEpicState | null;
  readonly allCloudRows: ReadonlyArray<CloudChatSummaryV13>;
  readonly publicationChatIdByChatId: ReadonlyMap<string, string>;
  readonly collaboratorRows: ReadonlyArray<EpicCollaboratorView>;
  readonly activeHostId: string | null;
  readonly defaultHostId: string;
  readonly hostLabelById: ReadonlyMap<string, string>;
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

function materializeChatItem(
  row: ClassifiedChat,
  parentBot: OpenerChatParentMeta | null,
): CommandItem {
  const meta: OpenerChatRowMeta = {
    kind: row.kind,
    chatId: row.chatId,
    taskId: row.cloudTaskId.length > 0 ? row.cloudTaskId : null,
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
  const { projection } = inputs;
  if (projection === null) return [];
  const census = taskChatCensus(projection);
  return projection.chats.allIds.map((id) =>
    classifyLocalChat(inputs, badgeFor, projection.chats.byId[id], census),
  );
}

/** One of the task's own chats, opened on its own host as a held row is. */
function classifyLocalChat(
  inputs: PartitionInputs,
  badgeFor: (hostId: string | null) => string | null,
  chat: ChatProjection,
  census: TaskChatCensus,
): ClassifiedChat {
  const {
    ctx,
    projection,
    collaboratorRows,
    activeHostId,
    defaultHostId,
    activity,
  } = inputs;
  const role = settledTaskChatRole(classifiableChat(chat), census);
  const kind = roleToOpenerKind(role);
  const refName = displayTitle(chat.title, chatTitleKind(chat, census));
  const displayLabel = pickerDisplayLabel(chat.title, kind);
  const hostBadge = badgeFor(chat.hostId);
  const publishedOwner =
    projection === null
      ? null
      : publishedChatOwner(projection, activeHostId, {
          chatId: chat.id,
          hostId: chat.hostId,
          userId: chat.userId,
        });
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
      ...(publishedOwner === null ? {} : { ownerUserId: publishedOwner }),
    },
    hostBadge,
  );
  return {
    key: `local:${chat.id}`,
    source: "local",
    kind,
    chatId: chat.id,
    nodeId: chat.id,
    cloudTaskId: ctx.activeEpicId ?? "",
    ownerUserId: chat.userId,
    hostId: chat.hostId,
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
  };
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
    directory,
  } = inputs;
  const localChatIds = projection?.chats.allIds ?? EMPTY_IDS;
  const classified: ClassifiedChat[] = [];
  // Classify cloud rows BEFORE unfolding folded viewer copies, using the full
  // authorized cloud response and the parent kinds the task's own record list
  // states.
  const cloudRoles = cloudChatRoles({
    rows: allCloudRows,
    heldParentKind:
      projection === null ? () => null : heldParentKindIn(projection.chats),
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
            }) ??
            makeCloudChatOpenTileRef({
              chat,
              name: refName,
              opensLive: cloudChatOpensLive(
                readHostDirectoryEntry(chat.ownerHostId),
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
      hostId: chat.ownerHostId,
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

/**
 * The task's chats as the pages read them: every held row classified, and the
 * bots in the order the Bots page lists them.
 */
interface HeldOpenerChats {
  readonly inputs: PartitionInputs;
  readonly badgeFor: (hostId: string | null) => string | null;
  readonly classified: ReadonlyArray<ClassifiedChat>;
  readonly orderedBots: ReadonlyArray<ClassifiedChat>;
  /** A thread's bot among `orderedBots`; `null` when it holds none. */
  readonly parentBotOf: (thread: ClassifiedChat) => ClassifiedChat | null;
}

function heldOpenerChats(inputs: PartitionInputs): HeldOpenerChats {
  const { activeHostId, hostLabelById, publicationChatIdByChatId } = inputs;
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
  const allBots = classified.filter((row) => row.kind === "bot");
  const activeBots = allBots.filter((row) => !row.archived).sort(compareBots);
  const archivedBots = allBots.filter((row) => row.archived).sort(compareBots);
  const orderedBots = [...activeBots, ...archivedBots];
  return {
    inputs,
    badgeFor,
    classified,
    orderedBots,
    parentBotOf: threadParentResolver(orderedBots, publicationChatIdByChatId),
  };
}

/** A thread's bot among `bots`, matched by owner and by the bot's published id. */
function threadParentResolver(
  bots: ReadonlyArray<ClassifiedChat>,
  publicationChatIdByChatId: ReadonlyMap<string, string>,
): (thread: ClassifiedChat) => ClassifiedChat | null {
  const localBotById = new Map<string, ClassifiedChat>();
  const localBotByPublishedId = new Map<string, ClassifiedChat>();
  const viewerCloudBotByChatId = new Map<string, ClassifiedChat>();
  const cloudBotByRowKey = new Map<string, ClassifiedChat>();
  const nonViewerLocalBotByOwnerAndId = new Map<string, ClassifiedChat>();

  for (const bot of bots) {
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
  }

  return (thread) => {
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
}

/** The bot a thread row names beside it. */
function parentBotMeta(parent: ClassifiedChat | null): OpenerChatParentMeta {
  return parent === null
    ? { botChatId: null, appearance: null, label: "Bot unavailable" }
    : {
        botChatId: parent.chatId,
        appearance: parent.appearance,
        label: parent.displayLabel,
      };
}

function newBotLeaf(ctx: CommandContext): CommandItem {
  return openerActionLeaf({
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
}

/** The action rows a page lists before its chats. An assistant task adds no bot. */
function pageActions(
  inputs: Pick<PartitionInputs, "ctx" | "assistantTask">,
  slice: OpenerChatSlice,
): ReadonlyArray<CommandItem> {
  return slice === "bots" && !inputs.assistantTask
    ? [newBotLeaf(inputs.ctx)]
    : [];
}

function partitionOpenerChats(held: HeldOpenerChats): OpenerChatPartition {
  const { inputs, classified, orderedBots, parentBotOf } = held;
  const { projection, readLoading, readFailed } = inputs;

  // ── Bots ────────────────────────────────────────────────────────────────
  const botItems: CommandItem[] = [
    ...pageActions(inputs, "bots"),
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
  const botRankByKey = new Map(
    orderedBots.map((bot, index) => [bot.key, index] as const),
  );

  const sortThreads = (
    rows: ReadonlyArray<ClassifiedChat>,
  ): ReadonlyArray<CommandItem> => {
    const annotated = rows.map((thread) => {
      const parent = parentBotOf(thread);
      const parentRank =
        parent === null
          ? Number.MAX_SAFE_INTEGER
          : (botRankByKey.get(parent.key) ?? Number.MAX_SAFE_INTEGER);
      return { thread, parentRank, parentMeta: parentBotMeta(parent) };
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
    }[] = [];
    const visited = new Set<string>();

    if (tree !== null) {
      const traverse = (
        nodeId: string,
        retainedAncestors: ReadonlyArray<string>,
      ): void => {
        const childIds = Object.hasOwn(tree.childrenByParent, nodeId)
          ? tree.childrenByParent[nodeId]
          : [];
        const retained = localById.get(nodeId);
        if (retained !== undefined && !visited.has(nodeId)) {
          visited.add(nodeId);
          emitted.push({ row: retained, ancestorIds: retainedAncestors });
          const nextAncestors = [...retainedAncestors, nodeId];
          for (const childId of childIds) traverse(childId, nextAncestors);
        } else {
          // Hidden parent (artifact, bot, thread, or chat in the other archive
          // section): traverse through without adding to ancestry so children
          // promote to the nearest retained ancestor or to the root.
          for (const childId of childIds) traverse(childId, retainedAncestors);
        }
      };
      for (const rootId of tree.rootIds) traverse(rootId, []);
    }
    for (const row of localRows) {
      if (!visited.has(row.chatId)) {
        visited.add(row.chatId);
        emitted.push({ row, ancestorIds: [] });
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

    const localItems: CommandItem[] = emitted.map(({ row, ancestorIds }) => ({
      ...materializeChatItem(row, null),
      agentTreeRow: {
        nodeId: row.nodeId,
        depth: ancestorIds.length,
        ancestorIds,
        hasChildren: parentIdsWithChildren.has(row.nodeId),
        activity: row.activity,
      },
    }));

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

/** The held read of the active task's chats, and today's partition of it. */
interface OpenerChats {
  readonly held: HeldOpenerChats;
  readonly partition: OpenerChatPartition;
}

export function useChatsOpenerItems(ctx: CommandContext): OpenerChatPartition {
  return useOpenerChats(ctx).partition;
}

function useOpenerChats(ctx: CommandContext): OpenerChats {
  // The host serving the active epic's projection: the fallback a chat with
  // no recorded host binds to, and the reference a cross-host badge is judged
  // against. Not the app-wide host - see `useActiveEpicHostId`.
  const activeHostId = useActiveEpicHostId(ctx.activeEpicId);
  const defaultHostId = activeHostId ?? UNKNOWN_HOST_PLACEHOLDER;
  const projection = useActiveEpicProjection(ctx.activeEpicId);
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
  const assistantTask = useIsAssistantTask(ctx.activeEpicId);

  return useMemo(() => {
    const held = heldOpenerChats({
      ctx,
      assistantTask,
      projection,
      allCloudRows,
      publicationChatIdByChatId,
      collaboratorRows,
      activeHostId,
      defaultHostId,
      hostLabelById,
      directory,
      activity,
      readLoading,
      readFailed,
    });
    return { held, partition: partitionOpenerChats(held) };
  }, [
    ctx,
    projection,
    allCloudRows,
    publicationChatIdByChatId,
    collaboratorRows,
    activeHostId,
    defaultHostId,
    hostLabelById,
    directory,
    activity,
    readLoading,
    readFailed,
    assistantTask,
  ]);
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
  const chats = useOpenerChats(props.ctx);
  return createElement(
    OpenerChatsContext.Provider,
    { value: chats },
    props.children,
  );
}

export function useSharedOpenerChatPartition(): OpenerChatPartition {
  return use(OpenerChatsContext)?.partition ?? EMPTY_PARTITION;
}

/** One of the opener's chat pages: Bots, Threads or Workers. */
export type OpenerChatSlice = keyof OpenerChatPartition;

/** Rows one opener title search asks of the host per page. */
const OPENER_CHAT_SEARCH_PAGE_ROWS = 50;

/**
 * The roles each page asks for. Workers asks for every role and keeps what is
 * not a bot or a thread, so a chat with no role stays on it as it does today.
 */
const PAGE_ROLES: Readonly<
  Record<OpenerChatSlice, ReadonlyArray<TaskChatRole> | null>
> = {
  bots: ["bot"],
  threads: ["thread"],
  workers: null,
};

const TYPED_SCOPES: ReadonlyArray<ChatTitleSearchScope> = ["exclude", "only"];
const ARCHIVED_SCOPES: ReadonlyArray<ChatTitleSearchScope> = ["only"];

/** The row that loads the next page of a typed search's matches. */
const SHOW_MORE_MATCHES_LABEL = "Show more matches";
/** The row that loads the next page of a page's archived rows. */
const SHOW_MORE_LABEL = "Show more";
/** The row under a page's failed-search notice that asks the search again. */
const RETRY_LABELS: Readonly<Record<OpenerChatSlice, string>> = {
  bots: "Retry loading bots",
  threads: "Retry loading threads",
  workers: "Retry loading workers",
};
/** The opener root's notice when its chat search failed. */
const ROOT_SEARCH_FAILED_LABEL = "Couldn’t search bots, threads, and workers.";
/** The row under the root's failed-search notice that asks it again. */
const ROOT_RETRY_LABEL = "Retry search";

/**
 * Whether the active task's host answers the opener's chat title searches, as
 * the pages' own search decides it. A page drawn with no host runtime above it
 * keeps its own matcher.
 */
export function useOpenerChatSearchServed(epicId: string | null): boolean {
  return useChatTitleSearchServed(
    useOptionalHostClientForHostId(useActiveEpicHostId(epicId)),
  );
}

function useOpenerChatTitleSearch(
  ctx: CommandContext,
  request: {
    readonly text: string;
    readonly listsEmptyText: boolean;
    readonly roles: ReadonlyArray<TaskChatRole> | null;
    readonly scopes: ReadonlyArray<ChatTitleSearchScope>;
  },
): ChatTitleSearch {
  const client = useOptionalHostClientForHostId(
    useActiveEpicHostId(ctx.activeEpicId),
  );
  const handle = useActiveEpicHandle(ctx.activeEpicId);
  return useChatTitleSearch({
    client,
    epicId: ctx.activeEpicId ?? "",
    viewerUserId: useCloudChatViewerId(),
    sessionFence: handle?.store.getState().ingestFenceIdentity ?? null,
    text: request.text,
    listsEmptyText: request.listsEmptyText,
    opening: 0,
    roles: request.roles,
    scopes: request.scopes,
    limit: OPENER_CHAT_SEARCH_PAGE_ROWS,
  });
}

/**
 * One opener chat page. On a host that answers title searches, typed text
 * lists the host's matches in its order, and with no text the held unarchived
 * rows are followed by the archived ones a page at a time. Otherwise the page
 * is today's held rows, which the palette matches itself.
 */
export function useOpenerChatPageItems(
  ctx: CommandContext,
  slice: OpenerChatSlice,
): ReadonlyArray<CommandItem> {
  const chats = useOpenerChats(ctx);
  const served = useOpenerChatSearchServed(ctx.activeEpicId);
  const text = usePaletteLiveQuery();
  const typed = text.trim().length > 0;
  const search = useOpenerChatTitleSearch(ctx, {
    text,
    listsEmptyText: true,
    roles: PAGE_ROLES[slice],
    scopes: typed ? TYPED_SCOPES : ARCHIVED_SCOPES,
  });
  const viewerUserId = useCloudChatViewerId();
  return useMemo(() => {
    if (!served || search.kind === "unserved") return chats.partition[slice];
    const hits =
      search.kind === "ready"
        ? openerPageHits(chats.held, search.rows, viewerUserId, text).filter(
            (hit) => hit.slice === slice,
          )
        : [];
    return typed
      ? typedPageItems(
          pageActions(chats.held.inputs, slice),
          slice,
          search,
          hits.map((hit) => hit.item),
        )
      : browsePageItems(chats, slice, search, hits);
  }, [chats, search, served, slice, text, typed, viewerUserId]);
}

/**
 * A page while text is typed: its actions (the palette ranks them), then the
 * host's matches in its order, then what follows them. An empty answer says so
 * only once every scope has ended.
 */
function typedPageItems(
  actions: ReadonlyArray<CommandItem>,
  slice: OpenerChatSlice,
  search: Exclude<ChatTitleSearch, { readonly kind: "unserved" }>,
  hits: ReadonlyArray<CommandItem>,
): ReadonlyArray<CommandItem> {
  switch (search.kind) {
    case "idle":
    case "unsearchable":
      return actions;
    case "loading":
      return [
        ...actions,
        makeStatusNoticeItem({ page: slice, status: "loading" }),
      ];
    case "failed":
      return [
        ...actions,
        makeStatusNoticeItem({ page: slice, status: "error" }),
        pageRetryItem(slice, search.retry),
      ];
    case "ready":
      return [
        ...actions,
        ...hits,
        ...searchTail({
          id: `open:${slice}:more`,
          label: SHOW_MORE_MATCHES_LABEL,
          slice,
          more: search.more,
          shown: hits.length,
        }),
      ];
  }
}

/**
 * A page with no text: the held unarchived rows as today, then the archived
 * rows the host lists a page at a time.
 */
function browsePageItems(
  chats: OpenerChats,
  slice: OpenerChatSlice,
  search: Exclude<ChatTitleSearch, { readonly kind: "unserved" }>,
  hits: ReadonlyArray<OpenerSearchHit>,
): ReadonlyArray<CommandItem> {
  const held = chats.partition[slice].filter(
    (item) =>
      item.statusNotice === undefined && item.openerChatRow?.archived !== true,
  );
  const shown = held.filter((item) => item.openerChatRow !== undefined).length;
  // A match the held rows already list is shown there, once.
  const heldIds = new Set(held.map((item) => item.id));
  const archived = hits.flatMap((hit) =>
    hit.heldItemId !== null && heldIds.has(hit.heldItemId) ? [] : [hit.item],
  );
  const { readLoading, readFailed } = chats.held.inputs;
  const heldStatus =
    shown + archived.length > 0
      ? null
      : statusForEmpty(readLoading, readFailed);
  switch (search.kind) {
    case "idle":
    case "unsearchable":
      return withStatus(held, slice, heldStatus);
    case "loading":
      // The archived rows follow the listed ones; a list says nothing of them
      // until they come, as a further page does.
      return shown > 0 ? held : withStatus(held, slice, "loading");
    case "failed":
      return [
        ...withStatus(held, slice, "error"),
        pageRetryItem(slice, search.retry),
      ];
    case "ready": {
      const tail = searchTail({
        id: `open:${slice}:archived-more`,
        label: SHOW_MORE_LABEL,
        slice,
        more: search.more,
        shown: shown + archived.length,
      });
      const settled = search.more.kind === "none";
      return [
        ...held,
        ...archived,
        ...(settled ? withStatus([], slice, heldStatus) : tail),
      ];
    }
  }
}

function withStatus(
  items: ReadonlyArray<CommandItem>,
  slice: OpenerChatSlice,
  status: "loading" | "error" | "empty" | null,
): ReadonlyArray<CommandItem> {
  return status === null
    ? items
    : [...items, makeStatusNoticeItem({ page: slice, status })];
}

/**
 * What follows a search's rows: a row that loads the next page, with the
 * page's notice while it loads or after it failed, and the empty notice once
 * every scope has ended with nothing shown.
 */
function searchTail(args: {
  readonly id: string;
  readonly label: string;
  readonly slice: OpenerChatSlice;
  readonly more: ChatTitleSearchMore;
  readonly shown: number;
}): ReadonlyArray<CommandItem> {
  const { id, label, slice, more, shown } = args;
  switch (more.kind) {
    case "none":
      return shown > 0
        ? []
        : [makeStatusNoticeItem({ page: slice, status: "empty" })];
    case "available":
      return [continuationItem(id, label, more)];
    case "loading":
      return [
        continuationItem(id, label, more),
        ...(shown > 0
          ? []
          : [makeStatusNoticeItem({ page: slice, status: "loading" })]),
      ];
    case "failed":
      return [
        continuationItem(id, label, more),
        makeStatusNoticeItem({ page: slice, status: "error" }),
      ];
  }
}

function pageRetryItem(slice: OpenerChatSlice, retry: () => void): CommandItem {
  return searchRetryItem(`open:${slice}:retry`, RETRY_LABELS[slice], retry);
}

/**
 * The row under a failed search's notice that asks the search again. It asks
 * once: a second activation before the search shows its new state is ignored.
 */
function searchRetryItem(
  id: string,
  label: string,
  retry: () => void,
): CommandItem {
  let asked = false;
  const run = (): void => {
    if (asked) return;
    asked = true;
    retry();
  };
  return {
    ...openerActionLeaf({ id, label, keywords: [], run }),
    keepOpen: true,
    searchRetry: true,
  };
}

/**
 * The row after a search's matches that loads its next page: inert while the
 * page loads, and asking again after it failed.
 */
function continuationItem(
  id: string,
  label: string,
  more: Exclude<ChatTitleSearchMore, { readonly kind: "none" }>,
): CommandItem {
  const run = (): void => {
    if (more.kind === "available") more.load();
    else if (more.kind === "failed") more.retry();
  };
  return {
    ...openerActionLeaf({ id, label, keywords: [], run }),
    keepOpen: true,
    disabled: more.kind === "loading",
    searchContinuation: more.kind,
  };
}

/** The opener's chat categories a root query can land in. */
export interface OpenerRootChatHits {
  /** The host's matches in its order, each under the page that lists it. */
  readonly hits: ReadonlyArray<{
    readonly slice: OpenerChatSlice;
    readonly item: CommandItem;
  }>;
  /** Loads the next page; `null` when nothing follows the hits. */
  readonly continuation: CommandItem | null;
  /**
   * More matches may exist than the hits: pages still to come, or text too
   * long to search. Nothing may say there are none.
   */
  readonly undecided: boolean;
  /** A page of matches is on its way. */
  readonly loading: boolean;
  /** The search failed before any match arrived: its notice, and its retry. */
  readonly failure: {
    readonly notice: string;
    readonly retry: CommandItem;
  } | null;
}

/**
 * The chats a root query matches, on a host that answers title searches: one
 * search over every role, each match placed under the visible page its row
 * belongs to. `null` where the host does not answer them.
 */
export function useOpenerRootChatHits(
  ctx: CommandContext,
  text: string,
  slices: ReadonlyArray<OpenerChatSlice>,
): OpenerRootChatHits | null {
  const chats = use(OpenerChatsContext);
  const served = useOpenerChatSearchServed(ctx.activeEpicId);
  const search = useOpenerChatTitleSearch(ctx, {
    text,
    listsEmptyText: false,
    roles: null,
    scopes: chats === null || slices.length === 0 ? [] : TYPED_SCOPES,
  });
  const viewerUserId = useCloudChatViewerId();
  return useMemo(() => {
    if (!served || search.kind === "unserved") return null;
    const visible = new Set(slices);
    const hits =
      chats === null || search.kind !== "ready"
        ? []
        : openerSearchHits(chats.held, search.rows, viewerUserId).filter(
            (hit) => visible.has(hit.slice),
          );
    const more = search.kind === "ready" ? search.more : null;
    return {
      hits,
      continuation:
        more === null || more.kind === "none"
          ? null
          : continuationItem(
              "open:chat-search:more",
              SHOW_MORE_MATCHES_LABEL,
              more,
            ),
      undecided:
        search.kind === "loading" ||
        search.kind === "unsearchable" ||
        (more !== null && more.kind !== "none"),
      loading:
        search.kind === "loading" || (more !== null && more.kind === "loading"),
      failure:
        search.kind === "failed"
          ? {
              notice: ROOT_SEARCH_FAILED_LABEL,
              retry: searchRetryItem(
                "open:chat-search:retry",
                ROOT_RETRY_LABEL,
                search.retry,
              ),
            }
          : null,
    };
  }, [chats, search, served, slices, viewerUserId]);
}

/** A match as a page lists it. */
interface OpenerSearchHit {
  readonly slice: OpenerChatSlice;
  readonly item: CommandItem;
  /** The item of the held row this match is, if the task holds it. */
  readonly heldItemId: string | null;
}

/**
 * The held bots a search for the Bots page never names
 * ({@link isBotByCensusAlone}): those whose title contains `text`, or with
 * none typed the archived ones, which that page lists from the host.
 */
function censusBotHits(
  held: HeldOpenerChats,
  text: string,
): ReadonlyArray<OpenerSearchHit> {
  const { projection } = held.inputs;
  if (projection === null) return [];
  const census = taskChatCensus(projection);
  const typed = text.trim().length > 0;
  return held.orderedBots.flatMap((bot): OpenerSearchHit[] => {
    if (
      bot.source !== "local" ||
      !(typed ? titleContains(bot.rawTitle, text) : bot.archived) ||
      !isBotByCensusAlone(
        classifiableChat(projection.chats.byId[bot.chatId]),
        census,
      )
    ) {
      return [];
    }
    const item = materializeChatItem(bot, null);
    return [{ slice: "bots", item, heldItemId: item.id }];
  });
}

/**
 * What a page's search found: the host's matches, then the held bots only the
 * task's census places, less any whose row now states its kind.
 */
function openerPageHits(
  held: HeldOpenerChats,
  rows: ReadonlyArray<ChatRecordSummaryV116>,
  viewerUserId: string,
  text: string,
): ReadonlyArray<OpenerSearchHit> {
  const named = openerSearchHits(held, rows, viewerUserId);
  const placed = new Set(named.map((hit) => hit.heldItemId));
  return [
    ...named,
    ...censusBotHits(held, text).filter((hit) => !placed.has(hit.heldItemId)),
  ];
}

/**
 * The search's rows as opener rows, in the host's order, each under the page
 * the wire's role rules place its row on, or Bots for one the task lists as a
 * bot by its own census ({@link isBotByCensusAlone}).
 *
 * A row the task already holds is that row, when its identity agrees: its
 * owner and its host, where the held row names them. A same-id row of another
 * owner or host is another chat. Any other row of the viewer's own is read as
 * the held rows are; a teammate's that the task's cloud list does not show yet
 * waits for it, since only that list can open it.
 *
 * A chat that moves changes computer in the search and in the cloud list, and
 * nothing in either says which was read later. So a row that list places on
 * another computer is left out until the two agree, unless a held copy agrees
 * with it. Every cloud row counts, the ones folded into held chats included.
 */
function openerSearchHits(
  held: HeldOpenerChats,
  rows: ReadonlyArray<ChatRecordSummaryV116>,
  viewerUserId: string,
): ReadonlyArray<OpenerSearchHit> {
  const { inputs, classified, parentBotOf } = held;
  const localById = new Map<string, ClassifiedChat>();
  const cloudByOwnerAndId = new Map<string, ClassifiedChat>();
  for (const chat of classified) {
    if (chat.source === "local") localById.set(chat.chatId, chat);
    else
      cloudByOwnerAndId.set(
        ownerAndId(chat.ownerUserId ?? "", chat.chatId),
        chat,
      );
  }
  const cloudHostIds = new Map(
    inputs.allCloudRows.map((chat) => [
      ownerAndId(chat.identity.ownerUserId, chat.identity.chatId),
      chat.ownerHostId,
    ]),
  );
  const census = chatSearchCensus(inputs.projection, rows);
  return rows.flatMap((row): OpenerSearchHit[] => {
    const projected = chatProjectionFromAnswer(row, viewerUserId);
    const facts = classifiableChat(projected);
    const slice = isBotByCensusAlone(facts, census)
      ? "bots"
      : chatSearchSlice(facts);
    const local = heldMatch(localById.get(row.chatId), row);
    const key = ownerAndId(row.ownerUserId, row.chatId);
    const cloudHostId = cloudHostIds.get(key) ?? row.originHostId;
    if (local === undefined && cloudHostId !== row.originHostId) return [];
    const cloud = cloudByOwnerAndId.get(key);
    const chat = local ?? cloud ?? ownUnheldChat(held, projected, census);
    if (chat === null) return [];
    // One id per owner, chat and host, however the task holds the chat.
    const id = `open:chats:hit:${row.ownerUserId}:${row.chatId}@${row.originHostId}`;
    const placed = asPlaced(chat, facts, slice, census);
    return [
      {
        slice,
        item: searchHitItem(placed, slice, parentBotOf, id),
        heldItemId: (local ?? cloud)?.baseItem.id ?? null,
      },
    ];
  });
}

/**
 * `chat` as its row reads on the page the wire places it: its kind agrees
 * with the page and its archive state is the row's, so a held copy that lags
 * neither shows a thread on Threads as a plain chat nor marks an unarchived
 * match archived. A thread's parent is the row's only for a chat of the
 * task's own: a cloud row names its parent by its published id.
 */
function asPlaced(
  chat: ClassifiedChat,
  facts: ClassifiableTaskChat,
  slice: OpenerChatSlice,
  census: TaskChatCensus,
): ClassifiedChat {
  const kind = placedKind(chat, facts, slice, census);
  return {
    ...chat,
    kind,
    displayLabel: pickerDisplayLabel(chat.rawTitle, kind),
    archived: facts.archivedAt !== null,
    threadOf:
      chat.source === "local"
        ? (facts.threadOf ?? chat.threadOf)
        : chat.threadOf,
  };
}

/**
 * The kind a row shows on its page. On Workers, a row stating it is an agent
 * is a worker; a chat read as a worker or a plain chat keeps that reading,
 * which knows every parent the task shows; any other is a worker only when
 * its parent is a chat the search can see.
 */
function placedKind(
  chat: ClassifiedChat,
  facts: ClassifiableTaskChat,
  slice: OpenerChatSlice,
  census: TaskChatCensus,
): OpenerChatKind {
  if (slice === "bots") return "bot";
  if (slice === "threads") return "thread";
  if (facts.chatKind === "agent") return "worker";
  if (chat.kind === "worker" || chat.kind === "legacy-chat") return chat.kind;
  return settledTaskChatRole(facts, census) === "agent"
    ? "worker"
    : "legacy-chat";
}

function ownerAndId(ownerUserId: string, chatId: string): string {
  return `${ownerUserId}\u0000${chatId}`;
}

/** `local` when it is the same chat as `row`: same owner and host, where known. */
function heldMatch(
  local: ClassifiedChat | undefined,
  row: ChatRecordSummaryV116,
): ClassifiedChat | undefined {
  if (local === undefined) return undefined;
  return heldChatIsRow(local, row) ? local : undefined;
}

/**
 * A chat of the viewer's own that the task does not hold, read as held rows
 * are. One still converting into a chat waits until the task holds it: only
 * there is its open refused until the conversion ends.
 */
function ownUnheldChat(
  held: Pick<HeldOpenerChats, "inputs" | "badgeFor">,
  chat: ChatProjection,
  census: TaskChatCensus,
): ClassifiedChat | null {
  return chat.ownedByViewer && !chat.pendingMove
    ? classifyLocalChat(held.inputs, held.badgeFor, chat, census)
    : null;
}

/**
 * A match as its page draws it: flat, in the host's order, under `id`, which
 * is also its tree node, so it never stands for a held row of the same chat
 * id.
 */
function searchHitItem(
  chat: ClassifiedChat,
  slice: OpenerChatSlice,
  parentBotOf: (thread: ClassifiedChat) => ClassifiedChat | null,
  id: string,
): CommandItem {
  switch (slice) {
    case "bots":
      return { ...materializeChatItem(chat, null), id };
    case "threads":
      return {
        ...materializeChatItem(chat, parentBotMeta(parentBotOf(chat))),
        id,
      };
    case "workers":
      return {
        ...materializeChatItem(chat, null),
        id,
        agentTreeRow: {
          nodeId: id,
          depth: 0,
          ancestorIds: [],
          hasChildren: false,
          activity: chat.activity,
        },
      };
  }
}

export function poolChatOpenerRef(args: {
  readonly chat: CloudChatSummary;
  readonly name: string;
  readonly directory: HostDirectoryService | null;
  readonly readingHostId: string;
}): EpicCanvasTileRef | null {
  const { chat, name, directory, readingHostId } = args;
  if (chat.headSha256 === null) return null;
  const ownerPoolState = readChatOwnerPoolState(chat.ownerHostId, directory);
  if (ownerPoolState === "legacy") return null;
  const owner = readHostDirectoryEntry(chat.ownerHostId);
  return makeChatOpenTileRef({
    taskId: chat.identity.taskId,
    chatId: chat.identity.chatId,
    ownerUserId: chat.identity.ownerUserId,
    ownerHostId: chat.ownerHostId,
    ownerIsUnreachable: !cloudChatOpensLive(owner),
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
