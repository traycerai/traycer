import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { refusal } from "@/hooks/sandboxes/__tests__/sandbox-binding-fixture";
import { sandboxSummaryFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import { SandboxOperationError } from "@/hooks/sandboxes/sandbox-failure-copy";
import { sandboxMutationKeys } from "@/lib/query-keys";
import { RunnerHostContext } from "@/providers/runner-host-context";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  BUYING_CASES,
  enterBuyingCase,
  leaveBuyingCase,
  SAYS_OF_BUYING,
} from "../../../../__tests__/buying-cases";
import { createFakeRunnerHost } from "../../../../__tests__/create-fake-runner-host";

vi.mock("@/hooks/sandboxes/use-sandbox-configurations", async (load) => ({
  ...(await load<
    typeof import("@/hooks/sandboxes/use-sandbox-configurations")
  >()),
  useSandboxConfigurations: () => ({
    configurations: [{ kind: "personal" }],
    teamEnvironmentIds: new Set(),
    complete: true,
    personalEnvironmentId: "env-personal",
  }),
  useSandboxWakeString: () => null,
}));
vi.mock("@/hooks/sandboxes/use-sandbox-costs-query", () => ({
  useSandboxCosts: () => ({ data: undefined }),
  useSandboxCost: () => ({ data: undefined, isLoading: false }),
}));
vi.mock("@/hooks/sandboxes/use-team-billing-admin", () => ({
  useOffersAddCredits: () => true,
}));
vi.mock("@/hooks/sandboxes/use-account-credits", () => ({
  useSandboxPayerLost: () => () => false,
}));

import { SandboxActivityGroup } from "@/components/hosts/sandbox-activity";

afterEach(() => {
  cleanup();
  leaveBuyingCase();
  useAuthStore.setState({ contextMetadata: null });
});

describe.each(BUYING_CASES)(
  "a wake refused for too few credits on $name",
  (buyingCase) => {
    it("is told on the sandbox's activity", async () => {
      useAuthStore.setState({
        contextMetadata: { userId: "u1", username: "ada" },
      });
      const summary = sandboxSummaryFixture({
        id: "sbx_1",
        state: "suspended",
        createdBy: null,
        environmentId: "env-personal",
      });
      const client = new QueryClient();
      const wake = client.getMutationCache().build(client, {
        mutationKey: sandboxMutationKeys.verb(summary.id),
        mutationFn: () =>
          Promise.reject(
            new SandboxOperationError({
              ...refusal(402, "insufficient_credit"),
              shortfallMc: 1_250,
              creditSource: "personal",
            }),
          ),
        onMutate: () => ({ userId: "u1" }),
        retry: false,
      });
      await act(async () => {
        await wake.execute("resume").catch(() => undefined);
      });

      render(
        <RunnerHostContext
          value={createFakeRunnerHost({
            appStorefront: enterBuyingCase(buyingCase),
          })}
        >
          <QueryClientProvider client={client}>
            <SandboxActivityGroup summary={summary} />
          </QueryClientProvider>
        </RunnerHostContext>,
      );

      const failure = screen.getByTestId("sandbox-activity-operation-failure");
      const cause = "Your credits don't cover an hour of this sandbox.";
      expect(failure.children[1].textContent).toBe(
        {
          link: `${cause} Add $1.25 and try again.`,
          words: `${cause} You can add credit on our website.`,
          nothing: cause,
        }[buyingCase.offer],
      );
      if (buyingCase.offer === "nothing") {
        expect(failure.textContent).not.toMatch(SAYS_OF_BUYING);
      }
    });
  },
);
