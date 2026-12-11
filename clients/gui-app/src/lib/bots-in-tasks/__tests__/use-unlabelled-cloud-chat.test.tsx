import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import type { CloudChatSummaryV13 } from "@traycer/protocol/host/epic/cloud-chat-kind";
import {
  chatProjection,
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { useCloudChatList } from "@/hooks/chats/use-cloud-chat-queries";
import { manifestOf } from "@/lib/bots-in-tasks/test-support/negotiated-methods";
import { useUnlabelledCloudChat } from "@/lib/bots-in-tasks/unlabelled-cloud-chat";
import { hostRpcRegistry, type HostRpcRegistry } from "@/lib/host";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
  EpicSessionHostClientContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { useAuthStore } from "@/stores/auth/auth-store";

/**
 * Whether the open task's cloud list holds a chat with no label, from the
 * real hook over the real list query: the host answers `epic.listCloudChats`,
 * the manifest says at which minor.
 */

const EPIC_ID = "epic-unlabelled-hook";
const HOST_ID = mockLocalHostEntry.hostId;
const OWNER = "teammate-user";
const LABELLED = "labelled-chat";
const UNLABELLED = "unlabelled-chat";

const STATES_KINDS = manifestOf(["epic.listCloudChats"], {
  "epic.listCloudChats": { major: 1, minor: 3 },
});
const NOT_STATING_KINDS = manifestOf(["epic.listCloudChats"], {
  "epic.listCloudChats": { major: 1, minor: 2 },
});

function row(chatId: string, extra: Partial<CloudChatSummaryV13>) {
  const summary: CloudChatSummaryV13 = {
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
    ...extra,
  };
  return summary;
}

let queryClient: QueryClient;
let client: HostClient<HostRpcRegistry>;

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

function unlabelledAnswer(chatId: string) {
  return renderHook(
    () =>
      useUnlabelledCloudChat({
        epicId: EPIC_ID,
        ownerUserId: OWNER,
        chatId,
      }),
    { wrapper: Providers },
  );
}

beforeEach(() => {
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
      "epic.listCloudChats": () => ({
        chats: [row(LABELLED, { chatKind: "bot" }), row(UNLABELLED, {})],
      }),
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
  resetNegotiatedManifests();
});

describe("useUnlabelledCloudChat", () => {
  it("is true for a teammate's chat with no label, and false for a labelled one, from a host that states kinds", async () => {
    recordNegotiatedHostManifest(HOST_ID, STATES_KINDS);

    const unlabelled = unlabelledAnswer(UNLABELLED);
    const labelled = unlabelledAnswer(LABELLED);

    await waitFor(() => {
      expect(unlabelled.result.current).toBe(true);
    });
    expect(labelled.result.current).toBe(false);
  });

  it("is false for a chat the list does not hold", async () => {
    recordNegotiatedHostManifest(HOST_ID, STATES_KINDS);

    const unlabelled = unlabelledAnswer(UNLABELLED);
    const missing = unlabelledAnswer("not-in-the-list");

    await waitFor(() => {
      expect(unlabelled.result.current).toBe(true);
    });
    expect(missing.result.current).toBe(false);
  });

  it("is false from a host whose list states no kinds", async () => {
    recordNegotiatedHostManifest(HOST_ID, NOT_STATING_KINDS);
    // Something else reads the list at this host, as the sidebar does.
    renderHook(
      () => useCloudChatList({ client, taskId: EPIC_ID, enabled: true }),
      { wrapper: Providers },
    );
    await waitFor(() => {
      expect(queryClient.isFetching()).toBe(0);
    });

    const unlabelled = unlabelledAnswer(UNLABELLED);

    expect(
      queryClient
        .getQueryCache()
        .getAll()
        .some((query) => query.state.data),
    ).toBe(true);
    expect(unlabelled.result.current).toBe(false);
  });

  it("stays false for rows fetched before the host began to state kinds, until the list is fetched again", async () => {
    recordNegotiatedHostManifest(HOST_ID, NOT_STATING_KINDS);
    const seeder = renderHook(
      () => useCloudChatList({ client, taskId: EPIC_ID, enabled: true }),
      { wrapper: Providers },
    );
    await waitFor(() => {
      expect(seeder.result.current.data).toBeDefined();
    });
    const unlabelled = unlabelledAnswer(UNLABELLED);
    // The host's list now states kinds: a later negotiation, after the fetch.
    await new Promise((resolve) => setTimeout(resolve, 5));
    act(() => {
      recordNegotiatedHostManifest(HOST_ID, STATES_KINDS);
    });

    expect(unlabelled.result.current).toBe(false);

    await act(async () => {
      await queryClient.invalidateQueries();
    });

    await waitFor(() => {
      expect(unlabelled.result.current).toBe(true);
    });
  });
});
