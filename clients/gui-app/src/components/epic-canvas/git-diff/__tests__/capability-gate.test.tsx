import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { cleanup, fireEvent } from "@testing-library/react";
import type { ReactNode } from "react";
import { createElement } from "react";
import { render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import type { GitGetCapabilitiesResponse } from "@traycer/protocol/host";
import { withRouter } from "@/__tests__/connector-router";
import { useSettingsHostScopeStore } from "@/stores/settings/settings-host-scope-store";
import {
  resetSettingsOpenIntentForTests,
  useSettingsOpenIntentStore,
} from "@/stores/tabs/settings-open-intent-store";
import { CapabilityGate } from "../capability-gate";

const request = vi.fn();
const mockHostClient = {
  request,
  requestWithSignal: request,
};

vi.mock("@/components/settings/host-scope/use-settings-host-entry", () => ({
  useHostEntryResolution: (hostId: string) => ({
    outcome:
      hostId === "remote-host"
        ? {
            kind: "complete",
            host: { hostId, name: "Remote" },
            pick: { kind: "personal" },
          }
        : null,
  }),
}));

vi.mock("@/lib/host", () => ({
  useHostClient: () => mockHostClient,
  // The SPINE, a separate export.
  useHostRuntimeClient: () => mockHostClient,
}));
// `useGitCapabilitiesQuery` resolves its client from the `hostId` it is HANDED,
// not from the app-wide host - both callers are host-pinned surfaces. Mocked
// here so this suite keeps driving one transport; the routing itself is
// asserted against a real spine in
// `hooks/host/__tests__/pinned-surface-unary-routing.test.tsx`.
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => mockHostClient,
}));

vi.mock("@/hooks/host/use-reactive-host-readiness", () => ({
  useReactiveHostReadiness: (client: unknown) => ({
    hostId: "test-host",
    isReady: client !== null,
    hasRpcEndpoint: client !== null,
    canExecute: client !== null,
  }),
}));

function makeWrapper() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return withRouter({
    Wrapper: ({ children }: { children: ReactNode }) =>
      createElement(QueryClientProvider, { client: queryClient }, children),
  });
}

function childrenRegion() {
  return <section aria-label="Test children">Test children</section>;
}

describe("CapabilityGate", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    cleanup();
    useSettingsHostScopeStore.getState().reset();
    resetSettingsOpenIntentForTests();
  });

  it("renders skeleton while pending", () => {
    mockHostClient.request.mockImplementation(
      () =>
        new Promise(() => {
          // Never resolves
        }),
    );

    const wrapper = makeWrapper();
    const { unmount } = render(
      <CapabilityGate hostId="test-host" runningDir="/test/dir">
        {childrenRegion()}
      </CapabilityGate>,
      { wrapper },
    );

    expect(screen.queryByRole("region", { name: "Test children" })).toBe(null);
    unmount();
  });

  it("renders children when available: true", async () => {
    const response: GitGetCapabilitiesResponse = {
      available: true,
      gitVersion: "2.42.0",
      reason: null,
    };

    mockHostClient.request.mockResolvedValue(response);

    const wrapper = makeWrapper();
    render(
      <CapabilityGate hostId="test-host" runningDir="/test/dir">
        {childrenRegion()}
      </CapabilityGate>,
      { wrapper },
    );

    await waitFor(() => {
      expect(
        screen.getByRole("region", { name: "Test children" }),
      ).toBeDefined();
    });
  });

  it("renders HostUnsupported when available: false", async () => {
    const response: GitGetCapabilitiesResponse = {
      available: false,
      gitVersion: null,
      reason: "git not found in PATH",
    };

    mockHostClient.request.mockResolvedValue(response);

    const wrapper = makeWrapper();
    render(
      <CapabilityGate hostId="test-host" runningDir="/test/dir">
        {childrenRegion()}
      </CapabilityGate>,
      { wrapper },
    );

    await waitFor(() => {
      const alert = screen.getByRole("alert");
      expect(
        within(alert).getByRole("heading", { name: "Git panel unavailable" }),
      ).toBeDefined();
      expect(within(alert).getByText("git not found in PATH")).toBeDefined();
    });
    expect(screen.queryByRole("region", { name: "Test children" })).toBe(null);
  });

  it("renders HostUnsupported with custom reason when available: false", async () => {
    const response: GitGetCapabilitiesResponse = {
      available: false,
      gitVersion: null,
      reason: "repo exceeds 5M files (refused mode)",
      repoMode: "refused",
    };

    mockHostClient.request.mockResolvedValue(response);

    const wrapper = makeWrapper();
    render(
      <CapabilityGate hostId="test-host" runningDir="/test/dir">
        {childrenRegion()}
      </CapabilityGate>,
      { wrapper },
    );

    await waitFor(() => {
      expect(
        within(screen.getByRole("alert")).getByText(
          "repo exceeds 5M files (refused mode)",
        ),
      ).toBeDefined();
    });
  });

  it("opens Updates for the panel’s host when Git methods are missing", async () => {
    const error = new HostRpcError({
      code: "RPC_ERROR",
      message: "Method not found",
      requestId: "req-123",
      method: "git.getCapabilities",
      fatalDetails: null,
    });

    mockHostClient.request.mockRejectedValue(error);

    const wrapper = makeWrapper();
    render(
      <CapabilityGate hostId="remote-host" runningDir="/test/dir">
        {childrenRegion()}
      </CapabilityGate>,
      { wrapper },
    );

    await waitFor(() => {
      const alert = screen.getByRole("alert");
      expect(
        within(alert).getByRole("heading", { name: "Git panel unavailable" }),
      ).toBeDefined();
      expect(
        within(alert).getByText("host too old (no git.* methods)"),
      ).toBeDefined();
    });
    expect(screen.queryByRole("region", { name: "Test children" })).toBe(null);
    fireEvent.click(screen.getByText("Update Traycer Host"));
    expect(useSettingsOpenIntentStore.getState().intent).toMatchObject({
      section: "host",
      tab: "updates",
      hostId: "remote-host",
    });
    expect(request).toHaveBeenCalledTimes(1);
  });

  it("treats RPC_ERROR without 'method' in message as regular error", async () => {
    const error = new HostRpcError({
      code: "RPC_ERROR",
      message: "Internal server error",
      requestId: "req-123",
      method: "git.getCapabilities",
      fatalDetails: null,
    });

    mockHostClient.request.mockRejectedValue(error);

    const wrapper = makeWrapper();
    render(
      <CapabilityGate hostId="test-host" runningDir="/test/dir">
        {childrenRegion()}
      </CapabilityGate>,
      { wrapper },
    );

    // Query will be in error state, component still renders unsupported message
    await waitFor(
      () => {
        expect(
          within(screen.getByRole("alert")).getByRole("heading", {
            name: "Git panel unavailable",
          }),
        ).toBeDefined();
      },
      { timeout: 1500 },
    );
  });

  it("does not fetch when hostId is null", () => {
    const wrapper = makeWrapper();
    render(
      <CapabilityGate hostId={null} runningDir="/test/dir">
        {childrenRegion()}
      </CapabilityGate>,
      { wrapper },
    );

    expect(mockHostClient.request).not.toHaveBeenCalled();
  });
});
