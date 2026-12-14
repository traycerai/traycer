import { useMachineFileOpeningEligible } from "../renderers/use-machine-file-opening-eligible";
import { TerminalStartError } from "../renderers/terminal-tile";
import { showHostUpdateNeededForGesture } from "@/lib/host-error-toast";
import { retryEpicTerminalDurableCreate } from "@/lib/terminals/epic-terminal-durable-create-coordinator";
import {
  readyRemoteSessionServes,
  subscribeRemoteSessionReadiness,
} from "@traycer-clients/shared/host-transport/remote";
import {
  useChatServingHostId,
  useChatServingSettled,
  useChatEvictionServing,
} from "@/lib/chats/chat-serving-witness";
import { useEvictedChatSend } from "@/hooks/chats/use-evicted-chat-send";
import { ChatOpeningEvictedSendContext } from "@/components/chat/chat-tile-session-context";
import { useHostReachability } from "@/hooks/agent/use-host-reachability";
import { useHostRefusesEpicStore } from "@/hooks/chats/use-host-refuses-epic-store";
import { usePublishedChatLiveConversion } from "@/hooks/chats/use-published-chat-live-conversion";
import { usePublishedChatSetAside } from "@/lib/bots-in-tasks/use-chat-powers";
import { isUnknownHost } from "@/lib/host/constants";
import { SandboxTileStateFrame } from "@/components/hosts/sandbox-tile-state-frame";
import { TabHostContext } from "../hooks/use-tab-host-id";
import { useMaybeEpicStore } from "@/hooks/use-epic-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { hasTerminalPendingCreate } from "@/lib/terminals/pending-create-identity";
import { useEpicTerminalDurableCreate } from "@/hooks/terminal/use-epic-terminal-durable-create";
import { FrameOpeningRoute } from "../renderers/frame-opening-route";
import type {
  TaskAdmission,
  TaskPresentation,
} from "@/lib/registries/task-presentation";
import {
  use,
  useEffect,
  useLayoutEffect,
  useState,
  useSyncExternalStore,
} from "react";
import { purgeOpeningDrafts } from "@/lib/persist/opening-chat-drafts";
import { openingPaneStage, retryTaskOpen } from "@/lib/perf/task-open";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { getNegotiatedStreamMethodVersions } from "@traycer-clients/shared/host-transport/negotiated-stream-version-registry";
import type {
  ChatWindowTarget,
  OpenViewResource,
} from "@traycer/protocol/host/open-view";
import { useHostStreamClientBindingFor } from "@/hooks/host/use-host-stream-client-for";
import { remoteAwareOwnerIdentityKey } from "@/lib/host/transport-key";
import { useHostDirectoryEntry } from "@/hooks/host/use-host-directory-entry";
import { useHostDirectoryListQuery } from "@/hooks/host/use-host-directory-list-query";
import { useStreamAuthRevalidator } from "@/lib/host/stream-auth-revalidator";
import {
  TaskPresentationContext,
  nextOpeningGeneration,
} from "@/lib/registries/task-presentation";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  useAdmittedChatOpenMember,
  isOwnerlessReferenceTile,
} from "@/lib/chats/chat-open-expectations";
import { peekSavedChatTabState } from "@/stores/chats/chat-tab-state-cache";
import {
  useChatTranscriptJumpStore,
  chatTranscriptJumpForTile,
  chatTranscriptJumpKey,
  type ChatTranscriptJumpRequest,
} from "@/stores/chats/chat-transcript-jump-store";
import { useWorkspaceFileRevealTarget } from "@/stores/epics/canvas/workspace-file-reveal-store";
import type {
  EpicArtifactRef,
  EpicCanvasTileRef,
  PublishedChatTileRef,
} from "@/stores/epics/canvas/types";
import { renderTile, type TileRenderArgs } from "../renderers/tile-render";
import { TileErrorBoundary } from "../renderers/tile-error-boundary";
import { machineOpeningResource } from "../renderers/machine-opening-resource";
import {
  reviewOpeningResource,
  type ReviewTile,
} from "../renderers/review-opening-resource";
import { recordOpeningResource } from "../renderers/record-opening-resource";
import { prepareSelectedPane } from "./opening-prepare";
import { SelectedPane } from "./opening-renderer";
import { OpeningSlot, OpeningProgress } from "./opening-slot";
import type { PaneStatus } from "./pane-attempt";

