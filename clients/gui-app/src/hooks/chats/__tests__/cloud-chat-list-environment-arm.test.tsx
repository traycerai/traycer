import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import type { CloudChatSummary } from "@traycer/protocol/host/epic/cloud-chat";
import type { CloudChatSummaryV17 } from "@traycer/protocol/host/epic/cloud-chat-kind";
import { useCloudChatList } from "@/hooks/chats/use-cloud-chat-queries";
import { hostRpcRegistry, type HostRpcRegistry } from "@/lib/host";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import {
  beginCloudChatDeletion,
  useCloudChatDeletions,
} from "@/lib/chats/cloud-chat-deletions";
import { createAppQueryClient } from "@/lib/query-client";
import { useAuthStore } from "@/stores/auth/auth-store";

import { publishEnvironmentArmScope } from "@/hooks/environment/use-environment-arms";
import { PoolArmClient } from "@/hooks/environment/__tests__/arm-pool-test-support";
import { resetHostConnectionRegistryForTest } from "@traycer-clients/shared/host-client/host-connection-registry";
import { makeBoundChatTileRef } from "@/lib/chats/chat-open-tile-ref";
import { openTileHit } from "@/lib/canvas/tile-open/resolve-tile-open";
import { pane } from "@/stores/epics/canvas/__tests__/canvas-test-fixtures";

const TASK_ID = "epic-1";
const VIEWER = "viewer-1";

function chat(
  chatId: string,
  ownerUserId: string,
  ownerHostId: string,
): CloudChatSummaryV17 {
  return {
    identity: { taskId: TASK_ID, chatId, ownerUserId },
    ownerHostId,
    createdAt: 1,
    visibility: "task",
    title: chatId,
    isTitleEditedByUser: false,
    parentChatId: null,
    isArchived: false,
    runSettingsSummary: null,
    metadataUpdatedAt: 1,
    headSha256: null,
    publishedAt: null,
    throughRecordSeq: null,
    isOwnedByViewer: ownerUserId === VIEWER,
    publicId: null,
  };
}

type ViewerAnswer = readonly CloudChatSummaryV17[] | "unsupported" | "pending";

function renderList(
  viewerAnswer: ViewerAnswer,
  armRows: readonly (CloudChatSummary | CloudChatSummaryV17)[],
  minor: number,
  dialogId: string | undefined,
) {
  let answer = viewerAnswer;
  const pool = new PoolArmClient();
  publishEnvironmentArmScope(
    {
      poolHostId: "pool-host-id",
      client: pool,
      viewerId: VIEWER,
      environmentIds: ["member"],
      environmentIdByTeamId: new Map(),
      supported: new Set(["environment.chats.subscribe"]),
    },
    "ready",
    false,
  );
  const queryClient = createAppQueryClient();
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: createHostQueryInvalidator(queryClient),
    findHostById: (hostId) =>
      hostId === mockLocalHostEntry.hostId ? mockLocalHostEntry : null,
    messenger: new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => "list",
      handlers: {
        "epic.listCloudChats": () => {
          if (answer === "pending") return new Promise<never>(() => undefined);
          if (answer === "unsupported") {
            throw new HostRpcError({
              code: "E_HOST_UNSUPPORTED",
              message: "this host cannot list cloud chats",
              requestId: "list",
              method: "epic.listCloudChats",
              fatalDetails: null,
            });
          }
          return Promise.resolve({ chats: [...answer] });
        },
      },
    }),
  });
  spine.setRequestContext(
    createRequestContextFixture({ origin: "renderer", bearerToken: "tok-1" }),
  );
  const client = spine.createRequester(mockLocalHostEntry);
  const wrapper = (props: { readonly children: ReactNode }): ReactNode =>
    createElement(QueryClientProvider, { client: queryClient }, props.children);
  const rendered = renderHook(
    () =>
      useCloudChatList({
        client,
        taskId: TASK_ID,
        enabled: true,
        ...(dialogId === undefined ? {} : { dialogId }),
      }),
    { wrapper },
  );
  const [session] = pool.armSessions;
  session.negotiatedSchemaVersion = { major: 1, minor };
  const receive = (
    chats: readonly (CloudChatSummary | CloudChatSummaryV17)[],
  ) => {
    act(() => {
      session.emit(
        { kind: "snapshot", generation: 0, hasBinaryPayload: false, chats },
        null,
      );
    });
  };
  receive(armRows);
  return {
    ...rendered,
    queryClient,
    receive,
    answerWith: (next: ViewerAnswer) => {
      answer = next;
    },
  };
}

const idsOf = (
  data: { readonly chats: readonly CloudChatSummary[] } | undefined,
) =>
  data?.chats.map(
    (row) => `${row.identity.ownerUserId}:${row.identity.chatId}`,
  );

