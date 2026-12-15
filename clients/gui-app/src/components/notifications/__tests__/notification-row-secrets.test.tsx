import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import type { SandboxGrantRequestDetailResponse } from "@traycer/protocol/host/sandbox-secrets-human-routes";
import type { SecretsNotificationDetail } from "@/lib/notifications/secrets-notification-detail";
import type { MergedNotificationRow } from "@/stores/notifications/merged-notifications";

interface RowState {
  row: MergedNotificationRow | null;
}

const ENVIRONMENT_ID = "11111111-1111-4111-8111-111111111111";
const HOST_ID = "22222222-2222-4222-8222-222222222222";
const REQUEST_ID = "33333333-3333-4333-8333-333333333333";

const DETAIL_RESPONSE: SandboxGrantRequestDetailResponse = {
  requestId: REQUEST_ID,
  environmentId: ENVIRONMENT_ID,
  environmentKind: "personal",
  teamName: null,
  hostId: HOST_ID,
  hostName: "build-box",
  destinationHost: "db.example.com",
  port: 3306,
  protocol: "mysql",
  canDecide: true,
  redacted: false,
  reason: "Run the migration",
  origin: {
    agentId: null,
    epicId: null,
    chatId: null,
    taskRef: null,
    requesterDisplayName: "Agent",
  },
  linkedSecret: null,
  candidates: [],
  github: null,
  status: "pending",
  resolutionKind: null,
  decidedBy: null,
  decidedAt: null,
  createdAt: 1_000,
  expiresAt: 9_999_999_999,
  permittedActions: ["choose", "decline"],
  revision: "rev-1",
};

const mocks = vi.hoisted(() => {
  const state: RowState = { row: null };
  return {
    state,
    onActivate: vi.fn(),
    onAcknowledge: vi.fn(),
    resolveMutate: vi.fn(),
    refetchDetail: vi.fn(),
  };
});

vi.mock("@/stores/notifications/merged-notifications", async (importActual) => {
  const actual =
    await importActual<
      typeof import("@/stores/notifications/merged-notifications")
    >();
  return {
    ...actual,
    useMergedNotificationRow: () => mocks.state.row,
  };
});
vi.mock("@/hooks/host/use-host-directory-entry", () => ({
  useHostDirectoryEntry: () => null,
}));
vi.mock("@/hooks/host/use-reactive-local-host-entry", () => ({
  useReactiveLocalHostEntry: () => null,
}));
vi.mock("@/hooks/agent/use-host-reachability", () => ({
  useRemoteSessionPollReadiness: () => false,
}));
vi.mock("@/providers/use-runner-host", () => ({
  useRunnerHostOrNull: () => null,
}));
vi.mock("@/hooks/sandboxes/use-secret-request-detail-query", () => ({
  useSecretRequestDetailQuery: () => ({
    data: { kind: "ok" as const, detail: DETAIL_RESPONSE },
    isFetching: false,
    isPending: false,
    refetch: mocks.refetchDetail,
  }),
}));
vi.mock("@/hooks/sandboxes/use-secret-request-origin-lookup-query", () => ({
  useSecretRequestOriginLookupQuery: () => ({
    data: undefined,
    isFetching: false,
    isPending: false,
  }),
}));
vi.mock("@/hooks/sandboxes/use-secret-request-resolve-mutation", () => ({
  useSecretRequestResolve: () => ({
    isPending: false,
    mutate: mocks.resolveMutate,
  }),
}));

import { NotificationRow } from "@/components/notifications/notification-row";

type GrantRequestDetail = Extract<
  SecretsNotificationDetail,
  { kind: "grant-request" }
>;

const GRANT: GrantRequestDetail = {
  kind: "grant-request",
  requestId: REQUEST_ID,
  hostId: HOST_ID,
  secretName: "DB_PASSWORD",
  destination: "db.example.com",
  port: 3306,
  protocol: "mysql",
  reason: "Run the migration",
  sandboxName: "build-box",
  environmentId: ENVIRONMENT_ID,
  teamName: null,
  decision: null,
  decidedBy: null,
  canDecide: true,
};

function buildRow(
  overrides: Partial<MergedNotificationRow>,
): MergedNotificationRow {
  return {
    feedId: "host:secret-1",
    source: "host",
    sourceId: "secret-1",
    createdAt: 1_000,
    readAt: null,
    title: "Secret requested",
    body: "DB_PASSWORD • Waiting for your decision",
    payload: { kind: "chat", epicId: "epic-1", chatId: "chat-1" },
    secrets: GRANT,
    hostKind: "secret.grant.requested",
    appLocalKind: null,
    globalEntry: null,
    severity: "needs_action",
    outcome: null,
    resolvedAt: null,
    sourceRef: REQUEST_ID,
    originHostId: HOST_ID,
    category: "task",
    ...overrides,
  };
}

const activeQueryClients: QueryClient[] = [];

