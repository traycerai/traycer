import type {
  ReferencedAgent,
  ResolveAgentReferenceResponse,
} from "@traycer/protocol/host/agent/reference";
import {
  CHAT_SUBSCRIBE_OPEN_EXPECTATION_MINOR,
  type ChatOpenExpectation,
} from "@traycer/protocol/host/agent/gui/subscribe";
import type { SchemaVersion } from "@traycer/protocol/framework/versioned-stream-rpc";
import type { OpenEpicState } from "@/stores/epics/open-epic/store";

/** The notice for a click whose agent changed since the chip was drawn, or collides. */
export const AGENT_NOT_IDENTIFIED_NOTICE = "This agent could not be identified";

/** The notice for a click that could not be checked: nothing is known to have changed. */
export const AGENT_NOT_CHECKED_NOTICE = "Couldn't check this agent";

/**
 * Whether two answers name the same agent at the same address. Identity
 * (task, owner, chat) and host are always compared. The public id only when
 * both carry one, letter for letter on the stored spelling. The title never
 * counts.
 */
export function sameAgentAddress(
  shown: ReferencedAgent,
  now: ReferencedAgent,
): boolean {
  return (
    shown.identity.taskId === now.identity.taskId &&
    shown.identity.chatId === now.identity.chatId &&
    shown.identity.ownerUserId === now.identity.ownerUserId &&
    shown.ownerHostId === now.ownerHostId &&
    (shown.publicId === null ||
      now.publicId === null ||
      shown.publicId === now.publicId)
  );
}

/**
 * What the open task's own records hold under a chat id: nothing, a record of
 * another kind (a terminal agent or an artifact), or a chat with its owner and
 * the host it is served from. Flat, so a store selector can return it.
 */
export type ListedAgentRecord =
  | { readonly kind: "absent" }
  | { readonly kind: "other-kind" }
  | {
      readonly kind: "chat";
      readonly userId: string | null;
      readonly hostId: string;
    };

/** `fallbackHostId` is the host a chat without its own `hostId` is served from. */
export function listedAgentRecord(
  state: OpenEpicState,
  chatId: string,
  fallbackHostId: string,
): ListedAgentRecord {
  if (
    Object.hasOwn(state.tuiAgents.byId, chatId) ||
    Object.hasOwn(state.artifacts.byId, chatId)
  ) {
    return { kind: "other-kind" };
  }
  if (!Object.hasOwn(state.chats.byId, chatId)) return { kind: "absent" };
  const chat = state.chats.byId[chatId];
  return {
    kind: "chat",
    userId: chat.userId,
    hostId: chat.hostId ?? fallbackHostId,
  };
}

/** The open task, as an open by address reads it. */
export interface OpenTaskView {
  readonly epicId: string;
  readonly listedFor: (chatId: string) => ListedAgentRecord;
  /** Whether a chat tile at this chat id and bound host is open in the task. */
  readonly hasOpenChatTile: (chatId: string, hostId: string) => boolean;
}

export type AgentOpenVerdict =
  | {
      /** Open the chat in the open task, stating the expectation. */
      readonly kind: "open-here";
      readonly agent: ReferencedAgent;
      /**
       * `null` when the task lists this very agent and its tile is already
       * open: that tile is focused as it is. Filing an expectation would
       * re-key its session and resubscribe a tile that is working.
       */
      readonly expected: ChatOpenExpectation | null;
    }
  | {
      /** The agent is in another task: open it there, where it is asked again. */
      readonly kind: "open-elsewhere";
      readonly agent: ReferencedAgent;
      /**
       * The agent's public id, which the destination asks about. Never the
       * typed text: that may have named the agent by a storage id, which
       * elsewhere can be someone else's.
       */
      readonly publicId: string;
    }
  | { readonly kind: "not-identified" }
  | { readonly kind: "not-checked" };

