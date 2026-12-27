/**
 * The gate every `epic.index.*` question goes through, driven through
 * `useEpicIndexSearchTitles` under a real task session served by the fake
 * index lane: a question is asked once for each confirmation of the index,
 * and nothing asks it again by a timer, a retry, a sweep or a refetch.
 */
import {
  act,
  cleanup,
  renderHook,
  type RenderHookResult,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { entryOf } from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
import type {
  EpicIndexCanExportSelectionRequest,
  EpicIndexSearchTitlesResponse,
} from "@traycer/protocol/host/epic/index-questions";
import type { HostQueryResult } from "@/hooks/host/use-host-query";
import { useEpicIndexQuestion } from "@/hooks/epic/use-epic-index-question";
import { useEpicIndexSearchTitles } from "@/hooks/epic/use-epic-index-search-titles-query";
import { useEpicSessionHostClient } from "@/hooks/epic/use-epic-session-host-client";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import {
  createIndexLaneRig,
  disposeIndexLaneRig,
  type IndexLaneRig,
} from "@/lib/host/test-support/index-lane-session-rig";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import type { ArtifactIndexSession } from "@/stores/epics/artifact-index/artifact-index-session";
import { useArtifactIndexSession } from "@/stores/epics/artifact-index/artifact-index-session-context";

vi.mock("@/lib/host", () => ({
  useHostBinding: () => null,
  useAuthService: () => ({
    revalidateCurrentContext: () => Promise.resolve({ kind: "valid" as const }),
  }),
}));
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => null,
}));
vi.mock("@/lib/host/use-durable-stream-transport", async () => {
  const { fakeDurableStreamTransports } =
    await import("@/lib/host/test-support/fake-durable-stream-transport");
  return {
    useDurableStreamTransportFactory: () =>
      fakeDurableStreamTransports().opener,
  };
});
vi.mock("@/hooks/host/use-effective-host-id", () => ({
  useEffectiveHostId: () => "host-test",
  useDerivedEffectiveHostId: () => "host-test",
}));

const EPIC_ID = "epic-index-question";
const FAR_PAST_ANY_RETRY_MS = 10 * 60_000;
/**
 * Microtask ticks after the fake hands the reply over: past the hook's own
 * handling of it and before Query commits it, which is the window the cancel
 * must land in (3 to 7 reach it today).
 */
const UNMOUNT_AFTER_TICKS = 5;

let rig: IndexLaneRig;

type Mounted = RenderHookResult<
  HostQueryResult<EpicIndexSearchTitlesResponse>,
  { readonly enabled: boolean }
>;

function useTitleSearch(
  enabled: boolean,
): HostQueryResult<EpicIndexSearchTitlesResponse> {
  return useEpicIndexSearchTitles({
    session: useArtifactIndexSession(),
    client: useEpicSessionHostClient(),
    epicId: EPIC_ID,
    query: "q",
    kinds: [],
    limit: 25,
    enabled,
    keepPreviousAnswer: false,
  });
}

function mount(enabled: boolean): Mounted {
  return renderHook(
    (props: { readonly enabled: boolean }) => useTitleSearch(props.enabled),
    {
      wrapper: rig.Wrapper,
      initialProps: { enabled },
    },
  );
}

function hitsFor(titles: ReadonlyArray<string>) {
  return {
    kind: "answer" as const,
    hits: titles.map((title) => ({
      artifact: entryOf(`id-${title}`, { title }).artifact,
      ancestors: [],
    })),
    nextCursor: null,
  };
}

