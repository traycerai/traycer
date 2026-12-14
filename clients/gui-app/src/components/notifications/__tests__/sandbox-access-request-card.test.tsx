import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type Mock,
} from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { SandboxAccessDecision } from "@traycer/protocol/host/sandbox-secrets";
import type { SecretRequestDecideFetchResult } from "@traycer-clients/shared/host-client/sandbox-secrets";
import type { SecretsNotificationDetail } from "@/lib/notifications/secrets-notification-detail";
import type { MergedNotificationRow } from "@/stores/notifications/merged-notifications";

type DecideSandboxAccessRequest = (
  environmentId: string | null,
  requestId: string,
  decision: SandboxAccessDecision,
) => Promise<SecretRequestDecideFetchResult>;

interface FakeBinding {
  readonly auth: {
    readonly decideSandboxAccessRequest: Mock<DecideSandboxAccessRequest>;
  };
}

const mocks = vi.hoisted(() => ({
  row: null as MergedNotificationRow | null,
  binding: null as FakeBinding | null,
}));

vi.mock("@/stores/notifications/merged-notifications", async (importActual) => {
  const actual =
    await importActual<
      typeof import("@/stores/notifications/merged-notifications")
    >();
  return { ...actual, useMergedNotificationRow: () => mocks.row };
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
vi.mock("@/lib/auth-error-toast", () => ({ toastFromAuthError: vi.fn() }));
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostBinding: () => mocks.binding,
}));

import { NotificationRow } from "@/components/notifications/notification-row";

type GrantRequestDetail = Extract<
  SecretsNotificationDetail,
  { kind: "grant-request" }
>;

const AZURE: GrantRequestDetail = {
  kind: "grant-request",
  requestId: "request-1",
  secretName: null,
  destination: "mystore.blob.core.windows.net",
  port: null,
  protocol: null,
  access: "azure_independent",
  reason: "Read the build cache",
  sandboxName: "build-box",
  environmentId: "env-1",
  teamName: null,
  decision: null,
  decidedBy: null,
};

const V6A_SENTENCE =
  "Azure access is approved and verified for this sandbox on its own, with no extra key and the same Azure charges.";

function buildRow(
  detail: GrantRequestDetail,
  resolvedAt: number | null,
): MergedNotificationRow {
  return {
    feedId: "host:secret-1",
    source: "host",
    sourceId: "secret-1",
    createdAt: 1_000,
    readAt: null,
    title: "Azure access requested",
    body: "A sandbox agent • Waiting for your decision",
    payload: { kind: "chat", epicId: "epic-1", chatId: "chat-1" },
    secrets: detail,
    hostKind: "secret.grant.requested",
    appLocalKind: null,
    globalEntry: null,
    severity: "needs_action",
    outcome: null,
    resolvedAt,
    sourceRef: "request-1",
    originHostId: null,
    category: "task",
  };
}

function renderRow(
  detail: GrantRequestDetail,
  resolvedAt: number | null,
): HTMLElement {
  const row = buildRow(detail, resolvedAt);
  mocks.row = row;
  render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { mutations: { retry: false } } })
      }
    >
      <ul>
        <NotificationRow
          feedId={row.feedId}
          highlightRelocation={false}
          onActivate={vi.fn()}
          onAcknowledge={vi.fn()}
          virtual={undefined}
        />
      </ul>
    </QueryClientProvider>,
  );
  return screen.getByTestId("notification-entry");
}

function buttonLabels(card: HTMLElement): readonly string[] {
  return within(card)
    .queryAllByRole("button")
    .map((button) => button.textContent.trim());
}

let decide: FakeBinding["auth"]["decideSandboxAccessRequest"];

beforeEach(() => {
  decide = vi.fn<DecideSandboxAccessRequest>(() =>
    Promise.resolve({ kind: "ok", status: "approved", decidedBy: null }),
  );
  mocks.binding = { auth: { decideSandboxAccessRequest: decide } };
});
afterEach(() => {
  cleanup();
  mocks.row = null;
  mocks.binding = null;
});

