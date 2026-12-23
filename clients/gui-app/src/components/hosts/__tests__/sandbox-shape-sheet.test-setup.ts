import { afterEach, vi } from "vitest";
import { cleanup } from "@testing-library/react";
import { CATALOGUE, state } from "./sandbox-shape-sheet.test-fixtures";

vi.mock("@/hooks/sandboxes/use-sandbox-catalogue-query", async () => {
  const { state: fixtureState } =
    await import("./sandbox-shape-sheet.test-fixtures");
  return {
    useSandboxCatalogue: () => ({
      isPending: false,
      isError: false,
      data: fixtureState.catalogueInUse,
    }),
  };
});

vi.mock("@/hooks/sandboxes/use-sandbox-get-readiness-query", async () => {
  const { sandboxReadinessLine } =
    await import("@/lib/sandboxes/sandbox-readiness");
  const { state: fixtureState } =
    await import("./sandbox-shape-sheet.test-fixtures");
  return {
    useSandboxGetReadiness: (
      _configuration:
        | import("@/lib/sandboxes/sandbox-stage-model").StageConfiguration
        | null,
      shape: import("@/lib/sandboxes/sandbox-stage-model").StageSize | null,
    ) => {
      fixtureState.readinessAsked.push(shape);
      return {
        isSuccess: fixtureState.readinessState.isSuccess,
        isFetching: fixtureState.readinessState.isFetching,
        data: sandboxReadinessLine(fixtureState.catalogueInUse, shape),
      };
    },
  };
});

vi.mock("@/hooks/auth/use-auth-user-query", async () => {
  const { state: fixtureState } =
    await import("./sandbox-shape-sheet.test-fixtures");
  return { useAuthUser: () => ({ data: fixtureState.authUser }) };
});

vi.mock(
  "@/hooks/sandboxes/use-team-bundle-balances",
  async (importOriginal) => {
    const original =
      await importOriginal<
        typeof import("@/hooks/sandboxes/use-team-bundle-balances")
      >();
    return {
      ...original,
      useTeamBundleBalances: () => (teamId: string) =>
        state.teamBalancesMc.get(teamId) ?? null,
    };
  },
);

vi.mock("@/hooks/sandboxes/use-configuration-billing-url", () => ({
  useConfigurationBillingUrl: () => "https://example.test/billing",
}));
vi.mock("@/lib/links/open-link", () => ({
  useOpenLink: () => vi.fn(),
}));

afterEach(() => {
  cleanup();
  state.catalogueInUse = CATALOGUE;
  state.readinessState = { isSuccess: true, isFetching: false };
  state.readinessAsked = [];
  state.authUser = null;
  state.teamBalancesMc.clear();
});
