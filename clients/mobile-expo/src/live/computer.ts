import type { IHostStreamClient } from "@traycer-clients/shared/host-transport/host-stream-client";
import { getNegotiatedHostMethodVersion } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type { RemoteHostTransport } from "@traycer-clients/shared/host-transport/remote/create-remote-transport";
import type {
  HostRpcRegistry,
  HostStreamRpcRegistry,
} from "@traycer/protocol/host/registry";
import type { ComputerClient, Thread } from "../client";
import { createConnection, type ComputerSession } from "./connection";
import { nameChatKind } from "./reference/chat-title-kinds";
import type { ChatLine } from "./sessions";
import { listChats, listHistory } from "./tasks";
import { openThread } from "./thread";

type Remote = RemoteHostTransport<HostRpcRegistry, HostStreamRpcRegistry>;
export type RemoteLink = NonNullable<ComputerClient["remote"]>;

export type StartedSession = Pick<
  Remote["session"],
  "start" | "sendUnary" | "close"
> &
  ComputerSession;

const kindNames = { bot: "bot", thread: "thread", worker: "agent" } as const;

/** Starts the connection. Throws, with nothing left open, when it cannot. */
export function openRemote(
  session: StartedSession,
  streamClient: IHostStreamClient<HostStreamRpcRegistry>,
  hostId: string,
  userId: string,
): { readonly remote: RemoteLink; close(): void } {
  const lifetime = new AbortController();
  try {
    session.start();
  } catch (error) {
    session.close();
    throw error;
  }
  return {
    remote: {
      session,
      streamClient,
      hostId,
      userId,
      signal: lifetime.signal,
      connection: createConnection(session, hostId),
      unaryVersion: (method) => getNegotiatedHostMethodVersion(hostId, method),
    },
    close() {
      if (lifetime.signal.aborted) return;
      lifetime.abort();
      session.close();
    },
  };
}

export type ChatDesk = Pick<ComputerClient, "tasks" | "chats" | "open"> & {
  close(): void;
};

/** The tasks and chats read through one connection, on `line`'s computer. */
export function createDesk(
  remote: RemoteLink,
  line: Omit<ChatLine, "locateRow">,
): ChatDesk {
  const threads = new Set<Thread>();
  const chatLine: ChatLine = {
    ...line,
    locateRow: (epicId, chatId, target) =>
      remote.session.sendUnary(
        "chat.locateRow",
        { epicId, chatId, target },
        null,
        remote.signal,
        null,
        undefined,
        false,
        null,
      ),
  };
  function assertActive(): void {
    if (remote.signal.aborted || remote.streamClient.isClosed())
      throw new Error("Reconnect to this computer.");
  }
  return {
    async tasks() {
      assertActive();
      const page = await listHistory(remote, {});
      return page.tasks;
    },
    async chats(epicId) {
      assertActive();
      const chats = await listChats(remote, epicId);
      for (const chat of chats)
        if (chat.kind !== undefined)
          nameChatKind(epicId, chat.id, kindNames[chat.kind]);
      return chats.filter((chat) => !chat.archived);
    },
    open(epicId, chatId) {
      assertActive();
      const thread = openThread(chatLine, epicId, chatId, () =>
        threads.delete(thread),
      );
      threads.add(thread);
      return thread;
    },
    close() {
      for (const thread of [...threads]) thread.close();
    },
  };
}
