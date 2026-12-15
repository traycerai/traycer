import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import {
  chatProjection,
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { NeedsYouItem } from "@/components/notifications/needs-you-item";
import type { NeedsYouItem as NeedsYouItemData } from "@/stores/notifications/needs-you-items";
import type { SecretsNotificationDetail } from "@/lib/notifications/secrets-notification-detail";
import type { MergedNotificationRow } from "@/stores/notifications/merged-notifications";

const ROW: MergedNotificationRow = {
  feedId: "host:approval-1",
  source: "host",
  sourceId: "approval-1",
  createdAt: 1_000,
  readAt: null,
  title: "Approval requested",
  body: "Waiting for approval",
  payload: null,
  secrets: null,
  hostKind: "approval.requested",
  appLocalKind: null,
  globalEntry: null,
  severity: "needs_action",
  outcome: null,
  resolvedAt: null,
  sourceRef: "approval-1",
  originHostId: null,
  category: "task",
};

function renderWithQueries(ui: ReactNode): void {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  render(<QueryClientProvider client={queryClient}>{ui}</QueryClientProvider>);
}

function buildItem(overrides: Partial<NeedsYouItemData>): NeedsYouItemData {
  return {
    row: ROW,
    reason: "approval",
    ask: "Approval requested",
    taskTitle: "Deploy checkout fix",
    agentTitle: "Deploy agent",
    createdAt: Date.now(),
    ...overrides,
  };
}

const DETAIL_RESPONSE = {
  requestId: "33333333-3333-4333-8333-333333333333",
  environmentId: "11111111-1111-4111-8111-111111111111",
  environmentKind: "personal" as const,
  teamName: null,
  hostId: "22222222-2222-4222-8222-222222222222",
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
  status: "pending" as const,
  resolutionKind: null,
  decidedBy: null,
  decidedAt: null,
  createdAt: 1_000,
  expiresAt: 9_999_999_999,
  permittedActions: ["choose", "decline"] as const,
  revision: "rev-1",
};

vi.mock("@/hooks/sandboxes/use-secret-request-detail-query", () => ({
  useSecretRequestDetailQuery: () => ({
    data: { kind: "ok" as const, detail: DETAIL_RESPONSE },
    isFetching: false,
    isPending: false,
    refetch: vi.fn(),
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
  useSecretRequestResolve: () => ({ isPending: false, mutate: vi.fn() }),
}));

describe("<NeedsYouItem />", () => {
  afterEach(() => {
    cleanup();
    coolAllEpics();
  });

  it("renders shared grant controls for secret.grant.requested without a navigable shell", () => {
    const onActivate = vi.fn();
    const secrets: Extract<
      SecretsNotificationDetail,
      { kind: "grant-request" }
    > = {
      kind: "grant-request",
      requestId: "33333333-3333-4333-8333-333333333333",
      hostId: "22222222-2222-4222-8222-222222222222",
      secretName: "DB_PASSWORD",
      destination: "db.example.com",
      port: 3306,
      protocol: "mysql",
      reason: "Run the migration",
      sandboxName: "build-box",
      environmentId: "11111111-1111-4111-8111-111111111111",
      teamName: null,
      decision: null,
      decidedBy: null,
      canDecide: true,
    };
    const row: MergedNotificationRow = {
      ...ROW,
      feedId: "host:secret-1",
      hostKind: "secret.grant.requested",
      payload: null,
      secrets,
      title: "Secret requested",
    };
    renderWithQueries(
      <NeedsYouItem
        item={{
          row,
          reason: "secret",
          ask: "Secret requested",
          taskTitle: "Secret requested",
          agentTitle: null,
          createdAt: 1_000,
        }}
        onActivate={onActivate}
      />,
    );
    const item = screen.getByTestId("needs-you-item");
    expect(item.tagName).toBe("DIV");
    expect(screen.getByTestId("secret-grant-request-card")).toBeTruthy();
    fireEvent.click(item);
    expect(onActivate).not.toHaveBeenCalled();
  });

  it("routes Open chat through onActivate when the row has a chat payload", () => {
    const onActivate = vi.fn();
    const secrets: Extract<
      SecretsNotificationDetail,
      { kind: "grant-request" }
    > = {
      kind: "grant-request",
      requestId: "33333333-3333-4333-8333-333333333333",
      hostId: "22222222-2222-4222-8222-222222222222",
      secretName: "DB_PASSWORD",
      destination: "db.example.com",
      port: 3306,
      protocol: "mysql",
      reason: "Run the migration",
      sandboxName: "build-box",
      environmentId: "11111111-1111-4111-8111-111111111111",
      teamName: null,
      decision: null,
      decidedBy: null,
      canDecide: true,
    };
    const row: MergedNotificationRow = {
      ...ROW,
      feedId: "host:secret-1",
      hostKind: "secret.grant.requested",
      payload: { kind: "chat", epicId: "epic-1", chatId: "chat-1" },
      secrets,
      title: "Secret requested",
    };
    renderWithQueries(
      <NeedsYouItem
        item={{
          row,
          reason: "secret",
          ask: "Secret requested",
          taskTitle: "Secret requested",
          agentTitle: null,
          createdAt: 1_000,
        }}
        onActivate={onActivate}
      />,
    );
    fireEvent.click(screen.getByTestId("secret-grant-request-open-chat"));
    expect(onActivate).toHaveBeenCalledWith(row);
  });

  it("renders as one button carrying the reason, and activates on click", () => {
    const onActivate = vi.fn();
    render(<NeedsYouItem item={buildItem({})} onActivate={onActivate} />);

    const button = screen.getByTestId("needs-you-item");
    expect(button.tagName).toBe("BUTTON");
    expect(button.getAttribute("data-needs-you-reason")).toBe("approval");
    expect(button.getAttribute("data-notification-id")).toBe("host:approval-1");
    expect(button.textContent).toContain("Approval requested");
    expect(button.textContent).toContain("Deploy checkout fix · Deploy agent");

    fireEvent.click(button);
    expect(onActivate).toHaveBeenCalledWith(ROW);
  });

  it("gives approval and reply distinct icons, not colour alone", () => {
    const { rerender } = render(
      <NeedsYouItem
        item={buildItem({ reason: "approval" })}
        onActivate={() => undefined}
      />,
    );
    expect(
      screen
        .getByTestId("needs-you-item")
        .querySelector('[data-status-glyph="approval"]'),
    ).not.toBeNull();

    rerender(
      <NeedsYouItem
        item={buildItem({ reason: "reply" })}
        onActivate={() => undefined}
      />,
    );
    expect(
      screen
        .getByTestId("needs-you-item")
        .querySelector('[data-status-glyph="interview"]'),
    ).not.toBeNull();
  });

  it("falls back to the task title alone when there is no agent title", () => {
    render(
      <NeedsYouItem
        item={buildItem({ agentTitle: null })}
        onActivate={() => undefined}
      />,
    );

    const button = screen.getByTestId("needs-you-item");
    expect(button.textContent).toContain("Deploy checkout fix");
    expect(button.textContent).not.toContain("·");
  });

  it("leads a bot's item with its mascot and the reason's glyph as the badge", () => {
    warmEpic("epic-1", [chatProjection("bot", { chatKind: "bot" })]);
    const row: MergedNotificationRow = {
      ...ROW,
      payload: { kind: "chat", epicId: "epic-1", chatId: "bot" },
    };
    render(
      <NeedsYouItem
        item={buildItem({ row, reason: "approval" })}
        onActivate={() => undefined}
      />,
    );

    const mark = screen.getByTestId("notification-chat-mark");
    expect(mark.querySelector('[data-testid="bot-mascot-bot"]')).not.toBeNull();
    expect(
      screen
        .getByTestId("notification-mark-badge")
        .querySelector('[data-status-glyph="approval"]'),
    ).not.toBeNull();
  });

  it("keeps the plain reason glyph for a chat whose task is not open", () => {
    const row: MergedNotificationRow = {
      ...ROW,
      payload: { kind: "chat", epicId: "epic-1", chatId: "bot" },
    };
    render(
      <NeedsYouItem item={buildItem({ row })} onActivate={() => undefined} />,
    );

    expect(screen.queryByTestId("notification-chat-mark")).toBeNull();
    expect(
      screen
        .getByTestId("needs-you-item")
        .querySelector('[data-status-glyph="approval"]'),
    ).not.toBeNull();
  });

  it("leads a chat's item with the sender's mascot when its task is not open", () => {
    const row: MergedNotificationRow = {
      ...ROW,
      payload: { kind: "chat", epicId: "epic-1", chatId: "bot" },
      chatSender: {
        chatKind: "bot",
        bot: { chatId: "docs-bot", title: "Docs bot", appearance: null },
      },
    };
    render(
      <NeedsYouItem item={buildItem({ row })} onActivate={() => undefined} />,
    );

    expect(
      screen
        .getByTestId("notification-chat-mark")
        .querySelector('[data-testid="bot-mascot-docs-bot"]'),
    ).not.toBeNull();
  });

  it("keeps request.opened secret prompts as navigation-only rows", () => {
    const onActivate = vi.fn();
    const row: MergedNotificationRow = {
      ...ROW,
      hostKind: "request.opened",
      requestKind: "secret",
      payload: { kind: "chat", epicId: "epic-1", chatId: "chat-1" },
    };
    render(
      <NeedsYouItem
        item={buildItem({
          row,
          reason: "secret",
          ask: "Needs secret for api.acme.test",
        })}
        onActivate={onActivate}
      />,
    );

    const button = screen.getByTestId("needs-you-item");
    expect(button.tagName).toBe("BUTTON");
    fireEvent.click(button);
    expect(onActivate).toHaveBeenCalledTimes(1);
  });
});
