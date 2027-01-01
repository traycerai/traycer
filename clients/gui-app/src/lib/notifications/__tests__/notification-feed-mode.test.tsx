import { afterEach, describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import type { SchemaVersion } from "@traycer/protocol/framework/index";
import type { ParamsOf } from "@traycer-clients/shared/host-transport/ws-stream-client";
import type { HostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import type { IHostStreamClient } from "@traycer-clients/shared/host-transport/host-stream-client";
import type { IStreamSession } from "@traycer-clients/shared/host-transport/i-stream-session";
import type { StreamParamsProvider } from "@traycer-clients/shared/host-transport/i-stream-client";
import type { StreamMethodSupport } from "@traycer-clients/shared/host-transport/ws-stream-client";
import { useNotificationFeedModeFor as useNotificationFeedDecision } from "@/lib/notifications/notification-feed-mode";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useCloudNotificationsStore } from "@/stores/notifications/cloud-notifications-store";
import { useHostNotificationsStore } from "@/stores/notifications/host-notifications-store";

const HOST_ID = "host-1";
const computer = { hostId: HOST_ID, cloudOnly: false };

function useNotificationFeedModeFor(
  ...inputs: Parameters<typeof useNotificationFeedDecision>
) {
  return useNotificationFeedDecision(...inputs).mode;
}

const cloudFeedSupport = vi.hoisted<{ value: StreamMethodSupport | null }>(
  () => ({ value: null }),
);
const readsByMethod = vi.hoisted(() => new Map<string, string>());
const feedVersions = vi.hoisted(
  (): {
    cloud: SchemaVersion | null;
    local: SchemaVersion | null;
  } => ({
    cloud: { major: 1, minor: 2 },
    local: { major: 1, minor: 2 },
  }),
);

/**
 * The UNARY half of the negotiation, which is a separate transport from the two
 * stream minors above and is why it needs its own fixture.
 *
 * Annotated rather than asserted: `--fix` runs with
 * `no-unnecessary-type-assertion` and would delete an `as SchemaVersion | false
 * | null`, narrowing these to `SchemaVersion` and breaking the `false` / `null`
 * writes the fail-closed cases below depend on.
 */
interface UnaryVersions {
  list: SchemaVersion | false | null;
  markAllRead: SchemaVersion | false | null;
  clearAll: SchemaVersion | false | null;
  indicatorState: SchemaVersion | false | null;
}
const unaryVersions = vi.hoisted((): UnaryVersions => ({
  list: { major: 2, minor: 2 },
  markAllRead: { major: 1, minor: 1 },
  clearAll: { major: 1, minor: 1 },
  indicatorState: { major: 1, minor: 1 },
}));

vi.mock("@/lib/host/stream-runtime-context", () => ({
  useStreamMethodSupport: () => cloudFeedSupport.value,
  useStreamMethodSchemaVersion: (method: string) =>
    method === "host.notifications.cloudFeed.subscribe"
      ? feedVersions.cloud
      : feedVersions.local,
  useStreamMethodSupportFor: (
    client: { readonly instanceId: string } | null,
    method: string,
  ) => {
    readsByMethod.set(method, client?.instanceId ?? "none");
    return cloudFeedSupport.value;
  },
  useStreamMethodSchemaVersionFor: (
    client: { readonly instanceId: string } | null,
    method: string,
  ) => {
    readsByMethod.set(method, client?.instanceId ?? "none");
    return method === "host.notifications.cloudFeed.subscribe"
      ? feedVersions.cloud
      : feedVersions.local;
  },
}));

/** A client the hook only ever identifies by `instanceId`; the rest is inert. */
class IdentifiedStreamClient implements IHostStreamClient<HostStreamRpcRegistry> {
  constructor(readonly instanceId: string) {}
  isReady(): boolean {
    return true;
  }
  subscribe<Method extends keyof HostStreamRpcRegistry & string>(
    _method: Method,
    _params: ParamsOf<HostStreamRpcRegistry, Method>,
  ): IStreamSession {
    throw new Error("not exercised by this test");
  }
  subscribeWithParamsProvider<
    Method extends keyof HostStreamRpcRegistry & string,
  >(
    _method: Method,
    _paramsProvider: StreamParamsProvider<HostStreamRpcRegistry, Method>,
  ): IStreamSession {
    throw new Error("not exercised by this test");
  }
  getMethodSchemaVersion(): SchemaVersion | null {
    return null;
  }
  close(): void {}
  isClosed(): boolean {
    return false;
  }
  getClosedReason(): string | null {
    return null;
  }
  onClosed(): () => void {
    return () => {};
  }
  notifyBearerRotated(): void {}
  notifyCloudVerdictChanged(): void {}
  reconnectAll(): void {}
  getMethodSupport(): "unknown" {
    return "unknown";
  }
  subscribeMethodSupport(): () => void {
    return () => {};
  }
  subscribeAvailabilityRecovered(): () => void {
    return () => {};
  }
}

/**
 * Deliberately HOOK-SHAPED. The real `useHostNegotiatedMethodVersions` consumes
 * `useSyncExternalStore` and friends; a mock that consumes no hooks is
 * invisible to React's hook counter, so a call site that later became
 * conditional would reorder nothing and these tests would pass against the
 * defect. The `useState` is the point, not incidental.
 *
 * It answers per requested host id, so passing NO host ids yields an empty map -
 * which is exactly what the production hook does with `hostId: null`, and what
 * the fail-closed case below relies on.
 */
vi.mock("@/hooks/host/use-host-negotiated-method-version", async () => {
  const { useState } = await import("react");
  return {
    useHostNegotiatedMethodVersions: (
      hostIds: readonly string[],
      method: string,
    ): ReadonlyMap<string, SchemaVersion | false | null> => {
      useState(0);
      const versions = new Map<string, SchemaVersion | false | null>();
      // Every gated method answers from its OWN slot, and an unrecognized one
      // answers `null` rather than borrowing a neighbour's. A two-way branch
      // here would hand a newly added floor whichever version happened to sit
      // on the fallback arm, so the floor would read as met before its fixture
      // existed - the gate's own regression test passing on a value nobody
      // wrote for it.
      const slots = new Map<string, SchemaVersion | false | null>([
        ["host.notifications.list", unaryVersions.list],
        ["host.notifications.markAllRead", unaryVersions.markAllRead],
        ["host.notifications.clearAll", unaryVersions.clearAll],
        ["host.notifications.indicatorState", unaryVersions.indicatorState],
      ]);
      const answer = slots.get(method) ?? null;
      for (const hostId of hostIds) {
        versions.set(hostId, answer);
      }
      return versions;
    },
  };
});

describe("useNotificationFeedMode", () => {
  afterEach(() => {
    useAuthStore.setState({ subscriptionStatus: null });
    cloudFeedSupport.value = null;
    useHostNotificationsStore.setState({ refusedFeedClientId: null });
    useCloudNotificationsStore.setState({ refusedFeedClientId: null });
    readsByMethod.clear();
    feedVersions.cloud = { major: 1, minor: 2 };
    feedVersions.local = { major: 1, minor: 2 };
    unaryVersions.list = { major: 2, minor: 2 };
    unaryVersions.markAllRead = { major: 1, minor: 1 };
    unaryVersions.clearAll = { major: 1, minor: 1 };
    unaryVersions.indicatorState = { major: 1, minor: 1 };
  });

  it("requires a confirmed local fallback, including after a cloud session", () => {
    const serving = new IdentifiedStreamClient("serving");
    const cloud = new IdentifiedStreamClient("cloud");
    cloudFeedSupport.value = null;
    unaryVersions.list = null;
    const decision = renderHook(() =>
      useNotificationFeedDecision(serving, cloud, computer, null),
    );
    expect(decision.result.current).toEqual({
      mode: "local",
      settledLocal: false,
    });

    cloudFeedSupport.value = "supported";
    unaryVersions.list = { major: 2, minor: 1 };
    decision.rerender();
    expect(decision.result.current).toEqual({
      mode: "local",
      settledLocal: true,
    });

    unaryVersions.list = { major: 2, minor: 2 };
    decision.rerender();
    expect(decision.result.current).toEqual({
      mode: "cloud",
      settledLocal: false,
    });

    cloudFeedSupport.value = "unsupported";
    decision.rerender();
    expect(decision.result.current).toEqual({
      mode: "local",
      settledLocal: true,
    });

    cloudFeedSupport.value = "unknown";
    feedVersions.cloud = null;
    decision.rerender();
    expect(decision.result.current).toEqual({
      mode: "undecided",
      settledLocal: false,
    });
  });

  it("selects cloud for a free-tier user when the host confirms support", () => {
    useAuthStore.setState({ subscriptionStatus: "FREE" });
    cloudFeedSupport.value = "supported";

    expect(
      renderHook(() => useNotificationFeedModeFor(null, null, computer, null))
        .result.current,
    ).toBe("cloud");
  });

  it("keeps methodless capability local, leaves an unanswered one undecided, and upgrades only after confirmed support", () => {
    cloudFeedSupport.value = null;
    const hook = renderHook(() =>
      useNotificationFeedModeFor(null, null, computer, null),
    );

    expect(hook.result.current).toBe("local");
    // Not yet re-negotiated: no version on either stream input and no verdict.
    cloudFeedSupport.value = "unknown";
    feedVersions.cloud = null;
    feedVersions.local = null;
    hook.rerender();
    expect(hook.result.current).toBe("undecided");
    cloudFeedSupport.value = "supported";
    feedVersions.cloud = { major: 1, minor: 2 };
    feedVersions.local = { major: 1, minor: 2 };
    hook.rerender();
    expect(hook.result.current).toBe("cloud");
    cloudFeedSupport.value = "unsupported";
    hook.rerender();
    expect(hook.result.current).toBe("local");
  });

  it("stays local until both partitioned feed schema versions negotiate", () => {
    cloudFeedSupport.value = "supported";

    // Cloud method present but still whole-relay (pre-1.2) — mixed mode would
    // double-count origin replicas, so local remains the single safe view.
    // The local half is held at its floor so only the cloud minor can move the
    // answer; a case short on BOTH would pass for either reason and prove
    // neither.
    feedVersions.cloud = { major: 1, minor: 0 };
    feedVersions.local = { major: 1, minor: 2 };
    expect(
      renderHook(() => useNotificationFeedModeFor(null, null, computer, null))
        .result.current,
    ).toBe("local");

    // Local feed present but pre-partition (pre-1.2), cloud at its floor.
    feedVersions.cloud = { major: 1, minor: 2 };
    feedVersions.local = { major: 1, minor: 1 };
    expect(
      renderHook(() => useNotificationFeedModeFor(null, null, computer, null))
        .result.current,
    ).toBe("local");

    // Both projection minors present → mixed (named "cloud" feed mode).
    feedVersions.cloud = { major: 1, minor: 2 };
    feedVersions.local = { major: 1, minor: 2 };
    expect(
      renderHook(() => useNotificationFeedModeFor(null, null, computer, null))
        .result.current,
    ).toBe("cloud");
  });

  /**
   * Cloud @1.1 still delivers whole-origin snapshots. They parse under
   * @1.2 and reach applySnapshot, so admitting @1.1 to mixed mode can
   * silently duplicate local rows. Hold all other floors constant to
   * isolate the @1.2 partitionSnapshot requirement.
   */
  it("withholds mixed mode from a whole-origin @1.1 cloud feed, and admits @1.2", () => {
    cloudFeedSupport.value = "supported";

    feedVersions.cloud = { major: 1, minor: 1 };
    expect(
      renderHook(() => useNotificationFeedModeFor(null, null, computer, null))
        .result.current,
    ).toBe("local");

    feedVersions.cloud = { major: 1, minor: 2 };
    expect(
      renderHook(() => useNotificationFeedModeFor(null, null, computer, null))
        .result.current,
    ).toBe("cloud");
  });

  /**
   * The QUIETEST of the three partition selectors, and the reason it is gated
   * here rather than left to the wire.
   *
   * `list@2.2` refuses its own downgrade outright
   * (`hostNotificationsListDowngradeV22ToV10`), so a peer below that floor
   * fails loudly. `home` is merely an OPTIONAL field on the `@1.1` indicator
   * request, so an `@1.0` peer drops it and answers plausibly — whole-origin
   * flags, indistinguishable in shape from an exact local partition.
   *
   * Mixed mode then ORs them into the cloud projection, and that per-flag OR is
   * licensed ONLY by the two partitions being disjoint. Against a whole-origin
   * answer they are not, so stale cloud-home read/action state keeps tabs and
   * sidebar rows lit with nothing anywhere to catch it.
   *
   * Every other floor is held met, so the indicator minor is the only thing
   * that can move the answer.
   */
  it("withholds mixed mode until indicatorState@1.1 carries the home selector", () => {
    cloudFeedSupport.value = "supported";

    unaryVersions.indicatorState = { major: 1, minor: 0 };
    expect(
      renderHook(() => useNotificationFeedModeFor(null, null, computer, null))
        .result.current,
    ).toBe("local");

    unaryVersions.indicatorState = { major: 1, minor: 1 };
    expect(
      renderHook(() => useNotificationFeedModeFor(null, null, computer, null))
        .result.current,
    ).toBe("cloud");
  });

  /**
   * The stream minors alone must NOT select mixed mode. Mixed mode makes
   * `useMergedNotificationsActions` send `home: "local"` as a partition
   * selector on two UNARY methods, and a host below their minors parses that
   * against its frozen schema and strips it - so pagination merges
   * whole-origin cloud replicas into the cloud lane and mark-all reaches
   * cloud-home rows. Every case here holds both stream minors at their
   * negotiated floor, so only the unary half can move the answer.
   */
  it("stays local until the unary partition minors negotiate too", () => {
    cloudFeedSupport.value = "supported";

    // `host.notifications.list` one minor short of the partition selector.
    unaryVersions.list = { major: 2, minor: 1 };
    expect(
      renderHook(() => useNotificationFeedModeFor(null, null, computer, null))
        .result.current,
    ).toBe("local");

    // ...and on the wrong major line entirely, which is not a scale.
    unaryVersions.list = { major: 1, minor: 9 };
    expect(
      renderHook(() => useNotificationFeedModeFor(null, null, computer, null))
        .result.current,
    ).toBe("local");

    // `markAllRead` short instead, with `list` at its floor.
    unaryVersions.list = { major: 2, minor: 2 };
    unaryVersions.markAllRead = { major: 1, minor: 0 };
    expect(
      renderHook(() => useNotificationFeedModeFor(null, null, computer, null))
        .result.current,
    ).toBe("local");

    // `clearAll` short, with every other floor met. The least recoverable of
    // the four selectors and the one that shipped a minor after its siblings:
    // admitting mixed mode here would send `home: "local"` on a clear that an
    // `@1.0` peer STRIPS, so the user's local-partition clear silently takes
    // the whole origin - a 200 that deleted more than it was asked to.
    unaryVersions.markAllRead = { major: 1, minor: 1 };
    unaryVersions.clearAll = { major: 1, minor: 0 };
    expect(
      renderHook(() => useNotificationFeedModeFor(null, null, computer, null))
        .result.current,
    ).toBe("local");
    unaryVersions.clearAll = { major: 1, minor: 1 };

    // Both unary floors met, with the stream minors already there → mixed.
    expect(
      renderHook(() => useNotificationFeedModeFor(null, null, computer, null))
        .result.current,
    ).toBe("cloud");
  });

  it("fails closed on an unknown or absent unary negotiation, and with no host", () => {
    cloudFeedSupport.value = "supported";

    // `null` is "no handshake recorded yet", NOT evidence of absence - but it
    // is still not evidence of PRESENCE, and mixed mode needs presence. This
    // is safe to collapse only because the registry self-corrects on the next
    // unary ack.
    unaryVersions.list = null;
    expect(
      renderHook(() => useNotificationFeedModeFor(null, null, computer, null))
        .result.current,
    ).toBe("local");

    // `false` is a completed handshake that did not advertise the method.
    unaryVersions.list = false;
    expect(
      renderHook(() => useNotificationFeedModeFor(null, null, computer, null))
        .result.current,
    ).toBe("local");

    // No host to read a manifest from at all - the provider passes `null` when
    // there is no serving host ENTRY. There is nothing to ask, so mixed mode is
    // withheld rather than assumed.
    unaryVersions.list = { major: 2, minor: 2 };
    expect(
      renderHook(() =>
        useNotificationFeedModeFor(
          null,
          null,
          { hostId: null, cloudOnly: false },
          null,
        ),
      ).result.current,
    ).toBe("local");
  });
  it("reads the cloud projection from the cloud feed client and the local projection from the serving client", () => {
    cloudFeedSupport.value = "supported";
    const serving = new IdentifiedStreamClient("serving-host");
    const cloudFeed = new IdentifiedStreamClient("pool");

    expect(
      renderHook(() =>
        useNotificationFeedModeFor(serving, cloudFeed, computer, null),
      ).result.current,
    ).toBe("cloud");

    expect(readsByMethod.get("host.notifications.cloudFeed.subscribe")).toBe(
      "pool",
    );
    expect(readsByMethod.get("host.notifications.feed.subscribe")).toBe(
      "serving-host",
    );
  });

  it("answers the cloud-projection floor from the replica's cached version while the live negotiation is unknown", () => {
    cloudFeedSupport.value = "unknown";
    // No live cloud version: only the cache can answer the cloud projection.
    feedVersions.cloud = null;

    expect(
      renderHook(() =>
        useNotificationFeedModeFor(null, null, computer, {
          major: 1,
          minor: 2,
        }),
      ).result.current,
    ).toBe("cloud");
    expect(
      renderHook(() => useNotificationFeedModeFor(null, null, computer, null))
        .result.current,
    ).toBe("undecided");
  });

  it("prefers a live version the floor refuses over the replica's cached one", () => {
    cloudFeedSupport.value = "unknown";
    feedVersions.cloud = { major: 1, minor: 0 };

    expect(
      renderHook(() =>
        useNotificationFeedModeFor(null, null, computer, {
          major: 1,
          minor: 2,
        }),
      ).result.current,
    ).toBe("local");
  });

  it("ignores the replica's cached version once the live negotiation says unsupported", () => {
    cloudFeedSupport.value = "unsupported";

    expect(
      renderHook(() =>
        useNotificationFeedModeFor(null, null, computer, {
          major: 1,
          minor: 2,
        }),
      ).result.current,
    ).toBe("local");
  });

  it("does not let a cached version below the floor select the cloud projection", () => {
    cloudFeedSupport.value = "unknown";
    feedVersions.cloud = null;

    expect(
      renderHook(() =>
        useNotificationFeedModeFor(null, null, computer, {
          major: 1,
          minor: 0,
        }),
      ).result.current,
    ).toBe("local");
  });

  it("answers local while another input is unanswered once any input is known to fail", () => {
    cloudFeedSupport.value = "supported";
    feedVersions.local = null;
    const hook = renderHook(() =>
      useNotificationFeedModeFor(null, null, computer, null),
    );
    expect(hook.result.current).toBe("undecided");

    feedVersions.cloud = { major: 1, minor: 0 };
    hook.rerender();
    expect(hook.result.current).toBe("local");

    feedVersions.cloud = { major: 1, minor: 2 };
    unaryVersions.list = null;
    hook.rerender();
    expect(hook.result.current).toBe("local");
  });

  it("lets a replacement client under the same host id decide for itself after the primary's terminal refusal", () => {
    cloudFeedSupport.value = "supported";
    feedVersions.local = null;
    useHostNotificationsStore.setState({ refusedFeedClientId: "primary" });
    const replacement = new IdentifiedStreamClient("replacement");
    const cloudFeed = new IdentifiedStreamClient("pool");
    const hook = renderHook(() =>
      useNotificationFeedModeFor(replacement, cloudFeed, computer, null),
    );
    expect(hook.result.current).toBe("undecided");

    act(() => {
      useHostNotificationsStore.setState({
        refusedFeedClientId: "replacement",
      });
    });
    expect(hook.result.current).toBe("local");
  });

  it("settles a cloud-only mode with no cached version to local once the active cloud feed is refused", () => {
    cloudFeedSupport.value = "unknown";
    feedVersions.cloud = null;
    const cloudFeed = new IdentifiedStreamClient("pool");
    const hook = renderHook(() =>
      useNotificationFeedModeFor(
        null,
        cloudFeed,
        { hostId: null, cloudOnly: true },
        null,
      ),
    );
    expect(hook.result.current).toBe("undecided");

    act(() => {
      useCloudNotificationsStore.setState({ refusedFeedClientId: "pool" });
    });
    expect(hook.result.current).toBe("local");
  });
});
