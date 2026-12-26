/**
 * The opener's Artifacts page for a task read through the index lane, driven
 * through the real `useArtifactsOpenerItems` under a real task session served
 * by the fake lane. The serving computer is the fake `epic.index.*` host: its
 * answers are the page's only source of rows.
 */
import {
  act,
  cleanup,
  renderHook,
  type RenderHookResult,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { entryOf } from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
import type {
  EpicIndexAncestor,
  EpicIndexArtifact,
} from "@traycer/protocol/host/epic/index-subscribe";
import { useArtifactsOpenerItems } from "@/lib/commands/sources/open/artifacts-subpage";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { PaletteQueryProvider } from "@/lib/commands/palette-query-context";
import type { CommandContext, CommandItem } from "@/lib/commands/types";
import type { OpenTileIntoTargetGroupArgs } from "@/lib/commands/actions/open-into-target";
import { UNKNOWN_HOST_PLACEHOLDER } from "@/lib/host/constants";
import {
  createIndexLaneRig,
  disposeIndexLaneRig,
  type IndexLaneRig,
} from "@/lib/host/test-support/index-lane-session-rig";
import { serveWholeList } from "@/lib/host/test-support/serve-whole-list";
import {
  __getOpenEpicRegistryForTests,
  getEpicSessionHandleHostId,
} from "@/lib/registries/epic-session-registry";
import { stubRouter } from "@/components/epic-canvas/canvas/__tests__/pane-opener-test-fixture";

const EPIC_ID = "epic-artifacts-page";
const TAB_ID = "tab-artifacts-page";
const DEBOUNCE_MS = 150;
const SEARCH_LIMIT = 50;

const spies = vi.hoisted(() => ({
  openTileIntoTargetGroup: vi.fn<(args: OpenTileIntoTargetGroupArgs) => void>(),
}));
const hostClientFor = vi.hoisted(() => ({
  current: null as
    | import("@traycer-clients/shared/host-client/host-client").HostClient<
        import("@/lib/host").HostRpcRegistry
      >
    | null,
}));

vi.mock("@/lib/commands/actions", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/commands/actions")>()),
  openTileIntoTargetGroup: spies.openTileIntoTargetGroup,
}));
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostBinding: () => null,
  useAuthService: () => ({
    revalidateCurrentContext: () => Promise.resolve({ kind: "valid" as const }),
  }),
}));
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => hostClientFor.current,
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

const CTX: CommandContext = {
  pathname: "/",
  router: { ...stubRouter, navigateNestedFocus: vi.fn() },
  activeTabId: TAB_ID,
  activeEpicId: EPIC_ID,
  focusedComposerKind: null,
  targetGroupId: "group-1",
};

let rig: IndexLaneRig;
let paletteQuery = "";

function Wrapper(props: { readonly children: ReactNode }): ReactNode {
  return (
    <rig.Wrapper>
      <PaletteQueryProvider value={paletteQuery}>
        {props.children}
      </PaletteQueryProvider>
    </rig.Wrapper>
  );
}

function mount() {
  return renderHook(() => useArtifactsOpenerItems(CTX), { wrapper: Wrapper });
}

