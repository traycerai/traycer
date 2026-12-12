import { createElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  QueryClient,
  QueryClientProvider,
  QueryObserver,
} from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react";
import {
  isFoundTaskContext,
  type GetTaskContextsResponse,
  type ListTaskLight,
} from "@traycer/protocol/host/epic/unary-schemas";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import {
  recordNegotiatedHostMethods,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { hostQueryKeys } from "@/lib/query-keys";
import { openTaskContextReadKey } from "@/lib/query-keys/host-query-keys";
import {
  countedRead,
  recordPublications,
} from "@/lib/test-support/held-query-reads";

/**
 * A menu-open retry can put an `epic.getTaskContexts`
 * refetch in flight BEFORE a sibling tab's pin write, and that refetch can
 * still be running when the write's own RPC comes back - so without
 * intervention its stale response lands AFTER the commit and puts the
 * pre-write bit back, forever (`staleTime: Infinity` means nothing asks
 * again). `onMutate` and `onSuccess` in `use-epic-set-pinned-mutation.ts` now
 * cancel any in-flight `epic.getTaskContexts` refetch for the written epic
 * (`revert: true`, reverting to its last-good data rather than surfacing the
 * cancellation as a query error) and `onSuccess` re-applies the
 * committed bit directly - this drives the REAL mutation (not the
 * `useHostMutation`-mocking harness `use-epic-set-pinned-mutation.test.tsx`
 * uses) against a REAL `QueryClient` so the cancellation is actually
 * exercised, not merely asserted about.
 */

const HOST_ID = "host-1";
const USER_ID = "user-1";
/** The personal computer that serves the window in the pool-pin cases. */
const COMPUTER_ID = "personal-computer";

interface SetPinnedRequest {
  readonly epicId: string;
  readonly pinned: boolean;
}

/**
 * Flips the NEXT `epic.setPinned` dispatch into a rejection, for the
 * failed-write regression test below. A holder rather than a `let` re-read
 * per test: `mockClient.request` closes over it once at module scope, and
 * every test resets it in `afterEach` so a failure requested by one test
 * cannot leak into the next.
 */
const failNextRequest = { value: false };

/**
 * Holds the NEXT `epic.setPinned` RPC open until the test releases it, for
 * the `onSuccess`-cancel proof below - it needs a refetch to start WHILE the
 * write's own RPC is still in flight, which only a controllable RPC promise
 * makes possible.
 */
const holdNextRequest = { value: false };
const heldRequest: { release: (() => void) | null } = { release: null };

const mockClient = {
  getActiveHostId: () => HOST_ID,
  getRequestContextUserId: () => USER_ID,
  resolveHostById: (hostId: string) =>
    hostId === COMPUTER_ID ? { ...mockLocalHostEntry, hostId } : null,
  request: (_method: string, params: unknown) => {
    if (failNextRequest.value) {
      failNextRequest.value = false;
      return Promise.reject(new Error("epic.setPinned rejected"));
    }
    const { pinned } = params as SetPinnedRequest;
    if (holdNextRequest.value) {
      holdNextRequest.value = false;
      return new Promise<{ pinned: boolean }>((resolve) => {
        heldRequest.release = () => resolve({ pinned });
      });
    }
    return Promise.resolve({ pinned });
  },
};

vi.mock("sonner", () => {
  const base = vi.fn();
  return {
    toast: Object.assign(base, {
      error: vi.fn(),
      success: vi.fn(),
      warning: vi.fn(),
      info: vi.fn(),
    }),
  };
});

// Real `useHostMutation` (unlike `use-epic-set-pinned-mutation.test.tsx`,
// which mocks it to capture `onMutate`/`onSuccess` and call them by hand) -
// this test needs the actual TanStack dispatch so the cache cancellation is
// exercised for real, not merely narrated. Only the host client/binding are
// faked, matching that file's own setup for the same reason it gives.
vi.mock("@/lib/host/runtime", () => ({
  useHostClient: () => mockClient,
  useHostBinding: () => ({
    hostId: HOST_ID,
    hostClient: {
      ...mockClient,
      createRequesterForHostId: (hostId: string) => ({
        ...mockClient,
        getActiveHostId: () => hostId,
      }),
    },
  }),
}));

import { useEpicSetPinned } from "@/hooks/epic/use-epic-set-pinned-mutation";
import { useAuthStore } from "@/stores/auth/auth-store";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";

const PROFILE = { userId: USER_ID, userName: "U", email: "u@example.com" };
const CONTEXT = { userId: USER_ID, username: "U" };

function listTaskLight(epicId: string, pinned: boolean): ListTaskLight {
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
  };
}

