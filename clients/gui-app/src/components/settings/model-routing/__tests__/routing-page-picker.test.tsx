import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { VirtuosoMockContext } from "react-virtuoso";
import { afterEach, describe, expect, it, vi } from "vitest";
import { resetNegotiatedManifests } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type { FallbackPolicy } from "@traycer/protocol/host/fallback-policy";
import { TooltipProvider } from "@/components/ui/tooltip";
import { seededRoutingPolicy } from "../routing-draft";
import { RoutingPage } from "../routing-page";
import type { RoutingWriteResult } from "../routing-save-queue";
import { routingComputer } from "./routing-model-fixture";

/** The page with the real picker and model lists, over a mock computer. */

const hostBindingMock = vi.hoisted(() => ({
  current: null as { readonly hostClient: unknown } | null,
}));

vi.mock("@/hooks/providers/use-providers-list-query", () => ({
  useProvidersList: () => ({ data: { providers: [] } }),
  useProvidersListForClient: () => ({ data: { providers: [] } }),
}));
vi.mock("@/hooks/ui/use-mobile-viewport", () => ({
  useIsMobileViewport: () => false,
}));
vi.mock("@/stores/tabs/use-system-tab-modal", () => ({
  useSystemTabModalActions: () => ({ openSettings: vi.fn() }),
}));
vi.mock("@/lib/host/runtime", () => ({
  useHostBinding: () => hostBindingMock.current,
  useHostClient: () => hostBindingMock.current?.hostClient,
  useHostRuntimeClient: () => hostBindingMock.current?.hostClient,
}));

const POLICY: FallbackPolicy = {
  ...seededRoutingPolicy(),
  enabled: true,
  tierGroups: [
    {
      id: "standard",
      candidates: [
        {
          harnessId: "claude",
          modelFamily: "sonnet",
          reasoningEffort: null,
        },
      ],
    },
  ],
  defaultTierGroupId: "standard",
};

function mount(firstWrite: Promise<RoutingWriteResult> | null) {
  const computer = routingComputer({ merges: true, accountsPending: 0 });
  hostBindingMock.current = { hostClient: computer.client };
  const writes: FallbackPolicy[] = [];
  render(
    <QueryClientProvider client={computer.queryClient}>
      {/* jsdom gives the list no height to draw rows in. */}
      <VirtuosoMockContext.Provider
        value={{ viewportHeight: 800, itemHeight: 40 }}
      >
        <TooltipProvider>
          <RoutingPage
            store={{
              read: {
                kind: "ready",
                saved: { policy: POLICY, revision: 1 },
              },
              canEdit: true,
              prepareWrite: (policy) => (revision) => {
                writes.push(policy);
                if (writes.length === 1 && firstWrite !== null)
                  return firstWrite;
                return Promise.resolve({
                  kind: "saved",
                  saved: { policy, revision: (revision ?? 0) + 1 },
                });
              },
              reread: () => Promise.resolve(null),
            }}
            computer={{
              client: computer.client,
              hostId: computer.client.getActiveHostId(),
              hostLabel: "Studio",
              canSimulate: true,
            }}
            readOnlyNote={null}
            inFlightCount={0}
            unreadable={null}
          />
        </TooltipProvider>
      </VirtuosoMockContext.Provider>
    </QueryClientProvider>,
  );
  const models = () =>
    writes
      .at(-1)
      ?.tierGroups[0].candidates.map(
        (entry) =>
          `${entry.modelFamily} ${entry.reasoningEffort ?? "(default)"}`,
      );
  return { computer, writes, models, user: userEvent.setup() };
}

const option = (name: RegExp) => screen.findByRole("option", { name });

afterEach(() => {
  cleanup();
  resetNegotiatedManifests();
});

describe("the page with its picker", () => {
  it("keeps Add model open over later picks and effort steps, replacing one row and saving only the latest", async () => {
    const first = Promise.withResolvers<RoutingWriteResult>();
    const page = mount(first.promise);

    await page.user.click(screen.getByRole("button", { name: "Add model" }));
    await page.user.click(await option(/Opus Max/));
    act(() => screen.getByRole("slider").focus());
    await page.user.keyboard("{ArrowLeft}");
    await page.user.click(await option(/^Opus$/));
    act(() => screen.getByRole("slider").focus());
    await page.user.keyboard("{ArrowLeft}");
    expect(page.writes).toHaveLength(1);

    await act(async () => {
      first.resolve({
        kind: "saved",
        saved: { policy: page.writes[0], revision: 2 },
      });
      await first.promise;
    });

    expect(page.writes).toHaveLength(2);
    expect(page.models()).toEqual(["sonnet (default)", "opus low"]);
    expect(screen.getByRole("slider")).toBeTruthy();
  });

  it("keeps an existing row's picker open through an effort step", async () => {
    const page = mount(null);
    const row = await screen.findByRole("button", {
      name: /^Claude Code.*Sonnet/,
    });

    await page.user.click(row);
    await option(/Opus Max/);
    act(() => screen.getByRole("slider").focus());
    await page.user.keyboard("{ArrowRight}");

    expect(page.models()).toEqual(["sonnet high"]);
    expect(screen.getByRole("slider")).toBeTruthy();
  });

  it("tests a model picked from the chip against the computer's walk", async () => {
    const page = mount(null);

    await page.user.click(screen.getByRole("button", { name: "Test a model" }));
    const panel = screen.getByRole("region", { name: "Test a model" });
    await page.user.click(
      await within(panel).findByRole("button", { name: /Sonnet/ }),
    );
    await page.user.click(await option(/^Opus$/));
    await page.user.keyboard("{Escape}");

    expect(
      within(panel).getByText("Opus isn’t in any tier, so Standard is used."),
    ).toBeTruthy();
    const order = await within(panel).findByRole("list", {
      name: "Order tried",
    });
    expect(await within(order).findByText("Sonnet")).toBeTruthy();
    expect(within(order).getByText("Goes here")).toBeTruthy();
    expect(page.computer.calls).toContain("previewTierGroups");
    expect(page.writes).toHaveLength(0);
  });
});
