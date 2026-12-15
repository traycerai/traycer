import {
  useMemo,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
  type RefObject,
} from "react";
import { ChatTileSessionContext } from "@/components/chat/chat-tile-session-context";
import { useTakeServingHandoff } from "@/lib/chats/chat-serving-witness";
import { useChatTileLiveSurface } from "@/lib/chats/chat-tile-surface-owner";
import { notifyChatTileSessionAcquired } from "@/components/epic-canvas/chat-prewarm-handoff";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import {
  ComposerCompositionContext,
  ChatTileCompositionContext,
  useChatTileComposition,
} from "@/components/chat/composer/composer-composition";
import { RestoredChatComposerOwner } from "@/components/chat/composer/restored-chat-composer";
import {
  ChatOpeningDraftGateContext,
  type ChatOpeningDraftGate,
} from "@/components/chat/composer/restored-chat-composer-context";
import { OpeningChatPositionContext } from "@/components/chat/chat-scroll-restoration";
import { BoundPoolLocateContext } from "@/hooks/chats/use-chat-locate-row";
import { StagedPublishedChat } from "@/hooks/chats/use-cloud-chat-transcript";
import {
  OpeningDraftEditor,
  type BoundRestoredChatDraft,
} from "@/lib/composer/restored-chat-draft";
import { openDraftWriter } from "@/lib/persist/opening-chat-drafts";
import {
  installedAccountPreferences,
  subscribeAccountPreferences,
} from "@/lib/persist/preference-storage";
import { admitsLocalPlane, useAuthStore } from "@/stores/auth/auth-store";
import type {
  EpicArtifactRef,
  PublishedChatTileRef,
} from "@/stores/epics/canvas/types";
import type { SelectedPaneProps } from "../opening/selected-pane";
import { AppliedChat, type ChatOpeningNode } from "./chat-opening-prepare";
import {
  ChatOpeningPreview,
  type PreviewPosition,
} from "./chat-opening-preview";
import { ChatTileOpeningSessionView } from "./chat-tile";
import { ConfirmedPublishedChatTile } from "./published-chat-tile";

export function ChatOpeningSurface(
  props: SelectedPaneProps<ChatOpeningNode>,
): ReactNode {
  const { epicId, node, authoritative, phase } = props;
  const chatId = node.type === "published-chat" ? node.chatId : node.id;
  const scope = useMemo(
    () => ({
      epicId,
      hostId: node.hostId,
      address: { chatId, tileInstanceId: node.instanceId },
      boundHandle:
        phase === "live" && authoritative instanceof AppliedChat
          ? authoritative.handle
          : null,
    }),
    [authoritative, phase, chatId, epicId, node.hostId, node.instanceId],
  );
  if (props.signal.aborted) return null;
  if (node.type !== "published-chat" && node.type !== "chat") return null;
  return (
    <ChatTileSessionContext value={scope}>
      {node.type === "published-chat" ? (
        <PublishedOpening {...props} node={node} />
      ) : (
        <ChatOpening {...props} node={node} />
      )}
    </ChatTileSessionContext>
  );
}

function PublishedOpening(props: SelectedPaneProps<PublishedChatTileRef>) {
  const epic = useMaybeOpenEpicHandle();
  const {
    node,
    pendingRead,
    stage,
    fail,
    signal,
    readId,
    request,
    epicId,
    opening,
    authoritative,
  } = props;
  const { preview, discard } = props;
  useLayoutEffect(() => {
    if (preview !== null) discard();
  }, [preview, discard]);
  useEffect(() => {
    if (!pendingRead || signal.aborted) return;
    const { resource } = request;
    if (
      resource.kind !== "published" ||
      node.taskId !== epicId ||
      node.hostId !== request.hostId ||
      resource.chatId !== node.chatId ||
      resource.ownerHostId !== node.ownerHostId ||
      resource.ownerUserId !== node.ownerUserId ||
      pendingRead.read.readId !== readId
    ) {
      fail();
      return;
    }
    let active = true;
    const { read, material } = pendingRead;
    void StagedPublishedChat.stage(node, read, material, signal)
      .then((result) => {
        if (!active || signal.aborted || !opening.permits()) return;
        if (result === null) fail();
        else stage(read, result);
      })
      .catch(() => {
        if (active && !signal.aborted) fail();
      });
    return () => {
      active = false;
    };
  }, [
    pendingRead,
    node,
    epicId,
    stage,
    fail,
    signal,
    request,
    readId,
    opening,
  ]);
  if (
    epic === null ||
    !(authoritative instanceof StagedPublishedChat) ||
    authoritative.read.readId !== readId
  )
    return null;
  const live = props.phase === "live" && opening.canAct();
  return (
    <ConfirmedPublishedChatTile
      {...props}
      staged={authoritative}
      isActive={props.isActive ? live : false}
      live={live}
    />
  );
}

