/**
 * The tile's host for the Focused index cases: one that answers. Import it
 * after `chat-tile-queue-edit-stubs`, whose silent host it replaces.
 */
import { vi } from "vitest";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";

const held = vi.hoisted((): { client: HostClient<HostRpcRegistry> | null } => ({
  client: null,
}));
export const tabHost: { client: HostClient<HostRpcRegistry> | null } = held;
vi.mock("@/hooks/host/use-tab-host-client", () => ({
  useTabHostClient: () => held.client,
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