interface Destination extends TileRenderArgs<EpicCanvasTileRef> {
  readonly taskStatus: PaneStatus;
  readonly generation?: number;
  readonly taskReady: boolean;
  readonly taskRetry: () => void;
  readonly taskStart: number;
  readonly journey: number;
}

function chatTarget(
  jump: ChatTranscriptJumpRequest | undefined,
  saved: ChatWindowTarget,
): ChatWindowTarget | null {
  const target = jump?.target;
  if (!target) return saved;
  switch (target.kind) {
    case "message":
    case "event":
    case "block":
      return target;
    case "end":
      return { kind: "tail" };
    default:
      return null;
  }
}

function Waiting(props: Destination & { readonly status?: PaneStatus }) {
  const { epicId, viewTabId, node, isActive, status } = props;
  useEffect(() => {
    if (isActive && status === "unsupported")
      openingPaneStage({ epicId, viewTabId, node }, status);
  }, [isActive, status, epicId, viewTabId, node]);
  return (
    <OpeningProgress
      startedAt={props.taskStart}
      status={props.status ?? props.taskStatus}
      kind={props.node.type}
      hasContent={false}
      retry={props.taskRetry}
    />
  );
}

function readChatPosition(
  props: Destination,
  chatId: string,
  peer: string | null,
): ChatWindowTarget | null {
  const { node, epicId } = props;
  const { hostId, instanceId } = node;
  // The ordinary transcript owns subsequent navigation. Consuming or adding
  // a jump must never restart the active session or discard the editor.
  const pending = chatTranscriptJumpForTile(
    useChatTranscriptJumpStore.getState().requestsByChatId[
      chatTranscriptJumpKey(hostId, chatId)
    ],
    instanceId,
  );
  if (pending) return chatTarget(pending, { kind: "tail" });
  const saved = peekSavedChatTabState({
    epicId,
    chatId,
    hostId,
    tileInstanceId: instanceId,
  });
  if (saved?.mode === "free-scrolling") {
    const exact = saved.openingOccurrence;
    if (exact && (exact.hostId ?? POOL_HOST_ID) === peer) return exact.target;
    if (saved.openingLocator) return saved.openingLocator;
    const blockId = saved.readerAnchorReading?.blockId;
    if (blockId) return { kind: "block" as const, blockId };
    const messageId = saved.anchorRowKey ?? saved.anchorMessageId;
    if (messageId) return { kind: "message" as const, messageId };
  }
  return { kind: "tail" as const };
}

function usePoolReader(viewer: string | undefined, eligible: boolean) {
  return useSyncExternalStore(
    subscribeRemoteSessionReadiness,
    () =>
      eligible &&
      !!viewer &&
      readyRemoteSessionServes(POOL_HOST_ID, viewer, [
        "epic.openView",
        "chat.boundAtRest",
      ]),
  );
}

function useChatPeer(
  props: Destination,
  viewer: string | undefined,
  poolEligible: boolean,
) {
  const { node, epicId } = props;
  const key = { epicId, chatId: node.id, hostId: node.hostId };
  const serving = useChatServingHostId(key);
  const decided = useChatServingSettled(key);
  const reachable = useHostReachability(node.hostId);
  const ready = usePoolReader(viewer, poolEligible);
  if (
    ready &&
    (reachable.status === "unreachable" ||
      (!decided && serving === POOL_HOST_ID))
  )
    return POOL_HOST_ID;
  if (!decided) return null;
  return serving;
}

function ChatDestination(
  props: Destination & { readonly node: EpicArtifactRef },
) {
  const { node, epicId } = props;
  const task = use(TaskPresentationContext);
  const viewer = useAuthStore((state) => state.profile?.userId);
  const chatId = node.id;
  const member = useAdmittedChatOpenMember(
    { epicId, chatId, hostId: node.hostId },
    node.instanceId,
  );
  const expected = member?.expected;
  const exactOwner = expected?.ownerUserId ?? node.ownerUserId;
  const retracted = useChatRetraction(
    epicId,
    node.hostId,
    chatId,
    exactOwner ?? node.localDraftOwnerUserId,
  );
  if (retracted) return <Waiting {...props} status="unavailable" />;
  const ownerUserId = exactOwner ?? viewer;
  if (!ownerUserId || (node.ownerUserId && node.ownerUserId !== ownerUserId))
    return <Waiting {...props} status="unavailable" />;
  const publicId = expected?.publicId ?? null;
  const poolEligible =
    task?.grant?.home.kind === "cloud" &&
    poolAddressAllowed(exactOwner, publicId, node.instanceId);
  return (
    <ChatRoute
      {...props}
      viewer={viewer}
      poolEligible={poolEligible}
      ownerUserId={ownerUserId}
      publicId={publicId}
      key={JSON.stringify([
        node.hostId,
        chatId,
        node.instanceId,
        ownerUserId,
        publicId,
        member?.token,
      ])}
    />
  );
}