function matchesDraftDestination(
  { node, request, epicId }: SelectedPaneProps<EpicArtifactRef>,
  viewer: string,
): boolean {
  return (
    request.epicId === epicId &&
    request.paneId === node.instanceId &&
    request.hostId === node.hostId &&
    request.resource.kind === "chat" &&
    request.resource.ownerUserId === viewer &&
    request.resource.chatId === node.id &&
    (node.localDraftOwnerUserId === undefined ||
      node.localDraftOwnerUserId === viewer)
  );
}

function useOpeningDraft(pane: SelectedPaneProps<EpicArtifactRef>) {
  const { node, signal, opening, viewTabId, epicId, grant } = pane;
  const { canDraft, environmentId } = grant;
  const accountId = useSyncExternalStore(
    subscribeAccountPreferences,
    installedAccountPreferences,
    () => null,
  );
  const viewer = useAuthStore((state) =>
    admitsLocalPlane(state.status) ? state.profile?.userId : null,
  );
  const eligible =
    canDraft &&
    (pane.phase !== "live" || opening.canAct()) &&
    accountId !== null &&
    viewer === accountId &&
    matchesDraftDestination(pane, viewer);
  const [binding, setBinding] = useState<BoundRestoredChatDraft | null>(null);
  const { instanceId, hostId, id: chatId } = node;
  const [baseOwnerUserId] = useState(node.localDraftOwnerUserId ?? null);
  useLayoutEffect(() => {
    if (!eligible || signal.aborted) return;
    const scope = {
      accountId,
      environmentId,
      epicId,
      chatId,
      hostId,
      ownerUserId: accountId,
      baseOwnerUserId,
    };
    let mounted = true;
    const current = () => {
      const auth = useAuthStore.getState();
      return (
        mounted &&
        !signal.aborted &&
        opening.permits() &&
        installedAccountPreferences() === accountId &&
        admitsLocalPlane(auth.status) &&
        auth.profile?.userId === accountId
      );
    };
    void openDraftWriter(scope, instanceId, signal).then((writer) => {
      if (!writer || !current()) return;
      setBinding({
        hostId,
        tile: { viewTabId, epicId, chatId, tileInstanceId: instanceId },
        opening: new OpeningDraftEditor(writer),
        canRetain: current,
        mayEdit: current,
        mayConfirm: () => current() && opening.canAct(),
      });
    });
    return () => {
      mounted = false;
    };
  }, [
    accountId,
    baseOwnerUserId,
    chatId,
    eligible,
    environmentId,
    epicId,
    hostId,
    instanceId,
    opening,
    signal,
    viewTabId,
  ]);
  const active = eligible && binding?.canRetain() ? binding : null;
  return { binding: active, pending: canDraft && active === null };
}