describe("useCloudChatList with the environment arm", () => {
  beforeEach(() => {
    useAuthStore.setState({
      status: "signed-in",
      contextMetadata: { userId: VIEWER, username: VIEWER },
    });
  });

  afterEach(() => {
    cleanup();
    publishEnvironmentArmScope(null, "ready", false);
    resetHostConnectionRegistryForTest();
    useCloudChatDeletions.setState({
      pending: new Map(),
      confirmed: new Set(),
    });
    useAuthStore.setState(useAuthStore.getInitialState(), true);
  });

  it("shows a chat on both lists once and an arm-only chat once", async () => {
    const shared = chat("a", VIEWER, "host-1");
    const rendered = renderList(
      [shared],
      [chat("a", VIEWER, "host-1"), chat("m", "member", "sandbox-1")],
      2,
      undefined,
    );

    await waitFor(() => {
      expect(rendered.result.current.isSuccess).toBe(true);
    });
    expect(idsOf(rendered.result.current.data)).toEqual([
      `${VIEWER}:a`,
      "member:m",
    ]);
    expect(rendered.result.current.data?.chats[0]).toEqual(shared);
  });

  it("drops the private review inventory when its dialog closes", async () => {
    const rendered = renderList(
      [chat("private-review-row", VIEWER, "host-1")],
      [],
      2,
      "review-1",
    );
    await waitFor(() => {
      expect(rendered.result.current.data?.chats[0]?.identity.chatId).toBe(
        "private-review-row",
      );
    });
    const reads = () =>
      rendered.queryClient.getQueryCache().findAll({
        predicate: (query) => query.queryKey.includes("epic.listCloudChats"),
      });
    expect(reads().map(({ queryKey }) => queryKey.slice(-3))).toEqual([
      [VIEWER, "move-review", "review-1"],
    ]);

    rendered.unmount();

    await waitFor(() => expect(reads()).toHaveLength(0));
  });

  it("accepts a 1.1 snapshot without a public ID field", async () => {
    const { publicId: _publicId, ...legacy } = chat("m", "member", "sandbox-1");
    const rendered = renderList([], [legacy], 1, undefined);

    await waitFor(() => {
      expect(rendered.result.current.data?.chats).toEqual([
        { ...legacy, publicId: null },
      ]);
    });
  });

  it("uses a stated 1.2 ID to find the existing tab after a null update", async () => {
    const row = chat("m", "member", "sandbox-1");
    const publicId = "exposed-m";
    const rendered = renderList([], [row], 2, undefined);
    await waitFor(() => {
      expect(rendered.result.current.data?.chats[0]).toMatchObject({
        publicId: null,
      });
    });
    rendered.receive([{ ...row, publicId }]);
    rendered.receive([{ ...row, title: "New title" }]);

    const address = {
      type: "chat",
      taskId: TASK_ID,
      chatId: row.identity.chatId,
      name: row.title ?? row.identity.chatId,
      hostId: row.ownerHostId,
      ownerHostId: row.ownerHostId,
      ownerUserId: row.identity.ownerUserId,
      ownerTag: row.identity.ownerUserId,
    } as const;
    const existing = makeBoundChatTileRef({ ...address, publicId });
    await waitFor(() => {
      const received = rendered.result.current.data?.chats[0];
      expect(received).toMatchObject({ title: "New title", publicId });
      const request = makeBoundChatTileRef({ ...address, publicId: null });
      expect(request.publicId).toBe(publicId);
      const hit = openTileHit(
        { node: request, dedupe: true, modifiers: null },
        {
          root: pane("existing-pane", [existing.instanceId]),
          activePaneId: "existing-pane",
          tilesByInstanceId: { [existing.instanceId]: existing },
          sizesByGroupId: {},
        },
      );
      expect(hit?.instanceId).toBe(existing.instanceId);
    });
  });

  it("keeps a held viewer ID across a later null for that record", async () => {
    const row = chat("a", VIEWER, "host-1");
    const rendered = renderList(
      [{ ...row, publicId: "exposed-a" }],
      [],
      2,
      undefined,
    );
    await waitFor(() => {
      expect(rendered.result.current.data?.chats[0]?.publicId).toBe(
        "exposed-a",
      );
    });

    rendered.answerWith([{ ...row, title: "New title" }]);
    await act(async () => {
      await rendered.result.current.refetch();
    });
    await waitFor(() => {
      expect(rendered.result.current.data?.chats[0]).toMatchObject({
        title: "New title",
        publicId: "exposed-a",
      });
    });
  });

  it("hides an arm row whose deletion is pending", async () => {
    beginCloudChatDeletion({
      taskId: TASK_ID,
      ownerUserId: "member",
      ownerHostId: "sandbox-1",
      chatId: "m",
    });

    const rendered = renderList(
      [chat("a", VIEWER, "host-1")],
      [chat("m", "member", "sandbox-1")],
      2,
      undefined,
    );

    await waitFor(() => {
      expect(rendered.result.current.isSuccess).toBe(true);
    });
    expect(idsOf(rendered.result.current.data)).toEqual([`${VIEWER}:a`]);
  });

  it("shows the arm's chats, deletions filtered, when the viewer's list errors, while the result stays an error", async () => {
    beginCloudChatDeletion({
      taskId: TASK_ID,
      ownerUserId: "member",
      ownerHostId: "sandbox-1",
      chatId: "gone",
    });

    const rendered = renderList(
      "unsupported",
      [chat("m", "member", "sandbox-1"), chat("gone", "member", "sandbox-1")],
      2,
      undefined,
    );

    await waitFor(() => {
      expect(rendered.result.current.isError).toBe(true);
    });
    expect(rendered.result.current.isSuccess).toBe(false);
    expect(rendered.result.current.error?.code).toBe("E_HOST_UNSUPPORTED");
    expect(idsOf(rendered.result.current.data)).toEqual(["member:m"]);
  });

  it("is the plain error when the viewer's list errors and the arm holds nothing", async () => {
    const rendered = renderList("unsupported", [], 2, undefined);

    await waitFor(() => {
      expect(rendered.result.current.isError).toBe(true);
    });
    expect(rendered.result.current.data).toBeUndefined();
  });

  it("substitutes nothing while the viewer's list is still pending", async () => {
    const rendered = renderList(
      "pending",
      [chat("m", "member", "sandbox-1")],
      2,
      undefined,
    );

    await waitFor(() => {
      expect(rendered.result.current.isFetching).toBe(true);
    });
    expect(rendered.result.current.isPending).toBe(true);
    expect(rendered.result.current.data).toBeUndefined();
  });
});
