import { QueryClient } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { FakeSandboxBinding } from "@/hooks/sandboxes/__tests__/sandbox-binding-fixture";
import type { HostDirectoryService } from "@/lib/host";
import { getHostBindingSnapshot } from "@/lib/host/runtime";
import { dialableHostEndpoint } from "@/lib/host/transport-key";
import { sandboxMutationKeys } from "@/lib/query-keys";
import { startSandboxWake } from "@/lib/sandboxes/sandbox-wake";
import { sandboxWithLateRelay } from "./sandbox-listing-fixture";

const HOST_ID = "host-sbx-1";
/** After "awake": past the quick reads, far short of the directory's poll. */
const RELAY_MS = 12_000;

const mocks = vi.hoisted(() => ({
  binding: null as {
    readonly auth: FakeSandboxBinding["auth"];
    readonly directory: HostDirectoryService;
  } | null,
}));

vi.mock("@/lib/host/runtime", () => ({
  getHostBindingSnapshot: () => mocks.binding,
}));

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

it("has a woken sandbox reachable within 2 s of its relay, not at the directory's next poll, and then stops reading", async () => {
  const world = await sandboxWithLateRelay(HOST_ID, RELAY_MS);
  const { directory } = world.listing;
  mocks.binding = { auth: world.auth, directory };

  const client = new QueryClient();
  const catchUps = () =>
    client.isMutating({
      mutationKey: sandboxMutationKeys.wakeCatchUp(HOST_ID),
    });

  void startSandboxWake(client, getHostBindingSnapshot(), HOST_ID, null);
  await vi.advanceTimersByTimeAsync(0);
  expect(world.awakeAt()).not.toBeNull();
  await vi.advanceTimersByTimeAsync(RELAY_MS - 1);
  expect(dialableHostEndpoint(directory.findById(HOST_ID))).toBeNull();
  expect(catchUps()).toBe(1);
  await vi.advanceTimersByTimeAsync(2_001);

  expect(dialableHostEndpoint(directory.findById(HOST_ID))).not.toBeNull();
  // The pause after the read that found it.
  await vi.advanceTimersByTimeAsync(2_000);
  expect(catchUps()).toBe(0);
});
