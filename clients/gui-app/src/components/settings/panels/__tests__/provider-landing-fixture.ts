/**
 * Providers' "Open Usage and resources" link, followed for real: a provider
 * hidden there greys its limits and offers the link, and the row it lands on is
 * drawn only once the watched host has listed its providers. The host boundary
 * is the reply a case holds back. Imported first by each suite, so the watched
 * host is in place when the page (`provider-landing-settings.tsx`) loads.
 */
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import type { QueryClient } from "@tanstack/react-query";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { afterEach, beforeEach, expect, vi } from "vitest";
import type { HostScope } from "@/components/settings/host-scope/use-host-scope";
import {
  letLandingsEnd,
  openAppearanceSection,
} from "@/components/settings/__tests__/settings-surface-fixture";
import {
  HOST,
  holdList,
  PROVIDER,
  watchedHostClient,
  watchedScope,
  type HeldList,
} from "@/components/settings/panels/__tests__/held-provider-list";
import type { HostRpcRegistry } from "@/lib/host";
import { DEFAULT_ARRANGEMENT } from "@/lib/layout/layout-arrangement";
import { createAppQueryClient } from "@/lib/query-client";
import { hostQueryKeys } from "@/lib/query-keys/host-query-keys";
import {
  DEFAULT_LAYOUT_SNAPSHOT,
  useLayoutStore,
} from "@/stores/layout/layout-store";
import { useAppearancePageStore } from "@/stores/settings/appearance-page-store";
import { useSettingsSearchStore } from "@/stores/settings/settings-search-store";

/** The host Settings watches, and whether the person picked it. */
export const watched: { scope: HostScope | null; hasExplicitPick: boolean } = {
  scope: null,
  hasExplicitPick: true,
};

vi.mock("@/hooks/host-scope/use-watch-host-scope", () => ({
  useWatchHostScope: () => {
    if (watched.scope === null) throw new Error("watched scope is not set");
    return { scope: watched.scope, hasExplicitPick: watched.hasExplicitPick };
  },
}));

vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  useNavigate: () => vi.fn(),
}));

interface ProviderLandingRun {
  queryClient: QueryClient;
  client: HostClient<HostRpcRegistry>;
  /** The reply to the watched host's next list read. */
  held: HeldList;
}

/** Fresh for each case (`setUpProviderLanding`). */
export const run: ProviderLandingRun = freshRun();

function freshRun(): ProviderLandingRun {
  const queryClient = createAppQueryClient();
  return {
    queryClient,
    held: holdList(),
    client: watchedHostClient(queryClient, () => run.held.promise),
  };
}

function usageRow(): HTMLElement {
  const node = document.querySelector('[data-region-section="usageLimits"]');
  if (!(node instanceof HTMLElement)) throw new Error("no usage limits row");
  return node;
}

export function providerRow(): Element | null {
  return usageRow().querySelector(`[data-sortable-id="${PROVIDER}"]`);
}

export function litRows(): ReadonlyArray<Element> {
  return [...document.querySelectorAll("[data-settings-anchor-flash]")];
}

export function clickOpenUsage(): void {
  fireEvent.click(screen.getByText("Open Usage and resources"));
}

export function expectStillWaiting(): void {
  expect(openAppearanceSection()).toBe("Usage and resources");
  expect(litRows()).toEqual([]);
  expect(useSettingsSearchStore.getState().pendingReveal?.place).toEqual({
    kind: "region-row",
    regionId: "usageLimits",
    row: PROVIDER,
  });
}

export async function expectLandedOnShow(): Promise<void> {
  await waitFor(() => {
    expect(litRows()).toEqual([usageRow()]);
  });
  expect(usageRow().querySelector("[data-region-show]")).toBe(
    document.activeElement,
  );
  expect(useSettingsSearchStore.getState().pendingReveal).toBeNull();
}

export function listReadStatus(): string | undefined {
  return run.queryClient
    .getQueryCache()
    .findAll({
      queryKey: hostQueryKeys.methodScope(HOST.hostId, "providers.list"),
    })
    .at(0)?.state.status;
}

/** Starts each case of a suite on a host that has not answered yet. */
export function setUpProviderLanding(): void {
  beforeEach(() => {
    Object.assign(run, freshRun());
    watched.scope = watchedScope("ready", run.client);
    watched.hasExplicitPick = true;
    useLayoutStore.setState({
      ...DEFAULT_LAYOUT_SNAPSHOT,
      arrangement: { ...DEFAULT_ARRANGEMENT, hiddenProviders: [PROVIDER] },
    });
    letLandingsEnd();
  });

  afterEach(() => {
    vi.useRealTimers();
    cleanup();
    watched.scope = null;
    useLayoutStore.setState({ ...DEFAULT_LAYOUT_SNAPSHOT });
    useAppearancePageStore.getState().reset();
    useSettingsSearchStore.setState({
      query: "",
      pendingReveal: null,
      handoffPending: false,
    });
    Reflect.deleteProperty(Element.prototype, "checkVisibility");
  });
}
