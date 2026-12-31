import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import type { CloudChatSummaryV17 } from "@traycer/protocol/host/epic/cloud-chat-kind";
import {
  chatProjection,
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import {
  isUnlabelledCloudChat,
  useListedChatTitleKind,
  useListedCloudChat,
} from "@/lib/bots-in-tasks/unlabelled-cloud-chat";
import { statedChatTitleKind } from "@/lib/bots-in-tasks/chat-title-kind";
import { hostRpcRegistry, type HostRpcRegistry } from "@/lib/host";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { hostQueryKeys } from "@/lib/query-keys/host-query-keys";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
  EpicSessionHostClientContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { useAuthStore } from "@/stores/auth/auth-store";

/**
 * The row the open task's cloud list holds for a chat, whether it has a label
 * and the kind it is named by, from the real hooks over the real list query:
 * the host answers `epic.listCloudChats`.
 */

const EPIC_ID = "epic-unlabelled-hook";
const HOST_ID = mockLocalHostEntry.hostId;
const OWNER = "teammate-user";
const LABELLED = "labelled-chat";
const UNLABELLED = "unlabelled-chat";

function row(chatId: string, extra: Partial<CloudChatSummaryV17>) {
  const summary: CloudChatSummaryV17 = {
    identity: { taskId: EPIC_ID, chatId, ownerUserId: OWNER },
    ownerHostId: "their-host",
    createdAt: 1,
    visibility: "task",
    title: chatId,
    isTitleEditedByUser: false,
    parentChatId: null,
    isArchived: false,
    runSettingsSummary: null,
    metadataUpdatedAt: 2,
    headSha256: null,
    publishedAt: null,
    throughRecordSeq: null,
    isOwnedByViewer: false,
    publicId: null,
    ...extra,
  };
  return summary;
}

let queryClient: QueryClient;
let client: HostClient<HostRpcRegistry>;
let listRequests = 0;

function Providers(props: { readonly children: ReactNode }): ReactNode {
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
  return (
    <QueryClientProvider client={queryClient}>
      <EpicSessionContext value={handle}>
        <EpicSessionHostClientContext value={client}>
          {props.children}
        </EpicSessionHostClientContext>
      </EpicSessionContext>
    </QueryClientProvider>
  );
}

function listedAnswer(chatId: string, ownerUserId: string | null) {
  return renderHook(
    () => {
      const listed = useListedCloudChat({
        epicId: EPIC_ID,
        ownerUserId,
        chatId,
      });
      return {
        chatId: listed?.identity.chatId ?? null,
        unlabelled: listed !== null && isUnlabelledCloudChat(listed),
        kind: useListedChatTitleKind(
          { chatId, ownerUserId, ownerHostId: "their-host" },
          listed === null ? "chat" : statedChatTitleKind(listed),
        ),
      };
    },
    { wrapper: Providers },
  );
}

beforeEach(() => {
  listRequests = 0;
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId: "viewer-1", username: "viewer-1" },
  });
  const messenger = new MockHostMessenger<HostRpcRegistry>({
    registry: hostRpcRegistry,
    requestId: () => "unlabelled-hook",
    handlers: {
      "epic.listCloudChats": () => {
        listRequests += 1;
        return {
          chats: [row(LABELLED, { chatKind: "bot" }), row(UNLABELLED, {})],
        };
      },
    },
  });
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: createHostQueryInvalidator(queryClient),
    findHostById: (hostId) => (hostId === HOST_ID ? mockLocalHostEntry : null),
    messenger,
  });
  spine.setRequestContext(
    createRequestContextFixture({ origin: "renderer", bearerToken: "token" }),
  );
  client = spine.createRequester(mockLocalHostEntry);
  warmEpic(EPIC_ID, [chatProjection("local-chat", {})]);
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
  handleHostIds.set(handle, HOST_ID);
});

afterEach(() => {
  cleanup();
  coolAllEpics();
  queryClient.clear();
});

describe("useListedCloudChat", () => {
  it("answers a teammate's chat, with a label and without one", async () => {
    const unlabelled = listedAnswer(UNLABELLED, OWNER);
    const labelled = listedAnswer(LABELLED, OWNER);

    await waitFor(() => {
      expect(unlabelled.result.current).toMatchObject({
        chatId: UNLABELLED,
        unlabelled: true,
      });
    });
    expect(labelled.result.current).toMatchObject({
      chatId: LABELLED,
      unlabelled: false,
    });
  });

  it("names a teammate's bot by the kind its row states", async () => {
    const labelled = listedAnswer(LABELLED, OWNER);
    // The task's own records do not hold a teammate's chat.
    expect(labelled.result.current.kind).toBe("chat");

    await waitFor(() => {
      expect(labelled.result.current.kind).toBe("bot");
    });
  });

  it("names a teammate's bot by its row beside the viewer's thread of the same id", async () => {
    coolAllEpics();
    warmEpic(EPIC_ID, [
      chatProjection(LABELLED, { userId: "viewer-1", chatKind: "thread" }),
    ]);
    const theirs = listedAnswer(LABELLED, OWNER);
    const own = listedAnswer(LABELLED, "viewer-1");

    expect(own.result.current.kind).toBe("thread");
    await waitFor(() => {
      expect(theirs.result.current.kind).toBe("bot");
    });
  });

  it("answers nothing for a chat the list does not hold, or holds for someone else", async () => {
    const listed = listedAnswer(LABELLED, OWNER);
    const missing = listedAnswer("not-in-the-list", OWNER);
    const otherOwner = listedAnswer(LABELLED, "someone-else");

    await waitFor(() => {
      expect(listed.result.current.chatId).toBe(LABELLED);
    });
    const none = { chatId: null, unlabelled: false, kind: "chat" };
    expect(missing.result.current).toEqual(none);
    expect(otherOwner.result.current).toEqual(none);
  });

  it("answers nothing without asking when the chat has no owner", () => {
    const unowned = listedAnswer(UNLABELLED, null);
    const listQueries = queryClient.getQueryCache().findAll({
      predicate: (query) =>
        hostQueryKeys.matchesMethodOnAnyHost(
          query.queryKey,
          "epic.listCloudChats",
        ),
    });

    expect(unowned.result.current.chatId).toBeNull();
    expect(listQueries.map((query) => query.state.fetchStatus)).toEqual([
      "idle",
    ]);
    expect(listRequests).toBe(0);
  });
});
