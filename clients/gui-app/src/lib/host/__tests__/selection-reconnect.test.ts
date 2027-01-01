import { act, renderHook } from "@testing-library/react";
import { expect, it, onTestFinished, vi } from "vitest";
import {
  createFakeAuthorityClock,
  createTestAuthority,
  fleetHost,
} from "@traycer-clients/shared/host-selection/__tests__/selection-authority-harness";
import { createInProcessSelectionTransport } from "@traycer-clients/shared/host-selection/in-process-selection-authority";
import {
  BufferedSelectionAuthorityClient,
  RotatingSelectionAuthorityClient,
} from "@traycer-clients/shared/host-selection/buffered-selection-authority-client";
import {
  silentAuthorityLog,
  EFFECTIVE_HOST_POST_SESSION_CEILING_MS,
} from "@traycer-clients/shared/host-selection/selection-authority-engine";
import { SelectionEvidenceKernel } from "@traycer-clients/shared/host-selection/selection-evidence-kernel";
import { useRecoveringComputer } from "@/components/epic-canvas/renderers/use-chat-computer-return";
import {
  type SelectionAuthorityStoreState,
  useSelectionAuthorityStore as store,
} from "@/stores/host/selection-authority-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  clearHostDoorState,
  noteHostDoorState,
} from "@/stores/host/host-door-state-store";
import { mountSelectionAuthorityBridge } from "../selection-authority-bridge";

vi.mock("@/hooks/host/use-host-directory-entry", () => ({
  useHostDirectoryEntry: () => null,
}));

async function setup() {
  const clock = createFakeAuthorityClock(0);
  const hosts = ["a", "b", "c"].map((id) => fleetHost(id, "remote"));
  const authority = createTestAuthority({
    clock,
    initialIdentityKey: "viewer",
    initialFleet: { identityGeneration: 0, localHostId: null, hosts },
  });
  const { engine, fleet, identity } = authority;
  fleet.publishRegistry(0, null, hosts, []);
  const port = createInProcessSelectionTransport(engine);
  // Desktop IPC clones each delivered slice, even its unchanged fields.
  let reattach: () => void = () => {
    throw Error("no reattach listener");
  };
  let duringAttach: (() => void) | undefined;
  const client = new RotatingSelectionAuthorityClient(
    () =>
      new BufferedSelectionAuthorityClient(
        {
          ...port,
          onReattachRequired: (fn) => {
            reattach = () => fn({ revision: engine.snapshot().revision + 1 });
            return port.onReattachRequired(fn);
          },
          attach: async (request) => {
            const reply = await port.attach(request);
            duringAttach?.();
            return structuredClone(reply);
          },
          onSelectionChanged: (fn) =>
            port.onSelectionChanged((event) => fn(structuredClone(event))),
          onLeasesChanged: (fn) =>
            port.onLeasesChanged((event) => fn(structuredClone(event))),
        },
        silentAuthorityLog,
      ),
    silentAuthorityLog,
  );
  const kernel = new SelectionEvidenceKernel({
    client,
    now: () => clock.now(),
    log: silentAuthorityLog,
  });
  const bridge = mountSelectionAuthorityBridge({
    client,
    kernel,
    hostVersionOf: () => null,
  });
  onTestFinished(() => {
    bridge.dispose();
    kernel.dispose();
    client.dispose();
    authority.dispose();
  });
  await kernel.start();
  const open = (hostId: string, id: string) =>
    kernel.sessionEstablished(hostId, id, "remote-relay", id);
  const lose = (hostId: string, id: string) =>
    kernel.sessionLost(hostId, id, "remote-relay");
  for (const host of hosts) open(host.hostId, host.hostId);
  expect(store.getState().effectiveHostId).toBe("a");
  return {
    clock,
    hosts,
    open,
    lose,
    identity,
    fleet,
    kernel,
    reattachAndWait: async (trigger: () => void) => {
      const previous = kernel.settledAttachment;
      const attached = Promise.withResolvers<void>();
      const sub = kernel.onChange(() => {
        if (
          kernel.settledAttachment !== null &&
          kernel.settledAttachment !== previous
        )
          attached.resolve();
      });
      try {
        trigger();
        await attached.promise;
      } finally {
        sub.dispose();
      }
    },
    rotate: (event: () => void) => {
      duringAttach = event;
      reattach();
    },
  };
}

