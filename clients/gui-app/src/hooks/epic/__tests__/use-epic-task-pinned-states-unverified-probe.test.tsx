import { createElement, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import type {
  ListTaskLight,
  ListTasksResponse,
} from "@traycer/protocol/host/epic/unary-schemas";
import type { LocalHistoryReadRequest } from "@traycer/protocol/host/epic/local-history";

/**
 * R1 - a COLD unverified tab obtains a pin reading.
 *
 * The defect: pin state for the tab strip came only from
 * `epic.getTaskContexts`, which is gated on the cloud verdict, so an
 * `unverified` session got no answer at all - and since `epic.setPinned@1.1`
 * made a local-homed row pinnable, "no answer" became a rendered "Pin" for an
 * epic that may already be pinned, inverted by the click.
 *
 * **This probe drives the REAL fetch path.** The first version of this file
 * mocked `fetchCloudEpicTasksFirstPageByHostId`, and that is exactly why it was
 * green over two runtime failures a real dispatch hits:
 *
 *  1. the reading dispatched with `localFirstPhase: undefined`, which
 *     `cloudLegAdmittedAtDispatch` REFUSES outright under an unverified verdict
 *     (a page with no local-first directive is an ordinary cloud call) - so the
 *     one cohort this query exists for got no RPC at all;
 *  2. nothing registered the OWNING host's client in the list module's
 *     by-host-id registry, so even a verified fetch rejected with
 *     `No host client registered for <owner>` before touching a transport.
 *
 * So the seam moved DOWN: the fake here is the host client itself (the
 * transport), reached through a `useHostBinding` whose `createRequesterForHostId`
 * answers for the owner. Everything above it is real - the registry, the
 * admission, the request construction, the version floor, `useQueries` +
 * `combine`, and the overlay.
 */

const EPIC_LOCAL = "epic-local";
const EPIC_CLOUD = "epic-cloud";
/** A local-homed epic that appears AFTER the owner's page was fetched (R8). */
const EPIC_DISCOVERED = "epic-discovered";
/** A local-homed epic on a second host, for the cross-host isolation control. */
const EPIC_ON_OTHER_HOST = "epic-other-host";
const OWNER_HOST_ID = "host-owner";
const OTHER_HOST_ID = "host-other-owner";
const WINDOW_HOST_ID = "host-window";
const USER_ID = "user-1";

interface DispatchedRequest {
  readonly method: string;
  readonly params: LocalHistoryReadRequest;
}

const registryState = vi.hoisted(() => {
  const state: {
    localHomedEpicIds: ReadonlySet<string>;
    localHomedByHost: ReadonlyMap<string, string>;
  } = { localHomedEpicIds: new Set(), localHomedByHost: new Map() };
  return state;
});

const transport = vi.hoisted(() => {
  const state: {
    dispatched: Array<{
      hostId: string;
      method: string;
      params: unknown;
    }>;
    responseByHostId: Map<string, unknown>;
    /** Host ids the binding is willing to build a requester for. */
    resolvableHostIds: Set<string>;
    /**
     * The request-context user each host's client currently reports. A host whose
     * session is registered before its context arrives reports `null` here, which
     * is the readiness window the `"wait"` policy exists for.
     */
    contextUserByHostId: Map<string, string | null>;
    listenersByHostId: Map<string, Set<() => void>>;
    /** `epic.setPinned` dispatches, so Undo can be shown to reach the owner. */
    mutations: Array<{ hostId: string; params: unknown }>;
    /**
     * Hosts whose list dispatches PARK instead of answering, until
     * `releaseDispatches`. Without this the fake answers inside the same `act()`
     * that triggered it, so an in-flight state has no window to be observed in -
     * and a "while it is loading" assertion would pass or fail on scheduling
     * rather than on behaviour.
     */
    heldHostIds: Set<string>;
    /** Hosts whose list dispatch REJECTS (the transport fails, not "no row"). */
    failingHostIds: Set<string>;
    parkedByHostId: Map<string, Array<(response: unknown) => void>>;
    /**
     * The task ids of every `epic.getTaskContexts` read, the cloud-backed one.
     * Under an unverified session the hook must not send it at all.
     */
    contextReads: Array<ReadonlyArray<string>>;
  } = {
    dispatched: [],
    responseByHostId: new Map(),
    resolvableHostIds: new Set(),
    contextUserByHostId: new Map(),
    listenersByHostId: new Map(),
    mutations: [],
    heldHostIds: new Set(),
    failingHostIds: new Set(),
    parkedByHostId: new Map(),
    contextReads: [],
  };
  return state;
});

vi.mock("@/lib/registries/epic-session-registry", () => ({
  useLocalHomedOpenEpicIds: () => registryState.localHomedEpicIds,
  useLocalHomedOpenEpicHostIds: () => registryState.localHomedByHost,
}));

/** Publishes a host's request-context user and notifies its `onChange` watchers. */
function arriveRequestContext(hostId: string, userId: string | null): void {
  transport.contextUserByHostId.set(hostId, userId);
  for (const listener of transport.listenersByHostId.get(hostId) ?? []) {
    listener();
  }
}

/**
 * The host's answer to a list dispatch - immediate, or parked until the test
 * releases it. A parked dispatch is answered with the host's page as it stands AT
 * RELEASE, which is what a host that learns about an epic mid-flight does.
 */
function listResponseFor(hostId: string): Promise<unknown> {
  if (transport.failingHostIds.has(hostId)) {
    return Promise.reject(new Error("owner host unreachable"));
  }
  if (!transport.heldHostIds.has(hostId)) {
    return Promise.resolve(transport.responseByHostId.get(hostId));
  }
  return new Promise((resolve) => {
    const parked = transport.parkedByHostId.get(hostId) ?? [];
    parked.push(resolve);
    transport.parkedByHostId.set(hostId, parked);
  });
}

/** Answers every parked list dispatch for `hostId` with its current page. */
function releaseDispatches(hostId: string): void {
  const parked = transport.parkedByHostId.get(hostId) ?? [];
  transport.parkedByHostId.set(hostId, []);
  for (const resolve of parked) {
    resolve(transport.responseByHostId.get(hostId));
  }
}

function makeClient(hostId: string) {
  return {
    getActiveHostId: () => hostId,
    getRequestContextUserId: () =>
      transport.contextUserByHostId.has(hostId)
        ? (transport.contextUserByHostId.get(hostId) ?? null)
        : USER_ID,
    onChange: (listener: () => void) => {
      const listeners =
        transport.listenersByHostId.get(hostId) ?? new Set<() => void>();
      listeners.add(listener);
      transport.listenersByHostId.set(hostId, listeners);
      return () => {
        listeners.delete(listener);
      };
    },
    // The host's local History contribution: the pin reading's only read.
    // The fake answers it from the same stored page the write path updates,
    // as the rows the host holds locally.
    requestWithSignal: (method: string, params: unknown) => {
      if (method === "epic.getTaskContexts") {
        // The cloud-backed batch, recorded apart from the local reads and
        // answered with nothing: no row, so it can only matter by being sent.
        transport.contextReads.push((params as { taskIds: string[] }).taskIds);
        return Promise.resolve({ tasks: {} });
      }
      transport.dispatched.push({ hostId, method, params });
      return listResponseFor(hostId).then((response) => ({
        complete: true,
        willComplete: true,
        localHomeRows: (response as ListTasksResponse).tasks,
        preservedRows: [],
        tombstonedEpicIds: [],
        localRows: "present",
      }));
    },
    // The real `useHostMutation` dispatches here when no version requirement is
    // attached, which is the case for `epic.setPinned`.
    //
    // The fake WRITES THROUGH to its own list response, because a host that
    // accepts `pinned: false` and then still lists `true` is not a host - and an
    // unfaithful double here produces a confusing failure rather than a finding:
    // the optimistic patch lands, `onSuccess` invalidates, the refetch re-reads
    // the stale lie, and the test looks like the enrolment is broken when what is
    // broken is the double.
    request: (_method: string, params: unknown) => {
      const { epicId, pinned } = params as { epicId: string; pinned: boolean };
      transport.mutations.push({ hostId, params });
      const current = transport.responseByHostId.get(hostId);
      if (current !== undefined) {
        const response = current as ListTasksResponse;
        transport.responseByHostId.set(hostId, {
          ...response,
          tasks: response.tasks.map((task) =>
            task.epic?.light?.id === epicId ? { ...task, pinned } : task,
          ),
        });
      }
      return Promise.resolve({ pinned });
    },
  };
}

vi.mock("@/lib/host", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    useHostClient: () => makeClient(WINDOW_HOST_ID),
    useHostBinding: () => ({
      hostId: WINDOW_HOST_ID,
      hostClient: {
        ...makeClient(WINDOW_HOST_ID),
        // The binding resolves a requester per host id - and refuses the ones
        // this case says are not resolvable, which is how "only the owner is
        // reachable" and "the owner is NOT reachable" are both expressible.
        createRequesterForHostId: (hostId: string) =>
          transport.resolvableHostIds.has(hostId) ? makeClient(hostId) : null,
      },
    }),
  };
});

