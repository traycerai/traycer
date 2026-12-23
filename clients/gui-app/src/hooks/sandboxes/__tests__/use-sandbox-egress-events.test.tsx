import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";
import {
  SANDBOX_EGRESS_SNAPSHOT_MAX_EVENTS,
  type SandboxEgressEvent,
  type SandboxPolicyTarget,
} from "@traycer/protocol/host/sandbox-egress";
import type { HostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import type {
  IStreamSession,
  ServerFrameHandler,
  StreamConnectionStatus,
  StreamContinuity,
  StatusChangeHandler,
  StreamFrameEnvelope,
} from "@traycer-clients/shared/host-transport/i-stream-session";
import type { IHostStreamClient } from "@traycer-clients/shared/host-transport/host-stream-client";
import type { StreamMethodSupport } from "@traycer-clients/shared/host-transport/ws-stream-client";
import type { StreamRuntimeBinding } from "@/lib/host/stream-runtime-context";

type SupportRead = StreamMethodSupport | null;

const mocks = vi.hoisted(() => ({
  binding: null as StreamRuntimeBinding | null,
  support: "supported" as SupportRead,
  frameHandler: null as ServerFrameHandler | null,
  statusHandler: null as StatusChangeHandler | null,
  negotiatedVersion: { major: 1, minor: 1 } as {
    major: 1;
    minor: 0 | 1;
  } | null,
  echoPolicyCheck: true,
  lastPolicyCheck: null as number | null,
  candidatePolicyFrame: null as StreamFrameEnvelope | null,
  requestedBindingHosts: [] as Array<string | null>,
  supportedMethods: [] as string[],
  suspendHandler: null as
    | ((cause: "locked" | "background" | "interrupted") => void)
    | null,
  resumeHandler: null as
    | ((event: {
        backgroundedForMs: number | null;
        screenLocked: boolean;
      }) => void)
    | null,
  suspendDisposed: vi.fn(),
  resumeDisposed: vi.fn(),
}));

vi.mock("@/hooks/host/use-surface-host-stream-binding", () => ({
  useSurfaceHostStreamBinding: (hostId: string | null) => {
    mocks.requestedBindingHosts.push(hostId);
    return mocks.binding;
  },
}));
vi.mock("@/providers/use-runner-host", () => {
  const runner = {
    onSystemSuspended: (
      handler: (cause: "locked" | "background" | "interrupted") => void,
    ) => {
      mocks.suspendHandler = handler;
      return { dispose: mocks.suspendDisposed };
    },
    onSystemResumed: (
      handler: (event: {
        backgroundedForMs: number | null;
        screenLocked: boolean;
      }) => void,
    ) => {
      mocks.resumeHandler = handler;
      return { dispose: mocks.resumeDisposed };
    },
  };
  return { useRunnerHostOrNull: () => runner };
});
vi.mock("@/lib/host/stream-runtime-context", () => ({
  useStreamMethodSupportFor: (_client: unknown, method: string) => {
    mocks.supportedMethods.push(method);
    return mocks.support;
  },
}));

import {
  appendSandboxEgressEvent,
  useSandboxEgressEvents,
} from "@/hooks/sandboxes/use-sandbox-egress-events";

const HOST_ID = "host-sbx";

function teardownEvent(id: string): SandboxEgressEvent {
  return {
    kind: "egress.teardown",
    id,
    at: 1_000,
    emitter: "gateway",
    untrusted: false,
    route: "route-1",
    reason: "drain",
  };
}

const closeSession = vi.fn<() => void>();
const subscribe = vi.fn<(method: string, params: unknown) => IStreamSession>();

function fakeSession(): IStreamSession {
  return {
    sendClientFrame: (envelope) => {
      if (envelope.kind !== "policyCheck" || typeof envelope.check !== "number")
        return;
      mocks.lastPolicyCheck = envelope.check;
      const candidate = mocks.candidatePolicyFrame;
      const handler = mocks.frameHandler;
      if (!mocks.echoPolicyCheck || candidate === null || handler === null)
        return;
      handler({ ...candidate, check: envelope.check }, null);
    },
    onServerFrame: (handler) => {
      mocks.frameHandler = handler;
    },
    onStatusChange: (handler) => {
      mocks.statusHandler = handler;
    },
    hasSentOpenRequest: () => false,
    requestReconnect: () => undefined,
    getNegotiatedSchemaVersion: () => mocks.negotiatedVersion,
    close: closeSession,
  };
}

function fakeClient(): IHostStreamClient<HostStreamRpcRegistry> {
  return {
    subscribe,
    subscribeWithParamsProvider: () => {
      throw new Error("not exercised by this test");
    },
    close: () => undefined,
    isClosed: () => false,
    isReady: () => true,
    notifyBearerRotated: () => undefined,
    notifyCloudVerdictChanged: () => undefined,
    reconnectAll: () => undefined,
    getMethodSupport: () => "supported",
    subscribeMethodSupport: () => () => undefined,
    getMethodSchemaVersion: () => null,
    subscribeAvailabilityRecovered: () => () => undefined,
    getClosedReason: () => null,
    onClosed: () => () => undefined,
    instanceId: "fake-sandbox-egress-client",
  };
}

function pushFrame(envelope: StreamFrameEnvelope): void {
  const handler = mocks.frameHandler;
  if (handler === null) throw new Error("no frame handler was installed");
  act(() => {
    if (envelope.kind === "policy") mocks.candidatePolicyFrame = envelope;
    handler(envelope, null);
  });
}

function pushStatus(
  status: StreamConnectionStatus,
  continuity: StreamContinuity,
): void {
  const handler = mocks.statusHandler;
  if (handler === null) throw new Error("no status handler was installed");
  act(() => {
    handler(status, null, null, continuity);
  });
}

function snapshotFrame(
  events: readonly SandboxEgressEvent[],
): StreamFrameEnvelope {
  return { kind: "snapshot", hasBinaryPayload: false, events };
}

function eventFrame(event: SandboxEgressEvent): StreamFrameEnvelope {
  return { kind: "event", hasBinaryPayload: false, event };
}

const APPLIED_TARGET: SandboxPolicyTarget = {
  policyRevision: 12,
  bindingGeneration: 4,
  sharingGeneration: 8,
  registrationGen: 3,
};

function policyFrame(applied: SandboxPolicyTarget | null): StreamFrameEnvelope {
  return {
    kind: "policy",
    hasBinaryPayload: false,
    applied,
    remainingMs: applied === null ? 0 : 90000,
  };
}

function pendingPolicyCheck() {
  const check = mocks.lastPolicyCheck;
  const candidate = mocks.candidatePolicyFrame;
  if (check === null || candidate === null) {
    throw new Error("policy hint did not request a matching check");
  }
  return { check, candidate };
}

function idsOf(events: readonly SandboxEgressEvent[]): string[] {
  return events.map((event) => event.id);
}

beforeEach(() => {
  mocks.binding = {
    wsStreamClient: fakeClient(),
    hostId: HOST_ID,
    retain: () => () => undefined,
  };
  mocks.support = "supported";
  mocks.frameHandler = null;
  mocks.statusHandler = null;
  mocks.negotiatedVersion = { major: 1, minor: 1 };
  mocks.echoPolicyCheck = true;
  mocks.lastPolicyCheck = null;
  mocks.candidatePolicyFrame = null;
  vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
  mocks.requestedBindingHosts.length = 0;
  mocks.supportedMethods.length = 0;
  mocks.suspendHandler = null;
  mocks.resumeHandler = null;
  mocks.suspendDisposed.mockReset();
  mocks.resumeDisposed.mockReset();
  closeSession.mockReset();
  subscribe.mockReset();
  subscribe.mockImplementation(() => fakeSession());
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("appendSandboxEgressEvent", () => {
  it("appends a new event after the ones held", () => {
    const held = [teardownEvent("e1")];

    const next = appendSandboxEgressEvent(held, teardownEvent("e2"));

    expect(idsOf(next)).toEqual(["e1", "e2"]);
  });

  it("returns the same array for an id already held", () => {
    const held = [teardownEvent("e1"), teardownEvent("e2")];

    const next = appendSandboxEgressEvent(held, teardownEvent("e1"));

    expect(next).toBe(held);
  });

  it("drops the oldest past the snapshot cap, keeping the newest last", () => {
    const held: SandboxEgressEvent[] = [];
    for (let n = 1; n <= SANDBOX_EGRESS_SNAPSHOT_MAX_EVENTS; n += 1) {
      held.push(teardownEvent(`e${n}`));
    }

    const next = appendSandboxEgressEvent(held, teardownEvent("newest"));

    expect(next).toHaveLength(SANDBOX_EGRESS_SNAPSHOT_MAX_EVENTS);
    expect(next.at(-1)?.id).toBe("newest");
    expect(next[0]?.id).toBe("e2");
    expect(idsOf(next)).not.toContain("e1");
  });
});

describe("useSandboxEgressEvents", () => {
  it("subscribes to nothing and yields no events while the host is null", () => {
    const { result } = renderHook(() => useSandboxEgressEvents(null));

    expect(subscribe).not.toHaveBeenCalled();
    expect(result.current).toEqual({ events: [], applied: null });
  });

  it("subscribes to the egress stream with an empty request", () => {
    renderHook(() => useSandboxEgressEvents(HOST_ID));

    expect(subscribe).toHaveBeenCalledTimes(1);
    expect(subscribe).toHaveBeenCalledWith("host.sandbox.egress.subscribe", {});
    expect(mocks.requestedBindingHosts).toContain(HOST_ID);
    expect(mocks.supportedMethods).toContain("host.sandbox.egress.subscribe");
  });

  it("holds nothing before the first snapshot arrives", () => {
    const { result } = renderHook(() => useSandboxEgressEvents(HOST_ID));

    expect(result.current).toEqual({ events: [], applied: null });
  });

  it("returns the events of a snapshot frame", () => {
    const { result } = renderHook(() => useSandboxEgressEvents(HOST_ID));

    pushFrame(snapshotFrame([teardownEvent("e1"), teardownEvent("e2")]));

    expect(result.current).toEqual({
      events: [teardownEvent("e1"), teardownEvent("e2")],
      applied: null,
    });
  });

  it("appends an event frame after the snapshot", () => {
    const { result } = renderHook(() => useSandboxEgressEvents(HOST_ID));
    pushFrame(snapshotFrame([teardownEvent("e1"), teardownEvent("e2")]));

    pushFrame(eventFrame(teardownEvent("e3")));

    expect(idsOf(result.current.events)).toEqual(["e1", "e2", "e3"]);
  });

  it("accepts a policy frame only after a snapshot", () => {
    const { result } = renderHook(() => useSandboxEgressEvents(HOST_ID));

    pushFrame(policyFrame(APPLIED_TARGET));
    expect(result.current.applied).toBeNull();

    pushFrame(snapshotFrame([teardownEvent("e1")]));
    expect(result.current.applied).toBeNull();

    pushFrame(policyFrame(APPLIED_TARGET));
    expect(result.current.applied).toMatchObject(APPLIED_TARGET);
    expect(result.current.applied?.isFresh()).toBe(true);

    pushFrame(policyFrame(null));
    expect(result.current.applied).toBeNull();
  });

  it("accepts a 1.1 policy hint only after its matching check", () => {
    mocks.echoPolicyCheck = false;
    const { result } = renderHook(() => useSandboxEgressEvents(HOST_ID));
    pushFrame(snapshotFrame([]));

    pushFrame(policyFrame(APPLIED_TARGET));
    expect(result.current.applied).toBeNull();
    const { check, candidate } = pendingPolicyCheck();
    pushFrame({ ...candidate, check: check + 1 });
    expect(result.current.applied).toBeNull();
    pushFrame({ ...candidate, check });

    expect(result.current.applied).toMatchObject(APPLIED_TARGET);
    expect(result.current.applied?.isFresh()).toBe(true);
  });

  it("deducts policy transit time and expires from the adjusted deadline", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    vi.setSystemTime(new Date(1_000_000));
    let monotonic = 4_000;
    vi.spyOn(performance, "now").mockImplementation(() => monotonic);
    mocks.echoPolicyCheck = false;
    const { result } = renderHook(() => useSandboxEgressEvents(HOST_ID));
    pushFrame(snapshotFrame([]));

    pushFrame(policyFrame(APPLIED_TARGET));
    const { check, candidate } = pendingPolicyCheck();

    vi.setSystemTime(new Date(Date.now() + 900));
    monotonic += 1_200;
    pushFrame({ ...candidate, check, remainingMs: 5_000 });

    const accepted = result.current.applied;
    expect(accepted?.remainingMs()).toBe(3_800);

    await act(async () => {
      monotonic += 3_801;
      await vi.advanceTimersByTimeAsync(3_801);
    });

    expect(result.current.applied).toBeNull();
    expect(accepted?.isFresh()).toBe(false);
  });

  it("retires policy on OS sleep and rechecks after wake", () => {
    const { result, unmount } = renderHook(() =>
      useSandboxEgressEvents(HOST_ID),
    );
    pushFrame(snapshotFrame([]));
    pushFrame(policyFrame(APPLIED_TARGET));
    const firstCheck = mocks.lastPolicyCheck;
    expect(result.current.applied?.isFresh()).toBe(true);

    act(() => {
      mocks.suspendHandler?.("background");
    });
    expect(result.current.applied).toBeNull();
    act(() => {
      mocks.resumeHandler?.({ backgroundedForMs: 2_000, screenLocked: false });
    });

    expect(mocks.lastPolicyCheck).not.toBe(firstCheck);
    expect(result.current.applied?.isFresh()).toBe(true);
    expect(result.current.applied?.remainingMs()).toBeGreaterThan(0);
    unmount();
    expect(mocks.suspendDisposed).toHaveBeenCalledTimes(1);
    expect(mocks.resumeDisposed).toHaveBeenCalledTimes(1);
  });

  it("waits for continued stream delivery after a held disconnect and DOM resume", () => {
    const { result } = renderHook(() => useSandboxEgressEvents(HOST_ID));
    pushFrame(snapshotFrame([]));
    pushFrame(policyFrame(APPLIED_TARGET));
    const firstCheck = mocks.lastPolicyCheck;

    pushStatus("reconnecting", "held");
    expect(result.current.applied).toBeNull();
    act(() => {
      document.dispatchEvent(new Event("resume"));
    });
    expect(mocks.lastPolicyCheck).toBe(firstCheck);

    pushStatus("open", "continued");
    expect(mocks.lastPolicyCheck).not.toBe(firstCheck);
    expect(result.current.applied?.isFresh()).toBe(true);
  });

  it("keeps a 1.0 stream's events and reports no applied target", () => {
    mocks.negotiatedVersion = { major: 1, minor: 0 };
    const { result } = renderHook(() => useSandboxEgressEvents(HOST_ID));

    pushFrame(snapshotFrame([teardownEvent("e1")]));
    pushFrame(policyFrame(APPLIED_TARGET));

    expect(mocks.lastPolicyCheck).toBeNull();
    expect(result.current).toEqual({
      events: [teardownEvent("e1")],
      applied: null,
    });
  });

  it("starts from an event frame that arrives before any snapshot", () => {
    const { result } = renderHook(() => useSandboxEgressEvents(HOST_ID));

    pushFrame(eventFrame(teardownEvent("e1")));

    expect(idsOf(result.current.events)).toEqual(["e1"]);
  });

  it("does not duplicate a replayed event id", () => {
    const { result } = renderHook(() => useSandboxEgressEvents(HOST_ID));
    pushFrame(snapshotFrame([teardownEvent("e1"), teardownEvent("e2")]));
    pushFrame(eventFrame(teardownEvent("e3")));

    pushFrame(eventFrame(teardownEvent("e2")));
    pushFrame(eventFrame(teardownEvent("e3")));

    expect(idsOf(result.current.events)).toEqual(["e1", "e2", "e3"]);
  });

  it("replaces what it holds when a second snapshot arrives", () => {
    const { result } = renderHook(() => useSandboxEgressEvents(HOST_ID));
    pushFrame(snapshotFrame([teardownEvent("e1"), teardownEvent("e2")]));
    pushFrame(eventFrame(teardownEvent("e3")));

    pushFrame(policyFrame(APPLIED_TARGET));
    pushFrame(snapshotFrame([teardownEvent("e9")]));

    expect(result.current).toEqual({
      events: [teardownEvent("e9")],
      applied: null,
    });
  });

  it("clears only applied status while reconnecting", () => {
    const { result } = renderHook(() => useSandboxEgressEvents(HOST_ID));
    pushFrame(snapshotFrame([teardownEvent("e1")]));
    pushFrame(policyFrame(APPLIED_TARGET));

    pushStatus("reconnecting", null);

    expect(result.current).toEqual({
      events: [teardownEvent("e1")],
      applied: null,
    });
  });

  it("clears only applied status when the stream closes", () => {
    const { result } = renderHook(() => useSandboxEgressEvents(HOST_ID));
    pushFrame(snapshotFrame([teardownEvent("e1")]));
    pushFrame(policyFrame(APPLIED_TARGET));

    pushStatus("closed", null);

    expect(result.current).toEqual({
      events: [teardownEvent("e1")],
      applied: null,
    });
  });

  it("changes nothing for a frame it cannot parse", () => {
    const { result } = renderHook(() => useSandboxEgressEvents(HOST_ID));
    pushFrame(snapshotFrame([teardownEvent("e1")]));

    pushFrame({ kind: "nonsense", hasBinaryPayload: false });

    expect(idsOf(result.current.events)).toEqual(["e1"]);
  });

  it("ignores a pong frame", () => {
    const { result } = renderHook(() => useSandboxEgressEvents(HOST_ID));
    pushFrame(snapshotFrame([teardownEvent("e1")]));

    pushFrame({ kind: "pong", hasBinaryPayload: false });

    expect(idsOf(result.current.events)).toEqual(["e1"]);
  });

  it("subscribes to nothing when the binding names a different host", () => {
    mocks.binding = {
      wsStreamClient: fakeClient(),
      hostId: "other-host",
      retain: () => () => undefined,
    };

    const { result } = renderHook(() => useSandboxEgressEvents(HOST_ID));

    expect(subscribe).not.toHaveBeenCalled();
    expect(result.current).toEqual({ events: [], applied: null });
  });

  it("subscribes to nothing when there is no binding", () => {
    mocks.binding = null;

    const { result } = renderHook(() => useSandboxEgressEvents(HOST_ID));

    expect(subscribe).not.toHaveBeenCalled();
    expect(result.current).toEqual({ events: [], applied: null });
  });

  it("subscribes to nothing when the host does not support the stream", () => {
    mocks.support = "unsupported";

    const { result } = renderHook(() => useSandboxEgressEvents(HOST_ID));

    expect(subscribe).not.toHaveBeenCalled();
    expect(result.current).toEqual({ events: [], applied: null });
  });

  it("closes the session on unmount", () => {
    const { unmount } = renderHook(() => useSandboxEgressEvents(HOST_ID));
    expect(closeSession).not.toHaveBeenCalled();

    unmount();

    expect(closeSession).toHaveBeenCalledTimes(1);
  });

  it("ignores a frame that arrives after unmount", () => {
    const { unmount } = renderHook(() => useSandboxEgressEvents(HOST_ID));
    const handler = mocks.frameHandler;
    unmount();

    expect(() => {
      handler?.(snapshotFrame([teardownEvent("late")]), null);
    }).not.toThrow();
  });

  it("clears held events and applied status when the client is lost", () => {
    const { result, rerender } = renderHook(() =>
      useSandboxEgressEvents(HOST_ID),
    );
    pushFrame(snapshotFrame([teardownEvent("e1")]));
    pushFrame(policyFrame(APPLIED_TARGET));

    mocks.binding = null;
    rerender();

    expect(result.current).toEqual({
      events: [teardownEvent("e1")],
      applied: null,
    });
    expect(closeSession).toHaveBeenCalledTimes(1);
  });

  it("shows no events once the host goes back to null", () => {
    const initialProps: { readonly hostId: string | null } = {
      hostId: HOST_ID,
    };
    const { result, rerender } = renderHook(
      (props: { readonly hostId: string | null }) =>
        useSandboxEgressEvents(props.hostId),
      { initialProps },
    );
    pushFrame(snapshotFrame([teardownEvent("e1")]));
    pushFrame(policyFrame(APPLIED_TARGET));
    expect(idsOf(result.current.events)).toEqual(["e1"]);

    rerender({ hostId: null });

    expect(result.current).toEqual({ events: [], applied: null });
    expect(closeSession).toHaveBeenCalledTimes(1);
  });
});