it("keeps unrelated picker inputs and the other chat still across recovery announcements", async () => {
  const { lose, open, clock } = await setup();
  const before = store.getState();
  const tile = vi.fn(() => useRecoveringComputer("a", null, true));
  const chat = renderHook(tile);
  const seen: SelectionAuthorityStoreState[] = [];
  const stop = store.subscribe((state) => seen.push(state));
  onTestFinished(stop);
  act(() => lose("b", "b"));
  act(() => open("b", "back"));
  act(() => clock.advance(EFFECTIVE_HOST_POST_SESSION_CEILING_MS));
  expect(seen.map((s) => s.editorRecoveries.length)).toEqual([1, 1, 1, 0]);
  expect.soft(tile).toHaveBeenCalledTimes(1);
  expect(chat.result.current.recovering).toBe(false);
  for (const state of seen) {
    expect(state.returnWatchHostIds).toBe(before.returnWatchHostIds);
    expect(state.fleetMembership).toBe(before.fleetMembership);
    expect(state.departedHostIds).toBe(before.departedHostIds);
    expect(state.retiredDepartedHostIds).toBe(before.retiredDepartedHostIds);
    expect(state.servingPeer).toBe(before.servingPeer);
  }
  expect(seen[0].leases).toBe(before.leases);
  expect(seen[1].leases).not.toBe(before.leases);
});

it("pins the first loss until return and expires it even with a later deadline", async () => {
  const { open, lose, clock } = await setup();
  const chat = renderHook(
    ({ id, open }) => useRecoveringComputer(id, null, open),
    { initialProps: { id: "b", open: false } },
  );
  act(() => lose("b", "b"));
  const first = chat.result.current.held;
  expect(first?.hostId).toBe("b");
  act(() => {
    clock.advance(20);
    open("b", "again");
    lose("b", "again");
  });
  expect(store.getState().editorRecoveries).toHaveLength(2);
  expect(chat.result.current.held).toEqual(first);
  const late = renderHook(() => useRecoveringComputer("b", null, false));
  expect(late.result.current.held?.deadline).toBe(
    EFFECTIVE_HOST_POST_SESSION_CEILING_MS + 20,
  );
  act(() => clock.advance(EFFECTIVE_HOST_POST_SESSION_CEILING_MS - 20));
  expect(chat.result.current.fallback).toBe(true);
  expect(late.result.current.recovering).toBe(true);
  chat.rerender({ id: "b", open: true });
  expect(chat.result.current.held).toBeNull();
  chat.rerender({ id: "c", open: false });
  expect(chat.result.current.recovering).toBe(false);
  act(() => clock.advance(20));
  expect(late.result.current.recovering).toBe(false);
});

it("switches to the new computer's deadlines when a chat moves during recovery", async () => {
  const { lose, clock, open } = await setup();
  const chat = renderHook(
    ({ id, live }) => useRecoveringComputer(id, null, live),
    { initialProps: { id: "b", live: false } },
  );
  act(() => lose("b", "b"));
  expect(chat.result.current.held?.hostId).toBe("b");
  act(() => {
    clock.advance(10);
    lose("c", "c");
  });
  chat.rerender({ id: "c", live: false });
  expect(chat.result.current.held?.hostId).toBe("c");
  act(() => open("c", "new"));
  chat.rerender({ id: "c", live: true });
  expect(chat.result.current.held).toBeNull();
});

