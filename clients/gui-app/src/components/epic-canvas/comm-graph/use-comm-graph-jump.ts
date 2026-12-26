/**
 * Timeline row → its source, opened in the epic.
 *
 * Two steps, always in this order: open (or focus) the owning agent's tile,
 * then - only for a GUI anchor - park a transcript jump for that one tile. The
 * jump is parked rather than called because the tile may not be mounted yet at
 * the moment of the click. A copy shown inside the chat's own tab has no id the
 * opener knows, so that jump goes to the chat on the copy's computer. An open
 * that gives no tile parks nothing: the jump would wait for a visit the person
 * never asked for.
 *
 * Each end of a row is decided by where its own agent opens. The computer a
 * message came from has no say: the chat can have moved off it since.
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
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { useEpicSessionHostId } from "@/hooks/epic/use-epic-session-host-id";
import { useEpicTileNavigation } from "@/hooks/epic/use-epic-tile-navigation";
import { tileIntent } from "@/lib/canvas/tile-open/intent";
import { tagTabsOpenedBeforeTheirCopy } from "@/lib/canvas/tile-open/tag-tabs-opened-before-copy";
import { useHostDirectory } from "@/lib/host";
import { UNKNOWN_HOST_PLACEHOLDER } from "@/lib/host/constants";
import { useRemoteSessionsPollReadiness } from "@/hooks/host/use-remote-sessions-poll-readiness";
import {
  dialableHostEndpoint,
  dialableHostEndpointFor,
} from "@/lib/host/transport-key";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import {
  useChatTranscriptJumpStore,
  type ChatTranscriptJumpTarget,
} from "@/stores/chats/chat-transcript-jump-store";
import {
  commGraphAgentAt,
  type CommGraphEnd,
  type CommGraphEvent,
} from "@/lib/comm-graph/comm-graph-events";
import type { CommGraphAgentNode } from "@/lib/comm-graph/comm-graph-model";
import {
  commGraphJumpAgentId,
  commGraphJumpTarget,
  type CommGraphJumpTarget,
} from "@/lib/comm-graph/comm-graph-jump";
import {
  chatPlaceOf,
  openableRefForAgent,
  useReadingHosts,
  type CommGraphRouteTask,
} from "./comm-graph-chat-route";

export interface CommGraphJump {
  /** Whether the agent at `end` opens somewhere that can show its chat now. */
  readonly canOpenAgentForEvent: (
    event: CommGraphEvent,
    end: CommGraphEnd,
  ) => boolean;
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
): CommGraphJump {
  const { openTileReportingPlacement } = useEpicTileNavigation();
  const directory = useHostDirectory();
  const session = useMaybeOpenEpicHandle();
  const sessionHostId = useEpicSessionHostId() ?? UNKNOWN_HOST_PLACEHOLDER;
  const requestTileJump = useChatTranscriptJumpStore((s) => s.requestTileJump);
  const requestJump = useChatTranscriptJumpStore((s) => s.requestJump);
  const task = useMemo<CommGraphRouteTask>(
    () => ({ epicId, sessionHostId, directory, session }),
    [directory, epicId, session, sessionHostId],
  );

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
    // These two serve the copies.
    const hostIds = new Set([sessionHostId, POOL_HOST_ID]);
    for (const agent of agents) {
      if (agent.hostId !== null) hostIds.add(agent.hostId);
    }
    return Array.from(hostIds).sort();
  }, [agents, sessionHostId]);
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

  const readingHostOf = useReadingHosts(relevantHostIds, task);

  const canOpenAgentForEvent = useCallback(
    (event: CommGraphEvent, end: CommGraphEnd): boolean => {
      const agentId = commGraphAgentAt(event, end);
      const agent = agentId === null ? undefined : agentById.get(agentId);
      if (agent === undefined) return false;
      // The task's own computer shows a chat that names none.
      return availableHostIds.has(readingHostOf(agent) ?? sessionHostId);
    },
    [agentById, availableHostIds, readingHostOf, sessionHostId],
  );
  /** Whether an agent's tab can be sent to a place in its chat. */
  const canScrollTabOf = useCallback(
    (agent: CommGraphAgentNode | undefined): boolean => {
      if (agent === undefined) return false;
      const readingHostId = readingHostOf(agent);
      return readingHostId !== null && availableHostIds.has(readingHostId);
    },
    [availableHostIds, readingHostOf],
  );

  /** Opens an agent, and with a `place` sends the tab it opened there. */
  const openAgentAt = useCallback(
    (
      agent: CommGraphAgentNode,
      place: ChatTranscriptJumpTarget | null,
    ): void => {
      const node = openableRefForAgent(agent, task);
      const tabId = useEpicCanvasStore.getState().resolveTabIdForEpic(epicId);
      if (tabId !== null) tagTabsOpenedBeforeTheirCopy(epicId, tabId, node);
      // Every open here is a deliberate action, never a raw click gesture.
      const { placement } = openTileReportingPlacement(
        tileIntent(node, { epicId }, "explicit", "direct_ui"),
        "user",
      );
      const at = chatPlaceOf(agent, task);
      if (
        place === null ||
        at === null ||
        dialableHostEndpoint(directory.findById(at.readingHostId)) === null
      ) {
        return;
      }
      if (
        placement.kind !== "created" &&
        placement.kind !== "focused-existing"
      ) {
        return;
      }
      // A chat's own tab shows a copy as a tile inside it, with an id of its own.
      if (node.type === "chat" && at.copyOf !== null) {
        requestJump(at.hostId, agent.id, place);
        return;
      }
      requestTileJump(node.hostId, agent.id, placement.instanceId, place);
    },
    [
      directory,
      epicId,
      openTileReportingPlacement,
      requestJump,
      requestTileJump,
      task,
    ],
  );

  const openAgent = useCallback(
    (agent: CommGraphAgentNode): void => openAgentAt(agent, null),
    [openAgentAt],
  );

  const canJump = useCallback(
    (event: CommGraphEvent): boolean => {
      const target = commGraphJumpTarget(event);
      return (
        target !== null &&
        canScrollTabOf(agentById.get(commGraphJumpAgentId(target)))
      );
    },
    [agentById, canScrollTabOf],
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
      return canScrollTabOf(agentById.get(event.senderAgentId));
    },
    [agentById, canScrollTabOf],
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
      return canScrollTabOf(agentById.get(event.receiverAgentId));
    },
    [agentById, canScrollTabOf],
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
    canOpenAgentForEvent,
    canJump,
    jump,
    canJumpToSender,
    jumpToSender,
    canJumpToCreated,
    jumpToCreated,
    openAgent,
  };
}
