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
import type { EpicIndexSearchTitlesResponse } from "@traycer/protocol/host/epic/index-questions";
import type { HostQueryResult } from "@/hooks/host/use-host-query";
import { useEpicIndexSearchTitles } from "@/hooks/epic/use-epic-index-search-titles-query";
import { useEpicSessionHostClient } from "@/hooks/epic/use-epic-session-host-client";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import {
  createIndexLaneRig,
  disposeIndexLaneRig,
  type IndexLaneRig,
} from "@/lib/host/test-support/index-lane-session-rig";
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
    rig = createIndexLaneRig({ epicId: EPIC_ID, tabId: "tab-index-question" });
  });
  afterEach(() => {
    cleanup();
    disposeIndexLaneRig();
    vi.useRealTimers();
  });

  describe.each(["notOpen", "loading"] as const)(
    "an `unavailable` answer (%s) while the lane stays confirmed",
    (reason) => {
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
      ])("is asked once more, and not again by $trigger", async ({ fire }) => {
        rig.questions.answer("searchTitles", { kind: "unavailable", reason });
        const view = mount(true);
        await settle(0);
        await settle(10_000);

        expect(requestCount()).toBe(2);

        await fire(view);
        await settle(FAR_PAST_ANY_RETRY_MS);

        expect(requestCount()).toBe(2);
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
    act(() => rig.lane.changeAuthorityEpoch("epoch-2"));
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

  it("asks nothing when a standing leaves the index confirmed", async () => {
    rig.questions.answer("searchTitles", hitsFor(["Alpha"]));
    mount(true);
    await settle(0);
    act(() => rig.lane.setWithheld("cutNotPublished"));
    await settle(FAR_PAST_ANY_RETRY_MS);

    expect(requestCount()).toBe(1);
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
      fire: () => rig.lane.changeAuthorityEpoch("epoch-2"),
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
});