function useChatRetraction(
  epicId: string,
  hostId: string,
  chatId: string,
  owner: string | undefined,
) {
  const reason = useMaybeEpicStore(
    (state) => state.chatRetractions[chatId] ?? null,
    null,
  );
  useLayoutEffect(() => {
    if (
      !reason ||
      !owner ||
      owner !== useAuthStore.getState().profile?.userId ||
      isUnknownHost(hostId) ||
      hostId === POOL_HOST_ID
    )
      return;
    void purgeOpeningDrafts(epicId, { hostId, chatId }).catch(() => undefined);
  }, [reason, owner, epicId, hostId, chatId]);
  return reason;
}

function poolAddressAllowed(
  owner: string | undefined,
  publicId: string | null,
  instanceId: string,
) {
  return !!owner && publicId === null && !isOwnerlessReferenceTile(instanceId);
}

function ChatRoute(
  props: Destination & {
    readonly viewer: string | undefined;
    readonly poolEligible: boolean;
    readonly ownerUserId: string;
    readonly publicId: string | null;
  },
) {
  const { epicId, node, ownerUserId, publicId } = props;
  const chatId = node.id;
  const peer = useChatPeer(props, props.viewer, props.poolEligible);
  const address = { epicId, chatId, hostId: node.hostId };
  const eviction = useChatEvictionServing({
    ...address,
    activeServingHostId: peer ?? node.hostId,
  });
  const send = useEvictedChatSend({ ...address, ...eviction });
  // Snapshot the reading position only when choosing a source. The parked
  // send stays with this tile when its checked reader moves back to the owner.
  const [source, setSource] = useState(() => ({
    peer,
    generation: props.generation,
    target: readChatPosition(props, chatId, peer),
    start: props.taskStart,
  }));
  const replace = (start: number) =>
    setSource({
      peer,
      generation: nextOpeningGeneration(),
      target: readChatPosition(props, chatId, peer),
      start,
    });
  if (source.peer !== peer) replace(props.taskStart);
  if (!peer) return <Waiting {...props} />;
  if (peer === POOL_HOST_ID && !props.poolEligible)
    return <Waiting {...props} status="unsupported" />;
  const stamped =
    peer === POOL_HOST_ID && node.hostId !== POOL_HOST_ID
      ? { ownerHostId: node.hostId }
      : {};
  return (
    <ChatOpeningEvictedSendContext value={send}>
      <DestinationRequest
        {...props}
        key={source.generation}
        peer={peer}
        generation={source.generation}
        taskStart={source.start}
        retryDestination={() => replace(performance.now())}
        skipPreview={source.target === null}
        resource={{
          kind: "chat",
          ownerUserId,
          chatId,
          publicId,
          ...stamped,
          target: source.target ?? { kind: "tail" },
        }}
      />
    </ChatOpeningEvictedSendContext>
  );
}

function PublishedDestination(props: Destination) {
  const { node, epicId } = props;
  const task = use(TaskPresentationContext);
  const [target] = useState(() =>
    readChatPosition(
      props,
      node.type === "published-chat" ? node.chatId : node.id,
      null,
    ),
  );
  if (node.type !== "published-chat" || node.taskId !== epicId)
    return <Waiting {...props} status="unavailable" />;
  const hostId = node.hostId === POOL_HOST_ID ? task?.task.hostId : node.hostId;
  if (hostId === POOL_HOST_ID) return <PoolCopy {...props} node={node} />;
  if (!hostId) return <Waiting {...props} status="unsupported" />;
  return (
    <DestinationRequest
      {...props}
      node={{ ...node, hostId }}
      skipPreview
      resource={{
        kind: "published",
        chatId: node.chatId,
        ownerUserId: node.ownerUserId,
        ownerHostId: node.ownerHostId,
        publicId: null,
        target: target ?? { kind: "tail" },
      }}
    />
  );
}

