import { beforeEach } from "vitest";
import { recordWholeChatListFixture } from "@/lib/bots-in-tasks/test-support/negotiated-methods";
import type { ChatRecordSummaryV116 } from "@traycer/protocol/host/epic/chat-records";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import {
  dialogState,
  HOST_ID,
} from "@/components/task-bots/__tests__/bot-settings-dialog-channels-support";
import { hostRpcRegistry, type HostRpcRegistry } from "@/lib/host";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { installEpicSessionControllerEnvironment } from "@/lib/registries/epic-session-controller";
import { defaultTestEpicSessionEnvironment } from "@/lib/registries/test-support/epic-session-controller-test-support";
import { taskHandle } from "./bot-over-settings-test-support";

/** How the task's computer treats a read of its chats. */
export const computer: {
  answers: "rows" | "error" | "held";
  /** Answers the reads held so far, and those after them. */
  release: () => void;
} = { answers: "rows", release: () => undefined };

/** What the silent lanes never send; the chats come from the computer alone. */
export function loadTask(): void {
  taskHandle().store.setState({
    snapshotLoaded: true,
    permissionRole: "owner",
  });
}

/**
 * Gives the held task's session a computer that lists `row` as its chats. Call
 * after `setupHeldTask`.
 */
export function setupTaskComputer(row: ChatRecordSummaryV116): void {
  beforeEach(() => {
    recordWholeChatListFixture(HOST_ID, null, 17);
    computer.answers = "rows";
    const released = Promise.withResolvers<undefined>();
    computer.release = () => {
      computer.answers = "rows";
      released.resolve(undefined);
    };
    const rows = () => ({
      kind: "snapshot" as const,
      publicationRedirectRevision: null,
      listStamp: null,
      chats: [row],
    });
    const entry = { ...mockLocalHostEntry, hostId: HOST_ID };
    const spine = new HostClient<HostRpcRegistry>({
      registry: hostRpcRegistry,
      invalidator: createHostQueryInvalidator(dialogState.queryClient),
      findHostById: (hostId) => (hostId === HOST_ID ? entry : null),
      messenger: new MockHostMessenger<HostRpcRegistry>({
        registry: hostRpcRegistry,
        requestId: () => "request",
        handlers: {
          "epic.listChatRecords": () => {
            if (computer.answers === "held") {
              return released.promise.then(rows);
            }
            if (computer.answers === "error") {
              return Promise.reject(
                new HostRpcError({
                  code: "RPC_ERROR",
                  message: "record list request failed",
                  requestId: "request",
                  method: "epic.listChatRecords",
                  fatalDetails: null,
                }),
              );
            }
            return Promise.resolve(rows());
          },
        },
      }),
    });
    spine.setRequestContext(
      createRequestContextFixture({ origin: "renderer", bearerToken: "token" }),
    );
    const client = spine.createRequester(entry);
    installEpicSessionControllerEnvironment({
      ...defaultTestEpicSessionEnvironment(),
      artifactIndexLane: null,
      resolveHostClient: () => client,
    });
    loadTask();
  });
}
