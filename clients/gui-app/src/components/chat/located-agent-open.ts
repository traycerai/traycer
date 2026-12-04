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
import { listedOwnersOf } from "./use-listed-chat-rows";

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
 * How the open task's list relates to an agent at an address: nothing listed
 * under its chat id, the one row listed there is this very agent, or a record
 * collides with it - an artifact under the id, a chat row under the id
 * with another owner or host, beside it or instead of it, or a row the host
 * is still converting from a terminal agent.
 * Every owner's row counts (`listedOwnersOf`), since tiles and sessions are
 * keyed by the bare chat id. A string, so a store selector can return it.
 */
export type ListedAgentMatch = "absent" | "same" | "collides";

/** `fallbackHostId` is the host a projection chat without its own `hostId` is served from. */
export function listedAgentMatch(
  state: OpenEpicState,
  agent: ReferencedAgent,
  fallbackHostId: string,
): ListedAgentMatch {
  const { chatId, ownerUserId } = agent.identity;
  if (Object.hasOwn(state.artifacts.byId, chatId)) return "collides";
  const rows = listedOwnersOf(state, chatId);
  if (rows.length === 0) return "absent";
  return rows.every(
    (row) =>
      row.ownerUserId === ownerUserId &&
      (row.hostId ?? fallbackHostId) === agent.ownerHostId &&
      !row.pendingMove,
  )
    ? "same"
    : "collides";
}

/** The open task, as an open by address reads it. */
export interface OpenTaskView {
  readonly epicId: string;
  readonly matchFor: (agent: ReferencedAgent) => ListedAgentMatch;
  /**
   * Whether opening this agent here lands on its tile already open, decided
   * as the placement decides it: in the header tab the open targets, by its
   * dedupe step. A tile open only in another header tab does not count.
   */
  readonly opensOntoOpenTile: (agent: ReferencedAgent) => boolean;
  /** Whether an expectation is filed at the agent's address now. */
  readonly holdsExpectation: (agent: ReferencedAgent) => boolean;
  /**
   * Whether the open's header tab holds a tile at the agent's address tagged
   * with another owner: the open is then not checked, and places nothing.
   */
  readonly heldByOtherOwner: (agent: ReferencedAgent) => boolean;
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
      /**
       * The open files nothing and joins the expectation already filed at the
       * address: one session per address holds one check, so the tile shares
       * that expectation and its outcome, refusal included, and dials the
       * peer that session dials.
       */
      readonly joinsHeldExpectation: boolean;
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
 * - The task's own list holds this very agent and the open lands on its tile
 *   already open (`opensOntoOpenTile`): that tile is focused as it is, with no
 *   expectation.
 * - A serving host whose `chat.subscribe` line is known and older than the
 *   expectation's would drop it unread. There the chip opens unpinned only
 *   when the list drew it and the app's old lookup names this same chat
 *   (`legacyWinner`); otherwise it is not checked. At an address whose
 *   expectation is already filed it opens under that one
 *   (`joinsHeldExpectation`), never clearing or weakening it.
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
  const listed = openTask.matchFor(agent);
  if (listed === "collides") return NOT_IDENTIFIED;
  if (openTask.heldByOtherOwner(agent)) return NOT_CHECKED;
  if (
    agent.publicId === null &&
    (input.source === "host" || listed !== "same")
  ) {
    return NOT_CHECKED;
  }
  if (listed === "same" && openTask.opensOntoOpenTile(agent)) {
    return {
      kind: "open-here",
      agent,
      expected: null,
      joinsHeldExpectation: false,
    };
  }
  if (lineBelowExpectation(input.servingChatSubscribeVersion)) {
    return input.source === "list" && input.legacyWinner && listed === "same"
      ? legacyOpen(agent, openTask.holdsExpectation(agent))
      : NOT_CHECKED;
  }
  return {
    kind: "open-here",
    agent,
    expected: {
      ownerUserId: agent.identity.ownerUserId,
      publicId: agent.publicId,
    },
    joinsHeldExpectation: false,
  };
}

/** The open the app's old lookup stands on: unpinned, unless the address holds an expectation. */
function legacyOpen(
  agent: ReferencedAgent,
  holdsExpectation: boolean,
): AgentOpenVerdict {
  return {
    kind: "open-here",
    agent,
    expected: null,
    joinsHeldExpectation: holdsExpectation,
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
 * it, the app's old lookup names this same chat, and the open task's list
 * holds that one row under the chat id with no collision (`listed`), which is
 * what the chip opened before the host could be asked. Anything else is not
 * checked. At an address whose expectation is already filed it opens under
 * that one (`holdsExpectation`).
 */
export function decideOfflineAgentChipClick(input: {
  readonly shown: ReferencedAgent;
  readonly source: AgentChipSource;
  readonly legacyWinner: boolean;
  readonly listed: ListedAgentMatch;
  readonly holdsExpectation: boolean;
  readonly heldByOtherOwner: boolean;
}): AgentOpenVerdict {
  if (input.heldByOtherOwner) return NOT_CHECKED;
  return input.source === "list" &&
    input.legacyWinner &&
    input.listed === "same"
    ? legacyOpen(input.shown, input.holdsExpectation)
    : NOT_CHECKED;
}

function lineBelowExpectation(version: SchemaVersion | null): boolean {
  return (
    version !== null &&
    version.major === 1 &&
    version.minor < CHAT_SUBSCRIBE_OPEN_EXPECTATION_MINOR
  );
}
