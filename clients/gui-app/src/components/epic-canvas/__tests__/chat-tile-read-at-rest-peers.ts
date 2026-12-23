// The two peers a chat tile can read a chat from (`two-peer-host-client`):
// Traycer cloud answers what a test hands it, and the chat's computer is
// offline, refusing every frame, until a case gives it handlers.
import type { QueryClient } from "@tanstack/react-query";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import type { MockHandlerMap } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import type { HostRpcRegistry } from "@traycer/protocol/host";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import {
  createTwoPeerHostClient,
  offlineComputerHandlers,
  type TwoPeerHostClient,
} from "@/lib/host/test-support/two-peer-host-client";
import { readAtRestState } from "./chat-tile-read-at-rest-state";

export const COMPUTER_ENTRY: HostDirectoryEntry = {
  ...mockLocalHostEntry,
  hostId: "host-test",
  label: "Studio Mac",
};
export const COMPUTER_HOST_ID = COMPUTER_ENTRY.hostId;

type PeerHandlers = MockHandlerMap<HostRpcRegistry>;

export interface ReadAtRestPeers extends TwoPeerHostClient {
  /** Replaces what the cloud answers. */
  readonly setPoolHandlers: (handlers: PeerHandlers) => void;
  /** Replaces what a live computer answers (it refuses every frame until set). */
  readonly setComputerHandlers: (handlers: PeerHandlers) => void;
}

export function createReadAtRestPeers(
  queryClient: QueryClient,
  userId: string,
): ReadAtRestPeers {
  const client = createTwoPeerHostClient({
    queryClient,
    computer: COMPUTER_ENTRY,
    computerHandlers: offlineComputerHandlers(),
    poolHandlers: {},
  });
  const peers: ReadAtRestPeers = {
    ...client,
    setPoolHandlers: (handlers) => {
      client.pool.setHandlers(handlers);
    },
    setComputerHandlers: (handlers) => {
      client.computer.setHandlers(handlers);
    },
  };
  peers.spine.setRequestContext(
    createRequestContextFixture({
      origin: "renderer",
      identity: { userId, username: userId, providerHandle: null },
    }),
  );
  readAtRestState.peers = peers;
  return peers;
}
