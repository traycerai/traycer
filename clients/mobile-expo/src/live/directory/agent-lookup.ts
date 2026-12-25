import { isUnservedMethodCode } from "@traycer-clients/shared/host-client/host-rpc-routing";
import type {
  AgentMessagePeer,
  AgentMessagePeerOrigin,
} from "@traycer/protocol/host/agent/message-peer";
import { createPlane, perComputer, type Readable } from "./plane";
import { call, errorCode, type Remote } from "./rpc";

const METHOD = "agent.resolveMessagePeer";
const FRESH_MS = 30_000;
/** While the agent is unknown or has no title yet, as the reference polls. */
const FIRST_POLL_MS = 2_000;
const LAST_POLL_MS = 300_000;

export interface AgentQuestion {
  readonly taskId: string;
  readonly chatId: string;
  readonly agentId: string;
  readonly origin: AgentMessagePeerOrigin | null;
}

export interface AgentAnswer {
  /** Undefined until the computer has answered, null when it knows no such agent. */
  readonly peer: AgentMessagePeer | null | undefined;
  /** The computer is too old to be asked. */
  readonly unserved: boolean;
}

const UNASKED: AgentAnswer = { peer: undefined, unserved: false };
const UNSERVED: AgentAnswer = { peer: undefined, unserved: true };

function createLookup(
  remote: Remote,
  { taskId, chatId, agentId, origin }: AgentQuestion,
): Readable<AgentAnswer> {
  let readAt = -Infinity;
  return createPlane<AgentAnswer>(UNASKED, (plane) => {
    const ended = new AbortController();
    let timer: ReturnType<typeof setTimeout> | null = null;
    let wait = FIRST_POLL_MS;

    const settled = (): boolean => (plane.get().peer?.title ?? null) !== null;

    async function read(): Promise<void> {
      try {
        const { peer } = await call(
          remote,
          METHOD,
          { epicId: taskId, chatId, agentId, origin },
          ended.signal,
        );
        readAt = Date.now();
        plane.set({ peer, unserved: false });
      } catch (error) {
        if (ended.signal.aborted || remote.signal.aborted) return;
        if (isUnservedMethodCode(errorCode(error, METHOD))) {
          plane.set(UNSERVED);
          return;
        }
      }
      if (ended.signal.aborted || settled()) return;
      timer = setTimeout(() => void read(), wait);
      wait = Math.min(wait * 2, LAST_POLL_MS);
    }

    if (!settled() || Date.now() - readAt >= FRESH_MS) void read();
    return () => {
      ended.abort();
      if (timer !== null) clearTimeout(timer);
    };
  });
}

/**
 * The other end of an agent message, asked of the computer that holds the
 * chat. Every card about the same agent shares one request.
 */
export const agentLookups = perComputer<
  (question: AgentQuestion) => Readable<AgentAnswer>
>((remote) => {
  const lookups = new Map<string, Readable<AgentAnswer>>();
  return (question) => {
    const { taskId, chatId, agentId, origin } = question;
    const key = JSON.stringify([
      taskId,
      chatId,
      agentId,
      origin?.direction,
      origin?.messageId,
    ]);
    const held = lookups.get(key) ?? createLookup(remote, question);
    lookups.set(key, held);
    return held;
  };
});