import {
  useEpicTaskPinnedStates,
  useLocalHomedOpenTaskRows,
} from "@/hooks/epic/use-epic-task-pinned-states-query";
import { useEpicSetPinned } from "@/hooks/epic/use-epic-set-pinned-mutation";
import { __resetCloudEpicTasksClientsForTests } from "@/lib/cloud-epic-tasks-query";
import { useAuthStore } from "@/stores/auth/auth-store";

const PROFILE = { userId: USER_ID, userName: "U", email: "u@example.com" };
const CONTEXT = { userId: USER_ID, username: "U" };

function localRow(epicId: string, pinned: boolean): ListTaskLight {
  return {
    epic: {
      light: {
        id: epicId,
        title: epicId,
        initialUserPrompt: "",
        ticketCount: 0,
        specCount: 0,
        storyCount: 0,
        reviewCount: 0,
        status: "draft",
        createdAt: 0,
        updatedAt: 0,
        createdBy: USER_ID,
        version: "1.0.0",
      },
      permission: null,
      repos: [],
      workspaces: [],
      roomInfo: null,
    },
    pinned,
    home: "local",
  };
}

function page(tasks: readonly ListTaskLight[]): ListTasksResponse {
  return { tasks: [...tasks], hasMore: false };
}

function makeWrapper(
  queryClient: QueryClient,
): ({ children }: { readonly children: ReactNode }) => ReactNode {
  return ({ children }) =>
    createElement(QueryClientProvider, { client: queryClient }, children);
}

