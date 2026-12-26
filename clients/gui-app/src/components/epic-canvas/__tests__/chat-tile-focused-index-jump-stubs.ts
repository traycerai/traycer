/**
 * The tile's host for the Focused index cases: one that answers. Import it
 * after `chat-tile-queue-edit-stubs`, whose silent host it replaces.
 */
import { vi } from "vitest";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";

interface TabHost {
  client: HostClient<HostRpcRegistry> | null;
  /** Whether the app has already found the host's computer out of reach. */
  unreachable: boolean;
}
const held = vi.hoisted((): TabHost => ({ client: null, unreachable: false }));
export const tabHost: TabHost = held;
vi.mock("@/hooks/agent/use-host-reachability", async (importActual) => {
  const actual =
    await importActual<typeof import("@/hooks/agent/use-host-reachability")>();
  return {
    ...actual,
    useHostReachability: (hostId: string) => {
      const real = actual.useHostReachability(hostId);
      return held.unreachable
        ? { status: "unreachable", hostLabel: "Computer" }
        : real;
    },
  };
});
vi.mock("@/hooks/host/use-tab-host-client", () => ({
  useTabHostClient: () => held.client,
}));
// Find asks by the serving host's id.
vi.mock("@/hooks/host/use-host-client-for-host-id", async (importActual) => ({
  ...(await importActual<
    typeof import("@/hooks/host/use-host-client-for-host-id")
  >()),
  useHostClientForHostId: () => held.client,
}));
vi.mock("@/hooks/host/use-reactive-host-readiness", () => ({
  useReactiveHostReadiness: () => ({
    hostId: "host-test",
    requestContextUserId: "owner-1",
    isReady: true,
    hasRpcEndpoint: true,
    canExecute: true,
  }),
}));
