/**
 * Timeline row → its source, opened in the epic.
 *
 * Two steps, always in this order: open (or focus) the owning agent's tile via
 * `openTile`, then - only for a GUI anchor - park a transcript jump the
 * chat tile picks up. The jump is parked rather than called because the target
 * tile may not be mounted yet at the moment of the click.
 *
 * WHAT EACH ORIGIN KIND DOES:
 *
 * - `gui_block` / `gui_message` → open the owning chat and scroll its
 *   transcript to the anchored block / delivered message.
 * - `tui_session` → open the chat the terminal agent became, no scroll: the
 *   session has no in-transcript anchor.
 * - `origin: null` → open the owning agent's tile, no scroll, NO ERROR. This is
 *   a common and legitimate shape (some rows carry no anchor at all), not a
 *   failure.
 *
 * The one case with nothing to do is a row whose agent this epic does not
 * project at all (a half-edge to an agent outside the epic): there is no tile
 * to open, so the row simply carries no jump affordance.
 */
import { useCallback, useMemo, useSyncExternalStore } from "react";
import { v4 as uuidv4 } from "uuid";
import { readHostDirectoryEntry } from "@traycer-clients/shared/host-client/host-connection-registry";
import { readHostRefusesEpicStore } from "@/hooks/chats/use-host-refuses-epic-store";
import { useEpicSessionHostId } from "@/hooks/epic/use-epic-session-host-id";
import { useEpicTileNavigation } from "@/hooks/epic/use-epic-tile-navigation";
import { tileIntent } from "@/lib/canvas/tile-open/intent";
import { tagTabsOpenedBeforeTheirCopy } from "@/lib/canvas/tile-open/tag-tabs-opened-before-copy";
import {
  cloudChatOpensLive,
  makeChatOpenTileRef,
} from "@/lib/chats/chat-open-tile-ref";
import { readChatOwnerPoolState } from "@/lib/chats/chat-owner-pool-state";
import { useHostDirectory } from "@/lib/host";
import type { HostDirectoryService } from "@/lib/host/host-directory-service";
import { UNKNOWN_HOST_PLACEHOLDER } from "@/lib/host/constants";
import { useRemoteSessionsPollReadiness } from "@/hooks/host/use-remote-sessions-poll-readiness";
import { dialableHostEndpointFor } from "@/lib/host/transport-key";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import {
  makeOpenableNodeRef,
  type EpicArtifactRef,
  type PublishedChatTileRef,
} from "@/stores/epics/canvas/types";
import {
  useChatTranscriptJumpStore,
  type ChatTranscriptJumpTarget,
} from "@/stores/chats/chat-transcript-jump-store";
import type { CommGraphEvent } from "@/lib/comm-graph/comm-graph-events";
import type { CommGraphAgentNode } from "@/lib/comm-graph/comm-graph-model";
import {
  commGraphJumpAgentId,
  commGraphJumpTarget,
  type CommGraphJumpTarget,
} from "@/lib/comm-graph/comm-graph-jump";

export interface CommGraphJump {
  /** Whether this event's owning host is currently reachable. */
  readonly canOpenAgentForEvent: (event: CommGraphEvent) => boolean;
  readonly canJump: (event: CommGraphEvent) => boolean;
  readonly jump: (event: CommGraphEvent) => void;
  /**
   * SENDER-side jump: open the sending chat scrolled to its own "Sent
   * message" card. No captured anchor exists for that side (origin refs are
   * receiver-side; the sender's block id never reaches the host), so the
   * target is resolved by the chat tile AT JUMP TIME from the block's
   * `agentMessageSend` enrichment - receiver + verbatim text, which both the
   * block and the comm-event row durably carry. Available only for message
   * rows whose sender is a projected GUI chat: a terminal sender has no
   * transcript to resolve against, and a notice was never "sent" by anyone.
   */
  readonly canJumpToSender: (event: CommGraphEvent) => boolean;
  readonly jumpToSender: (event: CommGraphEvent) => void;
  /**
   * Created-row jump: open the created agent scrolled to the START of its
   * transcript - the one deterministic landing a creation has (for an
   * A2A-created child, the first message IS its task). Available only when
   * the created agent is a projected GUI chat; a terminal child has no
   * transcript, so its endpoint degrades to a plain tile open.
   */
  readonly canJumpToCreated: (event: CommGraphEvent) => boolean;
  readonly jumpToCreated: (event: CommGraphEvent) => void;
  /**
   * Opens an agent's own tile - the detail panel's header affordance, and the
   * degrade for every endpoint with no anchor of its own. A notice row's IDLE
   * agent is deliberately only ever this: the broker OBSERVED it going quiet,
   * so nothing in its transcript is the notice, and its tail is whatever it
   * happens to be doing now rather than the row that was clicked.
   */
  readonly openAgent: (agent: CommGraphAgentNode) => void;
}