function renderPinnedStates(epicIds: ReadonlyArray<string>) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return renderHook(() => useEpicTaskPinnedStates(epicIds), {
    wrapper: makeWrapper(queryClient),
  });
}

function dispatchesTo(hostId: string): ReadonlyArray<DispatchedRequest> {
  return transport.dispatched
    .filter((call) => call.hostId === hostId)
    .map((call) => ({
      method: call.method,
      params: call.params as LocalHistoryReadRequest,
    }));
}

function ownerDispatches(): ReadonlyArray<DispatchedRequest> {
  return dispatchesTo(OWNER_HOST_ID);
}

/**
 * The pin write and its Undo, through the REAL reading query.
 *
 * The tab strip's Undo coverage runs against a mocked mutation, which can show
 * the host riding the toast closure but not that the rendered pin follows the
 * write. This renders the reading hook and `useEpicSetPinned` over ONE
 * QueryClient and drives the real mutation twice - the write, then its inverse -
 * so the claim is end to end: real list read, real key, real shared patch, real
 * overlay, and a real `epic.setPinned` dispatch reaching the owner both times.
 */
describe("the pin write and its Undo reach the real reading", () => {
  function renderBoth(epicIds: ReadonlyArray<string>) {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    return renderHook(
      () => ({
        readings: useEpicTaskPinnedStates(epicIds),
        pin: useEpicSetPinned(),
      }),
      { wrapper: makeWrapper(queryClient) },
    );
  }

  beforeEach(() => {
    transport.contextReads.length = 0;
    transport.dispatched.length = 0;
    transport.mutations.length = 0;
    transport.responseByHostId.clear();
    transport.resolvableHostIds.clear();
    transport.contextUserByHostId.clear();
    transport.listenersByHostId.clear();
    transport.heldHostIds.clear();
    transport.parkedByHostId.clear();
    __resetCloudEpicTasksClientsForTests();
    transport.resolvableHostIds.add(OWNER_HOST_ID);
    transport.responseByHostId.set(
      OWNER_HOST_ID,
      page([localRow(EPIC_LOCAL, true)]),
    );
    registryState.localHomedEpicIds = new Set([EPIC_LOCAL]);
    registryState.localHomedByHost = new Map([[EPIC_LOCAL, OWNER_HOST_ID]]);
    useAuthStore.getState().setSignedIn(PROFILE, CONTEXT, []);
  });

  afterEach(() => {
    cleanup();
    useAuthStore.getState().setSignedOut();
  });

  it("unpins, then Undo restores the reading - both reaching the owner", async () => {
    const { result } = renderBoth([EPIC_LOCAL]);

    // The host says pinned; that is what the strip renders.
    await waitFor(() => {
      expect(result.current.readings.get(EPIC_LOCAL)?.pinnedKnown).toBe(true);
    });
    expect(result.current.readings.get(EPIC_LOCAL)?.pinned).toBe(true);

    const variables = {
      epicId: EPIC_LOCAL,
      pinned: false,
      isLocalHome: true,
      hostId: OWNER_HOST_ID,
    };

    // The unpin. Before the cache enrolment this left the rendered pin at `true`
    // after a SUCCESSFUL write, offering Unpin again indefinitely.
    // Not `act(async () => …)`: the body awaits nothing, which `require-await`
    // reports. Returning a promise keeps act's ASYNC path, which is the part that
    // matters here - it flushes the mutation's own microtasks (optimistic patch,
    // `onSuccess`, invalidation) inside the act scope. A bare sync callback would
    // leave those to land outside it.
    await act(() => {
      result.current.pin.mutate(variables);
      return Promise.resolve();
    });
    await waitFor(() => {
      expect(result.current.readings.get(EPIC_LOCAL)?.pinned).toBe(false);
    });

    // ...and Undo, which is the same dispatch with the bit inverted, carrying
    // the host in its own variables because the row may be gone by then.
    await act(() => {
      result.current.pin.mutate({ ...variables, pinned: true });
      return Promise.resolve();
    });
    await waitFor(() => {
      expect(result.current.readings.get(EPIC_LOCAL)?.pinned).toBe(true);
    });

    // Both writes went to the OWNER, and carried the bit they claimed.
    expect(transport.mutations.map((m) => m.hostId)).toEqual([
      OWNER_HOST_ID,
      OWNER_HOST_ID,
    ]);
    expect(
      transport.mutations.map((m) => (m.params as { pinned: boolean }).pinned),
    ).toEqual([false, true]);
  });
});