// A pool landing keeps its composite tab id. It has no manifest-serving
// computer, so select the exact-owner read before opening any resource.
function PoolCopy(
  props: Destination & { readonly node: PublishedChatTileRef },
) {
  const { node, epicId, viewTabId, tileId } = props;
  const { ownerHostId, ownerUserId, chatId, instanceId, name } = node;
  const task = use(TaskPresentationContext);
  const viewer = useAuthStore((state) => state.profile?.userId);
  const eligible =
    task?.grant?.home.kind === "cloud" &&
    task.task.userId === viewer &&
    poolAddressAllowed(ownerUserId, null, instanceId);
  const ready = usePoolReader(viewer, eligible);
  const setAside = usePublishedChatSetAside(node);
  const retracted = useChatRetraction(epicId, ownerHostId, chatId, ownerUserId);
  const ownerStatus = useHostReachability(ownerHostId).status;
  const ownerRefusesStore = useHostRefusesEpicStore(ownerHostId, epicId);
  usePublishedChatLiveConversion({
    node,
    epicId,
    viewTabId,
    paneId: tileId,
    ownerStatus,
    ownerRefusesStore,
    ownerIsThisHost: ownerHostId === POOL_HOST_ID,
  });
  if (setAside || retracted) return <Waiting {...props} status="unavailable" />;
  if (!ready || !ownerHostId || isUnknownHost(ownerHostId))
    return <Waiting {...props} status="unsupported" />;
  const chat: EpicArtifactRef = {
    type: "chat",
    hostId: ownerHostId,
    id: chatId,
    ownerUserId,
    instanceId,
    name,
  };
  return <PoolCopyReader {...props} node={chat} owner={ownerUserId} />;
}

function PoolCopyReader(props: Destination & { readonly owner: string }) {
  const { node, owner } = props;
  const [target] = useState(() =>
    readChatPosition(props, node.id, POOL_HOST_ID),
  );
  const stamped =
    node.hostId === POOL_HOST_ID ? {} : { ownerHostId: node.hostId };
  return (
    <DestinationRequest
      {...props}
      peer={POOL_HOST_ID}
      skipPreview={target === null}
      resource={{
        kind: "chat",
        ownerUserId: owner,
        chatId: node.id,
        publicId: null,
        ...stamped,
        target: target ?? { kind: "tail" },
      }}
    />
  );
}

function TerminalDestination(props: Destination) {
  const { node } = props;
  const pending = useEpicCanvasStore((state) =>
    hasTerminalPendingCreate(
      state.pendingCreateTerminalIdentities,
      node.hostId,
      node.id,
    ),
  );
  const job = useEpicTerminalDurableCreate(node.hostId, node.id);
  if (job?.status === "failed" && props.taskReady)
    return (
      <TerminalStartError
        tileId={props.tileId}
        message={job.error?.message ?? "Could not start the terminal."}
        onRetry={() => {
          if (!showHostUpdateNeededForGesture(node.hostId))
            retryEpicTerminalDurableCreate(node.hostId, node.id);
        }}
      />
    );
  if (pending || job) return <Waiting {...props} />;
  return (
    <DestinationRequest
      {...props}
      resource={machineOpeningResource(node, props.viewTabId)}
    />
  );
}

function ReadyFile(props: Destination) {
  const task = use(TaskPresentationContext);
  const { node } = props;
  const snapshotIdentity =
    node.type === "snapshot-diff" && node.diff.kind === "snapshot-hash"
      ? node.diff
      : null;
  const ordinaryReady = props.taskReady && task?.ready === true;
  return (
    <FileDestination
      {...props}
      ordinaryReady={ordinaryReady}
      key={JSON.stringify([
        node.instanceId,
        node.type,
        node.id,
        node.hostId,
        snapshotIdentity,
      ])}
    />
  );
}

function FileDestination(
  props: Destination & { readonly ordinaryReady: boolean },
) {
  const { node, viewTabId } = props;
  const target = useWorkspaceFileRevealTarget(viewTabId, node.id);
  const eligible = useMachineFileOpeningEligible(node);
  const [saved, setSaved] = useState<{
    target: typeof target;
    resource: OpenViewResource | null;
  } | null>(null);
  if (!saved) {
    const resource = eligible ? machineOpeningResource(node, viewTabId) : null;
    if (!resource && !props.ordinaryReady) return <Waiting {...props} />;
    setSaved({ target, resource });
    if (!resource) return renderTile(props);
    return (
      <DestinationRequest
        {...props}
        resource={resource}
        skipPreview={resource.kind === "chat"}
      />
    );
  }
  if (target && target !== saved.target && saved.resource?.kind === "file")
    setSaved({
      target,
      resource: machineOpeningResource(node, viewTabId) ?? saved.resource,
    });
  const { resource } = saved;
  // Decide compatibility before requesting a resource. A rejected reservation
  // never switches to the unbound route.
  if (!resource)
    return props.ordinaryReady ? renderTile(props) : <Waiting {...props} />;
  return (
    <DestinationRequest
      {...props}
      resource={resource}
      skipPreview={resource.kind === "chat"}
    />
  );
}