/**
 * The tab of an agent the app holds a record of finds the chat's owner in that
 * record. With only a card the tab is given the owner, or it could not show the
 * chat's copy in Traycer cloud while the chat's computer is away.
 *
 * A LEGACY chat record that predates `Chat.hostId` has no host to bind to. It
 * opens against the same placeholder the tile itself uses rather than borrowing
 * the app's active host - guessing would silently point the tab at whichever
 * host happened to be selected.
 */
function openableRefForAgent(
  agent: CommGraphAgentNode,
  task: {
    readonly epicId: string;
    readonly sessionHostId: string;
    readonly directory: HostDirectoryService;
  },
): EpicArtifactRef | PublishedChatTileRef {
  const { card, hostId } = agent;
  if (card !== undefined && hostId !== null) {
    return makeChatOpenTileRef({
      taskId: task.epicId,
      chatId: agent.id,
      name: agent.name,
      ownerHostId: hostId,
      ownerUserId: card.ownerUserId,
      ownerIsUnreachable: !cloudChatOpensLive(readHostDirectoryEntry(hostId)),
      ownerRefusesStore: readHostRefusesEpicStore(hostId, task.epicId),
      ownerPoolState: readChatOwnerPoolState(hostId, task.directory),
      sessionHostId: task.sessionHostId,
    });
  }
  return makeOpenableNodeRef({
    id: agent.id,
    instanceId: uuidv4(),
    type: agent.kind,
    name: agent.name,
    hostId: agent.hostId ?? UNKNOWN_HOST_PLACEHOLDER,
  });
}

/** The place in its chat a target names, or `null` for the chat as it opens. */
function placeOfTarget(
  target: CommGraphJumpTarget,
): ChatTranscriptJumpTarget | null {
  switch (target.kind) {
    case "chat-block":
      return { kind: "block", blockId: target.blockId };
    case "chat-message":
      return { kind: "message", messageId: target.messageId };
    case "agent":
      return null;
  }
}

