import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const scene = vi.hoisted(() => ({
  providers: [] as ReadonlyArray<unknown>,
  phone: false,
}));
const hostBindingMock = vi.hoisted(() => ({
  current: null as { readonly hostClient: unknown } | null,
}));

vi.mock("@/hooks/providers/use-providers-list-query", () => ({
  useProvidersList: () => ({ data: { providers: scene.providers } }),
  useProvidersListForClient: (client: unknown) => ({
    data: client === null ? undefined : { providers: scene.providers },
  }),
}));
vi.mock("@/hooks/ui/use-mobile-viewport", () => ({
  useIsMobileViewport: () => scene.phone,
}));
vi.mock("@/stores/tabs/use-system-tab-modal", () => ({
  useSystemTabModalActions: () => ({ openSettings: vi.fn() }),
}));
vi.mock("@/lib/host/runtime", () => ({
  useHostBinding: () => hostBindingMock.current,
  useHostClient: () => hostBindingMock.current?.hostClient,
  useHostRuntimeClient: () => hostBindingMock.current?.hostClient,
}));

import { act, cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { VirtuosoMockContext } from "react-virtuoso";
import { resetNegotiatedManifests } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type { TierCandidate } from "@traycer/protocol/host/fallback-policy";
import type { ProviderCliState } from "@traycer/protocol/host/provider-schemas";
import {
  legacyProfile,
  providerState,
} from "@/components/providers/__tests__/profile-pin-fixtures";
import {
  RoutingModelPicker,
  type RoutingModelPickerProps,
} from "@/components/settings/model-routing/routing-model-picker";
import { routingComputer } from "@/components/settings/model-routing/__tests__/routing-model-fixture";
import { TooltipProvider } from "@/components/ui/tooltip";
import { createAppQueryClient } from "@/lib/query-client";

const queryClients: QueryClient[] = [];

function computer(input: {
  readonly merges: boolean;
  readonly accountsPending: number;
}) {
  const made = routingComputer(input);
  queryClients.push(made.queryClient);
  hostBindingMock.current = { hostClient: made.client };
  return made;
}

function signedOutTerminal(
  providerId: "claude-code" | "codex",
  managedSignedIn: boolean,
): ProviderCliState {
  return providerState({
    providerId,
    authStatus: "unauthenticated",
    profiles: [
      legacyProfile({
        profileId: "ambient",
        label: "Terminal",
        kind: "ambient",
        enabled: true,
        authStatus: "unauthenticated",
      }),
      ...(managedSignedIn
        ? [
            legacyProfile({
              profileId: "work",
              label: "Work account",
              kind: "managed",
              enabled: true,
              authStatus: "authenticated",
            }),
          ]
        : []),
    ],
  });
}

function open(input: {
  readonly client: RoutingModelPickerProps["client"];
  readonly tabs: RoutingModelPickerProps["tabs"];
  readonly value: TierCandidate | null;
}) {
  const onCommit = vi.fn();
  const queryClient = queryClients.at(-1) ?? createAppQueryClient();
  render(
    <QueryClientProvider client={queryClient}>
      {/* jsdom gives the list no height to draw rows in. */}
      <VirtuosoMockContext.Provider
        value={{ viewportHeight: 800, itemHeight: 40 }}
      >
        <TooltipProvider delayDuration={0}>
          <RoutingModelPicker
            client={input.client}
            tabs={input.tabs}
            value={input.value}
            onCommit={onCommit}
            trigger={<button type="button">Add model</button>}
          />
        </TooltipProvider>
      </VirtuosoMockContext.Provider>
    </QueryClientProvider>,
  );
  return { onCommit, user: userEvent.setup() };
}

const trigger = () => screen.getByRole("button", { name: "Add model" });
const option = (name: RegExp) => screen.findByRole("option", { name });

beforeEach(() => {
  scene.providers = [];
  scene.phone = false;
});

afterEach(() => {
  cleanup();
  for (const queryClient of queryClients.splice(0)) queryClient.clear();
  resetNegotiatedManifests();
  vi.useRealTimers();
});

describe("RoutingModelPicker", () => {
  it("picks from the merged list by keyboard, with no account and no commands", async () => {
    // Codex has no account signed in, so the picker opens on Claude.
    scene.providers = [
      signedOutTerminal("codex", false),
      signedOutTerminal("claude-code", true),
    ];
    const host = computer({ merges: true, accountsPending: 0 });
    const { onCommit, user } = open({
      client: host.client,
      tabs: "model-and-pattern",
      value: null,
    });

    await user.tab();
    await user.keyboard("{Enter}");
    await option(/Opus Max/);
    const search = screen.getByRole("textbox", {
      name: "Search Claude models",
    });
    await vi.waitFor(() => expect(document.activeElement).toBe(search));
    expect(screen.queryByRole("option", { name: /Default/ })).toBeNull();
    expect(screen.queryByText(/Work account|Terminal/)).toBeNull();

    await user.keyboard("max{Enter}");
    expect(onCommit).toHaveBeenLastCalledWith(
      { harnessId: "claude", modelFamily: "opus-max", reasoningEffort: "max" },
      null,
    );
    // The slider has that model's own levels, one step down from "max".
    act(() => screen.getByRole("slider").focus());
    await user.keyboard("{ArrowLeft}");
    expect(onCommit).toHaveBeenLastCalledWith(
      { harnessId: "claude", modelFamily: "opus-max", reasoningEffort: "high" },
      { harnessId: "claude", modelFamily: "opus-max", reasoningEffort: "max" },
    );
    // The picker stays open, and a second pick replaces the first.
    await user.clear(search);
    await user.keyboard("sonnet{Enter}");
    expect(onCommit).toHaveBeenLastCalledWith(
      { harnessId: "claude", modelFamily: "sonnet", reasoningEffort: "low" },
      { harnessId: "claude", modelFamily: "opus-max", reasoningEffort: "high" },
    );
    expect(host.calls).not.toContain("listCommands");
    expect(host.calls).not.toContain("listModels");

    await user.keyboard("{Escape}{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
    await vi.waitFor(() => expect(document.activeElement).toBe(trigger()));
  });

  it("numbers a pattern's matches and never marks a model for it", async () => {
    const host = computer({ merges: true, accountsPending: 0 });
    const value: TierCandidate = {
      harnessId: "claude",
      modelFamily: "opus*",
      reasoningEffort: null,
    };
    const { onCommit, user } = open({
      client: host.client,
      tabs: "model-and-pattern",
      value,
    });

    await user.click(trigger());
    const matches = await screen.findByRole("list", {
      name: "Models this pattern matches",
    });
    await vi.waitFor(() =>
      expect(
        within(matches)
          .getAllByRole("listitem")
          .map((item) => item.textContent),
      ).toEqual(["1Opus Max", "2Opus"]),
    );
    expect(screen.queryByRole("textbox", { name: /Search/ })).toBeNull();
    screen.getByRole("tablist", { name: "Model providers" });
    // Unchanged, so there is nothing to save.
    expect(
      screen
        .getByRole("button", { name: "Use this pattern" })
        .hasAttribute("disabled"),
    ).toBe(true);

    await user.click(screen.getByRole("tab", { name: /One model/ }));
    await option(/Opus Max/);
    expect(screen.queryByRole("option", { selected: true })).toBeNull();

    await user.click(screen.getByRole("tab", { name: /Pattern/ }));
    const input = screen.getByRole("textbox", { name: "Pattern" });
    await user.clear(input);
    await user.type(input, "*sonnet*{Enter}");
    expect(onCommit).toHaveBeenLastCalledWith(
      {
        harnessId: "claude",
        modelFamily: "*sonnet*",
        reasoningEffort: "high",
      },
      value,
    );
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("offers one model only for a test", async () => {
    const host = computer({ merges: true, accountsPending: 0 });
    const { user } = open({
      client: host.client,
      tabs: "model-only",
      value: null,
    });
    await user.click(trigger());
    await option(/Sonnet/);
    expect(screen.queryByRole("tab", { name: /Pattern/ })).toBeNull();
  });

  it("dims a provider only when none of its accounts is signed in", async () => {
    scene.providers = [
      signedOutTerminal("claude-code", true),
      signedOutTerminal("codex", false),
    ];
    const host = computer({ merges: true, accountsPending: 0 });
    const { user } = open({
      client: host.client,
      tabs: "model-and-pattern",
      value: null,
    });
    await user.click(trigger());
    await option(/Sonnet/);
    const rail = screen.getByRole("tablist", { name: "Model providers" });
    const claude = within(rail).getByRole("tab", { name: /Claude/ });
    const codex = within(rail).getByRole("tab", { name: /Codex/ });
    expect(claude.hasAttribute("data-degraded")).toBe(false);
    expect(codex.hasAttribute("data-degraded")).toBe(true);
  });

  it("asks again while accounts are being checked, and only while open", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const host = computer({ merges: true, accountsPending: 2 });
    const { user } = open({
      client: host.client,
      tabs: "model-and-pattern",
      value: null,
    });
    await user.click(trigger());
    await option(/Sonnet/);
    screen.getByText("Checking 2 more accounts");
    const asked = host.calls.length;
    await act(() => vi.advanceTimersByTimeAsync(5_000));
    expect(host.calls.length).toBeGreaterThan(asked);

    await user.keyboard("{Escape}");
    const closedAt = host.calls.length;
    await act(() => vi.advanceTimersByTimeAsync(10_000));
    expect(host.calls.length).toBe(closedAt);
  });

  it("lists the local sign-in's models on a computer without the merged read", async () => {
    const host = computer({ merges: false, accountsPending: 0 });
    const { user } = open({
      client: host.client,
      tabs: "model-and-pattern",
      value: null,
    });
    await user.click(trigger());
    await option(/Sonnet/);
    expect(host.calls).toContain("listModels");
    expect(host.calls).not.toContain("listProviderModels");
  });

  it("takes a typed pattern with no computer online", async () => {
    const { onCommit, user } = open({
      client: null,
      tabs: "model-and-pattern",
      value: null,
    });
    await user.click(trigger());
    screen.getByText("No computer is online");
    expect(
      screen.getByRole("button", {
        name: "Refresh providers & models — No computer is online",
      }),
    ).toHaveProperty("disabled", true);
    await user.click(screen.getByRole("tab", { name: /Pattern/ }));
    await user.type(screen.getByRole("textbox", { name: "Pattern" }), "*opus*");
    expect(screen.queryByText(/matches|signed out/)).toBeNull();
    await user.click(screen.getByRole("button", { name: "Add this pattern" }));
    expect(onCommit).toHaveBeenCalledWith(
      { harnessId: "codex", modelFamily: "*opus*", reasoningEffort: null },
      null,
    );
  });

  it("is a bottom sheet with one heading on a phone", async () => {
    scene.phone = true;
    const { user } = open({
      client: null,
      tabs: "model-and-pattern",
      value: null,
    });
    await user.click(trigger());
    expect(screen.getAllByRole("heading", { name: "Model" })).toHaveLength(1);
  });
});
