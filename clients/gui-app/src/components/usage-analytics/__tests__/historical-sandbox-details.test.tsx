import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  queryOptions,
  QueryClient,
  QueryClientProvider,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import type { AuthService } from "@/lib/auth/auth-service";
import { HistoricalSandboxDetails } from "@/components/usage-analytics/historical-sandbox-details";
import {
  sandboxCostFixture,
  sandboxOperationFixture,
  sandboxSummaryFixture,
} from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import { sandboxQueryKeys } from "@/lib/query-keys";

const fixture = vi.hoisted(() => {
  const viewer = "user-1";
  const chosen = {
    identityGeneration: 1,
    accountGeneration: 1,
    sessionFamily: null,
    userId: viewer,
  };
  const auth = {
    chosenSignIn: () => chosen,
    signInCurrent: (captured) => captured === chosen,
    currentAuthEra: () => ({ identity: viewer, credentialGeneration: 1 }),
    listSandboxes: vi.fn<AuthService["listSandboxes"]>(),
    getSandbox: vi.fn<AuthService["getSandbox"]>(),
    getSandboxCost: vi.fn<AuthService["getSandboxCost"]>(),
  } satisfies Pick<
    AuthService,
    | "chosenSignIn"
    | "signInCurrent"
    | "currentAuthEra"
    | "listSandboxes"
    | "getSandbox"
    | "getSandboxCost"
  >;
  const state = {
    status: "signed-in",
    contextMetadata: { userId: viewer },
    shareableTeams: [],
    servingPeer: { kind: "pool" },
  };
  const store = Object.assign(
    (select: (value: typeof state) => unknown) => select(state),
    {
      getState: () => state,
      subscribe: () => () => undefined,
    },
  );
  return {
    auth,
    viewer,
    store,
    directoryKey: ["directory"],
  };
});

vi.mock("@/stores/auth/auth-store", () => ({ useAuthStore: fixture.store }));
vi.mock("@/stores/host/selection-authority-store", () => ({
  useSelectionAuthorityStore: fixture.store,
}));
vi.mock("@/lib/host/runtime", () => ({
  useHostBinding: () => ({ auth: fixture.auth }),
  getHostBindingSnapshot: () => ({ auth: fixture.auth }),
  subscribeHostBindingSnapshot: () => () => undefined,
}));
vi.mock("@/lib/auth/sign-in-moves", () => ({
  signInReadMeta: () => ({}),
  subscribeSignInMoved: () => () => undefined,
}));
vi.mock("@/hooks/environment/use-environment-list-query", () => ({
  settingsEnvironmentListKey: () => fixture.directoryKey,
  useEnvironmentListQuery: () =>
    useQuery(queryOptions({ queryKey: fixture.directoryKey, enabled: false })),
}));
vi.mock("@/lib/host", () => ({
  useHostBinding: () => ({ auth: fixture.auth }),
}));
const rosterKey = ["historical-sandbox-owner-roster"];
function DetailsHarness() {
  const query = useQuery(queryOptions({ queryKey: rosterKey, enabled: false }));
  const entry = useQueryClient()
    .getQueryCache()
    .find({ queryKey: rosterKey, exact: true });
  if (!entry) throw new Error("Missing owner roster");
  return (
    <HistoricalSandboxDetails
      sandboxId="sandbox-history"
      label="Archive"
      owner={{ kind: "mine" }}
      roster={{
        entryHash: entry.queryHash,
        isSuccess: query.isSuccess,
        isPlaceholderData: query.isPlaceholderData,
        refetch: query.refetch,
      }}
    />
  );
}

afterEach(() => {
  cleanup();
  fixture.auth.listSandboxes.mockReset();
  fixture.auth.getSandbox.mockReset();
  fixture.auth.getSandboxCost.mockReset();
});

