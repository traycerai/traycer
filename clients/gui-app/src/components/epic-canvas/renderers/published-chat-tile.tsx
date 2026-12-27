import { usePublishedChatSetAside } from "@/lib/bots-in-tasks/use-chat-powers";
import { useReopenContinuedChatTab } from "@/hooks/chats/use-continued-chat";
import { ChatTileSetAside } from "./chat-tile-runtime-gate";
import {
  boxSandboxOf,
  UNREACHABLE_SANDBOX_COPY_NOTICE,
  footerReplacesBox,
  resolveChatSandbox,
  type ChatSandboxState,
  type ChatSandboxView,
} from "@/lib/sandboxes/chat-sandbox-state";
import { PendingSandboxSendForChat } from "@/components/sandboxes/pending-sandbox-sends";
import {
  PublishedFeedbackDraftContext,
  type PublishedFeedbackDraft,
} from "@/components/chat/segments/published-feedback-draft-context";
import {
  TriggerProposalContext,
  type TriggerProposalSession,
} from "@/components/chat/segments/trigger-proposal-context";
import { useThreadBot } from "@/components/chat/segments/webhook/use-thread-bot";
import { useChatSandboxState } from "@/hooks/sandboxes/use-chat-sandbox-state";
import {
  useChatSandboxStart,
  useHeldChatMessage,
  type ChatSandboxStart,
} from "@/hooks/sandboxes/use-chat-sandbox-start";
import {
  use,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import type { UseQueryResult } from "@tanstack/react-query";
import { createStore, useStore } from "zustand";
import type {
  HostRpcError,
  ResponseOfMethod,
} from "@traycer-clients/shared/host-transport/host-messenger";
import type { HostRpcRegistry } from "@/lib/host";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { PublishedChatTileRef } from "@/stores/epics/canvas/types";
import { useTabHostClient } from "@/hooks/host/use-tab-host-client";
import { useTabHostId } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { useTileBodyVisible } from "@/components/epic-canvas/hooks/use-tile-body-visible";
import { useHostClientForHostId } from "@/hooks/host/use-host-client-for-host-id";
import { useServingPeerHostId } from "@/lib/host/serving-decision";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { useHostQuery } from "@/hooks/host/use-host-query";
import {
  type BoundedHostLoad,
  useBoundedHostLoad,
} from "@/hooks/host/use-bounded-host-load";
import { redialHostForRetry } from "@/lib/host/session-connectivity";
import { useNoteChatTabReading } from "@/stores/chats/chat-tab-reading";
import { forgetChatTileLoadEpisode } from "@/stores/chats/chat-tile-load-waits";
import { CHAT_LOAD_DEADLINE_MS } from "./chat-pre-content";
import {
  SubstitutedChatOccurrenceContext,
  useChatLoadDeadline,
  useChatTileLoadWait,
} from "./use-chat-tile-load-wait";
import { TileHostLoadState } from "./tile-host-load-state";
import {
  useHostReachability,
  resolvedHostLabel,
  type HostReachability,
} from "@/hooks/agent/use-host-reachability";
import {
  useCloudChatTranscript,
  type CloudChatTranscriptState,
} from "@/hooks/chats/use-cloud-chat-transcript";
import {
  type ChatReplicaReadResult,
  useChatReplicaRead,
} from "@/hooks/chats/use-chat-replica-read";
import { useEpicChatRecordHead } from "@/hooks/chats/use-epic-chat-record-head";
import { useChatMoveOfTab } from "@/lib/chats/chat-live-move-state";
import { QualifiedPublishedCopyContext } from "@/lib/chats/chat-open-expectations";
import { useCloudChatHasCloudAuthorization } from "@/hooks/chats/use-cloud-chat-queries";
import { verifiedPublishedCloneSource } from "@/hooks/chats/use-clone-source-listing";
import {
  currentViewerGeneration,
  subscribeViewerGeneration,
} from "@/stores/auth/viewer-generation";
import { PublishedCloneListingContext } from "./published-clone-listing-context";
import { describeCloudChatRefusal } from "@/lib/chats/cloud-chat-refusal";
import { isCloudChatsUnsupported } from "@/lib/chats/cloud-chat-read-port";
import {
  convertPublishedChat,
  convertReplicaChat,
  createPublishedChatSessionHandle,
  type PublishedChatConversion,
  type PublishedChatSessionHandle,
} from "@/lib/chats/published-chat-session";
import {
  ChatDeadTileBannerContainer,
  ChatTileSessionView,
  SandboxLineActions,
} from "./chat-tile";
import { chatSandboxStateLine } from "./chat-sandbox-state-line";
import {
  ChatSandboxFooterBlocksComposerContext,
  ChatStateLineContext,
} from "./chat-state-line";
import { useChatTileHostLabel } from "./use-chat-tile-host-label";
import { PublishedChatNotice } from "./published-chat-notice";
import { replicaStanding } from "@/lib/chats/replica-identity";
import { PublishedChatSourceProvider } from "@/lib/chats/published-chat-source-provider";
import {
  publishedChatLockReason,
  replicaChatLockReason,
  type PublishedCopyRefresh,
} from "@/components/epic-canvas/renderers/published-chat-lock-reason";
import { useHostRefusesEpicStore } from "@/hooks/chats/use-host-refuses-epic-store";
import { useCopyOpenedAgain } from "@/lib/canvas/tile-open/copy-opened-again";
import { usePublishedChatLiveConversion } from "@/hooks/chats/use-published-chat-live-conversion";
import {
  useChatOwnerCopyFacts,
  useTeamEnvironmentOwnership,
} from "@/hooks/environment/use-team-environment-ownership";
import { useCollaboratorDisplayName } from "@/hooks/epics/use-collaborator-display-name";
import type { CloudChatSummary } from "@traycer/protocol/host/epic/cloud-chat";
import { cloudChatBelongsToViewer } from "@/lib/chats/cloud-chat-view-ownership";
import { useAuthStore } from "@/stores/auth/auth-store";
import { isEditableRole } from "@/lib/epic-permissions";
import { useEpicPermissionRole } from "@/lib/epic-selectors";
import {
  statedChatTitleKind,
  type ChatTitleKind,
} from "@/lib/bots-in-tasks/chat-title-kind";
import { useHostReportsCurrentTraycer } from "@/lib/bots-in-tasks/older-computer-version";
import {
  isUnlabelledCloudChat,
  useListedChatTitleKind,
  useListedCloudChat,
} from "@/lib/bots-in-tasks/unlabelled-cloud-chat";

/**
 * A chat whose owning host is out of reach, rendered through the ORDINARY chat
 * surface from the last copy that host published.
 *
 * ## One surface, two data sources
 *
 * This is not a second chat view. It resolves a `ChatSessionStoreHandle` from
 * the cloud read instead of from a live `chat.subscribe` stream and hands it to
 * the same `ChatTileSessionView` a live tile uses, so messages, blocks,
 * thinking, tools and scroll are the same components.
 * The footer names the host's state and the copy. An owned resting sandbox
 * accepts a message into the same durable wake-and-send driver as a new chat.
 *
 * ## The copy FOLLOWS the owner's publications, in place
 *
 * The epic's record row for this chat carries the cloud head stamp, pushed by
 * the host's record stream as the owner publishes (completed-turn
 * granularity). The tile keys its cloud read on that digest
 * (`useEpicChatRecordHead` -> `useCloudChatTranscript`), so a new publication
 * is a new read - and the new transcript is applied INTO the store this tile
 * already created (`applyConversion`) rather than by remounting the surface.
 * One store per tile, for the tile's life: the surface keeps its
 * subscriptions, its scroll and its memoized rows, and an appended turn
 * presents as a live arrival exactly as on a live tile.
 *
 * While a re-read for a newer head is loading, or has failed or been refused,
 * the previously applied transcript stays on screen and the composer's lock
 * sentence says what is happening (`PublishedCopyRefresh`). The load gate
 * and the refusal notice apply only BEFORE the first successful read - once
 * a copy has been shown, nothing replaces it with a skeleton.
 *
 * A record row without a head (an older owner host, or a feed upsert that has
 * not arrived) keys the read on `""` and this tile behaves exactly as it did
 * before: one read per open.
 *
 * ## The host binding is untouched
 *
 * The tile reads through the TAB's host client. The cloud read is a byte pipe -
 * any host the device can reach serves it, which is exactly what makes an
 * offline owner readable - but "any host" is chosen once, at open, and recorded
 * on the ref; it must not follow the app's active host afterwards. Nothing here
 * binds the OWNING host, so the tab-host-for-life rule is not bent; the owner is
 * row metadata that the notice names. A recovery read addresses that owner
 * without changing the host serving the copy.
 *
 * ## The doc-replica fallback (unreachable-owner view)
 *
 * A chat this host neither owns nor has ever published still syncs into the
 * epic Y.Doc through ordinary collaboration, so when the cloud read settles
 * `unpublished` - and only then, no other refusal is masked, and only before
 * any published copy has been shown - the tile asks the SAME serving host to
 * read its own doc replica. "Unpublished" is wider than its name: per
 * `cloud-chat-reader.ts`, it also covers the server declining to serve THIS
 * viewer the row (a missing row and a not-readable one answer identically by
 * design, so the client cannot and does not try to tell them apart) - the
 * replica fallback fires in that case too, which is the right behavior (a
 * synced copy this device can read is not made wrong by the cloud saying
 * nothing), just not literally "never published".
 *
 * Doc messages DO carry the same content-addressed hashes a published
 * transcript's do - what a doc row lacks is a PUBLICATION to redirect a
 * fetch to, which is `PublishedChatSourceProvider`'s only job. This branch
 * renders without it, so a block that names heavy content falls through to
 * the surface's ordinary local-store lookup and reads `blob_missing` if nothing
 * local has that hash - the honest outcome for a host that has the chat's
 * text but not the file bytes a wholly different host attached to it.
 */

export interface PublishedChatTileProps {
  readonly node: PublishedChatTileRef;
  readonly viewTabId: string;
  readonly tileId: string;
  readonly isActive: boolean;
  readonly epicId: string;
}

/**
 * The copy currently APPLIED: the one store this tile renders through, and
 * what the footer says about what is in it - captured when a read is applied,
 * so a later read's loading/error state cannot change the date or the
 * fidelity line of what is still on screen.
 */
interface AppliedPublishedCopy {
  readonly handle: PublishedChatSessionHandle;
  readonly cloneListing: {
    readonly summary: CloudChatSummary;
    readonly viewerGeneration: number;
  } | null;
  /** The kind its row states, kept while a newer copy is being read. */
  readonly chatKind: ChatTitleKind;
  readonly publishedAt: number | null;
  readonly fidelityNotice: string | null;
  readonly unreadableCount: number;
}

/**
 * The owning host by the name `useChatTileHostLabel` found for it, or "the
 * host" when nothing names it - never its id. A host that has never been seen
 * from this device is exactly the case this surface exists for, so the
 * fallback is a real answer rather than a defensive one.
 */
function publishedCopyOwnerLabel(
  ownerHostId: string,
  hostName: string | null,
): string {
  if (ownerHostId.length === 0) return "another device";
  return hostName ?? "the host";
}

/**
 * Whether the machine that owns this chat is the one serving this copy.
 *
 * Read off the ref rather than probed: `hostId` is the serving host the tile is
 * bound to for life and `ownerHostId` is the row's owner, so their equality IS
 * the question, settled at open and stable for the tab's life (a later
 * active-host swap cannot reach either field). Reached by the canvas
 * substituting a copy for a chat its own connected host answered
 * `CHAT_NOT_VISIBLE` for - see `ChatDeadTileBanner`'s `chat-not-on-this-host`,
 * whose banner this tile's footer sits under.
 */
function ownerHostIsServingHost(
  ownerHostId: string,
  servingHostId: string,
): boolean {
  return ownerHostId.length > 0 && ownerHostId === servingHostId;
}

/** Gives a visible copy one owner dial on each activation, without polling. */
function useOfflineOwnerRecoveryRead(
  ownerHostId: string,
  ownerReachability: HostReachability,
  recoveryAllowed: boolean,
): UseQueryResult<
  ResponseOfMethod<HostRpcRegistry, "host.status">,
  HostRpcError
> {
  const ownerClient = useHostClientForHostId(ownerHostId);
  const bodyVisible = useTileBodyVisible();
  // A stale cloud verdict otherwise parks every owner read behind the copy
  // that only a ready owner session can retire. Give the visible tab one dial
  // on each activation; the session's readiness subscription restores the live
  // tile when it succeeds. Unfocused split panes are still visible.
  const recoverOwner =
    recoveryAllowed &&
    bodyVisible &&
    ownerReachability.status === "unreachable" &&
    ownerReachability.unavailability === "offline" &&
    ownerReachability.hostKind === "remote";
  return useHostQuery({
    cacheKeyIdentity: ["offline-owner-recovery"],
    client: recoverOwner ? ownerClient : null,
    method: "host.status",
    params: {},
    // Share a request between copies for this owner, without polling or a
    // second query retry after the transport's own bounded dial attempts.
    options: { staleTime: 0, retry: false },
  });
}

interface PublishedCopyOwnerFacts {
  readonly ownerIsReachable: boolean;
  readonly ownerRefusesStore: boolean;
  readonly ownerIsThisHost: boolean;
  readonly ownedByViewer: boolean;
  readonly environmentOwned: boolean;
  readonly ownerName: string | null;
  readonly ownerLabel: string;
  readonly unlabelled: boolean;
  readonly ownerReportsCurrent: boolean;
}

interface PublishedChatOwner {
  readonly reachability: HostReachability;
  /** The owner host's name, or `null` for "the host". */
  readonly hostName: string | null;
  readonly sandboxState: ChatSandboxState;
  readonly sandbox: ChatSandboxView;
  readonly startSandbox: ChatSandboxStart["start"];
  /** Known to be another person's: `false` for a team's and while undecided. */
  readonly isTeammates: boolean;
  readonly lockFacts: PublishedCopyOwnerFacts;
  /** The kind the copy's sentences name the chat by. */
  readonly chatKind: ChatTitleKind;
}

function usePublishedChatOwner(
  node: PublishedChatTileRef,
  epicId: string,
  cloudChat: CloudChatSummary | null,
  copyKind: ChatTitleKind,
): PublishedChatOwner {
  const reachability = useHostReachability(node.ownerHostId);
  const hostName = useChatTileHostLabel(reachability, node.ownerHostId);
  const sandboxState = useChatSandboxState(
    epicId,
    node.ownerHostId,
    reachability.status === "reachable",
  );
  useOfflineOwnerRecoveryRead(
    node.ownerHostId,
    reachability,
    sandboxState.kind === "none" || sandboxState.kind === "unreachable",
  );
  const namespaceOwnership = useChatOwnerCopyFacts(
    node.ownerUserId,
    node.ownerHostId,
    node.chatId,
  );
  const teamOwnership = useTeamEnvironmentOwnership(
    node.ownerUserId,
    node.ownerHostId,
  );
  const viewerUserId = useAuthStore((state) => state.profile?.userId ?? null);
  // A team member's chat names another creator, so a row alone can't say it is
  // another person's while the owner may still be a team.
  const ownership = {
    ...namespaceOwnership,
    ownedByViewer:
      cloudChat === null || teamOwnership === "unknown"
        ? namespaceOwnership.ownedByViewer
        : cloudChatBelongsToViewer(cloudChat, viewerUserId),
  };
  const ownerName = useCollaboratorDisplayName(
    epicId,
    cloudChat?.creatorUserId ?? node.ownerUserId,
  );
  const start = useChatSandboxStart(
    { epicId, chatId: node.chatId },
    sandboxState,
    useHeldChatMessage(epicId, node.chatId),
  );
  const sandbox = resolveChatSandbox(sandboxState, {
    ...ownership,
    reachable: reachability.status === "reachable",
    startAsked: start.asked,
  });
  const ownerRefusesStore = useHostRefusesEpicStore(
    node.ownerHostId.length > 0 ? node.ownerHostId : null,
    node.taskId,
  );
  const listed = useListedCloudChat({
    epicId,
    ownerUserId: node.ownerUserId,
    chatId: node.chatId,
  });
  const listedKind = listed === null ? "chat" : statedChatTitleKind(listed);
  const chatKind = useListedChatTitleKind(
    node,
    listedKind === "chat" ? copyKind : listedKind,
  );
  const ownerReportsCurrent = useHostReportsCurrentTraycer(
    node.ownerHostId.length > 0 ? node.ownerHostId : null,
  );
  return {
    reachability,
    hostName,
    sandboxState,
    sandbox,
    startSandbox: start.start,
    isTeammates: !ownership.ownedByViewer && !ownership.environmentOwned,
    lockFacts: {
      ...ownership,
      ownerName,
      ownerIsReachable: reachability.status === "reachable",
      ownerRefusesStore,
      ownerIsThisHost: ownerHostIsServingHost(node.ownerHostId, node.hostId),
      ownerLabel: copyOwnerLabel(sandboxState, node.ownerHostId, hostName),
      unlabelled:
        listed !== null && isUnlabelledCloudChat(listed) && copyKind === "chat",
      ownerReportsCurrent,
    },
    chatKind,
  };
}

/** A sandbox by its own name, never the words a directory has for an unnamed host. */
function copyOwnerLabel(
  state: ChatSandboxState,
  hostId: string,
  hostName: string | null,
): string {
  switch (state.kind) {
    case "none":
      return publishedCopyOwnerLabel(hostId, hostName);
    case "pending":
      return state.name;
    case "destroyed":
      return state.ended.name;
    case "moving":
    case "connecting":
    case "failed":
    case "released":
    case "resting":
    case "unreachable":
      return state.sandbox.displayName;
  }
}

/** How the copy's feedback-draft cards are drawn ({@link PublishedFeedbackDraft}). */
function publishedFeedbackDraft(
  owner: PublishedChatOwner,
): PublishedFeedbackDraft {
  if (boxSandboxOf(owner.sandbox) !== undefined) return "held";
  // One's own chat on a computer that cannot be reached: the draft waits for
  // that computer, so its controls stay in view, disabled, and say so.
  if (
    owner.lockFacts.ownedByViewer &&
    owner.sandboxState.kind === "none" &&
    owner.reachability.status === "unreachable"
  ) {
    return "unavailable";
  }
  return "read-only";
}

/**
 * The chat's bot for the copy's webhook cards, which a server answers for. An
 * owner not told apart yet gets no controls: `lockFacts.ownedByViewer` keeps
 * the own-chat sentences for them, and grants nothing.
 */
function useCopyTriggerSession(
  node: PublishedChatTileRef,
  cloudChat: CloudChatSummary | null,
): TriggerProposalSession {
  const canEditTask = isEditableRole(useEpicPermissionRole());
  const viewerUserId = useAuthStore((state) => state.profile?.userId ?? null);
  const ownedByViewer =
    cloudChat === null
      ? node.ownerUserId === viewerUserId
      : cloudChatBelongsToViewer(cloudChat, viewerUserId);
  const bot = useMemo(
    () => ({
      taskId: node.taskId,
      botOwnerKey: node.ownerUserId,
      botChatId: node.chatId,
    }),
    [node.taskId, node.ownerUserId, node.chatId],
  );
  const threadBot = useThreadBot(bot, node.ownerUserId);
  return useMemo(
    () => ({
      bot,
      threadBot,
      hostId: node.ownerHostId,
      canEdit: ownedByViewer && canEditTask,
      publishedCopy: true,
      connecting: false,
      connect: () => undefined,
      confirmation: () => null,
    }),
    [bot, threadBot, node.ownerHostId, ownedByViewer, canEditTask],
  );
}

/** The copy's own sentence, unless the sandbox's one line says it instead. */
function copyReadOnlyNotice(
  owner: PublishedChatOwner,
  copyNotice: string,
): string | null {
  const { line } = owner.sandbox;
  if (boxSandboxOf(owner.sandbox) !== undefined) return null;
  if (line?.place === "slot") return line.text;
  if (line?.state.kind === "unreachable")
    return UNREACHABLE_SANDBOX_COPY_NOTICE;
  return copyNotice;
}

/** The copy's sandbox state line, with the chat's own actions. */
function PublishedSandboxStateLine(props: {
  readonly node: PublishedChatTileRef;
  readonly epicId: string;
  readonly tabId: string;
  readonly owner: PublishedChatOwner;
  readonly sourceListing: CloudChatSummary | null;
  readonly children: ReactNode;
}): ReactNode {
  const line = chatSandboxStateLine(
    props.owner.sandbox.line,
    <SandboxLineActions
      chat={{
        epicId: props.epicId,
        tabId: props.tabId,
        chatId: props.node.chatId,
        sourceHostId: props.node.ownerHostId,
        sourceOwnerUserId: props.node.ownerUserId,
        publishedSourceListing: props.sourceListing,
      }}
      sandbox={props.owner.sandboxState}
    />,
  );
  return (
    <ChatSandboxFooterBlocksComposerContext
      value={footerReplacesBox(props.owner.sandbox)}
    >
      <ChatStateLineContext value={line}>{props.children}</ChatStateLineContext>
    </ChatSandboxFooterBlocksComposerContext>
  );
}

function cloudCopyIdentityMismatch(
  state: CloudChatTranscriptState,
  matchingRow: CloudChatSummary | null,
): boolean {
  if (state.kind === "ready") return matchingRow === null;
  return (
    state.kind === "refused" &&
    (state.read.outcome.kind === "ambiguous-identity" ||
      (matchingRow === null && state.read.chat !== null))
  );
}

function useQualifiedCloudCopy(
  props: CopyReaderProps,
  client: HostClient<HostRpcRegistry> | null,
  qualified: boolean,
) {
  const { node, epicId, retryId } = props;
  const cloudAuthorized = useCloudChatHasCloudAuthorization();
  const viewerGeneration = useSyncExternalStore(
    subscribeViewerGeneration,
    currentViewerGeneration,
  );
  const identity = useMemo(
    () => ({
      taskId: node.taskId,
      chatId: node.chatId,
      ownerUserId: node.ownerUserId,
    }),
    [node.taskId, node.chatId, node.ownerUserId],
  );
  // The record row's publication head - the signal a new turn was published.
  // Keyed on the identity triple's owner AND chat, off the epic session this
  // tile is rendered under; `null` when the row carries none, which keys the
  // read on `""` and leaves it one read per open.
  const recordHead = useEpicChatRecordHead(
    epicId,
    node.ownerUserId,
    node.ownerHostId,
    node.chatId,
  );
  const state = useCloudChatTranscript({
    client,
    retryId,
    identity,
    expectedOwnerHostId: node.ownerHostId,
    enabled: true,
    recordHeadSha256: recordHead?.headSha256 ?? null,
  });
  const matchingCloudChat = useMemo(() => {
    const resolvedCloudChat =
      state.kind === "ready" || state.kind === "refused"
        ? state.read.chat
        : null;
    return resolvedCloudChat !== null &&
      resolvedCloudChat.identity.taskId === node.taskId &&
      resolvedCloudChat.identity.ownerUserId === node.ownerUserId &&
      resolvedCloudChat.identity.chatId === node.chatId &&
      resolvedCloudChat.ownerHostId === node.ownerHostId
      ? resolvedCloudChat
      : null;
  }, [node.chatId, node.ownerHostId, node.ownerUserId, node.taskId, state]);
  const cloudMismatch =
    qualified && cloudCopyIdentityMismatch(state, matchingCloudChat);
  const conversion = useMemo(
    () =>
      !cloudMismatch && state.kind === "ready"
        ? convertPublishedChat(state.presented)
        : null,
    [cloudMismatch, state],
  );

  const applied = useAppliedPublishedCopy({
    state,
    conversion,
    epicId: epicId,
    node,
    matchingCloudChat,
    cloudAuthorized,
    viewerGeneration,
  });
  const cloneListing =
    cloudAuthorized && !cloudMismatch
      ? (matchingCloudChat ??
        displayedCloneListing({ applied, state, node, viewerGeneration }))
      : null;
  const handle = applied?.handle ?? null;

  const cloudUnpublished =
    !cloudMismatch &&
    handle === null &&
    state.kind === "refused" &&
    state.read.outcome.kind === "unpublished";
  return {
    identity,
    state,
    matchingCloudChat,
    cloneListing,
    cloudMismatch,
    applied,
    copyKind:
      matchingCloudChat === null
        ? (applied?.chatKind ?? "chat")
        : statedChatTitleKind(matchingCloudChat),
    handle,
    cloudUnpublished,
  };
}

function displayedCloneListing(input: {
  readonly applied: AppliedPublishedCopy | null;
  readonly state: CloudChatTranscriptState;
  readonly node: PublishedChatTileRef;
  readonly viewerGeneration: number;
}): CloudChatSummary | null {
  const { applied, state, node, viewerGeneration } = input;
  if (state.kind !== "loading" && state.kind !== "failed") return null;
  if (applied?.cloneListing?.viewerGeneration !== viewerGeneration) return null;
  return verifiedPublishedCloneSource(
    {
      epicId: node.taskId,
      chatId: node.chatId,
      sourceOwnerUserId: node.ownerUserId,
      sourceHostId: node.ownerHostId,
    },
    applied.cloneListing.summary,
  );
}

interface ReplicaReadArgs {
  readonly cloudUnpublished: boolean;
  readonly retryId: string | undefined;
}

/**
 * The replica read. Only a computer can answer it, so a tab bound to Traycer
 * cloud asks the computer that serves the app. The computer that answered is
 * kept: text on screen must not disappear when that computer goes away.
 */
function useReplicaRead(
  node: PublishedChatTileRef,
  epicId: string,
  read: ReplicaReadArgs,
) {
  const tabHostId = useTabHostId();
  const servingHostId = useServingPeerHostId();
  const [computerId, setComputerId] = useState<string | null>(null);
  const answererId =
    tabHostId === POOL_HOST_ID && computerId !== null ? computerId : tabHostId;
  const query = useChatReplicaRead({
    client: useHostClientForHostId(answererId),
    retryId: read.retryId,
    epicId,
    chatId: node.chatId,
    enabled: read.cloudUnpublished,
    expectedOwner: { userId: node.ownerUserId, hostId: node.ownerHostId },
  });
  if (
    query.data === undefined &&
    servingHostId !== null &&
    servingHostId !== POOL_HOST_ID &&
    servingHostId !== computerId
  ) {
    setComputerId(servingHostId);
  }
  return { query, answererId };
}

function useQualifiedReplicaCopy(
  node: PublishedChatTileRef,
  epicId: string,
  read: ReplicaReadArgs,
) {
  const { cloudUnpublished } = read;
  const { query: replicaQuery, answererId: replicaHostId } = useReplicaRead(
    node,
    epicId,
    read,
  );
  const replicaOutcome = replicaQuery.data?.outcome;
  const standing =
    replicaOutcome?.status === "ok"
      ? replicaStanding(replicaOutcome.chat, node.chatId, {
          userId: node.ownerUserId,
          hostId: node.ownerHostId,
        })
      : null;
  const replicaMismatch =
    cloudUnpublished &&
    (replicaOutcome?.status === "identity-mismatch" ||
      standing === "another-chats");
  const replicaConversion = useMemo(
    () =>
      standing === "same" && replicaOutcome?.status === "ok"
        ? convertReplicaChat(replicaOutcome.messages, replicaOutcome.events)
        : null,
    [standing, replicaOutcome],
  );
  const replicaHandle = useMemo(() => {
    // Gated on `cloudUnpublished` explicitly, not just on the query having
    // data: a stale cache entry from an EARLIER unpublished read must not
    // render once the cloud read settles on a different refusal (or on
    // `ready`) - the "only then" in this branch's whole reason for existing.
    if (
      !cloudUnpublished ||
      replicaOutcome?.status !== "ok" ||
      replicaConversion === null
    ) {
      return null;
    }
    return createPublishedChatSessionHandle({
      epicId: epicId,
      chatId: node.chatId,
      ownerUserId: replicaOutcome.chat.userId,
      // No `?? node.name` fallback here unlike the published branch below:
      // this outcome's `title` comes straight off the doc record
      // (`ChatV200.title: z.string()`, never nullable), so a fallback would
      // be dead code the repo's `no-unnecessary-condition` rule would flag.
      title: replicaOutcome.chat.title,
      createdAt: replicaOutcome.chat.createdAt,
      updatedAt: replicaOutcome.chat.updatedAt,
      conversion: replicaConversion,
    });
  }, [cloudUnpublished, replicaOutcome, replicaConversion, epicId, node]);

  return {
    replicaQuery,
    replicaHostId,
    replicaMismatch,
    replicaConversion,
    replicaHandle,
  };
}

/**
 * The published copy of a chat, or for a chat set aside on the status lane's
 * host, the set-aside card in its place: no cloud read and no replica read.
 */
export function PublishedChatTile(props: PublishedChatTileProps): ReactNode {
  const setAside = usePublishedChatSetAside(props.node);
  useReopenContinuedChatTab({
    chatId: props.node.chatId,
    hostId: props.node.ownerHostId,
    ownerUserId: props.node.ownerUserId,
    name: props.node.name,
    isCopy: true,
    viewTabId: props.viewTabId,
    paneId: props.tileId,
    instanceId: props.node.instanceId,
  });
  const [retryId, setRetryId] = useState<string>();
  if (setAside) {
    return (
      <div className="flex h-full min-h-0 flex-col">
        <ChatTileSetAside
          chatId={props.node.chatId}
          testId={`published-chat-tile-set-aside-${props.node.chatId}`}
        />
      </div>
    );
  }
  // Replace only this pending reader. Its queries consume their abort
  // signals, so another tile sharing a read keeps its own subscription.
  return (
    <PublishedChatCopyTile
      key={retryId}
      {...props}
      retryId={retryId}
      restartRead={() => setRetryId(crypto.randomUUID())}
    />
  );
}

function usePublishedCopyLoad(
  props: CopyReaderProps,
  reader: PublishedChatSessionHandle | null,
  copyPending: boolean,
): { readonly load: BoundedHostLoad; readonly retry: () => void } {
  const { node } = props;
  // The host SERVING this copy - the one `client` addresses and the one whose
  // absence is what leaves the reads pending. Deliberately distinct from
  // `ownerReachability` below, which is about the machine that OWNS the chat;
  // the two are different hosts and this tile exists because of that.
  const servingHostId = useTabHostId();
  const servingReachability = useHostReachability(servingHostId);
  const occurrence = use(SubstitutedChatOccurrenceContext);
  const identity = {
    instanceId: occurrence ?? node.instanceId,
    epicId: props.epicId,
    chatId: node.chatId,
    hostId: node.ownerHostId,
  };
  const { wait } = useChatTileLoadWait({
    identity,
    viewTabId: props.viewTabId,
    handle: reader,
    snapshotLoaded: reader !== null,
  });
  // The copy has its own shorter host budget. A late substitution must not
  // extend the original tab's wait by even that shorter interval.
  const overdue = useChatLoadDeadline(
    copyPending && occurrence !== null ? wait : null,
    null,
    CHAT_LOAD_DEADLINE_MS,
  );
  const boundedLoad = useBoundedHostLoad({
    hostId: servingHostId,
    hostLabel: resolvedHostLabel(servingReachability),
    pending: copyPending,
  });
  const retry = (): void => {
    redialHostForRetry(servingHostId);
    forgetChatTileLoadEpisode(identity);
    props.restartRead();
  };
  if (!overdue || boundedLoad.kind === "ready" || boundedLoad.kind === "dead") {
    return { load: boundedLoad, retry };
  }
  return {
    load: { kind: "timed-out", hostLabel: boundedLoad.hostLabel },
    retry,
  };
}

/** A missing copy can be asked for again, while a drawn reader owns its note. */
function useCopyReading(copy: {
  readonly instanceId: string;
  readonly reader: PublishedChatSessionHandle | null;
  readonly readEnded: boolean;
  readonly state: CloudChatTranscriptState["kind"];
  readonly replicaFailure: HostRpcError | null;
  readonly deliberateOpens: number;
  readonly refresh: () => void;
}): void {
  const {
    instanceId,
    reader,
    readEnded,
    state,
    replicaFailure,
    deliberateOpens,
    refresh,
  } = copy;
  const occurrence = use(SubstitutedChatOccurrenceContext) ?? instanceId;
  const missing = readEnded && state === "refused" && replicaFailure === null;
  const reading = missing ? "unreadable" : "unknown";
  useNoteChatTabReading(occurrence, reader === null ? reading : null);
  const canRetry =
    reader === null &&
    (missing || state === "failed" || replicaFailure !== null);
  const seenOpen = useRef(deliberateOpens);
  useEffect(() => {
    if (seenOpen.current === deliberateOpens) return;
    seenOpen.current = deliberateOpens;
    if (canRetry) refresh();
  }, [canRetry, deliberateOpens, refresh]);
}

type CopyReaderProps = PublishedChatTileProps & {
  readonly retryId: string | undefined;
  readonly restartRead: () => void;
};

function useCopyRefresh(initialRetryId: string | undefined): {
  readonly retryId: string | undefined;
  readonly refreshRead: () => void;
} {
  const [refreshId, setRefreshId] = useState<string>();
  const refreshRead = useCallback(() => setRefreshId(crypto.randomUUID()), []);
  return { retryId: refreshId ?? initialRetryId, refreshRead };
}

function PublishedChatCopyTile(props: CopyReaderProps): ReactNode {
  const { node } = props;
  const liveMove = useChatMoveOfTab({
    epicId: props.epicId,
    chatId: node.chatId,
    hostId: node.ownerHostId,
    instanceId: node.instanceId,
    ownerUserId: node.ownerUserId,
  });
  const { retryId: activeRetryId, refreshRead: refreshPublishedRead } =
    useCopyRefresh(props.retryId);
  const openedAgain = useCopyOpenedAgain(node.instanceId);
  const qualified = use(QualifiedPublishedCopyContext);
  const reportCloneListing = use(PublishedCloneListingContext);
  // The TAB's client, not the app's. The ref records which host was chosen to
  // serve this read at open, and `renderTile` binds exactly that host - so the
  // app-wide client silently moved an open tab's cloud reads onto whatever host
  // became active later, taking its credential and its capabilities with it. A
  // previously readable tab could turn unsupported without anything about the
  // chat changing. Host-for-life applies to the serving host too.
  const client = useTabHostClient();
  const {
    identity,
    state,
    matchingCloudChat,
    cloneListing,
    cloudMismatch,
    applied,
    copyKind,
    handle,
    cloudUnpublished,
  } = useQualifiedCloudCopy(
    { ...props, retryId: activeRetryId },
    client,
    qualified,
  );
  const owner = usePublishedChatOwner(
    node,
    props.epicId,
    matchingCloudChat,
    copyKind,
  );
  const { chatKind } = owner;
  const triggerSession = useCopyTriggerSession(node, matchingCloudChat);
  const publishedSource = useMemo(
    () => ({ identity, client }),
    [identity, client],
  );
  const deadTileBanner = (showsPublishedCopy: boolean): ReactNode => (
    <PublishedChatDeadTileBanner
      node={node}
      epicId={props.epicId}
      tabId={props.viewTabId}
      owner={owner}
      sourceListing={cloneListing}
      showsPublishedCopy={showsPublishedCopy}
    />
  );

  // The one transition an on-demand read cannot cover: the owner came back
  // while this copy was open. Same reachability source the sidebar row's lock
  // reads - a second source could disagree with the row that opened this tile.
  // Rather than an "open it live" affordance (reachability alone once produced
  // a button routing to a record-backed tile which opened nothing), the copy
  // converts ITSELF into the live tile the row would open now, and only with
  // the proof the button lacked: the epic's own record for this chat, under
  // this owner host. `tileId` is the pane this tile is a tab of.
  usePublishedChatLiveConversion({
    node,
    epicId: props.epicId,
    viewTabId: props.viewTabId,
    ownerStatus: owner.reachability.status,
    ownerRefusesStore: owner.lockFacts.ownerRefusesStore,
    ownerIsThisHost: owner.lockFacts.ownerIsThisHost,
    openedAgain: openedAgain.opened,
    isTeammateCloudCopy:
      owner.isTeammates &&
      matchingCloudChat !== null &&
      matchingCloudChat.headSha256 !== null,
  });
  const {
    replicaQuery,
    replicaHostId,
    replicaMismatch,
    replicaConversion,
    replicaHandle,
  } = useQualifiedReplicaCopy(node, props.epicId, {
    cloudUnpublished,
    retryId: activeRetryId,
  });
  useLayoutEffect(() => {
    if (reportCloneListing === null) return;
    reportCloneListing(replicaMismatch ? null : cloneListing);
    return () => reportCloneListing(null);
  }, [reportCloneListing, replicaMismatch, cloneListing]);

  // At the surface the catalog names: this tile's reads go through
  // the TAB's client, and when that client is null every `useHostQuery` under
  // it disables itself, leaving `isPending` true, `data` undefined and `error`
  // null - forever. `useCloudChatTranscript` faithfully reports that as
  // `loading`, and the arm below rendered a spinner for it with no deadline
  // and no words. Bounded and named now, against the SERVING host (the one
  // whose client is null), which is not the owner host the banner talks about.
  //
  // Only BEFORE the first applied copy. A `ready` state whose effect has not
  // yet applied it counts as pending too, so the frame between the read
  // settling and the store existing shows the same gate it showed a moment
  // earlier rather than a flash of the "no copy" notice. Once a copy is on
  // screen, a later key's loading is the footer's business, not this gate's.
  //
  // The replica arm folds in here rather than keeping its own spinner. Its
  // original reason survives and still holds: while the replica read is in
  // flight the "not published yet" notice below would flash for content that
  // turns out to exist, so this must win over that branch - it just no longer
  // wins by spinning indefinitely.
  const copyPending = firstCopyPending({
    handle,
    state,
    cloudUnpublished,
    replicaPending: replicaQuery.isPending,
  });
  const reader = handle ?? replicaHandle;
  const { load: boundedLoad, retry } = usePublishedCopyLoad(
    props,
    reader,
    copyPending,
  );

  const replicaFailure = replicaTransportFailure(
    cloudUnpublished,
    replicaQuery,
  );
  useCopyReading({
    instanceId: node.instanceId,
    reader,
    readEnded: boundedLoad.kind === "ready",
    state: state.kind,
    replicaFailure,
    deliberateOpens: openedAgain.deliberate,
    refresh: refreshPublishedRead,
  });

  if (cloudMismatch || replicaMismatch) {
    const outcome = {
      kind: "ambiguous-identity",
      resolvedOwnerUserId: null,
    } as const;
    return (
      <PublishedChatNotice
        state={{ kind: "refused", read: { chat: null, outcome } }}
        ownerLabel={owner.lockFacts.ownerLabel}
        chatKind={chatKind}
        refusal={describeCloudChatRefusal(outcome, chatKind)}
      />
    );
  }

  if (boundedLoad.kind !== "ready") {
    return (
      <div className="flex h-full min-h-0 flex-col" data-node-id={node.id}>
        {deadTileBanner(false)}
        <TileHostLoadState
          load={boundedLoad}
          subject="agent"
          pendingMessage="Loading a copy of this chat…"
          onRetry={retry}
          testId={`published-chat-tile-load-${node.id}`}
        />
      </div>
    );
  }

  if (replicaHandle !== null && replicaConversion !== null) {
    return (
      <div className="flex h-full min-h-0 flex-col" data-node-id={node.id}>
        {deadTileBanner(true)}
        <PendingSandboxSendForChat
          epicId={props.epicId}
          chatId={node.chatId}
          tabId={props.viewTabId}
        />
        <PublishedSandboxStateLine
          node={node}
          epicId={props.epicId}
          tabId={props.viewTabId}
          owner={owner}
          sourceListing={cloneListing}
        >
          <TriggerProposalContext value={triggerSession}>
            <PublishedFeedbackDraftContext
              value={publishedFeedbackDraft(owner)}
            >
              <ChatTileSessionView
                cloudChat={cloneListing ?? matchingCloudChat ?? undefined}
                onRetryPublishedRead={props.restartRead}
                ownerHostId={node.ownerHostId}
                ownerUserId={node.ownerUserId}
                isLiveSession={false}
                preContent={null}
                liveMove={liveMove}
                handle={replicaHandle}
                attachmentHostId={replicaHostId}
                node={{
                  id: node.chatId,
                  instanceId: node.instanceId,
                  name: node.name,
                }}
                viewTabId={props.viewTabId}
                tileId={props.tileId}
                isActive={props.isActive}
                currentEpicId={props.epicId}
                restingSandbox={boxSandboxOf(owner.sandbox)}
                onStartSandbox={owner.startSandbox}
                sandboxLine={owner.sandbox.line}
                readOnlyNotice={copyReadOnlyNotice(
                  owner,
                  replicaChatLockReason({
                    ...owner.lockFacts,
                    unreadableCount: replicaConversion.unreadableCount,
                    chatKind,
                  }),
                )}
              />
            </PublishedFeedbackDraftContext>
          </TriggerProposalContext>
        </PublishedSandboxStateLine>
      </div>
    );
  }

  if (applied === null) {
    return (
      <div className="flex h-full min-h-0 flex-col" data-node-id={node.id}>
        {deadTileBanner(false)}
        <PublishedChatNotice
          state={
            replicaFailure === null
              ? state
              : { kind: "failed", error: replicaFailure }
          }
          ownerLabel={owner.lockFacts.ownerLabel}
          chatKind={chatKind}
          refusal={
            state.kind === "refused"
              ? describeCloudChatRefusal(state.read.outcome, chatKind)
              : null
          }
        />
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-col" data-node-id={node.id}>
      {deadTileBanner(true)}
      {/* Heavy content named by this copy is fetched through its publication. */}
      <PendingSandboxSendForChat
        epicId={props.epicId}
        chatId={node.chatId}
        tabId={props.viewTabId}
      />
      <PublishedChatSourceProvider source={publishedSource}>
        <PublishedSandboxStateLine
          node={node}
          epicId={props.epicId}
          tabId={props.viewTabId}
          owner={owner}
          sourceListing={cloneListing}
        >
          <TriggerProposalContext value={triggerSession}>
            <PublishedFeedbackDraftContext
              value={publishedFeedbackDraft(owner)}
            >
              <ChatTileSessionView
                cloudChat={cloneListing ?? matchingCloudChat ?? undefined}
                onRetryPublishedRead={refreshPublishedRead}
                ownerHostId={node.ownerHostId}
                ownerUserId={node.ownerUserId}
                isLiveSession={false}
                preContent={null}
                liveMove={liveMove}
                handle={applied.handle}
                node={{
                  id: node.chatId,
                  instanceId: node.instanceId,
                  name: node.name,
                }}
                viewTabId={props.viewTabId}
                tileId={props.tileId}
                isActive={props.isActive}
                currentEpicId={props.epicId}
                restingSandbox={boxSandboxOf(owner.sandbox)}
                onStartSandbox={owner.startSandbox}
                sandboxLine={owner.sandbox.line}
                readOnlyNotice={copyReadOnlyNotice(
                  owner,
                  publishedChatLockReason({
                    ...owner.lockFacts,
                    unreadableCount: applied.unreadableCount,
                    fidelityNotice: applied.fidelityNotice,
                    // A refresh has not changed the copy currently on screen.
                    publishedAt: applied.publishedAt,
                    refresh: publishedCopyRefresh(state, chatKind),
                    chatKind,
                  }),
                )}
              />
            </PublishedFeedbackDraftContext>
          </TriggerProposalContext>
        </PublishedSandboxStateLine>
      </PublishedChatSourceProvider>
    </div>
  );
}

/**
 * ONE store per tile, created on the first `ready` read and updated in place
 * by every later one - never rebuilt per read. The applied copy (the handle
 * plus what the footer says about it) is held in a tile-local external store
 * rather than React state: applying a read is a write to an external system
 * (the session store) that has to happen in an effect, and the fact that it
 * happened is read back through a subscription the same way the transcript
 * itself is. A render never creates or mutates a store.
 *
 * Only the CURRENT key's `ready` state reaches here: `useCloudChatRead` has
 * no placeholder data, so when the record head moves the state drops to
 * `loading` for the new key and a result that settles for the superseded key
 * is never observed, let alone applied. Two heads arriving while a read is in
 * flight therefore apply exactly once, for the latest.
 */
function useAppliedPublishedCopy(input: {
  readonly state: CloudChatTranscriptState;
  readonly conversion: PublishedChatConversion | null;
  readonly epicId: string;
  readonly node: PublishedChatTileRef;
  readonly matchingCloudChat: CloudChatSummary | null;
  readonly cloudAuthorized: boolean;
  readonly viewerGeneration: number;
}): AppliedPublishedCopy | null {
  const {
    state,
    conversion,
    epicId,
    node,
    matchingCloudChat,
    cloudAuthorized,
    viewerGeneration,
  } = input;
  const [appliedStore] = useState(() =>
    createStore<AppliedPublishedCopy | null>(() => null),
  );
  const applied = useStore(appliedStore);
  useLayoutEffect(() => {
    if (cloudAuthorized) return;
    const displayed = appliedStore.getState();
    if (displayed?.cloneListing) {
      appliedStore.setState({ ...displayed, cloneListing: null });
    }
  }, [appliedStore, cloudAuthorized]);
  useEffect(() => {
    if (state.kind !== "ready" || conversion === null) return;
    const row = state.read.chat;
    // `ready` implies an `ok` read, and `ok` always carries the row - `chat`
    // is null only on the `missing` outcome, which lands in the refused
    // state. A violation falls through to the notice rather than rendering
    // a transcript with fabricated metadata.
    if (row === null) return;
    const title = row.title ?? node.name;
    const updatedAt = row.publishedAt ?? row.metadataUpdatedAt;
    const previous = appliedStore.getState();
    const handle =
      previous === null
        ? createPublishedChatSessionHandle({
            epicId,
            chatId: node.chatId,
            ownerUserId: node.ownerUserId,
            title,
            createdAt: row.createdAt,
            updatedAt,
            conversion,
          })
        : previous.handle;
    if (previous !== null) {
      handle.applyConversion({ title, updatedAt, conversion });
    }
    appliedStore.setState({
      handle,
      cloneListing:
        cloudAuthorized && matchingCloudChat !== null
          ? { summary: matchingCloudChat, viewerGeneration }
          : null,
      chatKind: statedChatTitleKind(row),
      publishedAt: row.publishedAt ?? null,
      fidelityNotice: state.fidelityNotice,
      unreadableCount: conversion.unreadableCount,
    });
  }, [
    appliedStore,
    state,
    conversion,
    epicId,
    node.chatId,
    node.ownerUserId,
    node.name,
    matchingCloudChat,
    cloudAuthorized,
    viewerGeneration,
  ]);
  return applied;
}

/**
 * Whether the bounded load gate is still owed - only BEFORE the first applied
 * copy. A `ready` state whose effect has not yet applied it counts as pending
 * too, so the frame between the read settling and the store existing shows
 * the same gate it showed a moment earlier rather than a flash of the "no
 * copy" notice. Once a copy is on screen, a later key's loading is the
 * footer's business, not this gate's. The replica arm folds in for its own
 * reason (see the call site).
 *
 * The final clause is an ALLOWLIST rather than a "not ready" test, and that
 * is load-bearing for `unauthorized`. It is the one non-ready state waiting
 * on nothing: the reads were withheld before dispatch, so no answer is in
 * flight and no deadline can expire into useful news. Counting it would make
 * an unverified session's published tile accuse the serving host of failing
 * to answer a question nobody asked it; falling through here sends it to
 * `PublishedChatNotice` instead. Any state added later is non-pending by
 * default, which is the safe direction.
 */
function firstCopyPending(input: {
  readonly handle: PublishedChatSessionHandle | null;
  readonly state: CloudChatTranscriptState;
  readonly cloudUnpublished: boolean;
  readonly replicaPending: boolean;
}): boolean {
  if (input.cloudUnpublished && input.replicaPending) return true;
  if (input.handle !== null) return false;
  return input.state.kind === "loading" || input.state.kind === "ready";
}

/**
 * The re-read's state for the footer, once a copy is on screen.
 *
 * `ready` is idle by definition: whatever the current key settled on is
 * either already applied or about to be by the effect above, and a footer
 * that said "fetching" for that frame would be describing work that is done.
 * `unsupported` cannot follow a shown copy on the same serving host and is
 * folded into `failed` rather than given words nobody will read.
 *
 * `unauthorized` is `idle` for the same reason it is not pending above: the
 * read was withheld before dispatch, so no re-read is in flight and none
 * failed. `loading` would describe work nobody started and `failed` would
 * blame the host for a question it was never asked. That the copy on screen
 * will not refresh until the session verifies is the unverified-session
 * surface's news to deliver, not this footer's.
 */
function publishedCopyRefresh(
  state: CloudChatTranscriptState,
  chatKind: ChatTitleKind,
): PublishedCopyRefresh {
  switch (state.kind) {
    case "ready":
      return { kind: "idle" };
    case "loading":
      return { kind: "loading" };
    case "unauthorized":
      return { kind: "idle" };
    case "failed":
    case "unsupported":
      return { kind: "failed" };
    case "refused": {
      // A refused state always carries a non-`ok` outcome, so this resolves;
      // the `null` arm exists for the type and reads as a plain failure.
      const refusal = describeCloudChatRefusal(state.read.outcome, chatKind);
      return refusal === null
        ? { kind: "failed" }
        : { kind: "refused", title: refusal.title };
    }
  }
}

/**
 * The recovery banner for a published chat whose host is unreachable.
 *
 * When reachable, the row offers the live tab. This tile
 * OWNS the unreachable-owner banner wherever it is mounted - opened directly
 * from a sidebar row, or substituted by the canvas for a live tab whose bound
 * host went away. The canvas (`tab-group-view`) mounts a banner above this
 * tile only for the reasons it alone can know, a REACHABLE host answering
 * that it has no such chat, so the two never both draw one. The ref carries
 * the owner (`ownerUserId`), so it is threaded through rather than
 * re-resolved from the cloud list, which a post-restart host with swept
 * registry facts cannot answer.
 */
function PublishedChatDeadTileBanner(props: {
  readonly node: PublishedChatTileRef;
  readonly epicId: string;
  readonly tabId: string;
  readonly owner: PublishedChatOwner;
  readonly sourceListing: CloudChatSummary | null;
  readonly showsPublishedCopy: boolean;
}): ReactNode {
  const { sandbox, reachability, hostName, isTeammates } = props.owner;
  // A sandbox chat's one line is its only line, whatever the state.
  if (sandbox.line !== null) return null;
  if (reachability.status !== "unreachable") return null;
  // A teammate's chat is always read here as its copy, which is no fault. The
  // line in place of the message box says whose it is and offers Clone.
  if (props.showsPublishedCopy && isTeammates) return null;
  return (
    <ChatDeadTileBannerContainer
      epicId={props.epicId}
      tabId={props.tabId}
      chatId={props.node.chatId}
      sourceHostId={props.node.ownerHostId}
      hostLabel={hostName}
      reason="host-offline"
      showsPublishedCopy={props.showsPublishedCopy}
      testId={`published-chat-dead-tile-${props.node.chatId}`}
      sourceOwnerUserId={props.node.ownerUserId}
      publishedSourceListing={props.sourceListing}
    />
  );
}

/**
 * The replica read's TRANSPORT failure, or `null`.
 *
 * A replica read that failed is not a replica that is ABSENT, and from the
 * notice branch the two are otherwise identical: retries exhausted, `data` still
 * undefined. Rendering the cloud's `unpublished` refusal there tells the reader
 * nothing was ever published when in fact the lookup never completed, and offers
 * no way to try again.
 *
 * An older serving host is the one case where that refusal stays honest: it has
 * no replica RPC at all, so nothing failed - there is simply no second source.
 */
function replicaTransportFailure(
  cloudUnpublished: boolean,
  query: UseQueryResult<ChatReplicaReadResult, HostRpcError>,
): HostRpcError | null {
  if (!cloudUnpublished || !query.isError) return null;
  return isCloudChatsUnsupported(query.error) ? null : query.error;
}
