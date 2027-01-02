import { afterEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createFakeSandboxBinding,
  refusal,
} from "@/hooks/sandboxes/__tests__/sandbox-binding-fixture";
import { budgetCatalogue } from "@/lib/sandboxes/__tests__/sandbox-catalogue-fixture";
import { installRunnerHostSnapshot } from "@/lib/host/runner-host-snapshot";
import {
  BUYING_CASES,
  enterBuyingCase,
  leaveBuyingCase,
} from "../../../../__tests__/buying-cases";
import { createFakeRunnerHost } from "../../../../__tests__/create-fake-runner-host";

const state = vi.hoisted(() => ({
  binding: null as object | null,
  toastError: vi.fn<(message: string) => void>(),
}));

vi.mock("sonner", () => ({ toast: { error: state.toastError } }));
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostBinding: () => state.binding,
}));
vi.mock("@/lib/host/use-durable-stream-transport", () => ({
  useDurableStreamTransportFactory: () => null,
}));
vi.mock("@/hooks/auth/use-auth-user-query", () => ({
  useAuthUser: () => ({ data: null }),
}));
vi.mock("@/hooks/sandboxes/use-team-bundle-balances", () => ({
  useTeamBundleBalances: () => () => null,
}));
vi.mock("@/hooks/sandboxes/use-sandbox-catalogue-query", () => ({
  useSandboxCatalogue: () => ({
    data: budgetCatalogue(60_000),
    isError: false,
    isFetching: false,
  }),
}));
vi.mock("@/hooks/sandboxes/use-sandbox-defaults", () => ({
  useSandboxDefaultsLookup: () => () => null,
}));
vi.mock("@/hooks/sandboxes/use-task-sandbox-scope", () => ({
  useTaskSandboxScope: () => ({ kind: "any" }),
}));
vi.mock("@/hooks/epic/use-epic-attach-environment-mutation", () => ({
  useEpicAttachEnvironment: () => ({}),
}));
vi.mock("@/components/host/connect-computer-action", () => ({
  ConnectComputerAction: () => null,
}));

import { ComputerNeededActions } from "@/components/host/computer-needed-actions";

afterEach(() => {
  cleanup();
  leaveBuyingCase();
  state.toastError.mockClear();
});

describe.each(BUYING_CASES)(
  "a sandbox start refused for too few credits on $name",
  (buyingCase) => {
    it("says so in a toast", async () => {
      installRunnerHostSnapshot(
        createFakeRunnerHost({
          appStorefront: enterBuyingCase(buyingCase),
        }),
      );
      const binding = createFakeSandboxBinding();
      binding.auth.createSandbox.mockResolvedValue({
        ...refusal(402, "insufficient_credit"),
        shortfallMc: 1_250,
        creditSource: "personal",
      });
      state.binding = {
        ...binding,
        auth: {
          ...binding.auth,
          environmentCloud: () => ({ onOriginSignIn: () => true }),
        },
      };
      render(
        <QueryClientProvider client={new QueryClient()}>
          <ComputerNeededActions placement={null} />
        </QueryClientProvider>,
      );

      fireEvent.click(screen.getByRole("button", { name: "Start a sandbox" }));

      await waitFor(() =>
        expect(state.toastError.mock.calls).toEqual([
          [
            buyingCase.offer === "nothing"
              ? "Not enough credits to start this sandbox for an hour."
              : "Not enough credits. $1.25 more starts this sandbox for an hour.",
          ],
        ]),
      );
    });
  },
);
