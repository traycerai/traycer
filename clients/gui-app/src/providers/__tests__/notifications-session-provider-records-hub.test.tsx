import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import * as Y from "yjs";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import {
  NO_SERVING_PEER_DECISION,
  createHostRpcTierPlan,
  settleProcessHostRpcTierPlan,
} from "@traycer-clients/shared/host-client/host-rpc-routing";
import { resetNegotiatedManifests } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { resetNegotiatedStreamVersions } from "@traycer-clients/shared/host-transport/negotiated-stream-version-registry";
import { FakeStreamClient } from "@traycer-clients/shared/host-transport/__testing__/fake-stream-client";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import type { IHostStreamClient } from "@traycer-clients/shared/host-transport/host-stream-client";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { hostRpcRegistry, type HostRpcRegistry } from "@traycer/protocol/host";
import type { HostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import type { HostNotificationsIndicatorStateResponse } from "@traycer/protocol/host/notifications/contracts";
import { NOTIFICATION_EVENT_TYPES } from "@traycer/protocol/notifications/notification-entry";
import type { HostStreamClientBinding } from "@/hooks/host/use-host-stream-client-for";

interface RecordsHubHarness {
  recordsHub: boolean;
  client: HostClient<HostRpcRegistry> | null;
  streamClient: FakeStreamClient | null;
}

const harness = vi.hoisted<RecordsHubHarness>(() => ({
  recordsHub: true,
  client: null,
  streamClient: null,
}));

const directory = vi.hoisted(() => ({
  list: vi.fn(() => Promise.resolve([])),
  onChange: vi.fn(() => ({ dispose: vi.fn() })),
}));

const mockAuth = {
  onChange: vi.fn((_handler: (status: string) => void) => ({
    dispose: vi.fn(),
  })),
  revalidateCurrentContext: vi.fn(() => Promise.resolve(null)),
};

vi.mock("@/hooks/host/use-host-records-hub", () => ({
  useHostRecordsHub: () => harness.recordsHub,
}));

vi.mock("@/lib/host", () => ({
  useHostBinding: () =>
    harness.client === null ? null : { hostClient: harness.client, directory },
  useHostClient: () => harness.client,
  useHostRuntimeClient: () => harness.client,
  useAuthService: () => mockAuth,
}));

vi.mock("@/lib/host/runtime", async (importActual) => {
  const actual = await importActual<typeof import("@/lib/host/runtime")>();
  return {
    ...actual,
    useHostBinding: () =>
      harness.client === null
        ? null
        : { hostClient: harness.client, directory },
  };
});

vi.mock("@/hooks/bots/use-bot-list-changed-subscription", () => ({
  useBotListChangedSubscriptionForHost: () => undefined,
}));

vi.mock("@/lib/host/stream-runtime-context", () => ({
  useStreamMethodSupport: () => "supported",
  useStreamMethodSchemaVersion: () => ({ major: 1, minor: 2 }),
  useStreamMethodSupportFor: () => "supported",
  useStreamMethodSchemaVersionFor: () => ({ major: 1, minor: 2 }),
}));

vi.mock("@/hooks/host/use-reactive-local-host-entry", () => ({
  useReactiveLocalHostEntry: () => mockLocalHostEntry,
}));

vi.mock("@/lib/host/stream-auth-revalidator", () => ({
  useStreamAuthRevalidator: () => ({
    revalidateForReconnect: () => Promise.resolve("rejected" as const),
  }),
}));

vi.mock("@/hooks/host/use-host-stream-client-for", async () => {
  const { remoteAwareOwnerIdentityKey } =
    await import("@/lib/host/transport-key");
  return {
    useHostStreamClientBindingFor: (
      target: HostDirectoryEntry | null,
    ): HostStreamClientBinding | null => {
      if (
        target === null ||
        harness.client === null ||
        harness.streamClient === null
      ) {
        return null;
      }
      const transportKey = remoteAwareOwnerIdentityKey(
        target,
        harness.client.getRequestContextUserId(),
      );
      if (transportKey === null) return null;
      const client: IHostStreamClient<HostStreamRpcRegistry> =
        harness.streamClient;
      return {
        client,
        transportKey,
        pin: () => undefined,
        unpin: () => undefined,
      };
    },
  };
});

vi.mock("@/providers/use-runner-host", () => ({
  useRunnerHostOrNull: () => null,
}));

vi.mock("@/hooks/host/use-addressable-host-id", () => ({
  useAddressableHostId: () => mockLocalHostEntry.hostId,
}));

vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: (hostId: string | null) =>
    harness.client === null || hostId === null
      ? null
      : harness.client.createRequesterForHostId(hostId),
}));

