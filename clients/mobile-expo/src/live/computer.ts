import {
  CURRENT_EPIC_VERSION,
  CURRENT_PHASE_VERSION,
} from "@traycer-clients/shared/epic/epic-version";
import type { IStreamClient } from "@traycer-clients/shared/host-transport/i-stream-client";
import type { RemoteHostTransport } from "@traycer-clients/shared/host-transport/remote/create-remote-transport";
import type {
  HostRpcRegistry,
  HostStreamRpcRegistry,
} from "@traycer/protocol/host/registry";
import type { ComputerClient, Thread } from "../client";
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
  return {
    async tasks() {
      assertActive();
      const page = await session.sendUnary(
        "epic.listTasks",
        {
          limit: 50,
          filters: {
            taskType: "epic",
            chatHostIds: [hostId],
            chatHostMatchMode: "any",
          },
          sort: "recent",
          extensionEpicVersion: CURRENT_EPIC_VERSION,
          extensionPhaseVersion: CURRENT_PHASE_VERSION,
        },
        null,
        lifetime.signal,
        null,
        undefined,
        false,
        null,
      );
      assertActive();
      return page.tasks.flatMap(({ epic }) => {
        const task = epic?.light;
        return task
          ? [{ id: task.id, title: task.title.trim() || "Untitled task" }]
          : [];
      });
    },
    async chats(epicId) {
      assertActive();
      const result = await session.sendUnary(
        "epic.listChatRecords",
        { epicId, hasDocReplica: false, knownRevision: null },
        null,
        lifetime.signal,
        null,
        undefined,
        false,
        null,
      );
      assertActive();
      if (result.kind !== "snapshot") throw new Error("Refresh to load chats.");
      return result.chats
        .filter(
          (row) =>
            row.ownerUserId === userId &&
            row.origin === "own" &&
            !row.archived &&
            !row.pendingMove &&
            !row.evicted,
        )
        .sort((a, b) => b.updatedAt - a.updatedAt)
        .map((row) => ({
          id: row.chatId,
          title: row.title.trim() || "Untitled chat",
        }));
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