function foundResponse(
  epicId: string,
  pinned: boolean,
): GetTaskContextsResponse {
  return {
    tasks: { row: { status: "found", task: listTaskLight(epicId, pinned) } },
    localHomedTaskIds: undefined,
  };
}

/** `foundResponse` with a title, so one answer's fields can be told from another's. */
function titled(title: string, pinned: boolean): GetTaskContextsResponse {
  const task = listTaskLight("epic-b", pinned);
  const light = task.epic?.light ?? null;
  return {
    tasks: {
      row: {
        status: "found",
        task: {
          ...task,
          epic:
            task.epic === undefined || task.epic === null || light === null
              ? task.epic
              : { ...task.epic, light: { ...light, title } },
        },
      },
    },
    localHomedTaskIds: undefined,
  };
}

/** The title and pin bit an answer carries for the row, or `null`. */
function rowOf(
  answer: GetTaskContextsResponse | undefined,
): { title: string | undefined; pinned: boolean | undefined } | null {
  const resolution = answer?.tasks.row;
  return isFoundTaskContext(resolution)
    ? {
        title: resolution.task.epic?.light?.title,
        pinned: resolution.task.pinned,
      }
    : null;
}

function makeWrapper(
  queryClient: QueryClient,
): ({ children }: { readonly children: ReactNode }) => ReactNode {
  return ({ children }) =>
    createElement(QueryClientProvider, { client: queryClient }, children);
}

