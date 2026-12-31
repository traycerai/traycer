import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createElement, type ReactNode } from "react";
import { cleanup, renderHook } from "@testing-library/react";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import type { IHostStreamClient } from "@traycer-clients/shared/host-transport/host-stream-client";
import type { HostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import type { HostStreamClientBinding } from "@/hooks/host/use-host-stream-client-for";
import {
  StreamRuntimeContext,
  type StreamRuntimeBinding,
} from "@/lib/host/stream-runtime-context";

// Reuse the ambient binding when it names the target. Otherwise wait for
// a matching transport key. Returning the ambient socket while a pin is
// pending could start a watcher for the pinned path on the wrong machine.

const refs = vi.hoisted<{
  effective: string | null;
  entry: HostDirectoryEntry | null;
  binding: HostStreamClientBinding | null;
  expectedKey: string | null;
}>(() => ({
  effective: null,
  entry: null,
  binding: null,
  expectedKey: null,
}));

vi.mock("@/hooks/host/use-effective-host-id", () => ({
  useEffectiveHostId: () => refs.effective,
  useDerivedEffectiveHostId: () => refs.effective,
}));

vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  // The hook passes `null` while following - mirror that gate here so a
  // stray call from the following branch can never read the pinned fixture.
  useHostDirectoryEntryForHostId: (hostId: string | null) =>
    hostId === null ? null : refs.entry,
}));

vi.mock("@/lib/host/stream-auth-revalidator", () => ({
  useStreamAuthRevalidator: () => null,
}));

vi.mock("@/lib/host", () => ({
  useHostClient: () => null,
}));

// The owner identity is this file's to control, so the real derivation is
// never exercised: the binding is published only when its key matches it.
vi.mock("@/hooks/host/use-request-context-user-id", () => ({
  useRequestContextUserId: () => "user-test",
}));

vi.mock("@/lib/host/transport-key", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host/transport-key")>()),
  remoteAwareOwnerIdentityKey: () => refs.expectedKey,
}));

vi.mock("@/hooks/host/use-host-stream-client-for", () => ({
  useHostStreamClientBindingFor: () => refs.binding,
  // The lease is the cache's business, not this hook's - these tests are about
  // WHICH binding is published, so the retain is a no-op here.
  streamTransportRetain: () => () => () => undefined,
}));

import { useSurfaceHostStreamBinding } from "@/hooks/host/use-surface-host-stream-binding";

function fakeStreamClient(
  instanceId: string,
): IHostStreamClient<HostStreamRpcRegistry> {
  return {
    subscribe: () => {
      throw new Error("not exercised by this test");
    },
    subscribeWithParamsProvider: () => {
      throw new Error("not exercised by this test");
    },
    close: () => undefined,
    isClosed: () => false,
    isReady: () => true,
    notifyBearerRotated: () => undefined,
    notifyCloudVerdictChanged: () => undefined,
    reconnectAll: () => undefined,
    getMethodSupport: () => "unknown",
    subscribeMethodSupport: () => () => undefined,
    getMethodSchemaVersion: () => null,
    subscribeAvailabilityRecovered: () => () => undefined,
    getClosedReason: () => null,
    onClosed: () => () => undefined,
    instanceId,
  };
}

const AMBIENT_CLIENT = fakeStreamClient("ambient-client");
const PINNED_CLIENT = fakeStreamClient("pinned-client");

// The value every consumer above `StreamRuntimeContext.Provider` already
// sees - the FOLLOWING arm must hand back this exact object, not an
// equivalent one, so a surface that follows shares the app-wide subscription
// registry's `client.instanceId` key instead of splitting it.
const AMBIENT: StreamRuntimeBinding = {
  wsStreamClient: AMBIENT_CLIENT,
  hostId: "host-a",
  retain: null,
};

const HOST_B: HostDirectoryEntry = {
  hostId: "host-b",
  label: "host-b",
  kind: "local",
  websocketUrl: "ws://127.0.0.1:59999/stream",
  version: null,
  transportDialability: "dialable",
};

function wrapper({ children }: { readonly children: ReactNode }): ReactNode {
  return createElement(
    StreamRuntimeContext.Provider,
    { value: AMBIENT },
    children,
  );
}

beforeEach(() => {
  refs.effective = null;
  refs.entry = null;
  refs.binding = null;
  refs.expectedKey = null;
});

afterEach(() => {
  cleanup();
});

