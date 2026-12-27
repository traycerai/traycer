/**
 * Timeline row → its source, opened in the epic.
 *
 * Two steps, always in this order: open (or focus) the owning agent's tile,
 * then - only for a GUI anchor - park a transcript jump for that one tile. The
 * jump is parked rather than called because the tile may not be mounted yet at
 * the moment of the click. An open that gives no tile parks nothing: the jump
 * would wait for a visit the person never asked for.
 *
 * Where a chat opens is not decided here: it opens as its row in the task panel
 * does. Whether its computer can be reached is no condition of the link either:
 * the history names many chats whose computers are away, and the tile that opens
 * says what it can show of one.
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
 * The one case with nothing to do is a row whose agent the task holds no record
 * of (one known only by its card, or a half-edge to an agent outside the epic):
 * the row simply carries no jump affordance.
 */
import { useCallback, useMemo } from "react";
import { chatRow } from "@/components/task-bots/chat-rows";
import { useEpicSessionHostId } from "@/hooks/epic/use-epic-session-host-id";
import { useEpicTileNavigation } from "@/hooks/epic/use-epic-tile-navigation";
import { taskChatTileRef } from "@/lib/bots-in-tasks/open-task-pane";
import { tileIntent } from "@/lib/canvas/tile-open/intent";
import { readChatOpenExpectation } from "@/lib/chats/chat-open-expectations";
import {
  knownChatPublicId,
  publicIdOfHeldChat,
} from "@/lib/chats/held-chat-public-id";
import { readChatTileSurfaceOwner } from "@/lib/chats/chat-tile-surface-owner";
import { UNKNOWN_HOST_PLACEHOLDER } from "@/lib/host/constants";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import {
  useChatTranscriptJumpStore,
  type ChatTranscriptJumpTarget,
} from "@/stores/chats/chat-transcript-jump-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import type { CommGraphEvent } from "@/lib/comm-graph/comm-graph-events";
import type { CommGraphAgentNode } from "@/lib/comm-graph/comm-graph-model";
import {
  commGraphJumpAgentId,
  commGraphJumpTarget,
  type CommGraphJumpTarget,
} from "@/lib/comm-graph/comm-graph-jump";

/** What opens the agent of an id, or `null` for one that has no link. */
export type CommGraphAgentOpener = (agentId: string) => (() => void) | null;