it("stops recovery while nobody is signed in and resumes it when the door clears", async () => {
  const { lose } = await setup();
  onTestFinished(() => clearHostDoorState("b"));
  const chat = renderHook(() => useRecoveringComputer("b", null, false));
  act(() => lose("b", "b"));
  const deadline = chat.result.current.held?.deadline;
  expect(chat.result.current.recovering).toBe(true);
  expect(deadline).toBeDefined();

  act(() =>
    noteHostDoorState({ hostId: "b", kind: "nobody-signed-in", detail: null }),
  );
  expect(chat.result.current.recovering).toBe(false);
  expect(chat.result.current.held).toBeNull();

  act(() => clearHostDoorState("b"));
  expect(chat.result.current.recovering).toBe(true);
  expect(chat.result.current.held?.deadline).toBe(deadline);
});

it("immediately stops holding a revoked computer", async () => {
  const { fleet, hosts, lose } = await setup();
  const chat = renderHook(() => useRecoveringComputer("b", null, false));
  act(() => lose("b", "b"));
  expect(chat.result.current.recovering).toBe(true);
  act(() =>
    fleet.publishRegistry(
      0,
      null,
      hosts.filter((h) => h.hostId !== "b"),
      [],
    ),
  );
  expect(chat.result.current.recovering).toBe(false);
  expect(store.getState().fleetMembership?.hostIds).toEqual(["a", "c"]);
});

it("takes a fresh selection after a viewer change even if retirement ran first", async () => {
  const { lose } = await setup();
  const before = store.getState();
  const old = useAuthStore.getState().contextMetadata;
  onTestFinished(() => useAuthStore.setState({ contextMetadata: old }));
  useAuthStore.setState({
    contextMetadata: { userId: "new", username: "new" },
  });
  lose("b", "b");
  expect(store.getState().fleetMembership).not.toBe(before.fleetMembership);
  expect(store.getState().returnWatchHostIds).not.toBe(
    before.returnWatchHostIds,
  );
});

it("changes the account and membership on reattach", async () => {
  const { identity, hosts, fleet, reattachAndWait } = await setup();
  const hook = renderHook(() => store((s) => s.fleetMembership));
  await act(() =>
    reattachAndWait(() => {
      identity.set("other");
      fleet.publishRegistry(1, null, hosts, []);
    }),
  );
  expect(hook.result.current).toEqual({
    accountId: "other",
    hostIds: ["a", "b", "c"],
    complete: true,
  });
  act(() => fleet.publishRegistry(1, null, hosts, null));
  expect(hook.result.current?.complete).toBe(false);
});

it.each(["selection", "leases"] as const)(
  "does not reuse the previous attachment after buffered %s",
  async (first) => {
    const { rotate, hosts, fleet, reattachAndWait } = await setup();
    // Leave the opposite slice below the snapshot revision so it is supplied by the reply.
    if (first === "selection") {
      fleet.publishRegistry(0, null, hosts, null);
      fleet.publishRegistry(0, null, hosts, []);
    }
    const before = store.getState();
    const seen: SelectionAuthorityStoreState[] = [];
    onTestFinished(store.subscribe((s) => seen.push(s)));
    await act(() =>
      reattachAndWait(() =>
        rotate(() => {
          if (first === "selection")
            fleet.publishRegistry(0, null, hosts, null);
          else
            fleet.publishRegistry(0, null, [hosts[0], hosts[2], hosts[1]], []);
        }),
      ),
    );
    const after = store.getState();
    expect(seen).toHaveLength(2);
    if (first === "selection") {
      expect(after.fleetMembership?.complete).toBe(false);
      expect(after.leases).toEqual(before.leases);
      expect(after.leases).not.toBe(before.leases);
    } else {
      expect(after.leases.map((l) => l.hostId)).toEqual(["a", "c", "b"]);
      expect(after.fleetMembership).toEqual(before.fleetMembership);
      expect(after.fleetMembership).not.toBe(before.fleetMembership);
    }
    expect(after.returnWatchHostIds).not.toBe(seen[0].returnWatchHostIds);
  },
);
