import { useKnownOwnedByViewer } from "@/hooks/chats/use-owned-by-viewer";
import { useTeamEnvironmentOwnership } from "@/hooks/environment/use-team-environment-ownership";
import type { CloudChatSummary } from "@traycer/protocol/host/epic/cloud-chat";
import {
  useCloneSourceProjection,
  verifiedPublishedCloneSource,
} from "@/hooks/chats/use-clone-source-listing";
import {
  useCloneSourceOwner,
  type CloneSourceOwner,
} from "@/hooks/chats/use-clone-source-owner";
import { useChatOwnerCopyFacts } from "@/hooks/environment/use-team-environment-ownership";
import { useEpicSessionHostClient } from "@/hooks/epic/use-epic-session-host-client";
import { statedChatTitleKind } from "@/lib/bots-in-tasks/chat-title-kind";
import { useChatTitleKindForProjection } from "@/lib/bots-in-tasks/use-chat-title-kind";
import { useChatCloneOnHostSwitch } from "./use-chat-clone-on-host-switch";

/** The chat an offer clones or moves, and where it is. */
export interface ChatOfferSource {
  readonly epicId: string;
  readonly tabId: string;
  readonly chatId: string;
  readonly sourceHostId: string;
  /** Only this pane can open its whole-chat fork dialog. */
  readonly sourceTileInstanceId?: string | undefined;
  /**
   * The source chat's owner, when the mounting surface already carries it
   * (the published tile's ref does). Bypasses the cloud-list lookup below,
   * which a host with swept registry facts (post-restart) can fail to
   * answer. `""` is treated as absent, not forwarded: the wire field is
   * `z.string().min(1).nullable()`, so an empty owner would turn a clone
   * that should degrade to settings-only into an outright failure.
   */
  readonly sourceOwnerUserId?: string;
  readonly publishedSourceListing?: CloudChatSummary | null;
  readonly publicId?: string | null | undefined;
}

export function useChatOfferOwner(props: ChatOfferSource): CloneSourceOwner {
  // The EPIC SESSION's client, by intent: the cloud lookup below SHARES the
  // list the sidebar tree already fetched for this epic, and that fetch rides
  // the session's client - so this must too, or it is a cache miss per host
  // for an answer that is the same everywhere. (It used to be the app-wide
  // client for the same sharing reason, back when the sidebar read app-wide;
  // the two moved together.) Not this tile's host either, for the same
  // cache reason.
  const bannerAppHostClient = useEpicSessionHostClient();
  const providedOwnerUserId =
    props.sourceOwnerUserId !== undefined && props.sourceOwnerUserId.length > 0
      ? props.sourceOwnerUserId
      : null;
  // Both banner render sites (this tile's unreachable-host arm and
  // the canvas substitution) resolve the source owner through the one hook, so
  // a chat with no local record still carries its history across the clone.
  // A surface that already knows the owner (the published tile's ref names
  // it) passes it instead, and a `null` chatId keeps the hook's cloud query
  // disabled - no lookup runs for an answer the caller already had.
  const lookedUp = useCloneSourceOwner({
    client: bannerAppHostClient,
    epicId: props.epicId,
    chatId: providedOwnerUserId === null ? props.chatId : null,
    sourceOwnerHostId: props.sourceHostId,
  });
  return providedOwnerUserId === null
    ? lookedUp
    : { ownerUserId: providedOwnerUserId, isLoading: false };
}

/** Cloning a chat, wherever the app offers it in place of the chat itself. */
export function useChatCloneOffer(props: ChatOfferSource) {
  const source = {
    ...props,
    sourceOwnerUserId: props.sourceOwnerUserId ?? null,
  };
  const chatRecord = useCloneSourceProjection(source);
  const published = verifiedPublishedCloneSource(
    source,
    props.publishedSourceListing ?? null,
  );
  const projectedKind = useChatTitleKindForProjection(chatRecord);
  const chatKind =
    chatRecord === null && published !== null
      ? statedChatTitleKind(published)
      : projectedKind;
  const { ownerUserId: sourceOwnerUserId } = useChatOfferOwner(props);
  const sourceTitle = chatRecord?.title ?? published?.title ?? "";
  // The facts the banner's copy varies on (shared-chat support). Ownership:
  // only a POSITIVE mismatch against the signed-in user flips the
  // foreign-owner copy - an unknown owner or identity stays on the own-chat
  // sentences, which were this banner's whole vocabulary before collaborators
  // existed. A team sandbox's chat names its sandbox rather than a collaborator or a
  // machine; an owner not yet told apart stays on the own-chat sentences.
  const { ownedByViewer, environmentOwned } = useChatOwnerCopyFacts(
    sourceOwnerUserId,
    props.sourceHostId,
    props.chatId,
  );
  const offer = useChatCloneOnHostSwitch({
    epicId: props.epicId,
    tabId: props.tabId,
    chatId: props.chatId,
    sourceHostId: props.sourceHostId,
    listedSourceOwnerUserId: source.sourceOwnerUserId,
    publishedSourceListing: published,
    // Raw stored title, `""` when this dead tile has no record left to read
    // one from - the host's fork-seed gap-fill names the clone in that case.
    sourceTitle,
    sourceTitleFromPublished:
      chatRecord === null && published !== null && published.title !== null,
    sourceChatKind: chatKind,
    sourceOwnerUserId,
  });
  return {
    sourceOwnerUserId,
    sourceTitle,
    chatKind,
    ownedByViewer,
    environmentOwned,
    offer,
  };
}

/**
 * Whether the viewer is known to be one who may move the chat: it is theirs,
 * or a team's of theirs. The clone offer's own facts read as the viewer's
 * until the owner is told apart.
 */
export function useMayMoveChat(
  chat: ChatOfferSource,
  ownerUserId: string | null,
): boolean {
  const owned = useKnownOwnedByViewer(ownerUserId, chat.chatId);
  const ownership = useTeamEnvironmentOwnership(ownerUserId, chat.sourceHostId);
  return owned || ownership === "team";
}
