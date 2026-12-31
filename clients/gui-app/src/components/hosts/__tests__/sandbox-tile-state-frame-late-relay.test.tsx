import { act, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { FakeSandboxBinding } from "@/hooks/sandboxes/__tests__/sandbox-binding-fixture";
import type { HostDirectoryService } from "@/lib/host";
import { getHostBindingSnapshot } from "@/lib/host/runtime";
import { sandboxWithLateRelay } from "@/lib/sandboxes/__tests__/sandbox-listing-fixture";
import { startSandboxWake } from "@/lib/sandboxes/sandbox-wake";
import { useAuthStore } from "@/stores/auth/auth-store";
import { SandboxTileStateFrame } from "@/components/hosts/sandbox-tile-state-frame";

const HOST_ID = "host-sbx-1";
/** How long after the sandbox's row says awake the listing says resuming. */
const RELAY_MS = 12_000;

const mocks = vi.hoisted(() => ({
  binding: null as {
    readonly auth: FakeSandboxBinding["auth"];
    readonly directory: HostDirectoryService;
  } | null,
}));

vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostBinding: () => mocks.binding,
}));
vi.mock("@/lib/host/runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host/runtime")>()),
  useHostBinding: () => mocks.binding,
  getHostBindingSnapshot: () => mocks.binding,
}));
vi.mock("@/components/epic-canvas/hooks/use-tab-host-id", () => ({
  useTabHostId: () => "host-sbx-1",
}));
vi.mock("@/providers/use-runner-host", () => ({
  useRunnerHost: () => ({
    refreshHostFleet: vi.fn(),
    signInUrl: "https://billing.test",
  }),
  useRunnerHostOrNull: () => ({}),
}));
// The whole host runtime is replaced, so there is no session for it to join.
vi.mock("@/hooks/host/use-hold-nobody-signed-in-session", () => ({
  useHoldNobodySignedInSession: () => undefined,
}));

beforeEach(() => {
  vi.useFakeTimers();
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId: "user-1", username: "user-1" },
  });
});

afterEach(() => {
  useAuthStore.setState({ status: "signed-out", contextMetadata: null });
  vi.useRealTimers();
});

it("keeps a woken terminal tab uncovered while the directory still lists its sandbox as resuming", async () => {
  const world = await sandboxWithLateRelay(HOST_ID, RELAY_MS);
  mocks.binding = { auth: world.auth, directory: world.listing.directory };
  const client = new QueryClient();
  const view = render(
    <QueryClientProvider client={client}>
      <SandboxTileStateFrame staysOpen={false}>
        <div data-testid="terminal-body" />
      </SandboxTileStateFrame>
    </QueryClientProvider>,
  );
  const tileState = (): string | null =>
    screen
      .getByTestId("terminal-body")
      .closest("[data-sandbox-tile-state]")
      ?.getAttribute("data-sandbox-tile-state") ?? null;
  await act(() => vi.advanceTimersByTimeAsync(0));
  expect(tileState()).toBe("asleep");

  await act(async () => {
    void startSandboxWake(client, getHostBindingSnapshot(), HOST_ID, null);
    await vi.advanceTimersByTimeAsync(0);
  });
  expect(world.awakeAt()).not.toBeNull();

  // The state every half second, from the wake's end to well past the relay.
  const covered: string[] = [];
  for (let at = 0; at <= 20_000; at += 500) {
    const state = tileState();
    if (state !== "live") covered.push(`${at} ms: ${state}`);
    await act(() => vi.advanceTimersByTimeAsync(500));
  }

  expect(covered).toEqual([]);
  view.unmount();
  client.clear();
});
