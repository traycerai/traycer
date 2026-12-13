import type { IStreamClient } from "@traycer-clients/shared/host-transport/i-stream-client";
import type { RemoteHostTransport } from "@traycer-clients/shared/host-transport/remote/create-remote-transport";
import type {
  HostRpcRegistry,
  HostStreamRpcRegistry,
} from "@traycer/protocol/host/registry";
import type { ComputerClient, Thread } from "../client";
import { listChats, listHistory } from "./tasks";
import { openThread } from "./thread";

type Remote = RemoteHostTransport<HostRpcRegistry, HostStreamRpcRegistry>;

interface ComputerTransport {
  readonly session: Pick<Remote["session"], "start" | "sendUnary" | "close">;
  readonly streamClient: IStreamClient<HostStreamRpcRegistry> &
    Pick<Remote["streamClient"], "isClosed">;
}

export function createComputer(
  { session, streamClient }: ComputerTransport,
  hostId: string,
  userId: string,
  name: string,
): ComputerClient {
  const lifetime = new AbortController();
  const threads = new Set<Thread>();
  function assertActive(): void {
    if (lifetime.signal.aborted || streamClient.isClosed()) {
      throw new Error("Reconnect to this computer.");
    }
  }

  try {
    session.start();
  } catch (error) {
    session.close();
    throw error;
  }
  const remote = {
    session,
    streamClient,
    hostId,
    userId,
    signal: lifetime.signal,
  };
  return {
    name,
    remote,
    async tasks() {
      assertActive();
      const page = await listHistory(remote, {});
      return page.tasks;
    },
    async chats(epicId) {
      assertActive();
      const chats = await listChats(remote, epicId);
      return chats.filter((chat) => !chat.archived);
    },
    open(epicId, chatId, onChange) {
      assertActive();
      return openThread(
        streamClient,
        { epicId, chatId, hostId, userId },
        onChange,
        threads,
      );
    },
    dispose() {
      if (lifetime.signal.aborted) return;
      lifetime.abort();
      for (const thread of threads) thread.close();
      session.close();
    },
  };
}
