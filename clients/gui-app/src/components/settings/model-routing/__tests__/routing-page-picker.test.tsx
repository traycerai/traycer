import { QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { VirtuosoMockContext } from "react-virtuoso";
import { afterEach, describe, expect, it, vi } from "vitest";
import { resetNegotiatedManifests } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type { FallbackPolicy } from "@traycer/protocol/host/fallback-policy";
import type { ProviderCliState } from "@traycer/protocol/host/provider-schemas";
import {
  pinProfile,
  providerState,
} from "@/components/providers/__tests__/profile-pin-fixtures";
import { TooltipProvider } from "@/components/ui/tooltip";
import { seededRoutingPolicy } from "../routing-draft";
import { RoutingPage } from "../routing-page";
import type { RoutingWriteResult } from "../routing-save-queue";
import { routingComputer } from "./routing-model-fixture";

/** The page with the real picker and model lists, over a mock computer. */

const hostBindingMock = vi.hoisted(() => ({
  current: null as { readonly hostClient: unknown } | null,
}));

const providersMock = vi.hoisted(() => ({
  current: [] as readonly ProviderCliState[],
}));
vi.mock("@/hooks/providers/use-providers-list-query", () => ({
  useProvidersList: () => ({ data: { providers: providersMock.current } }),
  useProvidersListForClient: () => ({
    data: { providers: providersMock.current },
  }),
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

let storeCount = 0;

const PLAIN = {
  policy: POLICY,
  accountsPending: 0,
  firstWrite: null,
  merges: true,
  unreadable: [],
};

function mount(input: {
  readonly policy: FallbackPolicy;
  readonly accountsPending: number;
  readonly firstWrite: Promise<RoutingWriteResult> | null;
  readonly merges: boolean;
  readonly unreadable: readonly string[];
}) {
  const { firstWrite } = input;
  const computer = routingComputer({
    merges: input.merges,
    accountsPending: input.accountsPending,
  });
  for (const harnessId of input.unreadable) computer.unreadable.add(harnessId);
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
              key: `picker-${String((storeCount += 1))}`,
              read: {
                kind: "ready",
                readAt: 0,
                saved: { policy: input.policy, revision: 1 },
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

const row = (modelFamily: string) => ({
  harnessId: "claude" as const,
  modelFamily,
  reasoningEffort: null,
});

afterEach(() => {
  cleanup();
  providersMock.current = [];
  resetNegotiatedManifests();
});

describe("the page with its picker", () => {
  it("keeps Add model open over later picks and effort steps, replacing one row and saving only the latest", async () => {
    const first = Promise.withResolvers<RoutingWriteResult>();
    const page = mount({ ...PLAIN, firstWrite: first.promise });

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
    const page = mount(PLAIN);
    const trigger = await screen.findByRole("button", {
      name: /^Claude Code.*Sonnet/,
    });

    await page.user.click(trigger);
    await option(/Opus Max/);
    act(() => screen.getByRole("slider").focus());
    await page.user.keyboard("{ArrowRight}");

    expect(page.models()).toEqual(["sonnet high"]);
    expect(screen.getByRole("slider")).toBeTruthy();
  });

  it("tests a model picked from the chip against the computer's walk", async () => {
    const page = mount(PLAIN);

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

  it("names an account the walk answers with by another of its ids", async () => {
    providersMock.current = [
      providerState({
        providerId: "claude-code",
        authStatus: "authenticated",
        profiles: [
          pinProfile({
            profileId: "listed-work",
            label: "Work",
            kind: "managed",
            enabled: true,
            authStatus: "authenticated",
            aliases: ["folder-work"],
            personNotice: null,
            terminalOnThisComputer: false,
            otherNames: [],
          }),
        ],
      }),
    ];
    const page = mount({
      ...PLAIN,
      policy: {
        ...POLICY,
        tierGroups: [
          { id: "standard", candidates: [row("sonnet"), row("opus")] },
        ],
      },
    });
    page.computer.walkAccount = "folder-work";
    await page.user.click(screen.getByRole("button", { name: "Test a model" }));
    const order = await screen.findByRole("list", { name: "Order tried" });
    expect(await within(order).findByText("Opus on Work")).toBeTruthy();
  });

  it("asks the computer again once the accounts still being checked answer", async () => {
    const page = mount({
      ...PLAIN,
      accountsPending: 1,
      policy: {
        ...POLICY,
        tierGroups: [
          { id: "standard", candidates: [row("sonnet"), row("opus")] },
        ],
      },
    });
    await page.user.click(screen.getByRole("button", { name: "Test a model" }));
    const order = await screen.findByRole("list", { name: "Order tried" });
    await within(order).findByText("Opus");
    expect(within(order).queryByText("Goes here")).toBeNull();
    const asked = () =>
      page.computer.calls.filter((call) => call === "previewTierGroups").length;
    expect(asked()).toBe(1);

    page.computer.accountsPending = 0;
    await act(() => page.computer.queryClient.invalidateQueries());

    await vi.waitFor(() => expect(asked()).toBeGreaterThan(1));
    expect(await within(order).findByText("Goes here")).toBeTruthy();
  });

  it("starts the test on the first row that reaches a model", async () => {
    const page = mount({
      ...PLAIN,
      policy: {
        ...POLICY,
        tierGroups: [
          { id: "standard", candidates: [row("gone*"), row("opus")] },
        ],
      },
    });
    await page.user.click(screen.getByRole("button", { name: "Test a model" }));
    const panel = screen.getByRole("region", { name: "Test a model" });

    expect(
      await within(panel).findByRole("button", { name: /Opus$/ }),
    ).toBeTruthy();
  });

  it("offers to pick a model when no row reaches one", async () => {
    const page = mount({
      ...PLAIN,
      policy: {
        ...POLICY,
        tierGroups: [{ id: "standard", candidates: [row("gone*")] }],
      },
    });
    await page.user.click(screen.getByRole("button", { name: "Test a model" }));

    expect(screen.getByRole("button", { name: "Pick a model" })).toBeTruthy();
  });

  it("still changes the row after a save fails with its picker open", async () => {
    const first = Promise.withResolvers<RoutingWriteResult>();
    const page = mount({ ...PLAIN, firstWrite: first.promise });
    await page.user.click(
      await screen.findByRole("button", { name: /^Claude Code.*Sonnet/ }),
    );
    await page.user.click(await option(/Opus Max/));
    await act(async () => {
      first.resolve({ kind: "failed", message: "Couldn't save." });
      await first.promise;
    });

    await page.user.click(await option(/^Opus$/));

    expect(page.writes).toHaveLength(2);
    expect(page.models()).toEqual(["opus high"]);
  });

  it("keeps one added row through two effort steps in one tick", async () => {
    const page = mount(PLAIN);
    await page.user.click(screen.getByRole("button", { name: "Add model" }));
    await page.user.click(await option(/Haiku/));
    const slider = screen.getByRole("slider");

    // Both steps run before either draws.
    await act(() => {
      fireEvent.keyDown(slider, { key: "ArrowLeft" });
      fireEvent.keyDown(slider, { key: "ArrowRight" });
      return Promise.resolve();
    });

    expect(page.models()).toEqual(["sonnet (default)", "haiku high"]);
  });

  it("names where the chat goes past a provider whose list failed", async () => {
    const page = mount({
      ...PLAIN,
      merges: false,
      unreadable: ["codex"],
      policy: {
        ...POLICY,
        tierGroups: [
          {
            id: "standard",
            candidates: [
              row("sonnet"),
              { ...row("gpt"), harnessId: "codex" as const },
            ],
          },
        ],
      },
    });
    await page.user.click(screen.getByRole("button", { name: "Test a model" }));
    const order = await screen.findByRole("list", { name: "Order tried" });

    expect(
      await within(order).findByText("Goes here", {}, { timeout: 5_000 }),
    ).toBeTruthy();
  });

  it("opens at its trigger's left edge and stays there when a pick moves the trigger", async () => {
    let top = 100;
    const rects = vi
      .spyOn(HTMLElement.prototype, "getBoundingClientRect")
      .mockImplementation(function (this: HTMLElement) {
        return this.hasAttribute("data-add-model")
          ? new DOMRect(300, top, 80, 20)
          : new DOMRect(0, 0, 0, 0);
      });
    const page = mount(PLAIN);
    const placed = () =>
      screen.getByRole("dialog", { name: "Select model" }).parentElement?.style
        .transform;

    await page.user.click(screen.getByRole("button", { name: "Add model" }));
    await vi.waitFor(() => expect(placed()).toContain("translate(300px"));
    expect(
      screen
        .getByRole("dialog", { name: "Select model" })
        .getAttribute("data-align"),
    ).toBe("start");
    const opened = placed();

    // The added row pushes "Add model" down.
    top = 200;
    await page.user.click(await option(/Opus Max/));
    await act(async () => {
      window.dispatchEvent(new Event("resize"));
      await Promise.resolve();
    });

    expect(placed()).toBe(opened);
    rects.mockRestore();
  });
});