function ReviewDestination(props: Destination & { readonly node: ReviewTile }) {
  const resource = reviewOpeningResource(props.node);
  return <DestinationRequest {...props} resource={resource} skipPreview />;
}

export function SelectedDestination(selection: Destination) {
  const task = use(TaskPresentationContext);
  const [arrival] = useState(() =>
    task?.ready
      ? { generation: nextOpeningGeneration(), start: performance.now() }
      : null,
  );
  const props =
    arrival && arrival.start >= selection.taskStart
      ? {
          ...selection,
          generation: arrival.generation,
          taskStart: Math.max(selection.taskStart, arrival.start),
        }
      : selection;
  const { node } = props;
  if (!task?.grant) return <Waiting {...props} />;
  switch (node.type) {
    case "chat":
      return <ChatDestination {...props} node={node} />;
    case "published-chat":
      return <PublishedDestination {...props} />;
    case "browser-session":
    case "simulator":
      return <FrameDestination {...props} />;
    case "workspace-file":
    case "snapshot-diff":
      return <ReadyFile {...props} />;
    case "git-diff":
    case "pr-detail":
    case "pr-diff":
      return <ReviewDestination {...props} node={node} />;
    case "terminal":
      return <TerminalDestination {...props} />;
    case "managed-command-output":
      return (
        <DestinationRequest
          {...props}
          resource={machineOpeningResource(node, props.viewTabId)}
        />
      );
    default:
      return (
        <RecordDestination
          {...props}
          key={JSON.stringify([node.type, node.id, node.instanceId])}
        />
      );
  }
}

function FrameDestination(props: Destination) {
  const { node } = props;
  const [retry, setRetry] = useState<{
    generation: number;
    start: number;
  } | null>(null);
  if (node.type !== "browser-session" && node.type !== "simulator") return null;
  const incarnation =
    node.type === "browser-session"
      ? [node.sessionId, node.tabId]
      : [node.simulatorId, node.instanceKey];
  const attempt = retry
    ? { ...props, generation: retry.generation, taskStart: retry.start }
    : props;
  return (
    <FrameOpeningRoute
      {...attempt}
      node={node}
      key={JSON.stringify([
        node.hostId,
        node.instanceId,
        incarnation,
        retry?.generation,
      ])}
      render={(resolved) => {
        let resource: OpenViewResource | null = null;
        if (resolved.type === "browser-session" && !resolved.pending)
          resource = {
            kind: "browser",
            sessionId: resolved.sessionId,
            incarnation: resolved.tabId,
          };
        if (resolved.type === "simulator" && resolved.instanceKey !== null)
          resource = {
            kind: "simulator",
            sessionId: resolved.simulatorId,
            incarnation: resolved.instanceKey,
          };
        return (
          <DestinationRequest
            {...attempt}
            node={resolved}
            resource={resource}
            retryDestination={() =>
              setRetry({
                generation: nextOpeningGeneration(),
                start: performance.now(),
              })
            }
          />
        );
      }}
    />
  );
}

function RecordDestination(props: Destination) {
  const [initial] = useState(() => recordOpeningResource(props.node));
  const resource =
    props.node.type === "html" || props.node.type === "file"
      ? recordOpeningResource(props.node)
      : initial;
  return <DestinationRequest {...props} resource={resource} />;
}

interface ResourceProps extends Destination {
  readonly resource: OpenViewResource | null;
  readonly peer?: string;
  readonly skipPreview?: boolean;
  readonly retryDestination?: () => void;
}

// A pool reader changes the transport, but jumps and tile-local actions are
// still addressed to the computer stamped on the chat.
function tabHostId(node: EpicCanvasTileRef, peer: string) {
  return node.type === "chat" ? node.hostId : peer;
}

function DestinationRequest(props: ResourceProps) {
  const opening = use(TaskPresentationContext);
  if (!opening?.grant || (props.resource?.kind === "blank" && !props.taskReady))
    return <Waiting {...props} />;
  if (!props.resource) return <Waiting {...props} status="unsupported" />;
  const bound = {
    ...props,
    resource: props.resource,
    task: opening.task,
    grant: opening.grant,
  };
  const hostId = tabHostId(props.node, resourcePeer(bound));
  const chat =
    props.node.type === "chat"
      ? { epicId: props.epicId, chatId: props.node.id }
      : null;
  return (
    <TabHostContext value={hostId}>
      <SandboxTileStateFrame chat={chat}>
        <BoundDestination {...bound} />
      </SandboxTileStateFrame>
    </TabHostContext>
  );
}