/**
 * Whether a chat agent the method answered may be opened by address, and how.
 * Shared by the chip's click and by the task a click navigated to, which asks
 * again on arrival.
 *
 * - An answer without a public id opens only when the open task's own list
 *   holds the same agent at the whole address (task, owner, chat id, host).
 *   Internal ids are copied between tasks, so chat id and host alone are not
 *   enough. Any other answer without a public id is not checked.
 * - The collision rule: tiles and sessions are keyed by the bare chat id, so a
 *   record of the open task with that id under another owner or host, or of
 *   another kind, refuses (not identified).
 * - The task's own list holds this very agent and its tile is open: the tile
 *   is focused as it is, with no expectation (see `open-here`).
 * - A serving host whose `chat.subscribe` line is known and older than the
 *   expectation's is not checked. Unknown is decided where the tile sends.
 */
export function decideAgentOpen(input: {
  readonly agent: ReferencedAgent;
  readonly openTask: OpenTaskView | null;
  readonly servingChatSubscribeVersion: SchemaVersion | null;
}): AgentOpenVerdict {
  const { agent, openTask } = input;
  if (openTask === null || openTask.epicId !== agent.identity.taskId) {
    // Asked again where it opens, against that task's list. An agent with no
    // public id cannot be asked there.
    return agent.publicId !== null
      ? { kind: "open-elsewhere", agent, publicId: agent.publicId }
      : { kind: "not-checked" };
  }
  return decideOpenHere(agent, openTask, input.servingChatSubscribeVersion);
}

/** {@link decideAgentOpen} for an agent of the open task. */
function decideOpenHere(
  agent: ReferencedAgent,
  here: OpenTaskView,
  servingChatSubscribeVersion: SchemaVersion | null,
): AgentOpenVerdict {
  const listed = listedAgentMatch(here.listedFor(agent.identity.chatId), agent);
  if (listed === "collides") return { kind: "not-identified" };
  // Owner-only is the app's guarantee, not the host's: only an answer listed
  // at the whole address opens without a public id.
  if (agent.publicId === null && listed !== "same") {
    return { kind: "not-checked" };
  }
  if (
    listed === "same" &&
    here.hasOpenChatTile(agent.identity.chatId, agent.ownerHostId)
  ) {
    return { kind: "open-here", agent, expected: null };
  }
  if (lineBelowExpectation(servingChatSubscribeVersion)) {
    return { kind: "not-checked" };
  }
  return {
    kind: "open-here",
    agent,
    expected: {
      ownerUserId: agent.identity.ownerUserId,
      publicId: agent.publicId,
    },
  };
}

/**
 * What a click on a located chat chip does, from the answer the chip was drawn
 * with and the answer asked again at click time (`null` when it could not be
 * asked). The re-ask misses or names a different address: not identified.
 * Otherwise {@link decideAgentOpen}.
 */
export function decideLocatedAgentClick(input: {
  readonly shown: ReferencedAgent;
  readonly now: ResolveAgentReferenceResponse | null;
  readonly openTask: OpenTaskView | null;
  readonly servingChatSubscribeVersion: SchemaVersion | null;
}): AgentOpenVerdict {
  if (input.now === null) return { kind: "not-checked" };
  const answer = input.now.result;
  if (answer.match !== "agent") return { kind: "not-identified" };
  if (!sameAgentAddress(input.shown, answer.agent)) {
    return { kind: "not-identified" };
  }
  return decideAgentOpen({
    agent: answer.agent,
    openTask: input.openTask,
    servingChatSubscribeVersion: input.servingChatSubscribeVersion,
  });
}

/**
 * How the open task's record relates to the agent: none holds its chat id,
 * the viewer's list holds this very agent, or a record collides with it.
 */
function listedAgentMatch(
  listed: ListedAgentRecord,
  agent: ReferencedAgent,
): "absent" | "same" | "collides" {
  switch (listed.kind) {
    case "absent":
      return "absent";
    case "other-kind":
      return "collides";
    case "chat":
      return listed.userId === agent.identity.ownerUserId &&
        listed.hostId === agent.ownerHostId
        ? "same"
        : "collides";
  }
}

function lineBelowExpectation(version: SchemaVersion | null): boolean {
  return (
    version !== null &&
    version.major === 1 &&
    version.minor < CHAT_SUBSCRIBE_OPEN_EXPECTATION_MINOR
  );
}