/**
 * R8 - a local-homed epic that appears AFTER this host's page was fetched.
 *
 * The defect: the key was `(host, user, params)` with constant params and
 * `staleTime: Infinity`, so exactly one list RPC per host happened for the life of
 * the session. An epic that became local-homed later was absent from the cached
 * response, and absent is what `pinnedKnown: false` reports - permanently, until
 * something invalidated the cache by hand. The tab strip offered Pin for an epic
 * that was already pinned, which is the R1 symptom re-entering through staleness.
 *
 * The arrival here is DISCOVERY, not a local create: nothing in these cases calls
 * `epic.create`, and `epic.create`'s own cache patch could not fix this anyway
 * (see `cache.ts` - a `TaskLight` has nowhere to carry `home`, and a fabricated
 * `pinned: false` presented as a reading is the defect `pinnedKnown` exists to
 * prevent). The session registry learning of the epic is the signal, which is what
 * makes another window's create, a reconnect, and a fresh local-home verdict all
 * the same case.
 */
describe("the pin reading follows the local-homed population (R8)", () => {
  function renderForIds(initialIds: ReadonlyArray<string>) {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    return renderHook(
      (ids: ReadonlyArray<string>) => useEpicTaskPinnedStates(ids),
      { initialProps: initialIds, wrapper: makeWrapper(queryClient) },
    );
  }

  /** The registry learns that `hostId` holds `epicIds`, as a live session would. */
  function registryReports(
    pairs: ReadonlyArray<readonly [string, string]>,
  ): void {
    registryState.localHomedEpicIds = new Set(pairs.map(([epicId]) => epicId));
    registryState.localHomedByHost = new Map(pairs);
  }

  beforeEach(() => {
    transport.contextReads.length = 0;
    transport.dispatched.length = 0;
    transport.mutations.length = 0;
    transport.responseByHostId.clear();
    transport.resolvableHostIds.clear();
    transport.contextUserByHostId.clear();
    transport.listenersByHostId.clear();
    transport.heldHostIds.clear();
    transport.parkedByHostId.clear();
    __resetCloudEpicTasksClientsForTests();
    transport.resolvableHostIds.add(OWNER_HOST_ID);
    transport.responseByHostId.set(
      OWNER_HOST_ID,
      page([localRow(EPIC_LOCAL, true)]),
    );
    registryReports([[EPIC_LOCAL, OWNER_HOST_ID]]);
    useAuthStore.getState().setSignedIn(PROFILE, CONTEXT, []);
  });

  afterEach(() => {
    cleanup();
    useAuthStore.getState().setSignedOut();
  });

  it("reads an epic DISCOVERED after the page, with no manual refresh", async () => {
    useAuthStore.setState({ status: "unverified" });

    const { result, rerender } = renderForIds([EPIC_LOCAL]);
    await waitFor(() => {
      expect(result.current.get(EPIC_LOCAL)?.pinnedKnown).toBe(true);
    });
    expect(ownerDispatches()).toHaveLength(1);

    // The host now holds a second local-homed epic, and it is PINNED - so the
    // pre-fix state is not merely incomplete, it renders "Pin" for an epic that is
    // already pinned and inverts it on click.
    transport.responseByHostId.set(
      OWNER_HOST_ID,
      page([localRow(EPIC_LOCAL, true), localRow(EPIC_DISCOVERED, true)]),
    );
    registryReports([
      [EPIC_LOCAL, OWNER_HOST_ID],
      [EPIC_DISCOVERED, OWNER_HOST_ID],
    ]);
    rerender([EPIC_LOCAL, EPIC_DISCOVERED]);

    // Nothing below invalidates, refetches or remounts anything: the population is
    // part of the key, so the question itself changed and TanStack asks it.
    await waitFor(() => {
      expect(result.current.get(EPIC_DISCOVERED)?.pinnedKnown).toBe(true);
    });
    expect(result.current.get(EPIC_DISCOVERED)?.pinned).toBe(true);
    // ...and the row that was already answered is answered again by the wider
    // page, so the arrival costs knowledge only while the read is in flight (the
    // case below pins that window).
    expect(result.current.get(EPIC_LOCAL)?.pinned).toBe(true);
    expect(result.current.get(EPIC_LOCAL)?.pinnedKnown).toBe(true);
    expect(ownerDispatches()).toHaveLength(2);
  });

  /**
   * The COST of keying on the population, pinned rather than left to be
   * rediscovered: a new population is a new cache entry, so for the duration of
   * one local list read the rows this host had already answered report
   * `pinnedKnown: false` again.
   *
   * It is not fixable with `placeholderData: (previous) => previous` - that idiom
   * needs the observer to outlive the key change, and `QueriesObserver` matches
   * observers by `queryHash` alone, so a changed key constructs a fresh observer
   * with no previous data to hand the placeholder function. This case was written
   * asserting the opposite first and failed, which is how that was established.
   *
   * Unknown is the conservative direction anyway: it WITHHOLDS the pin action for
   * a moment, where carrying one population's page into another's entry would be
   * presenting an answer that population never gave.
   */
  it("returns an answered row to unknown while the wider page is in flight, and recovers when it lands", async () => {
    useAuthStore.setState({ status: "unverified" });

    const { result, rerender } = renderForIds([EPIC_LOCAL]);
    await waitFor(() => {
      expect(result.current.get(EPIC_LOCAL)?.pinnedKnown).toBe(true);
    });

    // Park the second dispatch, so "while it is in flight" is a state this can
    // assert in rather than a race with the fake's own microtask.
    transport.heldHostIds.add(OWNER_HOST_ID);
    transport.responseByHostId.set(
      OWNER_HOST_ID,
      page([localRow(EPIC_LOCAL, true), localRow(EPIC_DISCOVERED, true)]),
    );
    registryReports([
      [EPIC_LOCAL, OWNER_HOST_ID],
      [EPIC_DISCOVERED, OWNER_HOST_ID],
    ]);
    rerender([EPIC_LOCAL, EPIC_DISCOVERED]);

    await waitFor(() => {
      expect(ownerDispatches()).toHaveLength(2);
    });
    // Both rows are unknown while the page the wider question needs is in flight
    // - and `pinned` falls back to the filler `false`, which `pinnedKnown: false`
    // is what marks as filler.
    expect(result.current.get(EPIC_LOCAL)?.pinnedKnown).toBe(false);
    expect(result.current.get(EPIC_DISCOVERED)?.pinnedKnown).toBe(false);
    // The window is bounded by that one read, not by anything the user has to do.
    await act(() => {
      releaseDispatches(OWNER_HOST_ID);
      return Promise.resolve();
    });
    await waitFor(() => {
      expect(result.current.get(EPIC_DISCOVERED)?.pinnedKnown).toBe(true);
    });
    expect(result.current.get(EPIC_LOCAL)?.pinnedKnown).toBe(true);
    expect(result.current.get(EPIC_LOCAL)?.pinned).toBe(true);
  });

  it("control - another host's population change does not re-ask this host", async () => {
    useAuthStore.setState({ status: "unverified" });
    transport.resolvableHostIds.add(OTHER_HOST_ID);
    transport.responseByHostId.set(
      OTHER_HOST_ID,
      page([localRow(EPIC_ON_OTHER_HOST, true)]),
    );
    registryReports([
      [EPIC_LOCAL, OWNER_HOST_ID],
      [EPIC_ON_OTHER_HOST, OTHER_HOST_ID],
    ]);

    const { result, rerender } = renderForIds([EPIC_LOCAL, EPIC_ON_OTHER_HOST]);
    await waitFor(() => {
      expect(result.current.get(EPIC_LOCAL)?.pinnedKnown).toBe(true);
      expect(result.current.get(EPIC_ON_OTHER_HOST)?.pinnedKnown).toBe(true);
    });
    expect(ownerDispatches()).toHaveLength(1);
    expect(dispatchesTo(OTHER_HOST_ID)).toHaveLength(1);

    // A third local-homed epic appears on the OTHER host only.
    transport.responseByHostId.set(
      OTHER_HOST_ID,
      page([
        localRow(EPIC_ON_OTHER_HOST, true),
        localRow(EPIC_DISCOVERED, true),
      ]),
    );
    registryReports([
      [EPIC_LOCAL, OWNER_HOST_ID],
      [EPIC_ON_OTHER_HOST, OTHER_HOST_ID],
      [EPIC_DISCOVERED, OTHER_HOST_ID],
    ]);
    rerender([EPIC_LOCAL, EPIC_ON_OTHER_HOST, EPIC_DISCOVERED]);

    await waitFor(() => {
      expect(result.current.get(EPIC_DISCOVERED)?.pinnedKnown).toBe(true);
    });
    // The host whose population changed re-asked; the other host did NOT. A
    // population built from every host - or a blanket invalidation of the reading
    // family - would have re-fetched both, which is the fan-out the per-host key
    // exists to avoid.
    expect(dispatchesTo(OTHER_HOST_ID)).toHaveLength(2);
    expect(ownerDispatches()).toHaveLength(1);
  });
});

