/**
 * What an open of a chat can learn about its second cloud id, put where the app
 * keeps it: the task's cloud list and the answer of
 * `epic.listChatPublicationTargets` in the app's query cache, or the computer
 * serving the task, whose answer a test gives by hand.
 */
import type { ResponseOfMethod } from "@traycer-clients/shared/host-transport/host-messenger";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { mockRemoteHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import type { CloudChatSummary } from "@traycer/protocol/host/epic/cloud-chat";
import {
  hostRpcRegistry,
  type HostRpcRegistry,
} from "@traycer/protocol/host/index";
import { queryClient } from "@/lib/query-client";
import { queryKeys } from "@/lib/query-keys";
import {
  getOpenEpicRegistry,
  handleHostClients,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { useAuthStore } from "@/stores/auth/auth-store";

const LOOKUP = "epic.listChatPublicationTargets" as const;

type Redirected = ResponseOfMethod<
  HostRpcRegistry,
  typeof LOOKUP
>["redirected"];

/** Signs `userId` in. `useAuthStore.getInitialState()` signs out again. */
export function signInViewer(userId: string): void {
  useAuthStore.setState({
    status: "signed-in",
    profile: { userId, userName: userId, email: `${userId}@example.com` },
    contextMetadata: { userId, username: userId },
  });
}

export function cacheCloudChatList(input: {
  readonly hostId: string;
  readonly epicId: string;
  readonly viewerUserId: string;
  readonly chats: ReadonlyArray<CloudChatSummary>;
}): void {
  queryClient.setQueryData(
    [
      ...queryKeys.hostMethod<HostRpcRegistry, "epic.listCloudChats">(
        input.hostId,
        "epic.listCloudChats",
        { taskId: input.epicId },
      ),
      input.viewerUserId,
    ],
    { chats: input.chats },
  );
}

export function cachePublicationTargets(input: {
  readonly hostId: string;
  readonly epicId: string;
  readonly chatIds: ReadonlyArray<string>;
  readonly viewerUserId: string;
  readonly redirected: Redirected;
}): void {
  queryClient.setQueryData(
    [
      ...queryKeys.hostMethod<HostRpcRegistry, typeof LOOKUP>(
        input.hostId,
        LOOKUP,
        { epicId: input.epicId, chatIds: [...input.chatIds].sort() },
      ),
      input.viewerUserId,
    ],
    { redirected: input.redirected },
  );
}

export interface PublicationLookup {
  readonly asked: () => number;
  readonly answer: (redirected: Redirected) => void;
  readonly fail: (error: Error) => void;
}

/**
 * Makes `hostId` the computer serving the open task, with the lookup out until
 * `answer` or `fail` is called. `asked` counts the requests sent.
 */
export function holdPublicationLookup(
  epicId: string,
  hostId: string,
): PublicationLookup {
  const handle = getOpenEpicRegistry().peek(epicId);
  if (handle === null) throw new Error(`${epicId} is not open`);
  let asked = 0;
  const answered = Promise.withResolvers<{ redirected: Redirected }>();
  const entry = { ...mockRemoteHostEntry, hostId };
  const client = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: { invalidateHostScope: () => undefined },
    findHostById: (id) => (id === hostId ? entry : null),
    messenger: new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => "lookup",
      handlers: {
        [LOOKUP]: () => {
          asked += 1;
          return answered.promise;
        },
      },
    }),
  });
  client.setRequestContext(
    createRequestContextFixture({ origin: "renderer", bearerToken: "token" }),
  );
  handleHostIds.set(handle, hostId);
  handleHostClients.set(handle, client.createRequester(entry));
  return {
    asked: () => asked,
    answer: (redirected) => answered.resolve({ redirected }),
    fail: (error) => answered.reject(error),
  };
}
