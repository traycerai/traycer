import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ScopedSandboxRetry } from "@/components/settings/panels/scoped-sandbox-create";
import { sandboxSummaryFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import { ReviewSandbox } from "../sandbox-start-review";

const offer = vi.hoisted(() => vi.fn());
vi.mock("@/hooks/sandboxes/use-sandbox-offer", () => ({
  useSandboxOffer: offer,
}));

afterEach(cleanup);

const home = {
  id: "prod",
  name: "Production",
  owner: "Acme",
  ownerId: "acme",
  personal: false,
  isDefault: false,
  ownerCount: 2,
  everyone: true,
  role: "Editor",
  generation: "1",
  capabilities: ["createSandbox", "createWork", "read"],
} as const;
const summary = sandboxSummaryFixture({
  state: "failed",
  environmentId: home.id,
});

describe.each(["start", "retry"])("sandbox %s", (action) => {
  it.each([
    {
      contacts: [],
      expected: "Production has reached its spending limit for this month.",
    },
    {
      contacts: ["Meera", "Ravi"],
      expected:
        "Production has reached its spending limit for this month. Meera, Ravi can raise it.",
    },
  ])(
    "shows the spending limit with contacts $contacts",
    ({ contacts, expected }) => {
      offer.mockReturnValue({
        answer: { kind: "spendLimit", contacts },
        query: { isFetching: false },
      });
      const client = new QueryClient({
        defaultOptions: { queries: { gcTime: 0, retry: false } },
      });
      render(
        <QueryClientProvider client={client}>
          {action === "start" ? (
            <ReviewSandbox
              review={{
                home,
                taskId: null,
                userId: "user",
                shape: { ...summary, idleMinutes: 10 },
                finish: vi.fn(),
              }}
            />
          ) : (
            <ScopedSandboxRetry home={home} summary={summary} close={vi.fn()} />
          )}
        </QueryClientProvider>,
      );
      expect(screen.getByRole("alert").textContent).toBe(expected);
    },
  );
});