async function settle(ms: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

function requestCount(): number {
  return rig.questions.requests("searchTitles").length;
}

function shownTitles(
  data: EpicIndexSearchTitlesResponse | undefined,
): string[] {
  return data?.kind === "answer"
    ? data.hits.map((hit) => hit.artifact.title)
    : [];
}

describe("an epic.index question's gate", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    rig = createIndexLaneRig({
      epicId: EPIC_ID,
      tabId: "tab-index-question",
      lane: true,
    });
  });
  afterEach(() => {
    cleanup();
    disposeIndexLaneRig();
    vi.useRealTimers();
  });

  it("asks the fake lane for selection eligibility and exposes a confirmed negative", async () => {
    const request: EpicIndexCanExportSelectionRequest = {
      epicId: EPIC_ID,
      selection: { positions: [{ kind: "root" }], include: [], exclude: [] },
    };
    const answer = { kind: "answer", eligible: false } as const;
    rig.questions.answer("canExportSelection", answer);
    const view = renderHook(
      () =>
        useEpicIndexQuestion({
          session: useArtifactIndexSession(),
          client: useEpicSessionHostClient(),
          method: "epic.index.canExportSelection",
          params: request,
          enabled: true,
          keepPreviousAnswer: false,
        }),
      { wrapper: rig.Wrapper },
    );
    await settle(0);

    expect(rig.questions.requests("canExportSelection")).toEqual([request]);
    expect(view.result.current.data).toEqual(answer);
  });

  describe.each(["notOpen", "loading"] as const)(
    "an `unavailable` answer (%s) while the lane stays confirmed",
    (reason) => {
      // Only `loading` may already be stale when it arrives; `notOpen` waits
      // for the lane's next confirmation.
      const asks = reason === "loading" ? 2 : 1;
      it.each([
        {
          trigger: "a host recovery sweep",
          fire: async (): Promise<void> => {
            createHostQueryInvalidator(rig.queryClient).invalidateHostScope(
              null,
              { refetchActive: true, recovery: "reconnect" },
            );
            await settle(0);
          },
        },
        {
          trigger: "a refetch()",
          fire: async (view: Mounted): Promise<void> => {
            await act(() => view.result.current.refetch());
          },
        },
        {
          trigger: "a remount",
          fire: async (view: Mounted): Promise<void> => {
            view.unmount();
            mount(true);
            await settle(0);
          },
        },
        {
          trigger: "a second observer",
          fire: async (): Promise<void> => {
            mount(true);
            await settle(0);
          },
        },
      ])("adds no request for $trigger", async ({ fire }) => {
        rig.questions.answer("searchTitles", { kind: "unavailable", reason });
        const view = mount(true);
        await settle(0);
        await settle(10_000);

        expect(requestCount()).toBe(asks);

        await fire(view);
        await settle(FAR_PAST_ANY_RETRY_MS);

        expect(requestCount()).toBe(asks);
      });
    },
  );

  describe.each([
    {
      held: "an `unavailable` answer",
      reply: { kind: "unavailable", reason: "loading" } as const,
    },
    { held: "an answer", reply: hitsFor(["Stale"]) },
  ])(
    "a held reply that lands after the index is confirmed again",
    ({ reply }) => {
      it(`asks afresh and shows that answer, never the held one (${reply.kind})`, async () => {
        const held = rig.questions.holdNext("searchTitles");
        const view = mount(true);
        await settle(0);

        expect(requestCount()).toBe(1);

        act(() => rig.lane.setIndexConfirmed(false));
        await settle(0);
        rig.questions.answer("searchTitles", hitsFor(["Fresh"]));
        act(() => rig.lane.setIndexConfirmed(true));
        await settle(0);
        held.release(reply);
        await settle(FAR_PAST_ANY_RETRY_MS);

        expect(requestCount()).toBe(2);
        expect(shownTitles(view.result.current.data)).toEqual(["Fresh"]);
      });
    },
  );

  it("asks again after the next confirmation even within the answer's freshness", async () => {
    rig.questions.answer("searchTitles", hitsFor(["Alpha"]));
    const view = mount(true);
    await settle(0);

    expect(requestCount()).toBe(1);

    act(() => rig.lane.setIndexConfirmed(false));
    await settle(0);
    rig.questions.answer("searchTitles", hitsFor(["Beta"]));
    act(() => rig.lane.setIndexConfirmed(true));
    await settle(0);

    expect(requestCount()).toBe(2);
    expect(shownTitles(view.result.current.data)).toEqual(["Beta"]);
  });

  it("asks again when the authority epoch changes while the index stays confirmed", async () => {
    rig.questions.answer("searchTitles", hitsFor(["Alpha"]));
    const view = mount(true);
    await settle(0);
    rig.questions.answer("searchTitles", hitsFor(["Beta"]));
    act(() => {
      rig.lane.changeAuthorityEpoch("epoch-2");
      rig.serveCurrentEpoch();
    });
    await settle(0);

    expect(requestCount()).toBe(2);
    expect(shownTitles(view.result.current.data)).toEqual(["Beta"]);
  });

  it("sends no retry once the lane stops holding the index confirmed", async () => {
    rig.questions.fail("searchTitles", "the connection dropped");
    mount(true);
    await settle(0);

    expect(requestCount()).toBe(1);

    act(() => rig.lane.setIndexConfirmed(false));
    await settle(FAR_PAST_ANY_RETRY_MS);

    expect(requestCount()).toBe(1);
  });

  it.each([
    {
      held: "the lane does not hold the index confirmed",
      enabled: true,
      confirmed: false,
    },
    {
      held: "the caller disables the question",
      enabled: false,
      confirmed: true,
    },
  ])(
    "sends nothing for a refetch() while $held",
    async ({ enabled, confirmed }) => {
      rig.questions.answer("searchTitles", hitsFor(["Alpha"]));
      rig.lane.setIndexConfirmed(confirmed);
      const view = mount(enabled);
      await settle(0);
      await act(() => view.result.current.refetch());
      await settle(FAR_PAST_ANY_RETRY_MS);

      expect(requestCount()).toBe(0);
    },
  );

  it("leaves the failure of a spent recovery ask set over the cached `loading` answer, with nothing in flight", async () => {
    // Only the recovery ask, the second request, fails, and fails retryably.
    rig.questions.answer("searchTitles", () => {
      if (requestCount() === 2) throw new Error("the connection dropped");
      return { kind: "unavailable", reason: "loading" };
    });

    const view = mount(true);
    await settle(0);
    await settle(10_000);

    expect(requestCount()).toBe(2);
    expect(view.result.current.error).not.toBeNull();
    expect(view.result.current.data).toEqual({
      kind: "unavailable",
      reason: "loading",
    });
    expect(view.result.current.fetchStatus).toBe("idle");
  });

  it("spends one recovery ask on an entry, not one for each later unavailable answer", async () => {
    // Only the recovery ask, the second request, finds the index loaded.
    rig.questions.answer("searchTitles", () =>
      requestCount() === 2
        ? hitsFor(["Alpha"])
        : { kind: "unavailable", reason: "loading" },
    );
    const view = mount(true);
    await settle(0);

    expect(requestCount()).toBe(2);

    await settle(10_000);
    await act(() => view.result.current.refetch());
    await settle(FAR_PAST_ANY_RETRY_MS);

    expect(requestCount()).toBe(3);
  });

  it.each([
    {
      change: "the lane stops holding the index confirmed",
      fire: () => rig.lane.setIndexConfirmed(false),
      requests: 1,
    },
    {
      // The one afresh ask under the new epoch's key, and no ask for the old key.
      change: "the authority epoch changes",
      fire: () => {
        rig.lane.changeAuthorityEpoch("epoch-2");
        rig.serveCurrentEpoch();
      },
      requests: 2,
    },
  ])(
    "sends nothing for the old key when a refetch reaches it before the render that sees $change",
    async ({ fire, requests }) => {
      rig.questions.answer("searchTitles", hitsFor(["Alpha"]));
      mount(true);
      await settle(0);

      expect(requestCount()).toBe(1);

      // Both in one synchronous step: the store has the new standing, the
      // observer is still on the old key with `enabled` still true.
      act(() => {
        fire();
        void rig.queryClient.refetchQueries({ queryKey: ["host"] });
      });
      await settle(FAR_PAST_ANY_RETRY_MS);

      expect(requestCount()).toBe(requests);
    },
  );

  it("never shows fetching on a remount that finds an unavailable answer cached", async () => {
    rig.questions.answer("searchTitles", {
      kind: "unavailable",
      reason: "loading",
    });
    const first = mount(true);
    await settle(0);
    first.unmount();
    await settle(10_000);

    expect(requestCount()).toBe(2);

    const fetchingFlags: boolean[] = [];
    renderHook(
      () => {
        const result = useTitleSearch(true);
        fetchingFlags.push(result.isFetching);
        return result;
      },
      { wrapper: rig.Wrapper },
    );
    await settle(0);
    await settle(FAR_PAST_ANY_RETRY_MS);

    expect(fetchingFlags).not.toContain(true);
  });

  it("sends no recovery ask for a `loading` answer nobody wants, then exactly one when a reader wants it", async () => {
    const held = rig.questions.holdNext("searchTitles");
    const view = mount(true);
    await settle(0);
    view.rerender({ enabled: false });
    held.release({ kind: "unavailable", reason: "loading" });
    await settle(FAR_PAST_ANY_RETRY_MS);

    expect(requestCount()).toBe(1);

    rig.questions.answer("searchTitles", {
      kind: "unavailable",
      reason: "loading",
    });
    view.rerender({ enabled: true });
    await settle(0);

    expect(requestCount()).toBe(2);

    createHostQueryInvalidator(rig.queryClient).invalidateHostScope(null, {
      refetchActive: true,
      recovery: "reconnect",
    });
    await settle(0);
    await act(() => view.result.current.refetch());
    await settle(FAR_PAST_ANY_RETRY_MS);

    expect(requestCount()).toBe(2);
  });

  it("settles a retryably failed recovery ask at once, so a host sweep in the window a retry would wait cannot revert it", async () => {
    rig.questions.answer("searchTitles", () => {
      if (requestCount() === 2) throw new Error("the connection dropped");
      return { kind: "unavailable", reason: "loading" };
    });
    const view = mount(true);
    await settle(0);

    createHostQueryInvalidator(rig.queryClient).invalidateHostScope(null, {
      refetchActive: true,
      recovery: "reconnect",
    });
    await settle(FAR_PAST_ANY_RETRY_MS);

    expect(requestCount()).toBe(2);
    expect(view.result.current.error).not.toBeNull();
    expect(view.result.current.data).toEqual({
      kind: "unavailable",
      reason: "loading",
    });
    expect(view.result.current.fetchStatus).toBe("idle");
  });

  it("retries a first ask that fails retryably, and shows its answer", async () => {
    rig.questions.answer("searchTitles", () => {
      if (requestCount() === 1) throw new Error("the connection dropped");
      return hitsFor(["Alpha"]);
    });
    const view = mount(true);
    await settle(0);
    await settle(FAR_PAST_ANY_RETRY_MS);

    expect(requestCount()).toBe(2);
    expect(shownTitles(view.result.current.data)).toEqual(["Alpha"]);
  });

  it("keeps an `unavailable` answer when its recovery ask fails, and sends nothing more", async () => {
    rig.questions.answer("searchTitles", () => {
      if (requestCount() > 1) throw new Error("the connection dropped");
      return { kind: "unavailable", reason: "loading" };
    });
    const view = mount(true);
    await settle(0);
    await settle(FAR_PAST_ANY_RETRY_MS);
    createHostQueryInvalidator(rig.queryClient).invalidateHostScope(null, {
      refetchActive: true,
      recovery: "reconnect",
    });
    await settle(FAR_PAST_ANY_RETRY_MS);

    expect(requestCount()).toBe(2);
    expect(view.result.current.data?.kind).toBe("unavailable");
  });

  it("asks a `notOpen` answer again only when the lane confirms the index anew", async () => {
    rig.questions.answer("searchTitles", {
      kind: "unavailable",
      reason: "notOpen",
    });
    mount(true);
    await settle(0);
    await settle(FAR_PAST_ANY_RETRY_MS);

    expect(requestCount()).toBe(1);

    act(() => rig.lane.setIndexConfirmed(false));
    await settle(0);
    act(() => rig.lane.setIndexConfirmed(true));
    await settle(FAR_PAST_ANY_RETRY_MS);

    expect(requestCount()).toBe(2);
  });

  describe("a session opened again for the same task", () => {
    function useSessionAndSearch(): {
      readonly session: ArtifactIndexSession | null;
      readonly search: HostQueryResult<EpicIndexSearchTitlesResponse>;
    } {
      return {
        session: useArtifactIndexSession(),
        search: useTitleSearch(true),
      };
    }

    async function closeFirstSession(): Promise<ArtifactIndexSession> {
      const first = renderHook(useSessionAndSearch, { wrapper: rig.Wrapper });
      await settle(0);
      const { session } = first.result.current;
      if (session === null) throw new Error("the session did not open");
      first.unmount();
      __getOpenEpicRegistryForTests().disposeAll();
      await settle(0);
      return session;
    }

    it.each([
      {
        cached: "an `unavailable` answer",
        first: { kind: "unavailable", reason: "notOpen" } as const,
      },
      { cached: "an answer", first: hitsFor(["Old"]) },
    ])(
      "asks afresh on its first confirmation, and shows neither the old session's cached $cached",
      async ({ first }) => {
        rig.questions.answer("searchTitles", first);
        await closeFirstSession();

        expect(requestCount()).toBe(1);

        rig.questions.answer("searchTitles", hitsFor(["New"]));
        const second = renderHook(useSessionAndSearch, {
          wrapper: rig.Wrapper,
        });
        await settle(0);

        expect(requestCount()).toBe(2);
        expect(shownTitles(second.result.current.search.data)).toEqual(["New"]);
      },
    );

    it("no longer reads as confirmed once disposed", async () => {
      rig.questions.answer("searchTitles", hitsFor(["Old"]));
      const session = await closeFirstSession();

      expect(session.store.getState().indexConfirmed).toBe(false);
    });
  });

  describe("a recovery ask that Query cancels", () => {
    function useQueryNamed(
      query: string,
    ): HostQueryResult<EpicIndexSearchTitlesResponse> {
      return useEpicIndexSearchTitles({
        session: useArtifactIndexSession(),
        client: useEpicSessionHostClient(),
        epicId: EPIC_ID,
        query,
        kinds: [],
        limit: 25,
        enabled: true,
        keepPreviousAnswer: false,
      });
    }

    function requestsFor(query: string): number {
      return rig.questions
        .requests("searchTitles")
        .filter((request) => request.query === query).length;
    }

    it("leaves the entry refused when the only reader leaves the query and comes back", async () => {
      const first = rig.questions.holdNext("searchTitles");
      const view = renderHook(
        (props: { readonly query: string }) => useQueryNamed(props.query),
        { wrapper: rig.Wrapper, initialProps: { query: "q" } },
      );
      await settle(0);
      const recovery = rig.questions.holdNext("searchTitles");
      first.release({ kind: "unavailable", reason: "loading" });
      await settle(0);

      expect(requestsFor("q")).toBe(2);

      rig.questions.answer("searchTitles", hitsFor(["Other"]));
      view.rerender({ query: "other" });
      await settle(0);
      view.rerender({ query: "q" });
      await settle(0);
      recovery.release({ kind: "unavailable", reason: "loading" });
      await settle(0);
      createHostQueryInvalidator(rig.queryClient).invalidateHostScope(null, {
        refetchActive: true,
        recovery: "reconnect",
      });
      await settle(FAR_PAST_ANY_RETRY_MS);

      expect(requestsFor("q")).toBe(2);
    });

    it("keeps showing the unavailable answer, not the empty answer cached before it, when the reader leaves and comes back", async () => {
      rig.questions.answer("searchTitles", hitsFor([]));
      const view = renderHook(
        (props: { readonly query: string }) => useQueryNamed(props.query),
        { wrapper: rig.Wrapper, initialProps: { query: "q" } },
      );
      await settle(0);

      expect(view.result.current.data).toEqual(hitsFor([]));

      await settle(10_000);
      const refresh = rig.questions.holdNext("searchTitles");
      act(() => {
        void view.result.current.refetch();
      });
      await settle(0);
      const recovery = rig.questions.holdNext("searchTitles");
      refresh.release({ kind: "unavailable", reason: "loading" });
      await settle(0);

      expect(requestsFor("q")).toBe(3);

      rig.questions.answer("searchTitles", hitsFor(["Other"]));
      view.rerender({ query: "other" });
      await settle(0);
      view.rerender({ query: "q" });
      await settle(0);
      recovery.release({ kind: "unavailable", reason: "loading" });
      await settle(0);
      createHostQueryInvalidator(rig.queryClient).invalidateHostScope(null, {
        refetchActive: true,
        recovery: "reconnect",
      });
      await settle(FAR_PAST_ANY_RETRY_MS);

      expect(requestsFor("q")).toBe(3);
      expect(view.result.current.data?.kind).toBe("unavailable");
    });
  });

  describe("a read queued behind an older call for the same question", () => {
    async function queueReadBehindHeldRawCall(): Promise<{
      readonly view: Mounted;
      readonly releaseRawCall: () => Promise<void>;
    }> {
      const rawCall = rig.questions.holdNext("searchTitles");
      void rig.questions.hostClient.requestWithSignal(
        "epic.index.searchTitles",
        { epicId: EPIC_ID, query: "q", kinds: [], limit: 25, cursor: null },
        new AbortController().signal,
      );
      await settle(0);
      const view = mount(true);
      await settle(0);

      expect(requestCount()).toBe(1);

      return {
        view,
        releaseRawCall: async () => {
          rawCall.release(hitsFor(["Raw"]));
          await settle(FAR_PAST_ANY_RETRY_MS);
        },
      };
    }

    it("is sent once the older call is done, while a reader still wants it", async () => {
      rig.questions.answer("searchTitles", hitsFor(["Alpha"]));
      const { releaseRawCall } = await queueReadBehindHeldRawCall();
      await releaseRawCall();

      expect(requestCount()).toBe(2);
    });

    it("is dropped unsent when no reader wants it any more by then", async () => {
      rig.questions.answer("searchTitles", hitsFor(["Alpha"]));
      const { view, releaseRawCall } = await queueReadBehindHeldRawCall();
      view.rerender({ enabled: false });
      await releaseRawCall();

      expect(requestCount()).toBe(1);
    });
  });

  it("drops a recovery ask queued behind an older call quietly when its reader goes first, and keeps it spent", async () => {
    const first = rig.questions.holdNext("searchTitles");
    const rawCall = rig.questions.holdNext("searchTitles");
    const view = mount(true);
    await settle(0);

    expect(requestCount()).toBe(1);

    // An older call for the same question, behind the reader's own ask.
    void rig.questions.hostClient.requestWithSignal(
      "epic.index.searchTitles",
      { epicId: EPIC_ID, query: "q", kinds: [], limit: 25, cursor: null },
      new AbortController().signal,
    );
    await settle(0);
    first.release({ kind: "unavailable", reason: "loading" });
    await settle(0);

    // The raw call is in flight and the recovery ask waits behind it.
    expect(requestCount()).toBe(2);

    view.rerender({ enabled: false });
    await settle(0);
    rawCall.release(hitsFor(["Raw"]));
    await settle(FAR_PAST_ANY_RETRY_MS);

    expect(requestCount()).toBe(2);
    expect(view.result.current.error).toBeNull();
    expect(view.result.current.data).toEqual({
      kind: "unavailable",
      reason: "loading",
    });
    expect(view.result.current.fetchStatus).toBe("idle");

    view.rerender({ enabled: true });
    await settle(FAR_PAST_ANY_RETRY_MS);

    expect(requestCount()).toBe(2);
    expect(view.result.current.error).toBeNull();
  });

  it("drops a queued recovery ask quietly even when its reader is wanted again by the time the drop settles", async () => {
    const first = rig.questions.holdNext("searchTitles");
    const rawCall = rig.questions.holdNext("searchTitles");
    const view = mount(true);
    await settle(0);
    void rig.questions.hostClient.requestWithSignal(
      "epic.index.searchTitles",
      { epicId: EPIC_ID, query: "q", kinds: [], limit: 25, cursor: null },
      new AbortController().signal,
    );
    await settle(0);
    first.release({ kind: "unavailable", reason: "loading" });
    await settle(0);

    expect(requestCount()).toBe(2);

    // The scheduler finds the reader gone once, and the reader is wanted again
    // from then on, before the dropped send's rejection reaches the read.
    const entry = rig.queryClient
      .getQueryCache()
      .getAll()
      .find((query) => query.state.data !== undefined);
    if (entry === undefined) throw new Error("expected the cached answer");
    const wasActive = entry.isActive.bind(entry);
    let sawReaderGone = false;
    vi.spyOn(entry, "isActive").mockImplementation(() => {
      if (sawReaderGone) return true;
      const active = wasActive();
      if (!active) sawReaderGone = true;
      return active;
    });
    view.rerender({ enabled: false });
    await settle(0);
    rawCall.release(hitsFor(["Raw"]));
    await settle(FAR_PAST_ANY_RETRY_MS);

    expect(sawReaderGone).toBe(true);
    expect(requestCount()).toBe(2);
    expect(view.result.current.error).toBeNull();
    expect(view.result.current.data).toEqual({
      kind: "unavailable",
      reason: "loading",
    });

    view.rerender({ enabled: true });
    await settle(FAR_PAST_ANY_RETRY_MS);

    expect(requestCount()).toBe(2);
    expect(view.result.current.error).toBeNull();
  });

  it("leaves the cached answer at its ordinary freshness when a reply is cancelled before Query commits it", async () => {
    rig.questions.answer("searchTitles", hitsFor([]));
    const first = mount(true);
    await settle(0);
    await settle(10_000);
    rig.questions.answer("searchTitles", () => {
      // The reply has left the host; the last reader goes a few ticks later,
      // before Query has committed it.
      let ticks: Promise<void> = Promise.resolve();
      for (let tick = 0; tick < UNMOUNT_AFTER_TICKS; tick += 1) {
        ticks = ticks.then(() => undefined);
      }
      void ticks.then(() => first.unmount());
      return { kind: "unavailable", reason: "loading" };
    });
    await act(() => first.result.current.refetch());
    await settle(0);

    expect(requestCount()).toBe(2);

    rig.questions.answer("searchTitles", hitsFor(["Later"]));
    const second = mount(true);

    expect(second.result.current.data).toEqual(hitsFor([]));

    await settle(0);

    expect(requestCount()).toBe(3);
    expect(shownTitles(second.result.current.data)).toEqual(["Later"]);
  });

  it("sends the recovery ask once the host is ready again, for a `loading` reply that landed while it was not", async () => {
    const held = rig.questions.holdNext("searchTitles");
    const view = mount(true);
    await settle(0);

    expect(requestCount()).toBe(1);

    act(() => rig.questions.setEndpoint(false));
    await settle(0);
    held.release({ kind: "unavailable", reason: "loading" });
    await settle(0);

    expect(requestCount()).toBe(1);

    rig.questions.answer("searchTitles", {
      kind: "unavailable",
      reason: "loading",
    });
    act(() => rig.questions.setEndpoint(true));
    await settle(FAR_PAST_ANY_RETRY_MS);

    expect(requestCount()).toBe(2);
    expect(view.result.current.data?.kind).toBe("unavailable");
  });
});