describe("<SandboxAccessRequestCard /> on an azure_independent row", () => {
  it("renders the access card, not the secret card, with account, service, sandbox and the terms", () => {
    const entry = renderRow(AZURE, null);

    expect(within(entry).queryByTestId("secret-grant-request-card")).toBeNull();
    const card = within(entry).getByTestId("sandbox-access-request-card");
    expect(
      within(card).getByTestId("sandbox-access-request-account").textContent,
    ).toBe("mystore");
    expect(within(card).getByText("blob")).toBeTruthy();
    expect(within(card).getByText("build-box")).toBeTruthy();
    expect(
      within(card).getByTestId("sandbox-access-request-terms").textContent,
    ).toBe(V6A_SENTENCE);
    expect(buttonLabels(card)).toEqual(["Approve access again", "Decline"]);
    expect(within(card).queryByText(/all sandboxes/iu)).toBeNull();
  });

  it("posts the approval for the request and says it was approved", async () => {
    const entry = renderRow(AZURE, null);

    fireEvent.click(screen.getByText("Approve access again"));

    await waitFor(() =>
      expect(
        within(entry).getByTestId("sandbox-access-request-outcome").textContent,
      ).toBe("Approved for this sandbox on its own."),
    );
    expect(decide).toHaveBeenCalledWith("env-1", "request-1", "approve");
    expect(screen.queryByText("Approve access again")).toBeNull();
  });

  it("posts a decline", async () => {
    renderRow(AZURE, null);

    fireEvent.click(screen.getByText("Decline"));

    await waitFor(() =>
      expect(decide).toHaveBeenCalledWith("env-1", "request-1", "decline"),
    );
  });

  it("says Already answered on a 409", async () => {
    decide.mockResolvedValue({
      kind: "conflict",
      status: "declined",
      code: null,
      decidedBy: null,
    });
    const entry = renderRow(AZURE, null);

    fireEvent.click(screen.getByText("Approve access again"));

    await waitFor(() =>
      expect(
        within(entry).getByTestId("sandbox-access-request-outcome").textContent,
      ).toMatch(/^Already answered\. /u),
    );
  });

  it("says Azure couldn't verify it on verify_failed, and keeps the answers to try again", async () => {
    decide.mockResolvedValueOnce({
      kind: "conflict",
      status: "pending",
      code: "verify_failed",
      decidedBy: null,
    });
    const entry = renderRow(AZURE, null);

    fireEvent.click(screen.getByText("Approve access again"));

    await waitFor(() =>
      expect(
        within(entry).getByTestId("sandbox-access-request-outcome").textContent,
      ).toBe(
        "Azure couldn't verify this access. Nothing was approved; try again.",
      ),
    );
    fireEvent.click(screen.getByText("Approve access again"));

    await waitFor(() =>
      expect(
        within(entry).getByTestId("sandbox-access-request-outcome").textContent,
      ).toBe("Approved for this sandbox on its own."),
    );
    expect(decide).toHaveBeenCalledTimes(2);
  });

  it.each([
    ["an unknown access", { ...AZURE, access: "gcp_independent" }],
    [
      "a destination outside core.windows.net",
      { ...AZURE, destination: "mystore.blob.example.com" },
    ],
  ])("offers only Decline for %s", (_name, detail) => {
    const entry = renderRow(detail, null);

    expect(
      buttonLabels(within(entry).getByTestId("sandbox-access-request-card")),
    ).toEqual(["Decline"]);
    expect(
      within(entry).getByTestId("sandbox-access-request-unknown").textContent,
    ).toBe("Update Traycer to approve this request.");
    expect(within(entry).queryByText(V6A_SENTENCE)).toBeNull();
  });

  it("shows no buttons on a resolved row", () => {
    const entry = renderRow({ ...AZURE, decision: "approved" }, 5_000);

    expect(
      within(entry).getByTestId("sandbox-access-request-card"),
    ).toBeTruthy();
    expect(
      buttonLabels(within(entry).getByTestId("sandbox-access-request-card")),
    ).toEqual([]);
  });
});