vi.mock("@/hooks/host/use-host-client-for", () => ({
  useHostClientFor: (target: HostDirectoryEntry | null) =>
    target === null || harness.client === null
      ? null
      : harness.client.createRequester(target),
}));

vi.mock("@/hooks/host/use-host-directory-entry", () => ({
  useHostDirectoryEntry: () => mockLocalHostEntry,
}));

vi.mock("@/hooks/notifications/use-notifications", () => ({
  useNotificationShow: () => vi.fn(() => Promise.resolve("presented" as const)),
}));

vi.mock("@/hooks/notifications/use-notification-activation", () => ({
  useNotificationActivationWithNavigate: () => ({
    activate: vi.fn(),
    pendingFeedId: null,
  }),
}));

import { NotificationsSessionProvider } from "@/providers/notifications-session-provider";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  __resetNotificationsStoreForTests,
  useNotificationsStore,
} from "@/stores/notifications/notifications-store";
import { __resetHostNotificationsStoreForTests } from "@/stores/notifications/host-notifications-store";
import { useCloudNotificationsStore } from "@/stores/notifications/cloud-notifications-store";
import { useAppLocalNotificationsStore } from "@/stores/notifications/app-local-notifications-store";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";

settleProcessHostRpcTierPlan(null);

function createHostClient(): HostClient<HostRpcRegistry> {
  const messenger = new MockHostMessenger<HostRpcRegistry>({
    registry: hostRpcRegistry,
    requestId: () => "records-hub-req",
    handlers: {
      "host.notifications.markRead": () => ({}),
      "host.notifications.cloudFeed.markRead": () => ({
        status: "applied",
        version: 1,
      }),
      "host.notifications.indicatorState": () =>
        ({
          epics: {},
          chats: {},
          complete: true,
        }) satisfies HostNotificationsIndicatorStateResponse,
    },
  });
  const client = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: createHostQueryInvalidator(new QueryClient()),
    messenger,
    findHostById: (hostId) =>
      hostId === mockLocalHostEntry.hostId ? mockLocalHostEntry : null,
    routing: {
      plan: createHostRpcTierPlan(null),
      selectedHostId: () => null,
      serving: () => NO_SERVING_PEER_DECISION,
    },
  });
  client.setRequestContext(
    createRequestContextFixture({ origin: "renderer", bearerToken: "token" }),
  );
  return client;
}