export function useCommGraphJump(
  epicId: string,
  agents: ReadonlyArray<CommGraphAgentNode>,
  events: ReadonlyArray<CommGraphEvent>,
): CommGraphJump {
  const { openTile } = useEpicTileNavigation();
  const directory = useHostDirectory();
  const sessionHostId = useEpicSessionHostId() ?? UNKNOWN_HOST_PLACEHOLDER;
  const requestJump = useChatTranscriptJumpStore((s) => s.requestJump);

  const agentById = useMemo(
    () => new Map(agents.map((agent) => [agent.id, agent])),
    [agents],
  );
  const subscribeToDirectory = useCallback(
    (listener: () => void) => {
      const subscription = directory.onChange(listener);
      return () => subscription.dispose();
    },
    [directory],
  );
  const relevantHostIds = useMemo(() => {
    const hostIds = new Set(events.map((event) => event.hostId));
    // It serves the copy a chat can open as.
    hostIds.add(sessionHostId);
    for (const agent of agents) {
      if (agent.hostId !== null) hostIds.add(agent.hostId);
    }
    return Array.from(hostIds).sort();
  }, [agents, events, sessionHostId]);
  // Dialability now depends on the pull-only session cache, so the directory
  // subscription alone cannot see a session dying or appearing under an
  // `offline` origin. This second subscription re-renders on a
  // readiness flip; the snapshot read below then re-runs with the new answer,
  // so jump affordances follow the route's real state instead of freezing at
  // whatever was true on the last directory emit.
  const hasReadySessionFor = useRemoteSessionsPollReadiness(relevantHostIds);
  // The ids whose origin host is dialable right now, as a string stamp:
  // `useSyncExternalStore` compares by value, and the callbacks below read the
  // set derived FROM this returned stamp, so their identity changes exactly
  // when some host's dialability does.
  const getAvailableHostStamp = useCallback(() => {
    return relevantHostIds
      .filter(
        (hostId) =>
          dialableHostEndpointFor(
            directory.findById(hostId),
            hasReadySessionFor(hostId),
          ) !== null,
      )
      .join("\n");
  }, [directory, hasReadySessionFor, relevantHostIds]);
  const availableHostStamp = useSyncExternalStore(
    subscribeToDirectory,
    getAvailableHostStamp,
    () => "",
  );
  const availableHostIds = useMemo(
    () => new Set(availableHostStamp.split("\n")),
    [availableHostStamp],
  );
  const isOriginAvailable = useCallback(
    (event: CommGraphEvent): boolean => availableHostIds.has(event.hostId),
    [availableHostIds],
  );

  const tabRefOf = useCallback(
    (agent: CommGraphAgentNode) =>
      openableRefForAgent(agent, { epicId, sessionHostId, directory }),
    [directory, epicId, sessionHostId],
  );
  /**
   * Whether an agent's tab can be sent to a place in its chat. A tab reads its
   * jumps under its own computer, which need not be the one a message came
   * from: the chat can have moved since, or open as its copy.
   */
  const canScrollTabOf = useCallback(
    (agentId: string): boolean => {
      const agent = agentById.get(agentId);
      return (
        agent !== undefined && availableHostIds.has(tabRefOf(agent).hostId)
      );
    },
    [agentById, availableHostIds, tabRefOf],
  );

  /** Opens an agent, and with a `place` sends its tab there. */
  const openAgentAt = useCallback(
    (
      agent: CommGraphAgentNode,
      place: ChatTranscriptJumpTarget | null,
    ): void => {
      const node = tabRefOf(agent);
      const tabId = useEpicCanvasStore.getState().resolveTabIdForEpic(epicId);
      if (tabId !== null) tagTabsOpenedBeforeTheirCopy(epicId, tabId, node);
      // Every open here is a deliberate action, never a raw click gesture.
      openTile(tileIntent(node, { epicId }, "explicit", "direct_ui"), "user");
      if (place === null || !availableHostIds.has(node.hostId)) return;
      requestJump(node.hostId, agent.id, place);
    },
    [availableHostIds, epicId, openTile, requestJump, tabRefOf],
  );

  const openAgent = useCallback(
    (agent: CommGraphAgentNode): void => openAgentAt(agent, null),
    [openAgentAt],
  );

  const canJump = useCallback(
    (event: CommGraphEvent): boolean => {
      const target = commGraphJumpTarget(event);
      return target !== null && canScrollTabOf(commGraphJumpAgentId(target));
    },
    [canScrollTabOf],
  );

  const jump = useCallback(
    (event: CommGraphEvent): void => {
      const target = commGraphJumpTarget(event);
      if (target === null) return;
      const agent = agentById.get(commGraphJumpAgentId(target));
      if (agent === undefined) return;
      openAgentAt(agent, placeOfTarget(target));
    },
    [agentById, openAgentAt],
  );

  const canJumpToSender = useCallback(
    (event: CommGraphEvent): boolean => {
      if (event.kind !== "a2a_message") return false;
      if (event.senderAgentId === null || event.receiverAgentId === null) {
        return false;
      }
      if (event.messageText === null) return false;
      return canScrollTabOf(event.senderAgentId);
    },
    [canScrollTabOf],
  );

  const jumpToSender = useCallback(
    (event: CommGraphEvent): void => {
      if (
        event.kind !== "a2a_message" ||
        event.senderAgentId === null ||
        event.receiverAgentId === null ||
        event.messageText === null
      ) {
        return;
      }
      const sender = agentById.get(event.senderAgentId);
      if (sender === undefined) return;
      openAgentAt(sender, {
        kind: "sent-message",
        receiverAgentId: event.receiverAgentId,
        messageText: event.messageText,
        timestamp: event.timestamp,
      });
    },
    [agentById, openAgentAt],
  );

  const canJumpToCreated = useCallback(
    (event: CommGraphEvent): boolean => {
      if (event.kind !== "agent_created") return false;
      if (event.receiverAgentId === null) return false;
      return canScrollTabOf(event.receiverAgentId);
    },
    [canScrollTabOf],
  );

  const jumpToCreated = useCallback(
    (event: CommGraphEvent): void => {
      if (event.kind !== "agent_created" || event.receiverAgentId === null) {
        return;
      }
      const created = agentById.get(event.receiverAgentId);
      if (created === undefined) return;
      openAgentAt(created, { kind: "first-message" });
    },
    [agentById, openAgentAt],
  );

  return {
    canOpenAgentForEvent: isOriginAvailable,
    canJump,
    jump,
    canJumpToSender,
    jumpToSender,
    canJumpToCreated,
    jumpToCreated,
    openAgent,
  };
}