function ChatOpening(pane: SelectedPaneProps<EpicArtifactRef>) {
  const { binding, pending } = useOpeningDraft(pane);
  const position = useRef<PreviewPosition | null>(null);
  const { preview, authoritative, phase, opening, cut } = pane;
  const composition = useChatTileComposition();
  const epic = useMaybeOpenEpicHandle();
  const live = phase === "live" && opening.canAct();
  const { epicId, viewTabId, node } = pane;
  const writable = live && !pending;
  const gate = useMemo<ChatOpeningDraftGate>(
    () => ({
      tile: {
        epicId,
        chatId: node.id,
        viewTabId,
        tileInstanceId: node.instanceId,
      },
      hostId: node.hostId,
      writable,
      mayWrite: () => opening.canAct(),
    }),
    [
      epicId,
      node.id,
      node.instanceId,
      node.hostId,
      opening,
      viewTabId,
      writable,
    ],
  );
  let content: ReactNode = null;
  if (authoritative instanceof AppliedChat && cut !== null && epic !== null)
    content = (
      <ConfirmedChat
        pane={pane}
        applied={authoritative}
        position={position}
        writable={writable}
      />
    );
  else if (preview !== null)
    content = (
      <ChatOpeningPreview pane={pane} page={preview} positionRef={position} />
    );
  return (
    <ChatTileCompositionContext value={composition}>
      <ComposerCompositionContext value={composition.report}>
        <ChatOpeningDraftGateContext value={gate}>
          <RestoredChatComposerOwner
            binding={binding}
            showPending={pane.isActive}
            livePresented={live}
            liveRouteMatches={live}
            maySettle={live}
            liveReadOnly={!live}
            composing={composition.composing}
          >
            {content}
          </RestoredChatComposerOwner>
        </ChatOpeningDraftGateContext>
      </ComposerCompositionContext>
    </ChatTileCompositionContext>
  );
}

function ConfirmedChat(props: {
  readonly pane: SelectedPaneProps<EpicArtifactRef>;
  readonly applied: AppliedChat;
  readonly position: RefObject<PreviewPosition | null>;
  readonly writable: boolean;
}) {
  const { pane, applied, position, writable } = props;
  const [preview] = useState(() => position.current);
  const { handle, pool } = applied;
  const { onPaint, phase, node, subscriberId, request, epicId } = pane;
  const ownerUserId =
    request.resource.kind === "chat" ? request.resource.ownerUserId : null;
  const active = phase === "live";
  const address = useMemo(
    () => ({ chatId: node.id, tileInstanceId: node.instanceId }),
    [node.id, node.instanceId],
  );
  useChatTileLiveSurface({
    epicId,
    chatId: node.id,
    hostId: node.hostId,
    instanceId: node.instanceId,
    ownerTag: node.ownerUserId,
    handle: active ? handle : null,
    address,
    opening: applied.opening,
  });
  useTakeServingHandoff(node.instanceId);
  useEffect(() => {
    notifyChatTileSessionAcquired(
      pane.epicId,
      node.hostId,
      node.id,
      node.instanceId,
    );
  }, [pane.epicId, node.hostId, node.id, node.instanceId]);
  const empty = pane.cut?.empty === true;
  useLayoutEffect(() => {
    if (!active && empty) onPaint();
  }, [active, empty, onPaint]);
  useLayoutEffect(
    () => (active ? handle.retainLiveView?.() : undefined),
    [active, handle],
  );
  const { removed, atPosition } = useMemo(
    () => confirmedPosition(pane, preview),
    [pane, preview],
  );
  return (
    <BoundPoolLocateContext
      value={pool === null ? null : { reader: pool, subscriberId }}
    >
      <OpeningChatPositionContext value={atPosition}>
        <div className="flex h-full min-h-0 flex-col" data-node-id={node.id}>
          {removed ? (
            <p role="status" className="px-3 py-2 text-sm">
              The original message is gone. Showing a nearby position.
            </p>
          ) : null}
          <ChatTileOpeningSessionView
            handle={handle}
            node={node}
            ownerUserId={ownerUserId}
            currentEpicId={epicId}
            tileId={pane.tileId}
            viewTabId={pane.viewTabId}
            isActive={pane.isActive}
            live={active}
            writable={writable}
          />
        </div>
      </OpeningChatPositionContext>
    </BoundPoolLocateContext>
  );
}

function confirmedPosition(
  { cut, request, phase, onPaintWhen }: SelectedPaneProps<EpicArtifactRef>,
  preview: PreviewPosition | null,
) {
  const removed = cut?.anchor === JSON.stringify({ kind: "removed" });
  const ordinal = cut?.anchorOrdinal;
  const follow =
    preview?.follow ??
    (request.resource.kind === "chat" &&
      request.resource.target.kind === "tail");
  const atPosition =
    ordinal === undefined
      ? null
      : {
          ordinal,
          onPaintWhen: phase === "confirmed" ? onPaintWhen : undefined,
          preserveSaved: !removed && preview?.moved !== true,
          offset:
            !removed && preview !== null && preview.anchor === cut?.anchor
              ? preview.offset
              : 0,
          follow: !removed && follow,
        };
  return { removed, atPosition };
}