function renderRow(row: MergedNotificationRow): HTMLElement {
  mocks.state.row = row;
  mocks.onActivate.mockClear();
  mocks.onAcknowledge.mockClear();
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  activeQueryClients.push(queryClient);
  render(
    <QueryClientProvider client={queryClient}>
      <ul>
        <NotificationRow
          feedId={row.feedId}
          highlightRelocation={false}
          onActivate={mocks.onActivate}
          onAcknowledge={mocks.onAcknowledge}
          virtual={undefined}
        />
      </ul>
    </QueryClientProvider>,
  );
  return screen.getByTestId("notification-entry");
}

beforeEach(() => {
  mocks.state.row = null;
  mocks.onActivate.mockClear();
  mocks.onAcknowledge.mockClear();
  mocks.resolveMutate.mockClear();
  mocks.refetchDetail.mockClear();
});
afterEach(() => {
  cleanup();
  while (activeQueryClients.length > 0) {
    activeQueryClients.pop()?.clear();
  }
});

describe("<NotificationRow /> secrets rows", () => {
  it("renders only the grant-request card without generic row chrome", () => {
    const entry = renderRow(buildRow({ originHostId: null }));
    expect(within(entry).getByTestId("secret-grant-request-card")).toBeTruthy();
    expect(within(entry).queryByTestId("notification-title")).toBeNull();
    expect(within(entry).queryByTestId("notification-body")).toBeNull();
    expect(within(entry).queryByTestId("notification-timestamp")).toBeNull();
    expect(
      within(entry).getAllByTestId("secret-grant-request-origin"),
    ).toHaveLength(1);
    expect(
      within(entry).getAllByTestId("secret-grant-request-timestamp"),
    ).toHaveLength(1);
    expect(entry.textContent).not.toContain(":443");
    expect(entry.textContent).not.toContain("Waiting for your decision");
    expect(
      within(entry).getByTestId("secret-grant-request-decline"),
    ).toBeTruthy();
  });

  it("keeps grant actions outside a navigable row shell", () => {
    const entry = renderRow(buildRow({ originHostId: null }));
    const card = within(entry).getByTestId("secret-grant-request-card");
    expect(card.closest("button")).toBeNull();
    expect(entry.querySelector("button[type='button']")).not.toBe(
      entry.querySelector('[data-testid="notification-entry"] > button'),
    );
    fireEvent.keyDown(entry, { key: "Enter" });
    fireEvent.keyDown(entry, { key: " " });
    expect(mocks.onActivate).not.toHaveBeenCalled();
  });

  it("routes Open chat through onActivate without row-level navigation", () => {
    renderRow(buildRow({ originHostId: null }));
    fireEvent.click(screen.getByTestId("secret-grant-request-open-chat"));
    expect(mocks.onActivate).toHaveBeenCalledTimes(1);
    expect(mocks.onActivate).toHaveBeenCalledWith(mocks.state.row);
  });

  it("omits Open chat when the row has no navigable payload", () => {
    renderRow(buildRow({ payload: null }));
    expect(screen.queryByTestId("secret-grant-request-open-chat")).toBeNull();
  });

  it("withdraws pending actions on a resolved grant request", () => {
    const entry = renderRow(
      buildRow({ resolvedAt: 5_000, body: "DB_PASSWORD • Decided" }),
    );
    expect(within(entry).getByTestId("secret-grant-request-card")).toBeTruthy();
    expect(within(entry).queryByTestId("notification-body")).toBeNull();
    expect(within(entry).queryByTestId("notification-timestamp")).toBeNull();
    expect(entry.textContent).not.toContain("Decided");
    expect(
      within(entry).queryByTestId("secret-grant-request-decline"),
    ).toBeNull();
  });

  it("still renders unread rail and mark-as-read for grant rows", () => {
    const entry = renderRow(buildRow({ originHostId: null }));
    expect(within(entry).getByTestId("notification-unread-rail")).toBeTruthy();
    fireEvent.click(within(entry).getByTestId("notification-mark-read"));
    expect(mocks.onAcknowledge).toHaveBeenCalledTimes(1);
  });

  it("renders no card for a row with no secrets detail", () => {
    const entry = renderRow(
      buildRow({
        title: "Deploy checkout fix",
        secrets: null,
        hostKind: "approval.requested",
      }),
    );
    expect(within(entry).queryByTestId("secret-grant-request-card")).toBeNull();
    expect(within(entry).getByTestId("notification-title").textContent).toBe(
      "Deploy checkout fix",
    );
  });

  it("renders no card when the secrets field is absent", () => {
    const entry = renderRow(buildRow({ secrets: undefined }));
    expect(within(entry).queryByTestId("secret-grant-request-card")).toBeNull();
    expect(within(entry).getByTestId("notification-body").textContent).toBe(
      "DB_PASSWORD • Waiting for your decision",
    );
  });

  it("shows one full-width card for an unanswered team request", () => {
    const entry = renderRow(
      buildRow({
        secrets: {
          ...GRANT,
          environmentId: ENVIRONMENT_ID,
          teamName: "Acme",
        },
      }),
    );
    expect(within(entry).queryByTestId("notification-title")).toBeNull();
    expect(
      within(entry).getByTestId("secret-grant-request-decline"),
    ).toBeTruthy();
  });
});