describe("useSurfaceHostStreamBinding", () => {
  describe("following - resolvedHostId is null or matches the effective host", () => {
    it("re-provides the AMBIENT binding when the pin resolves TO the effective host", () => {
      // HostStreamProvider builds outside the per-host cache. A new client
      // for this same host would duplicate git.subscribeStatus.
      refs.effective = "host-a";

      const { result } = renderHook(
        () => useSurfaceHostStreamBinding("host-a"),
        { wrapper },
      );

      expect(result.current).toBe(AMBIENT);
    });

    it("re-provides the AMBIENT binding when the surface has no pin at all", () => {
      refs.effective = "host-a";

      const { result } = renderHook(() => useSurfaceHostStreamBinding(null), {
        wrapper,
      });

      expect(result.current).toBe(AMBIENT);
    });

    it("reuses the canvas binding when canvas host A differs from effective host B", () => {
      refs.effective = "host-b";

      const { result } = renderHook(
        () => useSurfaceHostStreamBinding("host-a"),
        { wrapper },
      );

      expect(result.current).toBe(AMBIENT);
      expect(result.current?.hostId).toBe("host-a");
    });

    it("explicitly resolves effective host B when an unpinned surface sees ambient canvas host A", () => {
      refs.effective = "host-b";
      refs.entry = HOST_B;
      refs.binding = {
        client: PINNED_CLIENT,
        transportKey: "k1",
        pin: () => undefined,
        unpin: () => undefined,
      };
      refs.expectedKey = "k1";

      const { result } = renderHook(() => useSurfaceHostStreamBinding(null), {
        wrapper,
      });

      expect(result.current?.hostId).toBe("host-b");
      expect(result.current?.wsStreamClient).toBe(PINNED_CLIENT);
    });

    it("keeps the matching pinned binding when effective moves onto the pin but ambient still names the old host", () => {
      // The surface is pinned to host-b and has its own host-b binding. The
      // effective host now moves a -> b, while HostStreamProvider's ambient
      // value still names host-a for one commit. The selected target is still
      // host-b, so this must keep the valid pinned binding rather than riding
      // host-a's socket under host-b's name.
      refs.effective = "host-b";
      refs.entry = HOST_B;
      refs.binding = {
        client: PINNED_CLIENT,
        transportKey: "k1",
        pin: () => undefined,
        unpin: () => undefined,
      };
      refs.expectedKey = "k1";

      const AMBIENT_B: StreamRuntimeBinding = {
        wsStreamClient: AMBIENT_CLIENT,
        hostId: "host-b",
        retain: null,
      };
      let ambient: StreamRuntimeBinding = AMBIENT;
      const { result, rerender } = renderHook(
        () => useSurfaceHostStreamBinding("host-b"),
        {
          wrapper: ({ children }) =>
            createElement(
              StreamRuntimeContext.Provider,
              { value: ambient },
              children,
            ),
        },
      );

      expect(result.current).not.toBeNull();
      expect(result.current).not.toBe(AMBIENT);
      expect(result.current?.hostId).toBe("host-b");

      // Once the provider's effect lands, the ambient binding now names host-b
      // and is the value to share (same object, same subscription registry key).
      ambient = AMBIENT_B;
      rerender();
      expect(result.current).toBe(AMBIENT_B);
    });
  });

  describe("pinned to another host, transport key MATCHED", () => {
    it("returns the pinned host's OWN binding, named with its hostId", () => {
      refs.effective = "host-a";
      refs.entry = HOST_B;
      refs.binding = {
        client: PINNED_CLIENT,
        transportKey: "k1",
        pin: () => undefined,
        unpin: () => undefined,
      };
      refs.expectedKey = "k1";

      const { result } = renderHook(
        () => useSurfaceHostStreamBinding("host-b"),
        { wrapper },
      );

      const value = result.current;
      expect(value).not.toBeNull();
      if (value === null) {
        throw new Error("expected a pinned binding, got null");
      }
      expect(value.wsStreamClient).toBe(PINNED_CLIENT);
      expect(value.hostId).toBe("host-b");
    });
  });

  describe("pinned to another host, transport key NOT yet matched - PENDING", () => {
    it("returns null - not the ambient binding - while the underlying hook has not built a client yet", () => {
      // The pinned binding can still be null before the effect runs.
      // Return null so a child cannot subscribe to B over A's socket.
      refs.effective = "host-a";
      refs.entry = HOST_B;
      refs.binding = null;
      refs.expectedKey = "k1";

      const { result } = renderHook(
        () => useSurfaceHostStreamBinding("host-b"),
        { wrapper },
      );

      expect(result.current).toBeNull();
      expect(result.current).not.toBe(AMBIENT);
    });

    it("returns null - not the ambient binding - for the commit after a pin MOVES, before the binding re-keys", () => {
      // The previous binding can still be present. Its transport key
      // distinguishes a stale client from one built for this target.
      refs.effective = "host-a";
      refs.entry = HOST_B;
      refs.binding = {
        client: PINNED_CLIENT,
        transportKey: "k1",
        pin: () => undefined,
        unpin: () => undefined,
      };
      refs.expectedKey = "k2";

      const { result } = renderHook(
        () => useSurfaceHostStreamBinding("host-b"),
        { wrapper },
      );

      expect(result.current).toBeNull();
      expect(result.current).not.toBe(AMBIENT);
    });
  });
});
