import type {
  ChatProjection,
  ChatsSlice,
} from "@/stores/epics/open-epic/types";
import { peerSenderTitle } from "@traycer/protocol/agent/agent-sender-reservation";
import type {
  AgentMessagePeer,
  AgentMessagePeerOrigin,
} from "@traycer/protocol/host/agent/message-peer";
import { useMemo } from "react";
import type { ComputerClient } from "../../client";
import { sameFields } from "../remember";
import {
  agentLookups,
  type AgentAnswer,
  type AgentQuestion,
} from "./agent-lookup";
import { createPlane, type Readable } from "./plane";
import { homeOf, linkOf } from "./rpc";
import { openTask, openTaskNow, watchOpenTask } from "./task";
import { useReadable } from "./use-readable";

/** The shortest start of an id that a computer takes for the whole of it. */
const SHORTEST_PREFIX = 4;

function agentAt(chats: ChatsSlice, id: string): ChatProjection | null {
  return Object.hasOwn(chats.byId, id) ? chats.byId[id] : null;
}

/** The chat with this id, else the only one whose id starts with it. */
export function agentNamed(
  chats: ChatsSlice,
  reference: string,
): ChatProjection | null {
  const exact = agentAt(chats, reference);
  if (exact !== null || reference.length < SHORTEST_PREFIX) return exact;
  const [match, ...others] = chats.allIds.filter((id) =>
    id.startsWith(reference),
  );
  return match === undefined || others.length > 0
    ? null
    : agentAt(chats, match);
}

const words = (title: string | null | undefined): string | null =>
  title?.trim() ? title : null;

function createAgent(
  computer: ComputerClient,
  question: AgentQuestion,
): Readable<AgentMessagePeer | null> {
  const { taskId, agentId, origin } = question;
  const { hostId } = linkOf(homeOf(computer));
  const task = openTask(computer, taskId);
  const ask = agentLookups(computer);
  const conversation = ask({ ...question, origin: null });
  // A forked chat has no messages of its own with the agent. The message it
  // kept from the original chat still names one.
  const inherited = origin === null ? null : ask(question);

  const answered = (): AgentMessagePeer | null =>
    conversation.get().peer ?? inherited?.get().peer ?? null;

  function read(): AgentMessagePeer | null {
    const local = agentNamed(task.get().census.chats, agentId);
    // Only a computer that cannot be asked leaves a short id to be guessed.
    if (local !== null && (local.id === agentId || conversation.get().unserved))
      return {
        epicId: taskId,
        agentId: local.id,
        hostId: local.hostId ?? hostId,
        title: peerSenderTitle(words(local.title)),
        surface: "gui",
        bot: null,
      };
    const peer = answered();
    if (peer === null) return null;
    const chats = openTaskNow(computer, peer.epicId)?.census.chats;
    const now =
      peer.bot === null
        ? chats && agentAt(chats, peer.agentId)?.title
        : peer.bot.title;
    return { ...peer, title: peerSenderTitle(words(now) ?? peer.title) };
  }

  return createPlane<AgentMessagePeer | null>(read(), (plane) => {
    const asked = new Map<Readable<AgentAnswer>, () => void>();
    let otherTask: (() => void) | null = null;

    function want(lookup: Readable<AgentAnswer>, wanted: boolean): void {
      const stop = asked.get(lookup);
      if (wanted && stop === undefined)
        asked.set(lookup, lookup.subscribe(update));
      else if (!wanted && stop !== undefined) {
        asked.delete(lookup);
        stop();
      }
    }

    function update(): void {
      const { census, status } = task.get();
      const unknown =
        status !== "loading" && agentAt(census.chats, agentId) === null;
      want(conversation, unknown);
      if (inherited !== null)
        want(inherited, unknown && conversation.get().peer === null);
      const peer = answered();
      if (peer !== null && peer.epicId !== taskId)
        otherTask ??= watchOpenTask(computer, peer.epicId, update);
      const last = plane.get();
      const next = read();
      if (last === null || next === null || !sameFields(last, next))
        plane.set(next);
    }

    const stopTask = task.subscribe(update);
    update();
    return () => {
      stopTask();
      otherTask?.();
      for (const stop of asked.values()) stop();
    };
  });
}

const NOBODY: Readable<null> = {
  get: () => null,
  subscribe: () => () => undefined,
};

/**
 * The agent a message in this chat was sent to or came from, wherever it is
 * now. `agentId` may be the start of an id. Null while it is unknown.
 * `origin` names the message, which finds the agent in a forked chat.
 */
export function useAgent({
  computer,
  taskId,
  chatId,
  agentId,
  origin,
}: {
  readonly computer: ComputerClient;
  readonly taskId: string;
  readonly chatId: string;
  readonly agentId: string | null;
  readonly origin: AgentMessagePeerOrigin | null;
}): AgentMessagePeer | null {
  const direction = origin?.direction;
  const messageId = origin?.messageId;
  return useReadable<AgentMessagePeer | null>(
    useMemo(
      () =>
        agentId === null || computer.remote === null
          ? NOBODY
          : createAgent(computer, {
              taskId,
              chatId,
              agentId,
              origin:
                direction === undefined || messageId === undefined
                  ? null
                  : { direction, messageId },
            }),
      [agentId, chatId, computer, direction, messageId, taskId],
    ),
  );
}