interface BoundProps extends ResourceProps {
  readonly task: TaskAdmission;
  readonly grant: NonNullable<TaskPresentation["grant"]>;
  readonly resource: OpenViewResource;
}

function nextGraphHost(
  taskHost: string,
  hostId: string,
  peers: readonly { readonly hostId: string }[],
) {
  const hosts = [
    taskHost,
    ...peers.flatMap((row) => {
      const methods = getNegotiatedStreamMethodVersions(row.hostId);
      const graph = methods?.get("host.communicationGraph.subscribe");
      return row.hostId !== taskHost &&
        methods?.get("epic.openView")?.major === 1 &&
        graph?.major === 1 &&
        graph.minor >= 2
        ? [row.hostId]
        : [];
    }),
  ];
  return hosts[(hosts.indexOf(hostId) + 1) % hosts.length] ?? taskHost;
}

function resourcePeer(props: BoundProps) {
  const { resource } = props;
  switch (resource.kind) {
    case "artifact":
    case "graph":
    case "blank":
    case "deleted":
      return props.task.hostId;
    default:
      return props.peer ?? props.node.hostId;
  }
}

function useBoundClient(hostId: string, task: TaskAdmission) {
  const target = useHostDirectoryEntry(hostId !== task.hostId ? hostId : null);
  const auth = useStreamAuthRevalidator();
  const remote = useHostStreamClientBindingFor(target, auth);
  if (hostId === task.hostId) return task.client;
  // The hook replaces its binding in an effect. The previous peer's client
  // must never carry a request addressed to the next peer.
  return remote?.transportKey ===
    remoteAwareOwnerIdentityKey(target, task.userId)
    ? remote.client
    : null;
}

function BoundDestination(props: BoundProps) {
  const { resource, node, epicId, tileId, viewTabId, isActive, task, grant } =
    props;
  const directory = useHostDirectoryListQuery(resource.kind === "graph");
  const [attempt, setAttempt] = useState({
    generation: props.generation ?? task.generation,
    start: props.taskStart,
    relay: resourcePeer(props),
  });
  const { start, generation } = attempt;
  const hostId =
    resource.kind === "graph" ? attempt.relay : resourcePeer(props);
  const client = useBoundClient(hostId, task);
  const [previous, setPrevious] = useState(client);
  if (previous !== client) {
    setPrevious(client);
    if (previous !== null)
      setAttempt({ ...attempt, generation: nextOpeningGeneration() });
  }
  const retry = () => {
    if (!task.opening.permits() || !props.taskReady) {
      props.taskRetry();
      return;
    }
    retryTaskOpen(epicId, node.instanceId);
    if (props.retryDestination) return props.retryDestination();
    const relay =
      resource.kind === "graph"
        ? nextGraphHost(task.hostId, hostId, directory.data ?? [])
        : hostId;
    setAttempt({
      generation: nextOpeningGeneration(),
      start: performance.now(),
      relay,
    });
  };
  if (!client)
    return (
      <OpeningProgress
        key={start}
        startedAt={start}
        status="checking"
        kind={node.type}
        hasContent={false}
        retry={retry}
      />
    );
  const request = {
    epicId,
    windowId: task.windowId,
    paneId: node.instanceId,
    generation,
    hostId: hostId === POOL_HOST_ID ? null : hostId,
    home: grant.home,
    environmentId:
      hostId === task.hostId || grant.home.kind === "local"
        ? grant.environmentId
        : null,
    resource,
    preview: props.skipPreview ? null : (1 as const),
  };
  const key = JSON.stringify([task.generation, tileId, request]);
  return (
    <TileErrorBoundary
      key={key}
      instanceId={node.instanceId}
      resetKey={key}
      onReload={retry}
    >
      <OpeningSlot
        input={{
          node,
          epicId,
          viewTabId,
          tileId,
          isActive,
          request,
          client,
          task,
        }}
        startedAt={start}
        journey={props.journey}
        hostId={tabHostId(node, hostId)}
        prepare={prepareSelectedPane}
        render={SelectedPane}
        retry={retry}
      />
    </TileErrorBoundary>
  );
}