export interface CommGraphJump {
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
   *
   * Every drawn row asks it for both its ends on each render, so it looks the
   * agent up and never searches the list.
   */
  readonly openerOf: CommGraphAgentOpener;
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

/**
 * Whether anything says a live chat tab of the task is another person's: the
 * chat it shows, the owner it names, or the one its open waits for. One is
 * enough, whatever the others say: a tab that names one person and shows
 * another's chat can change to the other's while a jump waits in it.
 */
function mayBeAnotherOwnersTab(
  epicId: string,
  instanceId: string,
  ownerUserId: string,
): boolean {
  const { canvasByTabId, resolveTabIdForEpic } = useEpicCanvasStore.getState();
  const tabId = resolveTabIdForEpic(epicId);
  if (tabId === null) return false;
  const tile = canvasByTabId[tabId]?.tilesByInstanceId[instanceId];
  if (tile?.type !== "chat") return false;
  const named = tile.ownerUserId;
  const address = { epicId, chatId: tile.id, hostId: tile.hostId };
  return [
    readChatTileSurfaceOwner({ ...address, instanceId, ownerUserId: named }),
    named ?? null,
    readChatOpenExpectation(address)?.expected.ownerUserId ?? null,
  ].some((owner) => owner !== null && owner !== ownerUserId);
}

export function useCommGraphJump(
  epicId: string,
  agents: ReadonlyArray<CommGraphAgentNode>,
): CommGraphJump {
  const { openTileReportingPlacement } = useEpicTileNavigation();
  const session = useMaybeOpenEpicHandle();
  const sessionHostId = useEpicSessionHostId() ?? UNKNOWN_HOST_PLACEHOLDER;
  const requestTileJump = useChatTranscriptJumpStore((s) => s.requestTileJump);

  const recordedById = useMemo(
    () =>
      new Map(
        agents
          .filter((agent) => agent.card === undefined)
          .map((agent) => [agent.id, agent]),
      ),
    [agents],
  );

  /** Opens an agent, and with a `place` sends the tab it opened there. */
  const openAgentAt = useCallback(
    (
      agent: CommGraphAgentNode,
      place: ChatTranscriptJumpTarget | null,
    ): void => {
      const state = session?.store.getState();
      const ownerUserId =
        chatRow(state?.chats.byId ?? {}, agent.id)?.userId ?? null;
      const address = {
        taskId: epicId,
        chatId: agent.id,
        ownerHostId: agent.hostId,
        ownerUserId,
      };
      const node = taskChatTileRef({
        ...address,
        // Before a tab is looked for: without one, a copy of the chat matches.
        publicId:
          publicIdOfHeldChat(address, state?.chatRecordRefs) ??
          knownChatPublicId(address),
        name: agent.name,
        sessionHostId,
      });
      // Every open here is a deliberate action, never a raw click gesture.
      const { placement } = openTileReportingPlacement(
        tileIntent(node, { epicId }, "explicit", "direct_ui"),
        "user",
      );
      if (
        place === null ||
        (placement.kind !== "created" && placement.kind !== "focused-existing")
      ) {
        return;
      }
      // People's chats can share an id on one computer, and a chat that names
      // no owner opens on any tab there. Another person's tab is not moved.
      if (
        ownerUserId !== null &&
        mayBeAnotherOwnersTab(epicId, placement.instanceId, ownerUserId)
      ) {
        return;
      }
      requestTileJump(node.hostId, agent.id, placement.instanceId, place);
    },
    [
      epicId,
      openTileReportingPlacement,
      requestTileJump,
      session,
      sessionHostId,
    ],
  );

  const openerOf = useCallback(
    (agentId: string) => {
      const agent = recordedById.get(agentId);
      return agent === undefined ? null : () => openAgentAt(agent, null);
    },
    [recordedById, openAgentAt],
  );

  const canJump = useCallback(
    (event: CommGraphEvent): boolean => {
      const target = commGraphJumpTarget(event);
      return target !== null && recordedById.has(commGraphJumpAgentId(target));
    },
    [recordedById],
  );

  const jump = useCallback(
    (event: CommGraphEvent): void => {
      const target = commGraphJumpTarget(event);
      if (target === null) return;
      const agent = recordedById.get(commGraphJumpAgentId(target));
      if (agent === undefined) return;
      openAgentAt(agent, placeOfTarget(target));
    },
    [recordedById, openAgentAt],
  );

  const canJumpToSender = useCallback(
    (event: CommGraphEvent): boolean => {
      if (event.kind !== "a2a_message") return false;
      if (event.senderAgentId === null || event.receiverAgentId === null) {
        return false;
      }
      if (event.messageText === null) return false;
      return recordedById.has(event.senderAgentId);
    },
    [recordedById],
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
      const sender = recordedById.get(event.senderAgentId);
      if (sender === undefined) return;
      openAgentAt(sender, {
        kind: "sent-message",
        receiverAgentId: event.receiverAgentId,
        messageText: event.messageText,
        timestamp: event.timestamp,
      });
    },
    [recordedById, openAgentAt],
  );

  const canJumpToCreated = useCallback(
    (event: CommGraphEvent): boolean => {
      if (event.kind !== "agent_created") return false;
      if (event.receiverAgentId === null) return false;
      return recordedById.has(event.receiverAgentId);
    },
    [recordedById],
  );

  const jumpToCreated = useCallback(
    (event: CommGraphEvent): void => {
      if (event.kind !== "agent_created" || event.receiverAgentId === null) {
        return;
      }
      const created = recordedById.get(event.receiverAgentId);
      if (created === undefined) return;
      openAgentAt(created, { kind: "first-message" });
    },
    [recordedById, openAgentAt],
  );

  return {
    canJump,
    jump,
    canJumpToSender,
    jumpToSender,
    canJumpToCreated,
    jumpToCreated,
    openerOf,
  };
}