describe("NotificationsSessionProvider records hub gating", () => {
  beforeEach(() => {
    resetNegotiatedManifests();
    resetNegotiatedStreamVersions();
    __resetNotificationsStoreForTests();
    __resetHostNotificationsStoreForTests();
    useCloudNotificationsStore.getState().reset();
    useAppLocalNotificationsStore.getState().reset();
    useSelectionAuthorityStore.getState().reset();
    useAuthStore.setState({
      status: "signed-in",
      profile: {
        userId: "user-records-hub",
        userName: "records",
        email: "records@example.com",
      },
      contextMetadata: {
        userId: "user-records-hub",
        username: "records",
      },
      subscriptionStatus: "FREE",
    });
    harness.client = createHostClient();
    harness.streamClient = new FakeStreamClient(true);
  });

  afterEach(() => {
    cleanup();
    __resetNotificationsStoreForTests();
    __resetHostNotificationsStoreForTests();
    useCloudNotificationsStore.getState().reset();
    useAppLocalNotificationsStore.getState().reset();
  });

  it("opens notifications.collab.subscribe instead of notifications.subscribe when recordsHub is true", async () => {
    harness.recordsHub = true;
    const queryClient = new QueryClient();

    render(
      <QueryClientProvider client={queryClient}>
        <NotificationsSessionProvider navigate={vi.fn()}>
          <div />
        </NotificationsSessionProvider>
      </QueryClientProvider>,
    );

    await waitFor(() => {
      expect(
        harness.streamClient?.subscribes.some(
          (sub) => sub.method === "notifications.collab.subscribe",
        ),
      ).toBe(true);
    });

    const streamClient = harness.streamClient;
    expect(streamClient).not.toBeNull();
    if (streamClient === null) return;

    expect(
      streamClient.subscribes.some(
        (sub) => sub.method === "notifications.subscribe",
      ),
    ).toBe(false);

    const collabIndex = streamClient.subscribes.findIndex(
      (sub) => sub.method === "notifications.collab.subscribe",
    );
    const collabSession = streamClient.sessions[collabIndex];
    expect(collabIndex).toBeGreaterThanOrEqual(0);

    act(() => {
      collabSession.emit(
        {
          kind: "snapshot",
          entries: [
            {
              id: "collab-1",
              createdAt: 5000,
              readAt: null,
              event: {
                kind: NOTIFICATION_EVENT_TYPES.COMMENT_ADDED,
                epicId: "epic-9",
                artifactType: "spec",
                artifactId: "spec-9",
                threadId: "thread-9",
                actorName: "Bob",
              },
            },
          ],
          hasBinaryPayload: false,
        },
        null,
      );
    });

    expect(useNotificationsStore.getState().entryIds).toEqual(["collab-1"]);
    expect(useNotificationsStore.getState().unreadCount).toBe(1);
    expect(
      Y.encodeStateAsUpdate(useNotificationsStore.getState().doc).length,
    ).toBe(2);

    act(() => {
      useNotificationsStore.getState().markAsRead("collab-1");
    });

    expect(collabSession.sentFrames).toEqual([
      {
        kind: "markAsRead",
        notificationId: "collab-1",
        hasBinaryPayload: false,
      },
    ]);
  });

  it("tears down notifications.subscribe and opens notifications.collab.subscribe when recordsHub flips true", async () => {
    harness.recordsHub = false;
    const queryClient = new QueryClient();

    const { rerender } = render(
      <QueryClientProvider client={queryClient}>
        <NotificationsSessionProvider navigate={vi.fn()}>
          <div />
        </NotificationsSessionProvider>
      </QueryClientProvider>,
    );

    await waitFor(() => {
      expect(
        harness.streamClient?.subscribes.some(
          (sub) => sub.method === "notifications.subscribe",
        ),
      ).toBe(true);
    });

    const streamClient = harness.streamClient;
    expect(streamClient).not.toBeNull();
    if (streamClient === null) return;

    const legacyIndex = streamClient.subscribes.findIndex(
      (sub) => sub.method === "notifications.subscribe",
    );
    const legacySession = streamClient.sessions[legacyIndex];
    expect(legacyIndex).toBeGreaterThanOrEqual(0);

    harness.recordsHub = true;
    rerender(
      <QueryClientProvider client={queryClient}>
        <NotificationsSessionProvider navigate={vi.fn()}>
          <div />
        </NotificationsSessionProvider>
      </QueryClientProvider>,
    );

    await waitFor(() => {
      expect(
        streamClient.subscribes.some(
          (sub) => sub.method === "notifications.collab.subscribe",
        ),
      ).toBe(true);
    });
    expect(legacySession.closed).toBe(true);
  });
});