describe("useEpicTaskPinnedStates - the unverified pin reading (R1)", () => {
  beforeEach(() => {
    transport.contextReads.length = 0;
    transport.dispatched.length = 0;
    transport.responseByHostId.clear();
    transport.resolvableHostIds.clear();
    transport.contextUserByHostId.clear();
    transport.listenersByHostId.clear();
    transport.mutations.length = 0;
    transport.heldHostIds.clear();
    transport.parkedByHostId.clear();
    // The by-host-id client registry is MODULE-global, so a registration from an
    // earlier case outlives it - which silently made the "owner not reachable"
    // control below dispatch anyway the first time it was written.
    __resetCloudEpicTasksClientsForTests();
    // Only the OWNER is resolvable. The window's host is deliberately NOT
    // registered for the reading path, so a dispatch that fell back to it would
    // reject rather than quietly answering from the wrong machine.
    transport.resolvableHostIds.add(OWNER_HOST_ID);
    transport.responseByHostId.set(
      OWNER_HOST_ID,
      page([localRow(EPIC_LOCAL, true)]),
    );
    registryState.localHomedEpicIds = new Set([EPIC_LOCAL]);
    registryState.localHomedByHost = new Map([[EPIC_LOCAL, OWNER_HOST_ID]]);
    // `contextMetadata.userId` is present under BOTH statuses - it admits the
    // local plane and is deliberately not the spend gate.
    useAuthStore.getState().setSignedIn(PROFILE, CONTEXT, []);
  });

  afterEach(() => {
    // EXPLICIT, because this project runs vitest with `globals: false` - RTL's
    // automatic cleanup never registers, so without this every earlier case's
    // hook stays mounted and keeps re-rendering into later ones. That is not
    // hypothetical here: the un-unmounted trees re-ran this hook's render-time
    // client registration and produced a dispatch in the one case asserting
    // there could be none.
    cleanup();
    useAuthStore.getState().setSignedOut();
  });

  it("reads the OWNER's local History contribution, and nothing cloud-backed", async () => {
    useAuthStore.setState({ status: "unverified" });
    // The window's host can be resolved, so a cloud read would have somewhere
    // to go.
    transport.resolvableHostIds.add(WINDOW_HOST_ID);

    const { result } = renderPinnedStates([EPIC_LOCAL]);

    await waitFor(() => {
      expect(result.current.get(EPIC_LOCAL)?.pinnedKnown).toBe(true);
    });
    expect(result.current.get(EPIC_LOCAL)).toEqual({
      pinned: true,
      home: "local",
      hostId: OWNER_HOST_ID,
      pinnedKnown: true,
    });

    const dispatches = ownerDispatches();
    expect(dispatches).toHaveLength(1);
    // The reading is the host's own local History read: no list call, no
    // local-first directive and no version floor exist to carry.
    expect(dispatches[0]?.method).toBe("epic.localHistory.read");
    expect(dispatches[0]?.params.awaitComplete).toBe(false);
    // Nothing went to the window's host.
    expect(transport.dispatched.every((c) => c.hostId === OWNER_HOST_ID)).toBe(
      true,
    );
    // And the cloud batch stayed shut throughout, though the window's host was
    // there to ask.
    expect(transport.contextReads).toEqual([]);
  });

  it("resolves with ONLY the owner's client reachable - R1 failure 2", async () => {
    useAuthStore.setState({ status: "unverified" });

    // `beforeEach` made the owner the only resolvable host. Before the fix
    // nothing registered it at all, and the fetch rejected with
    // `No host client registered for host-owner` without dispatching.
    const { result } = renderPinnedStates([EPIC_LOCAL]);

    await waitFor(() => {
      expect(result.current.get(EPIC_LOCAL)?.pinnedKnown).toBe(true);
    });
    expect(ownerDispatches()).toHaveLength(1);
  });

  it("stays unknown when the owner's client cannot be resolved", async () => {
    useAuthStore.setState({ status: "unverified" });
    // The negative of the row above, so that row cannot pass by the registry
    // being populated some other way: with no resolvable owner there is no
    // dispatch and no reading, and `pinnedKnown` stays false.
    transport.resolvableHostIds.clear();

    const { result } = renderPinnedStates([EPIC_LOCAL]);

    await waitFor(() => {
      expect(result.current.get(EPIC_LOCAL)?.home).toBe("local");
    });
    expect(ownerDispatches()).toHaveLength(0);
    expect(result.current.get(EPIC_LOCAL)?.pinnedKnown).toBe(false);
  });

  /**
   * READINESS. The owning host's session can be registered before that host's
   * client has a request context - the window `useCloudEpicTasksQuery` covers
   * with `useReactiveHostReadiness`, which a per-host fan-out cannot call.
   *
   * Under `requestContextPolicy: "require-current"` that moment is fatal and
   * permanently so: the dispatch throws, TanStack exhausts its retries, and with
   * `staleTime: Infinity` and no refetch trigger a context that arrives later is
   * never read at all. `"wait"` waits for it instead.
   */
  it("waits for a request context that arrives after the query starts", async () => {
    useAuthStore.setState({ status: "unverified" });
    // The owner is resolvable, but has no context yet.
    arriveRequestContext(OWNER_HOST_ID, null);

    const { result } = renderPinnedStates([EPIC_LOCAL]);

    // Nothing dispatched while the context is absent - and nothing failed,
    // which is the whole point: it is still waiting.
    await waitFor(() => {
      expect(result.current.get(EPIC_LOCAL)?.home).toBe("local");
    });
    expect(ownerDispatches()).toHaveLength(0);
    expect(result.current.get(EPIC_LOCAL)?.pinnedKnown).toBe(false);

    // ...then it arrives, as it does on a cold start.
    arriveRequestContext(OWNER_HOST_ID, USER_ID);

    await waitFor(() => {
      expect(result.current.get(EPIC_LOCAL)?.pinnedKnown).toBe(true);
    });
    expect(result.current.get(EPIC_LOCAL)?.pinned).toBe(true);
    expect(ownerDispatches()).toHaveLength(1);
  });

  /**
   * The positive control for the policy change: `"wait"` did NOT weaken the
   * principal rule. `require-current`'s own doc names the hazard it exists for -
   * a cache-owned read must not "wait across an A -> B transition and then write
   * B's page under A's infinite-lifetime cache key".
   *
   * GREEN AT HEAD AND GREEN UNDER THE `require-current` ABLATION, deliberately:
   * that is what makes it a control rather than a second readiness test. The
   * hazard is structurally excluded under both policies, because
   * `waitForMatchingRequestContext` resolves only for `expectedUserId` - this
   * query's own user, never whoever arrives - and the post-wait dispatch
   * re-checks the principal anyway.
   */
  it("refuses a context that arrives for a DIFFERENT user - green under both policies", async () => {
    useAuthStore.setState({ status: "unverified" });
    arriveRequestContext(OWNER_HOST_ID, null);

    const { result } = renderPinnedStates([EPIC_LOCAL]);

    await waitFor(() => {
      expect(result.current.get(EPIC_LOCAL)?.home).toBe("local");
    });

    // Another account's context lands on the owning host.
    arriveRequestContext(OWNER_HOST_ID, "user-someone-else");

    // The wait is not satisfied by it, and nothing is written under this user's
    // key. Asserted after flushing the microtasks an onChange would have used.
    await Promise.resolve();
    expect(ownerDispatches()).toHaveLength(0);
    expect(result.current.get(EPIC_LOCAL)?.pinnedKnown).toBe(false);
    expect(result.current.get(EPIC_LOCAL)?.pinned).toBe(false);
  });

  it("reads an UNPINNED local row as a real `false`, not as filler", async () => {
    useAuthStore.setState({ status: "unverified" });
    transport.responseByHostId.set(
      OWNER_HOST_ID,
      page([localRow(EPIC_LOCAL, false)]),
    );

    const { result } = renderPinnedStates([EPIC_LOCAL]);

    await waitFor(() => {
      expect(result.current.get(EPIC_LOCAL)?.pinnedKnown).toBe(true);
    });
    expect(result.current.get(EPIC_LOCAL)?.pinned).toBe(false);
  });

  it("stays unknown when the owner's local History read rejects", async () => {
    useAuthStore.setState({ status: "unverified" });
    transport.failingHostIds.add(OWNER_HOST_ID);

    const { result } = renderPinnedStates([EPIC_LOCAL]);

    await waitFor(() => {
      expect(ownerDispatches()).toHaveLength(1);
    });
    expect(result.current.get(EPIC_LOCAL)?.pinnedKnown).toBe(false);
    transport.failingHostIds.clear();
  });

  it("control - the same read works for a verified session, which also asks the cloud batch", async () => {
    transport.resolvableHostIds.add(WINDOW_HOST_ID);
    const { result } = renderPinnedStates([EPIC_LOCAL]);

    await waitFor(() => {
      expect(result.current.get(EPIC_LOCAL)?.pinnedKnown).toBe(true);
    });
    expect(result.current.get(EPIC_LOCAL)?.pinned).toBe(true);
    // One code path for both verdicts: the same local read.
    expect(ownerDispatches()[0]?.method).toBe("epic.localHistory.read");
    // The verified session alone asks the cloud-backed batch, so its absence
    // under the unverified verdict above is the gate and not a missing client.
    await waitFor(() => {
      expect(transport.contextReads).toContainEqual([EPIC_LOCAL]);
    });
  });

  it("control - a cloud-homed row stays unknown, with no host named", async () => {
    useAuthStore.setState({ status: "unverified" });
    registryState.localHomedEpicIds = new Set();
    registryState.localHomedByHost = new Map();

    const { result } = renderPinnedStates([EPIC_CLOUD]);

    await waitFor(() => {
      expect(transport.dispatched).toHaveLength(0);
    });
    expect(result.current.get(EPIC_CLOUD)).toBeUndefined();
  });

  it("control - a local-homed row the host's page omits stays unknown", async () => {
    useAuthStore.setState({ status: "unverified" });
    // Two local-homed tabs on the one host, and the page carries a row for only
    // ONE of them. The answered epic is the settle signal - asserting it in the
    // SAME rendered state is what makes "still unknown" mean "the query resolved
    // and said nothing about this row" rather than "it had not come back yet".
    registryState.localHomedEpicIds = new Set([EPIC_LOCAL, "epic-answered"]);
    registryState.localHomedByHost = new Map([
      [EPIC_LOCAL, OWNER_HOST_ID],
      ["epic-answered", OWNER_HOST_ID],
    ]);
    transport.responseByHostId.set(
      OWNER_HOST_ID,
      page([localRow("epic-answered", true)]),
    );

    const { result } = renderPinnedStates([EPIC_LOCAL, "epic-answered"]);

    await waitFor(() => {
      expect(result.current.get("epic-answered")?.pinnedKnown).toBe(true);
    });
    expect(result.current.get(EPIC_LOCAL)).toEqual({
      pinned: false,
      home: "local",
      hostId: OWNER_HOST_ID,
      pinnedKnown: false,
    });
  });
});