describe("useEpicSetPinned - task-contexts cache race (PR 2150 cold review)", () => {
  afterEach(() => {
    useAuthStore.getState().setSignedOut();
    failNextRequest.value = false;
    holdNextRequest.value = false;
    heldRequest.release = null;
  });

  it("a stale in-flight getTaskContexts refetch requested before the write cannot land after it settles", async () => {
    useAuthStore.getState().setSignedIn(PROFILE, CONTEXT, []);
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });

    const taskContextsKey = hostQueryKeys.epicTaskContexts(HOST_ID, USER_ID, [
      "epic-b",
    ]);
    let fetchCount = 0;
    // A holder, not a `let`: assigned only inside the queryFn closure, a
    // `let` would be narrowed to its `null` initializer at the call below.
    const stale: {
      resolve: ((value: GetTaskContextsResponse) => void) | null;
    } = { resolve: null };
    const observer = new QueryObserver<GetTaskContextsResponse>(queryClient, {
      queryKey: taskContextsKey,
      queryFn: () => {
        fetchCount += 1;
        // The first fetch settles normally; the second - the menu-open
        // retry - is held open until the test resolves it by hand, well
        // after the write below has settled.
        if (fetchCount === 1) {
          return Promise.resolve(foundResponse("epic-b", true));
        }
        return new Promise<GetTaskContextsResponse>((resolve) => {
          stale.resolve = resolve;
        });
      },
    });
    const stop = observer.subscribe(() => undefined);
    await waitFor(() => {
      expect(observer.getCurrentResult().data).toBeDefined();
    });
    expect(fetchCount).toBe(1);
    expect(
      queryClient.getQueryData<GetTaskContextsResponse>(taskContextsKey)?.tasks
        .row,
    ).toEqual({ status: "found", task: listTaskLight("epic-b", true) });

    // The menu-open retry: a background refetch of the SAME query, still in
    // flight when the write below dispatches.
    void observer.refetch();
    await waitFor(() => {
      expect(observer.getCurrentResult().isFetching).toBe(true);
    });
    expect(fetchCount).toBe(2);

    const { result } = renderHook(() => useEpicSetPinned(), {
      wrapper: makeWrapper(queryClient),
    });

    // The write: unpin epic-b. `onMutate` cancels the in-flight refetch above
    // before dispatching, and `onSuccess` re-applies the committed bit once
    // the RPC (the mocked client's `request`) resolves.
    await result.current.mutateAsync({
      epicId: "epic-b",
      pinned: false,
      isLocalHome: false,
      hostId: null,
    });

    expect(
      queryClient.getQueryData<GetTaskContextsResponse>(taskContextsKey)?.tasks
        .row,
    ).toEqual({ status: "found", task: listTaskLight("epic-b", false) });

    // Now the stale response the retry kicked off BEFORE the write finally
    // lands, after the write has already settled. Without the fix's
    // cancellation this overwrites the cache back to the pre-write `true`
    // and nothing ever asks again (`staleTime: Infinity`).
    stale.resolve?.(foundResponse("epic-b", true));
    // Flush whatever microtask/timer chain a landed (or, with the fix,
    // discarded) fetch resolution would still run.
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(
      queryClient.getQueryData<GetTaskContextsResponse>(taskContextsKey)?.tasks
        .row,
    ).toEqual({ status: "found", task: listTaskLight("epic-b", false) });

    stop();
  });

  /**
   * On top of the above: the committed-bit re-patch in
   * `onSuccess` now scopes `setEpicPinnedInTaskContextsCaches` with
   * `hostId: null` - every host's task-contexts cache for this user, not just
   * the dispatch host's. Before, an unpin dispatched to host-1 left a SECOND
   * host's own `epic.getTaskContexts` cache holding the pre-write `found` row
   * forever (`staleTime: Infinity`, nothing ever asks again). The optimistic
   * patch and its `onError` rollback stay host-scoped on purpose - the
   * rollback inverts the bit, which is only right where the pre-write bit was
   * the opposite, true of the dispatch host's own copy and not of another
   * host's - so this is exercised through `onSuccess` alone.
   */
  it("a successful write patches a SECOND host's task-contexts cache too, not only the dispatch host's", async () => {
    useAuthStore.getState().setSignedIn(PROFILE, CONTEXT, []);
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });

    const otherHostKey = hostQueryKeys.epicTaskContexts("host-2", USER_ID, [
      "epic-b",
    ]);
    queryClient.setQueryData<GetTaskContextsResponse>(
      otherHostKey,
      foundResponse("epic-b", true),
    );

    const { result } = renderHook(() => useEpicSetPinned(), {
      wrapper: makeWrapper(queryClient),
    });

    // Dispatch follows the window's host (`hostId: null` in the variables),
    // which this harness's mocked binding resolves to HOST_ID - a different
    // host from the one whose cache is seeded above.
    await result.current.mutateAsync({
      epicId: "epic-b",
      pinned: false,
      isLocalHome: false,
      hostId: null,
    });

    expect(
      queryClient.getQueryData<GetTaskContextsResponse>(otherHostKey)?.tasks
        .row,
    ).toEqual({ status: "found", task: listTaskLight("epic-b", false) });
  });

  it("leaves a second host's task-contexts cache untouched when the write fails", async () => {
    useAuthStore.getState().setSignedIn(PROFILE, CONTEXT, []);
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });

    const otherHostKey = hostQueryKeys.epicTaskContexts("host-2", USER_ID, [
      "epic-b",
    ]);
    const original = foundResponse("epic-b", true);
    queryClient.setQueryData<GetTaskContextsResponse>(otherHostKey, original);

    failNextRequest.value = true;
    const { result } = renderHook(() => useEpicSetPinned(), {
      wrapper: makeWrapper(queryClient),
    });

    await expect(
      result.current.mutateAsync({
        epicId: "epic-b",
        pinned: false,
        isLocalHome: false,
        hostId: null,
      }),
    ).rejects.toThrow();

    expect(
      queryClient.getQueryData<GetTaskContextsResponse>(otherHostKey),
    ).toEqual(original);
  });

  /**
   * On top of the above two: `onSuccess` now also calls
   * `restartInFlightFirstTaskContextsReads`. `cancelInFlightTaskContextsReads`
   * (the helper the first test in this file exercises) deliberately skips a
   * FIRST fetch - one that holds no data yet - because cancelling it alone
   * would strand it pending and idle with nothing to show. But that fetch was
   * requested BEFORE the write committed, so the response it eventually
   * delivers is exactly the same kind of late, pre-write answer the stale
   * REFETCH case is guarding against, and `staleTime: Infinity` would keep it
   * forever. The fix cancels it (`revert: true`, so no error state - see the
   * next test) and starts a fresh fetch in its place.
   */
  it("restarts a data-less first fetch requested before the write, so its stale answer cannot become the cached one", async () => {
    useAuthStore.getState().setSignedIn(PROFILE, CONTEXT, []);
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });

    const taskContextsKey = hostQueryKeys.epicTaskContexts(HOST_ID, USER_ID, [
      "epic-b",
    ]);
    let fetchCount = 0;
    // Assigned only inside the queryFn closure below - see the identical
    // pattern's own note in the first test in this file for why this is a
    // holder rather than a `let`.
    const stale: {
      resolve: ((value: GetTaskContextsResponse) => void) | null;
    } = { resolve: null };
    const observer = new QueryObserver<GetTaskContextsResponse>(queryClient, {
      queryKey: taskContextsKey,
      queryFn: () => {
        fetchCount += 1;
        // The FIRST fetch - requested before the write below - never settles
        // on its own; it holds no data the whole time it is in flight, which
        // is exactly the shape `restartInFlightFirstTaskContextsReads` looks
        // for. The SECOND fetch is the restart's own refetch, and it answers
        // with the COMMITTED bit, as a fetch issued after the write would.
        if (fetchCount === 1) {
          return new Promise<GetTaskContextsResponse>((resolve) => {
            stale.resolve = resolve;
          });
        }
        return Promise.resolve(foundResponse("epic-b", false));
      },
    });
    const stop = observer.subscribe(() => undefined);
    await waitFor(() => {
      expect(observer.getCurrentResult().isFetching).toBe(true);
    });
    expect(fetchCount).toBe(1);
    expect(
      queryClient.getQueryData<GetTaskContextsResponse>(taskContextsKey),
    ).toBeUndefined();

    const { result } = renderHook(() => useEpicSetPinned(), {
      wrapper: makeWrapper(queryClient),
    });

    // The write: unpin epic-b, while the data-less first fetch above is still
    // in flight. `restartInFlightFirstTaskContextsReads` in `onSuccess`
    // cancels it and fires the second, fresh fetch - fire-and-forget
    // (`void queryClient.refetchQueries(...)`), so it can still be settling
    // after `mutateAsync` itself resolves.
    await result.current.mutateAsync({
      epicId: "epic-b",
      pinned: false,
      isLocalHome: false,
      hostId: null,
    });

    await waitFor(() => {
      expect(fetchCount).toBe(2);
    });
    await waitFor(() => {
      expect(
        queryClient.getQueryData<GetTaskContextsResponse>(taskContextsKey),
      ).toBeDefined();
    });

    // The stale first fetch finally lands, well after the restart's fresh
    // fetch already answered. Without the fix this is the ONLY fetch in
    // flight and its `pinned: true` becomes the cache's answer, forever
    // (`staleTime: Infinity`).
    stale.resolve?.(foundResponse("epic-b", true));
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(
      queryClient.getQueryData<GetTaskContextsResponse>(taskContextsKey)?.tasks
        .row,
    ).toEqual({ status: "found", task: listTaskLight("epic-b", false) });
    // Exactly the restart's one extra fetch - not a third one from the stale
    // response somehow being treated as still-current.
    expect(fetchCount).toBe(2);

    stop();
  });

  /**
   * The restart cancels the data-less first fetch with `revert: true`
   * specifically so the cancellation never surfaces as a query ERROR -
   * `revert: false` would, for the instant before the replacement fetch
   * starts (see `restartInFlightFirstTaskContextsReads`'s own comment). An
   * error status is not merely cosmetic here: any observer mounted on this
   * query during that instant would flash an error state for a read the user
   * never asked about and nothing actually failed.
   */
  it("never puts the restarted query into an error state", async () => {
    useAuthStore.getState().setSignedIn(PROFILE, CONTEXT, []);
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });

    const taskContextsKey = hostQueryKeys.epicTaskContexts(HOST_ID, USER_ID, [
      "epic-b",
    ]);
    let fetchCount = 0;
    const stale: {
      resolve: ((value: GetTaskContextsResponse) => void) | null;
    } = { resolve: null };
    const observer = new QueryObserver<GetTaskContextsResponse>(queryClient, {
      queryKey: taskContextsKey,
      queryFn: () => {
        fetchCount += 1;
        if (fetchCount === 1) {
          return new Promise<GetTaskContextsResponse>((resolve) => {
            stale.resolve = resolve;
          });
        }
        return Promise.resolve(foundResponse("epic-b", false));
      },
    });
    const statuses: string[] = [];
    const stop = observer.subscribe(() => {
      statuses.push(observer.getCurrentResult().status);
    });
    await waitFor(() => {
      expect(observer.getCurrentResult().isFetching).toBe(true);
    });

    const { result } = renderHook(() => useEpicSetPinned(), {
      wrapper: makeWrapper(queryClient),
    });

    await result.current.mutateAsync({
      epicId: "epic-b",
      pinned: false,
      isLocalHome: false,
      hostId: null,
    });

    await waitFor(() => {
      expect(fetchCount).toBe(2);
    });
    await waitFor(() => {
      expect(
        queryClient.getQueryData<GetTaskContextsResponse>(taskContextsKey),
      ).toBeDefined();
    });

    stale.resolve?.(foundResponse("epic-b", true));
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(statuses).not.toContain("error");

    stop();
  });

  /**
   * Follow-up fix: `cancelInFlightTaskContextsReads` now cancels with
   * `revert: true` (was `false`). This was run against query-core
   * 5.101.4 and found that cancelling a query that HOLDS DATA with
   * `revert: false` does not quietly keep that data - it dispatches the
   * cancellation as a query ERROR (`status: "error"`, a `CancelledError`,
   * `isInvalidated: true`), and nothing here refetches afterwards, so the
   * error sticks. History's `useEpicGetTaskContexts` treats that as a real
   * error. This exercises `onMutate`'s own cancel (the in-flight refetch is
   * already running when the write dispatches, so `onMutate` is the one that
   * reaches it - see the next test for `onSuccess`'s own case).
   */
  it("onMutate's cancel of an in-flight refetch never errors or invalidates the query, and the data lands on the committed bit", async () => {
    useAuthStore.getState().setSignedIn(PROFILE, CONTEXT, []);
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });

    const taskContextsKey = hostQueryKeys.epicTaskContexts(HOST_ID, USER_ID, [
      "epic-b",
    ]);
    let fetchCount = 0;
    const stale: {
      resolve: ((value: GetTaskContextsResponse) => void) | null;
    } = { resolve: null };
    const observer = new QueryObserver<GetTaskContextsResponse>(queryClient, {
      queryKey: taskContextsKey,
      queryFn: () => {
        fetchCount += 1;
        // The first fetch settles normally, giving the query DATA - the
        // shape `cancelInFlightTaskContextsReads` targets (unlike the
        // data-less-first-fetch case the two tests above cover). The second
        // is the menu-open retry, held open until the write below cancels it.
        if (fetchCount === 1) {
          return Promise.resolve(foundResponse("epic-b", true));
        }
        return new Promise<GetTaskContextsResponse>((resolve) => {
          stale.resolve = resolve;
        });
      },
    });
    const statuses: string[] = [];
    const stop = observer.subscribe(() => {
      statuses.push(observer.getCurrentResult().status);
    });
    await waitFor(() => {
      expect(observer.getCurrentResult().data).toBeDefined();
    });
    expect(fetchCount).toBe(1);

    // The menu-open retry: a background refetch of the SAME query, holding
    // its earlier DATA while in flight - still running when the write below
    // dispatches, so `onMutate`'s cancel is the one that reaches it.
    void observer.refetch();
    await waitFor(() => {
      expect(observer.getCurrentResult().isFetching).toBe(true);
    });
    expect(fetchCount).toBe(2);

    const { result } = renderHook(() => useEpicSetPinned(), {
      wrapper: makeWrapper(queryClient),
    });

    await result.current.mutateAsync({
      epicId: "epic-b",
      pinned: false,
      isLocalHome: false,
      hostId: null,
    });

    expect(statuses).not.toContain("error");
    expect(
      queryClient.getQueryCache().find({ queryKey: taskContextsKey })?.state
        .isInvalidated,
    ).toBe(false);
    expect(
      queryClient.getQueryData<GetTaskContextsResponse>(taskContextsKey)?.tasks
        .row,
    ).toEqual({ status: "found", task: listTaskLight("epic-b", false) });

    stop();
  });

  /**
   * `onSuccess`'s OWN cancel, isolated from `onMutate`'s: the refetch here
   * starts DURING the write's RPC - after `onMutate` already ran and found
   * nothing to cancel - so only `onSuccess`'s call reaches it. Without that
   * call this refetch's stale answer would land after the committed patch,
   * exactly the race `onMutate`'s cancel cannot cover because the refetch
   * did not exist yet when `onMutate` ran.
   */
  it("onSuccess's cancel reaches a refetch that starts DURING the RPC, and the stale answer it holds cannot land after commit", async () => {
    useAuthStore.getState().setSignedIn(PROFILE, CONTEXT, []);
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });

    const taskContextsKey = hostQueryKeys.epicTaskContexts(HOST_ID, USER_ID, [
      "epic-b",
    ]);
    let fetchCount = 0;
    const stale: {
      resolve: ((value: GetTaskContextsResponse) => void) | null;
    } = { resolve: null };
    const observer = new QueryObserver<GetTaskContextsResponse>(queryClient, {
      queryKey: taskContextsKey,
      queryFn: () => {
        fetchCount += 1;
        if (fetchCount === 1) {
          return Promise.resolve(foundResponse("epic-b", true));
        }
        // The retry that starts mid-RPC: held open until the test resolves
        // it, well after the write has committed.
        return new Promise<GetTaskContextsResponse>((resolve) => {
          stale.resolve = resolve;
        });
      },
    });
    const statuses: string[] = [];
    const stop = observer.subscribe(() => {
      statuses.push(observer.getCurrentResult().status);
    });
    await waitFor(() => {
      expect(observer.getCurrentResult().data).toBeDefined();
    });
    expect(fetchCount).toBe(1);

    // No refetch in flight yet - `onMutate`'s cancel below finds nothing.
    holdNextRequest.value = true;
    const { result } = renderHook(() => useEpicSetPinned(), {
      wrapper: makeWrapper(queryClient),
    });
    const mutation = result.current.mutateAsync({
      epicId: "epic-b",
      pinned: false,
      isLocalHome: false,
      hostId: null,
    });

    // `onMutate` has run (it is awaited before dispatch) and the RPC is now
    // held - this is the window where the retry starts, strictly AFTER
    // `onMutate`'s own cancel already ran and found nothing to cancel.
    await waitFor(() => {
      expect(heldRequest.release).not.toBeNull();
    });
    void observer.refetch();
    await waitFor(() => {
      expect(observer.getCurrentResult().isFetching).toBe(true);
    });
    expect(fetchCount).toBe(2);

    // Release the RPC: `onSuccess` runs next, and its own cancel is the only
    // one that can still reach the refetch above.
    heldRequest.release?.();
    await mutation;

    expect(
      queryClient.getQueryData<GetTaskContextsResponse>(taskContextsKey)?.tasks
        .row,
    ).toEqual({ status: "found", task: listTaskLight("epic-b", false) });

    // The stale refetch finally lands, after the write has already
    // committed. Without `onSuccess`'s own cancel this overwrites the cache
    // back to the pre-write `true`.
    stale.resolve?.(foundResponse("epic-b", true));
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(
      queryClient.getQueryData<GetTaskContextsResponse>(taskContextsKey)?.tasks
        .row,
    ).toEqual({ status: "found", task: listTaskLight("epic-b", false) });
    expect(statuses).not.toContain("error");

    stop();
  });

  /**
   * Gap in the "onMutate's cancel ... never errors" test above:
   * its own end-state assertions (data, `isInvalidated`) pass even under
   * `revert: false`, because the optimistic patch's `setQueryData` a few
   * lines later resets the query back to `status: "success"` regardless -
   * that test only goes red through its TRANSIENT `statuses` recording. This
   * proves the same claim on the END STATE, with no `statuses` array to lean
   * on: a FAILED write never reaches `onSuccess` (no patch follows to paper
   * over a stuck error), and the in-flight query being cancelled here is on
   * host-2 - a host `onError`'s own rollback (`applyPinnedPatch`, scoped to
   * the DISPATCH host) never touches - so nothing downstream of the cancel
   * can repair a wrong outcome. Ported from the original probe
   * (`sticky-probe.test.tsx`, "PROBE sticky: failed write, other-host
   * refetch in flight"), which is why the shape matches it rather than this
   * file's other tests.
   */
  it("leaves a second host's in-flight refetch settled as `success`, not stuck in error, after the write fails", async () => {
    useAuthStore.getState().setSignedIn(PROFILE, CONTEXT, []);
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });

    const otherHostKey = hostQueryKeys.epicTaskContexts("host-2", USER_ID, [
      "epic-b",
    ]);
    let fetchCount = 0;
    const observer = new QueryObserver<GetTaskContextsResponse>(queryClient, {
      queryKey: otherHostKey,
      staleTime: Infinity,
      queryFn: () => {
        fetchCount += 1;
        // The first fetch settles, giving the query DATA. The second - the
        // in-flight refetch below - never settles on its own for the rest of
        // the test, so only a CANCEL (never a real response) can move it out
        // of "fetching".
        return fetchCount === 1
          ? Promise.resolve(foundResponse("epic-b", true))
          : new Promise<GetTaskContextsResponse>(() => undefined);
      },
    });
    const stop = observer.subscribe(() => undefined);
    await waitFor(() => {
      expect(observer.getCurrentResult().data).toBeDefined();
    });

    // A refetch on host-2's OWN query, in flight when the failed write below
    // dispatches. `cancelInFlightTaskContextsReads` is scoped
    // `{ hostId: null, userId }` - every host for this user, not only the
    // dispatch host - so `onMutate`'s cancel reaches this one even though
    // the write itself dispatches to HOST_ID (host-1).
    void observer.refetch();
    await waitFor(() => {
      expect(observer.getCurrentResult().isFetching).toBe(true);
    });

    failNextRequest.value = true;
    const { result } = renderHook(() => useEpicSetPinned(), {
      wrapper: makeWrapper(queryClient),
    });

    await expect(
      result.current.mutateAsync({
        epicId: "epic-b",
        pinned: false,
        isLocalHome: false,
        hostId: null,
      }),
    ).rejects.toThrow();
    // Flush whatever microtask chain the cancel/revert still runs.
    await new Promise((resolve) => setTimeout(resolve, 20));

    const queryState = queryClient
      .getQueryCache()
      .find({ queryKey: otherHostKey })?.state;
    expect(queryState?.status).toBe("success");
    expect(queryState?.isInvalidated).toBe(false);
    expect(queryState?.data).toEqual(foundResponse("epic-b", true));

    stop();
  });

  /**
   * A home or kind change invalidates the task's read, and the refresh it
   * starts holds the OLD data while it is out. A pin clicked then cancels that
   * refresh (reverting to the old data) and patches the committed bit over it -
   * which also settles the invalidation, so the refresh the change owed would
   * be lost and the read would keep the old fields for good
   * (`staleTime: Infinity`). The refresh is therefore asked again once the pin
   * has settled; what it brings back carries the new fields, and the committed
   * bit is never put back to the one the cancelled request held.
   */
  it("asks again the refresh a home or kind change owed when a pin cancelled it, and the new fields land on the committed bit", async () => {
    useAuthStore.getState().setSignedIn(PROFILE, CONTEXT, []);
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });
    const key = openTaskContextReadKey(HOST_ID, USER_ID, "epic-b");
    const answers = new Map<
      number,
      (answer: GetTaskContextsResponse) => void
    >();
    const recorder = recordPublications(queryClient);
    // The first request settles; every later one stays out until answered.
    const read = countedRead<GetTaskContextsResponse>(
      queryClient,
      key,
      (call) =>
        call === 1
          ? Promise.resolve(titled("old-title", true))
          : new Promise<GetTaskContextsResponse>((resolve) => {
              answers.set(call, resolve);
            }),
      Infinity,
    );
    await recorder.published(key, 1);

    // The change's invalidation: its refresh is out, holding the old data.
    void queryClient.invalidateQueries({ queryKey: key });
    await read.sent(2);
    const publishedBefore = recorder.dataFor(key).length;

    const { result } = renderHook(() => useEpicSetPinned(), {
      wrapper: makeWrapper(queryClient),
    });
    await result.current.mutateAsync({
      epicId: "epic-b",
      pinned: false,
      isLocalHome: false,
      hostId: null,
    });

    // The pin cancelled the refresh the change owed; it is asked again, after
    // the write, rather than dropped.
    expect(read.fetches()).toBe(3);

    // The cancelled request answers late with the old fields and the old bit;
    // the request asked after the write answers with the new fields.
    answers.get(2)?.(titled("late-old-title", true));
    answers.get(3)?.(titled("new-title", false));
    await recorder.publishedWhere<GetTaskContextsResponse>(key, (all) =>
      all.some((answer) => rowOf(answer)?.title === "new-title"),
    );
    recorder.unsubscribe();

    const published = recorder
      .dataFor<GetTaskContextsResponse>(key)
      .slice(publishedBefore)
      .map(rowOf);
    // Nothing published after the pin put the old bit back, or the late
    // request's fields in.
    expect(published.every((row) => row?.pinned === false)).toBe(true);
    expect(published.map((row) => row?.title)).not.toContain("late-old-title");
    expect(
      rowOf(queryClient.getQueryData<GetTaskContextsResponse>(key)),
    ).toEqual({ title: "new-title", pinned: false });
    read.stop();
  });

  /**
   * A pin dispatched to the pool while a personal computer serves the window.
   * `onSuccess` asks the computer for the task's presentation read and then
   * patches the acknowledged bit over whatever it answered, because the
   * computer's own context cache can still hold the old bit. A read the pin
   * interrupted is not asked again when the write settles: that second ask
   * would be answered by the same stale cache and put the old bit back.
   */
  describe("a pool pin while a personal computer serves the window", () => {
    // The selection authority is the harness's: it publishes only snapshots
    // its own engine produced, and resets the store when the case finishes.
    function servedByComputer(): void {
      mountTestSelectionAuthority({
        hosts: [
          {
            hostId: COMPUTER_ID,
            kind: "local",
            teamOwned: false,
            route: "direct",
          },
        ],
        localHostId: COMPUTER_ID,
        savedPick: COMPUTER_ID,
        readyComputers: [COMPUTER_ID],
      });
      recordNegotiatedHostMethods(COMPUTER_ID, ["epic.listTasks"]);
    }

    afterEach(() => {
      resetNegotiatedManifests();
    });

    /** The computer's read with an outstanding refresh when the pin is clicked. */
    async function readWithOutstandingRefresh(queryClient: QueryClient) {
      const key = openTaskContextReadKey(COMPUTER_ID, USER_ID, "epic-b");
      const answers = new Map<
        number,
        (answer: GetTaskContextsResponse) => void
      >();
      const recorder = recordPublications(queryClient);
      const read = countedRead<GetTaskContextsResponse>(
        queryClient,
        key,
        (call) =>
          call === 1
            ? Promise.resolve(titled("title", true))
            : new Promise<GetTaskContextsResponse>((resolve) => {
                answers.set(call, resolve);
              }),
        Infinity,
      );
      await recorder.published(key, 1);
      // An invalidation (home, kind, a reconnect) started a refresh that holds
      // the old data while it is out.
      void queryClient.invalidateQueries({ queryKey: key });
      await read.sent(2);
      return { key, answers, read, recorder };
    }

    function newQueryClient(): QueryClient {
      return new QueryClient({
        defaultOptions: {
          queries: { retry: false },
          mutations: { retry: false },
        },
      });
    }

    it("asks the computer once for the pin, keeps the acknowledged bit over its stale answer, and does not ask again when the write settles", async () => {
      useAuthStore.getState().setSignedIn(PROFILE, CONTEXT, []);
      servedByComputer();
      const queryClient = newQueryClient();
      const { key, answers, read, recorder } =
        await readWithOutstandingRefresh(queryClient);
      const { result } = renderHook(() => useEpicSetPinned(), {
        wrapper: makeWrapper(queryClient),
      });

      const pin = result.current.mutateAsync({
        epicId: "epic-b",
        pinned: false,
        isLocalHome: false,
        hostId: POOL_HOST_ID,
      });
      // The write succeeded; its onSuccess asks the computer, which is the
      // third request: the first answered, the second is the one the pin
      // interrupted.
      await read.sent(3);
      answers.get(3)?.(titled("title", true));
      await pin;
      recorder.unsubscribe();

      // `mutateAsync` settles after `onSettled`, so a second ask from it would
      // have been sent by now.
      expect(read.fetches()).toBe(3);
      expect(
        rowOf(queryClient.getQueryData<GetTaskContextsResponse>(key)),
      ).toEqual({ title: "title", pinned: false });
      read.stop();
    });

    it("reconciles an unknown outcome with one ask of the computer and no second one when the write settles", async () => {
      useAuthStore.getState().setSignedIn(PROFILE, CONTEXT, []);
      servedByComputer();
      const queryClient = newQueryClient();
      const { key, answers, read, recorder } =
        await readWithOutstandingRefresh(queryClient);
      const { result } = renderHook(() => useEpicSetPinned(), {
        wrapper: makeWrapper(queryClient),
      });

      // The pool never answers the write: it may or may not have been applied.
      failNextRequest.value = true;
      const pin = result.current
        .mutateAsync({
          epicId: "epic-b",
          pinned: false,
          isLocalHome: false,
          hostId: POOL_HOST_ID,
        })
        .then(
          () => "settled",
          () => "rejected",
        );
      // Reconciliation asks the computer what it now holds.
      await read.sent(3);
      answers.get(3)?.(titled("reconciled", false));
      expect(await pin).toBe("rejected");
      recorder.unsubscribe();

      expect(read.fetches()).toBe(3);
      expect(
        rowOf(queryClient.getQueryData<GetTaskContextsResponse>(key)),
      ).toEqual({ title: "reconciled", pinned: false });
      read.stop();
    });
  });
});
