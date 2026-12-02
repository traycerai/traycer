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
 * What drew a chip: the open task's own list, or the host answering a complete
 * id the list did not hold. Only a chip the list drew may open on the owner
 * alone, or with no host to check against.
 */
export type AgentChipSource = "list" | "host";

/**
 * Whether two answers name the same agent at the same address: task, owner,
 * chat and host. The public id and the title are not part of the address.
 */
export function sameAgentAddress(
  shown: ReferencedAgent,
  now: ReferencedAgent,
): boolean {
  return (
    shown.identity.taskId === now.identity.taskId &&
    shown.identity.chatId === now.identity.chatId &&
    shown.identity.ownerUserId === now.identity.ownerUserId &&
    shown.ownerHostId === now.ownerHostId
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
      /** Open the chat in the open task. */
      readonly kind: "open-here";
      readonly agent: ReferencedAgent;
      /**
       * What the tile tells the serving host. `null` opens with no
       * expectation: a listed agent whose tile is already open is focused as
       * it is, and an open the app's old lookup stands on (no host to check
       * against, or a serving host too old to read one) is not pinned.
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

const NOT_IDENTIFIED: AgentOpenVerdict = { kind: "not-identified" };
const NOT_CHECKED: AgentOpenVerdict = { kind: "not-checked" };

/**
 * Whether an agent the host answered may be opened by address, and how.
 * Shared by a chip's click, after its re-check, and by the task a click
 * navigated to, which asks on arrival (`source: "host"`).
 *
 * - The collision rule: tiles and sessions are keyed by the bare chat id, so a
 *   record of the open task with that id under another owner or host, or of
 *   another kind, refuses (not identified).
 * - An answer without a public id opens on the owner alone only for a chip
 *   the list drew, of a chat the list holds at the whole address. That cannot
 *   tell a same-owner recreation of the chat under the same storage id; it is
 *   the one open that is not exact.
 * - The task's own list holds this very agent and its tile is open: the tile
 *   is focused as it is, with no expectation.
 * - A serving host whose `chat.subscribe` line is known and older than the
 *   expectation's would drop it unread. There the chip opens unpinned only
 *   when the list drew it and the app's old lookup names this same chat
 *   (`legacyWinner`); otherwise it is not checked.
 */
export function decideAgentOpen(input: {
  readonly agent: ReferencedAgent;
  readonly source: AgentChipSource;
  readonly legacyWinner: boolean;
  readonly openTask: OpenTaskView | null;
  readonly servingChatSubscribeVersion: SchemaVersion | null;
}): AgentOpenVerdict {
  const { agent, openTask } = input;
  if (openTask === null || openTask.epicId !== agent.identity.taskId) {
    // Asked again where it opens, against that task's list. An agent with no
    // public id cannot be asked there.
    return agent.publicId === null
      ? NOT_CHECKED
      : { kind: "open-elsewhere", agent, publicId: agent.publicId };
  }
  const listed = listedAgentMatch(
    openTask.listedFor(agent.identity.chatId),
    agent,
  );
  if (listed === "collides") return NOT_IDENTIFIED;
  if (
    agent.publicId === null &&
    (input.source === "host" || listed !== "same")
  ) {
    return NOT_CHECKED;
  }
  if (
    listed === "same" &&
    openTask.hasOpenChatTile(agent.identity.chatId, agent.ownerHostId)
  ) {
    return { kind: "open-here", agent, expected: null };
  }
  if (lineBelowExpectation(input.servingChatSubscribeVersion)) {
    return input.source === "list" && input.legacyWinner
      ? { kind: "open-here", agent, expected: null }
      : NOT_CHECKED;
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
 * What a click on a chip does once the host was asked again (`now`; `null`
 * when the re-check could not answer: the method's own could-not-check, a
 * timeout, a refused credential or a disconnect, none of which is tried a
 * second time).
 *
 * The answer must name the same address as the drawn chip (`shown`), and keep
 * the public id the chip was drawn with: one that is lost or different opens
 * nothing. A chip drawn without one takes the re-check's. Then
 * {@link decideAgentOpen}.
 */
export function decideAgentChipClick(input: {
  readonly shown: ReferencedAgent;
  readonly source: AgentChipSource;
  readonly legacyWinner: boolean;
  readonly now: ResolveAgentReferenceResponse | null;
  readonly openTask: OpenTaskView | null;
  readonly servingChatSubscribeVersion: SchemaVersion | null;
}): AgentOpenVerdict {
  if (input.now === null) return NOT_CHECKED;
  const answer = input.now.result;
  if (answer.match !== "agent") return NOT_IDENTIFIED;
  const { shown } = input;
  if (!sameAgentAddress(shown, answer.agent)) return NOT_IDENTIFIED;
  if (shown.publicId !== null && answer.agent.publicId !== shown.publicId) {
    return NOT_IDENTIFIED;
  }
  return decideAgentOpen({
    agent: answer.agent,
    source: input.source,
    legacyWinner: input.legacyWinner,
    openTask: input.openTask,
    servingChatSubscribeVersion: input.servingChatSubscribeVersion,
  });
}

/**
 * What a click does when this computer's host was not connected, or did not
 * have the method, before it: the chip opens unpinned only when the list drew
 * it and the app's old lookup names this same chat, which is what the chip
 * opened before the host could be asked. Anything else is not checked.
 */
export function decideOfflineAgentChipClick(input: {
  readonly shown: ReferencedAgent;
  readonly source: AgentChipSource;
  readonly legacyWinner: boolean;
}): AgentOpenVerdict {
  return input.source === "list" && input.legacyWinner
    ? { kind: "open-here", agent: input.shown, expected: null }
    : NOT_CHECKED;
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