async function settle(ms: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

async function type(
  view: RenderHookResult<ReadonlyArray<CommandItem>, unknown>,
  next: string,
): Promise<void> {
  paletteQuery = next;
  view.rerender();
  await settle(DEBOUNCE_MS);
}

function hitOf(
  artifact: EpicIndexArtifact,
  ancestors: ReadonlyArray<EpicIndexAncestor>,
) {
  return { artifact, ancestors: [...ancestors] };
}

function labels(items: ReadonlyArray<CommandItem>): string[] {
  return items.map((item) => item.label);
}

function searchRequests() {
  return rig.questions.requests("searchTitles");
}

describe("the Artifacts page of a task read through the index lane", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    paletteQuery = "";
    spies.openTileIntoTargetGroup.mockClear();
    rig = createIndexLaneRig({ epicId: EPIC_ID, tabId: TAB_ID, lane: true });
    hostClientFor.current = rig.questions.hostClient;
  });

  afterEach(() => {
    cleanup();
    disposeIndexLaneRig();
    hostClientFor.current = null;
    vi.useRealTimers();
  });

  it("shows the computer's hits in its order, each as its ancestor path", async () => {
    const parent = entryOf("spec-parent", { title: "Parent spec" }).artifact;
    const untitled = entryOf("spec-untitled", { title: "" }).artifact;
    rig.questions.answer("searchTitles", {
      kind: "answer",
      hits: [
        hitOf(
          entryOf("ticket-zeta", {
            title: "Zeta",
            kind: "ticket",
            relativePath: "notes/deep/zeta",
          }).artifact,
          [
            {
              step: "artifact",
              id: parent.id,
              kind: parent.kind,
              title: parent.title,
              folderName: parent.id,
              relativePath: null,
            },
            {
              step: "artifact",
              id: untitled.id,
              kind: untitled.kind,
              title: "",
              folderName: untitled.id,
              relativePath: null,
            },
            { step: "folder", path: "notes", name: "notes" },
            { step: "folder", path: "notes/deep", name: "deep" },
          ],
        ),
        hitOf(entryOf("spec-alpha", { title: "Alpha" }).artifact, []),
      ],
      nextCursor: null,
    });

    const view = mount();
    await settle(0);
    await settle(0);

    expect(labels(view.result.current)).toEqual([
      "Parent spec / Untitled spec / notes / deep / Zeta",
      "Alpha",
    ]);
  });

  it("opens a hit into the target group, bound to the computer serving the task", async () => {
    rig.questions.answer("searchTitles", {
      kind: "answer",
      hits: [
        hitOf(
          entryOf("ticket-one", { title: "One", kind: "ticket" }).artifact,
          [],
        ),
      ],
      nextCursor: null,
    });

    const view = mount();
    await settle(0);
    await settle(0);
    const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
    const servingHostId =
      handle === null ? null : getEpicSessionHandleHostId(handle);
    act(() => {
      void view.result.current[0].run(CTX);
    });

    expect(servingHostId).not.toBeNull();
    expect(servingHostId).not.toBe(UNKNOWN_HOST_PLACEHOLDER);
    expect(spies.openTileIntoTargetGroup).toHaveBeenCalledTimes(1);
    expect(spies.openTileIntoTargetGroup.mock.calls[0][0]).toMatchObject({
      tabId: TAB_ID,
      groupId: "group-1",
      ref: {
        id: "ticket-one",
        type: "ticket",
        name: "One",
        hostId: servingHostId,
      },
    });
  });

  it.each([
    { nextCursor: null, shown: false },
    { nextCursor: "next-page", shown: true },
  ])(
    "shows the truncation row only when more hits remain (nextCursor $nextCursor)",
    async ({ nextCursor, shown }) => {
      rig.questions.answer("searchTitles", {
        kind: "answer",
        hits: [hitOf(entryOf("spec-a", { title: "A" }).artifact, [])],
        nextCursor,
      });

      const view = mount();
      await settle(0);
      await settle(0);

      expect(labels(view.result.current)).toEqual(
        shown ? ["A", "Showing first 1 - type to filter"] : ["A"],
      );
      if (shown) {
        expect(view.result.current[1]).toMatchObject({
          disabled: true,
          statusNotice: "truncated",
        });
      }
    },
  );

  describe("while the person types", () => {
    function answerByQuery(): void {
      rig.questions.answer("searchTitles", (request) => ({
        kind: "answer",
        hits: [
          hitOf(
            entryOf(`spec-for-${request.query}`, {
              title: `Hit for ${request.query}`,
            }).artifact,
            [],
          ),
        ],
        nextCursor: null,
      }));
    }

    it("asks with the debounced, trimmed query, every kind and the hit limit", async () => {
      answerByQuery();
      const view = mount();
      await settle(0);
      await settle(0);
      const askedAtStart = searchRequests().length;

      paletteQuery = "  al";
      view.rerender();
      await settle(DEBOUNCE_MS - 1);
      paletteQuery = "  alp  ";
      view.rerender();
      await settle(DEBOUNCE_MS - 1);

      expect(searchRequests().length).toBe(askedAtStart);

      await settle(1);
      await settle(0);

      expect(searchRequests().length).toBe(askedAtStart + 1);
      expect(searchRequests().at(-1)).toMatchObject({
        epicId: EPIC_ID,
        query: "alp",
        kinds: [],
        limit: SEARCH_LIMIT,
        cursor: null,
      });
    });

    it("keeps the previous hits up until the next query is answered", async () => {
      answerByQuery();
      const view = mount();
      await settle(0);
      await type(view, "al");
      await settle(0);
      expect(labels(view.result.current)).toEqual(["Hit for al"]);

      const next = rig.questions.holdNext("searchTitles");
      await type(view, "alp");

      expect(labels(view.result.current)).toEqual(["Hit for al"]);

      await act(async () => {
        next.release({
          kind: "answer",
          hits: [
            hitOf(entryOf("spec-alp", { title: "Hit for alp" }).artifact, []),
          ],
          nextCursor: null,
        });
        await vi.advanceTimersByTimeAsync(0);
      });

      expect(labels(view.result.current)).toEqual(["Hit for alp"]);
    });

    it("shows no old hits across a new confirmation of the index", async () => {
      answerByQuery();
      const view = mount();
      await settle(0);
      await type(view, "al");
      await settle(0);
      expect(labels(view.result.current)).toEqual(["Hit for al"]);

      // Serving the new epoch may confirm the index more than once; no answer
      // to any of its asks arrives yet.
      rig.questions.holdNext("searchTitles");
      rig.questions.holdNext("searchTitles");
      await act(async () => {
        rig.lane.setIndexConfirmed(false);
        await vi.advanceTimersByTimeAsync(0);
        rig.lane.changeAuthorityEpoch("epoch-2");
        rig.serveCurrentEpoch();
        rig.lane.setIndexConfirmed(true);
        await vi.advanceTimersByTimeAsync(0);
      });

      expect(labels(view.result.current)).toEqual(["Loading artifacts…"]);

      await type(view, "alp");

      expect(labels(view.result.current)).toEqual(["Loading artifacts…"]);
    });
  });

  describe("a page with no hits to show", () => {
    it.each([{ reason: "loading" as const }, { reason: "notOpen" as const }])(
      "says it is loading while the computer answers unavailable ($reason)",
      async ({ reason }) => {
        rig.questions.answer("searchTitles", { kind: "unavailable", reason });

        const view = mount();
        await settle(0);
        await settle(0);

        expect(view.result.current).toHaveLength(1);
        expect(view.result.current[0]).toMatchObject({
          label: "Loading artifacts…",
          disabled: true,
          statusNotice: "loading",
        });
      },
    );

    it("says it is loading while the first answer is pending", async () => {
      rig.questions.holdNext("searchTitles");

      const view = mount();
      await settle(0);
      await settle(0);

      expect(view.result.current[0]).toMatchObject({
        label: "Loading artifacts…",
        statusNotice: "loading",
      });
    });

    it.each([
      {
        failure: "lasting (FORBIDDEN)",
        error: () =>
          new HostRpcError({
            code: "FORBIDDEN",
            message: "This task is not shared with you.",
            requestId: "req-forbidden",
            method: "epic.index.searchTitles",
            fatalDetails: null,
          }),
      },
      {
        // An RPC error an ordinary ask would retry settles at once on a recovery ask.
        failure: "retryable",
        error: () => new Error("the connection dropped"),
      },
    ])(
      "says the artifacts could not be loaded once the one recovery ask of a loading answer fails, $failure",
      async ({ error }) => {
        // The first reply finds the index loading; only the recovery ask, the
        // second request, fails.
        rig.questions.answer("searchTitles", () => {
          if (searchRequests().length === 2) throw error();
          return { kind: "unavailable", reason: "loading" };
        });

        const view = mount();
        await settle(0);
        await settle(10_000);

        expect(searchRequests()).toHaveLength(2);
        expect(view.result.current).toHaveLength(1);
        expect(view.result.current[0]).toMatchObject({
          label: "Artifacts could not be loaded",
          statusNotice: "error",
        });
      },
    );

    it("keeps the error notice when a host sweep runs just after a retryable recovery failure", async () => {
      rig.questions.answer("searchTitles", () => {
        if (searchRequests().length === 2)
          throw new Error("the connection dropped");
        return { kind: "unavailable", reason: "loading" };
      });

      const view = mount();
      await settle(0);
      createHostQueryInvalidator(rig.queryClient).invalidateHostScope(null, {
        refetchActive: true,
        recovery: "reconnect",
      });
      await settle(10_000);

      expect(searchRequests()).toHaveLength(2);
      expect(view.result.current[0]).toMatchObject({
        label: "Artifacts could not be loaded",
        statusNotice: "error",
      });
    });

    it("says the artifacts could not be loaded when the request fails with no data", async () => {
      rig.questions.fail("searchTitles", "the computer refused");

      const view = mount();
      await settle(0);
      await settle(10_000);

      expect(view.result.current).toHaveLength(1);
      expect(view.result.current[0]).toMatchObject({
        label: "Artifacts could not be loaded",
        disabled: true,
        statusNotice: "error",
      });
    });
  });

  it("asks nothing and lists nothing from the index for a task that reads its own artifacts", async () => {
    rig = createIndexLaneRig({ epicId: EPIC_ID, tabId: TAB_ID, lane: false });
    hostClientFor.current = rig.questions.hostClient;
    rig.questions.answer("searchTitles", {
      kind: "answer",
      hits: [hitOf(entryOf("spec-a", { title: "A" }).artifact, [])],
      nextCursor: null,
    });

    const view = mount();
    serveWholeList(EPIC_ID);
    await settle(0);
    await settle(10_000);

    expect(view.result.current).toEqual([]);
    expect(rig.questions.allRequests()).toEqual([]);
  });

  it("does not render again for an update to the task's projection while it is read through the lane", async () => {
    rig.questions.answer("searchTitles", {
      kind: "answer",
      hits: [hitOf(entryOf("spec-a", { title: "A" }).artifact, [])],
      nextCursor: null,
    });
    const renders = { count: 0 };
    const view = renderHook(
      () => {
        renders.count += 1;
        return useArtifactsOpenerItems(CTX);
      },
      { wrapper: Wrapper },
    );
    await settle(0);
    await settle(0);
    expect(labels(view.result.current)).toEqual(["A"]);
    const rendersBefore = renders.count;

    act(() => {
      __getOpenEpicRegistryForTests()
        .peek(EPIC_ID)
        ?.store.setState({ permissionRole: "editor" });
    });
    await settle(0);

    expect(renders.count).toBe(rendersBefore);
  });
});