/**
 * `useLocalHomedOpenTaskRows` reads each open local-homed epic from the host
 * holding its live session - never the window's - and tags the row with it.
 */
describe("useLocalHomedOpenTaskRows reads each open epic from its owner", () => {
  beforeEach(() => {
    transport.dispatched.length = 0;
    transport.responseByHostId.clear();
    transport.resolvableHostIds.clear();
    transport.contextUserByHostId.clear();
    transport.listenersByHostId.clear();
    transport.heldHostIds.clear();
    transport.parkedByHostId.clear();
    __resetCloudEpicTasksClientsForTests();
    transport.resolvableHostIds.add(OWNER_HOST_ID);
    transport.resolvableHostIds.add(OTHER_HOST_ID);
    transport.responseByHostId.set(
      OWNER_HOST_ID,
      page([localRow(EPIC_LOCAL, true)]),
    );
    transport.responseByHostId.set(
      OTHER_HOST_ID,
      page([localRow(EPIC_ON_OTHER_HOST, false)]),
    );
    registryState.localHomedByHost = new Map([
      [EPIC_LOCAL, OWNER_HOST_ID],
      [EPIC_ON_OTHER_HOST, OTHER_HOST_ID],
    ]);
    useAuthStore.getState().setSignedIn(PROFILE, CONTEXT, []);
  });

  afterEach(() => {
    transport.failingHostIds.clear();
    cleanup();
    useAuthStore.getState().setSignedOut();
  });

  function renderRows(userId: string | null) {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    return renderHook(
      () => useLocalHomedOpenTaskRows([EPIC_LOCAL, EPIC_ON_OTHER_HOST], userId),
      { wrapper: makeWrapper(queryClient) },
    );
  }

  it("tags each row with its OWN host, reads pins from it, and never asks the window's host", async () => {
    const { result } = renderRows(USER_ID);

    await waitFor(() => {
      expect(result.current.tasks).toHaveLength(2);
    });
    const hostByEpic = new Map(
      result.current.tasks.map(({ task, hostId }) => [
        task.epic?.light?.id ?? "",
        hostId,
      ]),
    );
    expect(hostByEpic.get(EPIC_LOCAL)).toBe(OWNER_HOST_ID);
    expect(hostByEpic.get(EPIC_ON_OTHER_HOST)).toBe(OTHER_HOST_ID);
    expect(result.current.pinnedStates.get(EPIC_LOCAL)).toBe(true);
    expect(result.current.pinnedStates.get(EPIC_ON_OTHER_HOST)).toBe(false);
    expect(dispatchesTo(WINDOW_HOST_ID)).toEqual([]);
  });

  it("reports hasError, not an empty answer, when an owner host's read rejects; the other host's rows still arrive", async () => {
    // A host that cannot answer its local History read rejects the query
    // (`HostLocalHistoryUnavailableError`): reading it as an empty complete
    // answer would hide that this host's tasks are missing.
    transport.failingHostIds.add(OWNER_HOST_ID);
    const { result } = renderRows(USER_ID);

    await waitFor(() => {
      expect(result.current.hasError).toBe(true);
    });
    await waitFor(() => {
      expect(result.current.isFetching).toBe(false);
    });
    expect(result.current.tasks.map(({ hostId }) => hostId)).toEqual([
      OTHER_HOST_ID,
    ]);
    // Ownership is still known: an error must not make the epic ownerless.
    expect(result.current.hostIds.get(EPIC_LOCAL)).toBe(OWNER_HOST_ID);
  });

  it("does NOT report hasError when the owner answers and simply lacks the row", async () => {
    transport.responseByHostId.set(OWNER_HOST_ID, page([]));
    const { result } = renderRows(USER_ID);

    await waitFor(() => {
      expect(result.current.tasks).toHaveLength(1);
    });
    await waitFor(() => {
      expect(result.current.isFetching).toBe(false);
    });
    expect(result.current.hasError).toBe(false);
    expect(result.current.hostIds.get(EPIC_LOCAL)).toBe(OWNER_HOST_ID);
  });

  it("dispatches nothing and returns no rows without a user id", () => {
    const { result } = renderRows(null);

    expect(result.current.tasks).toEqual([]);
    expect(transport.dispatched).toEqual([]);
  });
});