function mountHistory(stale: boolean) {
  const { auth, viewer } = fixture;
  const row = sandboxSummaryFixture({
    id: "sandbox-history",
    displayName: "Archive",
    state: "destroyed",
    frozen: false,
    environmentId: "personal",
  });
  const cost = sandboxCostFixture({
    sandboxId: row.id,
    state: "destroyed",
    frozen: false,
    charged: {
      computeMillicredits: 35,
      storageMillicredits: 2,
      sinceCreatedAt: row.createdAt,
    },
    segments: [
      {
        state: "awake",
        fromAt: row.createdAt,
        toAt: row.createdAt + 60_000,
        millicredits: 35,
      },
      {
        state: "stopped",
        fromAt: row.createdAt + 60_000,
        toAt: row.createdAt + 120_000,
        millicredits: 2,
      },
    ],
    history: [
      {
        ...sandboxOperationFixture({
          fromState: "creating",
          state: "awake",
          at: row.createdAt,
        }),
        untilAt: row.createdAt + 60_000,
        millicredits: 35,
      },
      {
        ...sandboxOperationFixture({
          fromState: "awake",
          state: "stopped",
          at: row.createdAt + 60_000,
        }),
        untilAt: row.createdAt + 120_000,
        millicredits: 2,
      },
      {
        ...sandboxOperationFixture({
          at: row.createdAt + 120_000,
          fromState: "stopped",
          state: "destroyed",
        }),
        untilAt: null,
        millicredits: 0,
      },
    ],
  });
  auth.getSandbox.mockResolvedValue({ kind: "ok", sandbox: row });
  auth.getSandboxCost.mockResolvedValue({ kind: "ok", cost });
  const client = new QueryClient({
    defaultOptions: {
      queries: {
        gcTime: 0,
        staleTime: Infinity,
        retry: 2,
        queryFn: () => {
          throw new Error("Unexpected background read");
        },
      },
      mutations: { retry: 2 },
    },
  });
  const listKey = sandboxQueryKeys.list(auth, viewer);
  client.setQueryData(fixture.directoryKey, {
    environments: [
      { environmentId: row.environmentId, ownerKind: "user", ownerId: viewer },
    ],
  });
  client.setQueryData(
    listKey,
    { sandboxes: [] },
    { updatedAt: Date.now() - (stale ? 60_001 : 0) },
  );
  client.setQueryData(rosterKey, {
    coverage: "complete",
    sandboxes: [{ sandboxId: row.id, label: row.displayName }],
  });
  const user = userEvent.setup();
  render(
    <QueryClientProvider client={client}>
      <DetailsHarness />
    </QueryClientProvider>,
  );
  const details = () => screen.getByRole("button", { name: "Details" });
  return { auth, row, client, listKey, user, details };
}
it("lets a deliberate second press recover from a failed cost read", async () => {
  const { auth, row, user, details } = mountHistory(false);
  auth.getSandboxCost.mockRejectedValueOnce(new Error("fixture cost failure"));
  expect(auth.getSandbox).not.toHaveBeenCalled();
  await user.click(details());
  await screen.findByRole("alert");
  expect(auth.getSandboxCost).toHaveBeenCalledTimes(1);
  expect(details().hasAttribute("disabled")).toBe(false);
  await user.click(details());
  await screen.findByRole("region", { name: "Historical sandbox details" });
  expect(auth.getSandbox.mock.calls).toEqual([[row.id], [row.id]]);
  expect(auth.getSandboxCost.mock.calls).toEqual([[row.id], [row.id]]);
  expect(screen.queryByRole("alert")).toBeNull();
  const breakdown = screen.getByText("Charge breakdown").parentElement;
  expect(breakdown?.textContent).toContain("By operation");
  expect(breakdown?.textContent).toContain(
    "By segment (same charges as above)",
  );
});

it("requires Details after retrying a failed stale list check", async () => {
  const { auth, row, client, listKey, user, details } = mountHistory(true);
  const listQueryFn = auth.listSandboxes
    .mockRejectedValueOnce(new Error("fixture list failure"))
    .mockResolvedValue({ kind: "ok", response: { sandboxes: [] } });
  await user.click(details());
  await screen.findByRole("button", { name: "Retry checks" });
  expect(listQueryFn).toHaveBeenCalledTimes(1);
  expect(auth.getSandbox).not.toHaveBeenCalled();
  expect(auth.getSandboxCost).not.toHaveBeenCalled();
  expect(
    screen.queryByRole("region", { name: "Historical sandbox details" }),
  ).toBeNull();

  await user.click(screen.getByRole("button", { name: "Retry checks" }));
  await waitFor(() => {
    expect(client.getQueryState(listKey)?.status).toBe("success");
    expect(client.getQueryState(listKey)?.fetchStatus).toBe("idle");
  });
  expect(listQueryFn).toHaveBeenCalledTimes(2);
  expect(auth.getSandbox).not.toHaveBeenCalled();
  expect(auth.getSandboxCost).not.toHaveBeenCalled();
  expect(
    screen.queryByRole("region", { name: "Historical sandbox details" }),
  ).toBeNull();

  await user.click(details());
  await screen.findByRole("region", { name: "Historical sandbox details" });
  expect(auth.getSandbox.mock.calls).toEqual([[row.id]]);
  expect(auth.getSandboxCost.mock.calls).toEqual([[row.id]]);
});
