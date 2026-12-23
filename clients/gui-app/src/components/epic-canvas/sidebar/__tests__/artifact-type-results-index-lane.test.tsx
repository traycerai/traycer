/**
 * The Type filter's flat results for a task read through the index lane,
 * driven through the real `useArtifactTypeResults`, the real left-panel
 * store's type filter and a real task session served by the fake lane. The
 * serving computer is the fake `epic.index.searchTitles` host: its answers are
 * the only source of rows, so a hit the lane's projection has not loaded
 * still shows.
 */
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  type RenderHookResult,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { entryOf } from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import type { EpicArtifactKind } from "@traycer/protocol/common/registry";
import type {
  EpicIndexAncestor,
  EpicIndexArtifact,
} from "@traycer/protocol/host/epic/index-subscribe";
import {
  createIndexLaneRig,
  disposeIndexLaneRig,
  type IndexLaneRig,
} from "@/lib/host/test-support/index-lane-session-rig";
import {
  clearArtifactTypeFilters,
  toggleArtifactKindInAct,
  useTypeResultsView,
  type TypeResultsView,
} from "../test-support/artifact-type-filter-fixture";
import { ArtifactTypePage } from "../epic-sidebar-artifact-type-results";

const EPIC_ID = "epic-type-results";
const OTHER_EPIC_ID = "epic-type-results-other";
const TAB_ID = "tab-type-results";
const PAGE_SIZE = 50;

const hostClientFor = vi.hoisted(() => ({
  current: null as
    | import("@traycer-clients/shared/host-client/host-client").HostClient<
        import("@/lib/host").HostRpcRegistry
      >
    | null,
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
// The fake requester is addressed to the shared local entry; the session's
// serving host must be that same id, as the app checks.
vi.mock("@/hooks/host/use-effective-host-id", async () => {
  const { mockLocalHostEntry } =
    await import("@traycer-clients/shared/host-client/mock/mock-host-directory");
  return {
    useEffectiveHostId: () => mockLocalHostEntry.hostId,
    useDerivedEffectiveHostId: () => mockLocalHostEntry.hostId,
  };
});

let rig: IndexLaneRig;

function Wrapper(props: { readonly children: ReactNode }): ReactNode {
  return <rig.Wrapper>{props.children}</rig.Wrapper>;
}

type Mounted = RenderHookResult<TypeResultsView, string>;

function mount(epicId: string): Mounted {
  return renderHook(useTypeResultsView, {
    wrapper: Wrapper,
    initialProps: epicId,
  });
}

function toggle(kind: EpicArtifactKind): void {
  toggleArtifactKindInAct(EPIC_ID, kind);
}

function artifactOf(
  id: string,
  kind: EpicArtifactKind,
  title: string,
): EpicIndexArtifact {
  return entryOf(id, { kind, title }).artifact;
}

function hitOf(
  artifact: EpicIndexArtifact,
  ancestors: ReadonlyArray<EpicIndexAncestor>,
) {
  return { artifact, ancestors: [...ancestors] };
}

function page(
  ids: ReadonlyArray<string>,
  nextCursor: string | null,
  kind: EpicArtifactKind,
) {
  return {
    kind: "answer" as const,
    hits: ids.map((id) => hitOf(artifactOf(id, kind, `Title ${id}`), [])),
    nextCursor,
  };
}

function asks() {
  return rig.questions.requests("searchTitles");
}

function titles(view: Mounted): string[] {
  return view.result.current.results.results.map((result) => result.title);
}

async function ready(view: Mounted): Promise<void> {
  await waitFor(() => {
    expect(view.result.current.results.state).toBe("ready");
  });
}

describe("the Type filter's results of a task read through the index lane", () => {
  beforeEach(() => {
    rig = createIndexLaneRig({ epicId: EPIC_ID, tabId: TAB_ID, lane: true });
    hostClientFor.current = rig.questions.hostClient;
    clearArtifactTypeFilters([EPIC_ID, OTHER_EPIC_ID]);
  });

  afterEach(() => {
    cleanup();
    clearArtifactTypeFilters([EPIC_ID, OTHER_EPIC_ID]);
    disposeIndexLaneRig();
    hostClientFor.current = null;
  });

  it("asks the computer for nothing while no kind is chosen", async () => {
    rig.questions.answer("searchTitles", page(["a"], null, "spec"));

    const view = mount(EPIC_ID);
    await waitFor(() => {
      expect(view.result.current.results.state).toBe("idle");
    });

    expect(view.result.current.results.results).toEqual([]);
    expect(asks()).toEqual([]);
  });

  it("asks for the chosen kinds alone, with no text, the first page and the page size, and shows the hits in the computer's order with their ancestor path", async () => {
    const parent = artifactOf("parent", "spec", "Parent spec");
    rig.questions.answer("searchTitles", {
      kind: "answer",
      hits: [
        hitOf(
          // Its path spells the chain: under the parent artifact, in `notes`.
          entryOf("zeta", {
            kind: "ticket",
            title: "Zeta",
            parentId: parent.id,
            relativePath: "notes/zeta",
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
            { step: "folder", path: "notes", name: "notes" },
          ],
        ),
        hitOf(artifactOf("alpha", "spec", "Alpha"), []),
      ],
      nextCursor: null,
    });
    toggle("ticket");
    toggle("spec");

    const view = mount(EPIC_ID);
    await ready(view);

    expect(view.result.current.kinds).toEqual(["spec", "ticket"]);
    expect(asks()).toEqual([
      {
        epicId: EPIC_ID,
        query: "",
        kinds: ["spec", "ticket"],
        limit: PAGE_SIZE,
        cursor: null,
      },
    ]);
    expect(
      view.result.current.results.results.map((result) => [
        result.artifactId,
        result.kind,
        result.title,
        result.breadcrumb,
      ]),
    ).toEqual([
      ["zeta", "ticket", "Zeta", ["Parent spec", "notes"]],
      ["alpha", "spec", "Alpha", []],
    ]);
  });

  it("pages with the computer's cursor, returns to the first page, and offers no page past either end", async () => {
    rig.questions.answer("searchTitles", (request) =>
      request.cursor === "page-2"
        ? page(["c", "d"], null, "spec")
        : page(["a", "b"], "page-2", "spec"),
    );
    toggle("spec");

    const view = mount(EPIC_ID);
    await ready(view);
    expect(titles(view)).toEqual(["Title a", "Title b"]);
    expect(view.result.current.results.hasPreviousPage).toBe(false);
    expect(view.result.current.results.hasNextPage).toBe(true);

    act(() => {
      view.result.current.results.nextPage();
    });
    await waitFor(() => {
      expect(titles(view)).toEqual(["Title c", "Title d"]);
    });
    expect(view.result.current.results.hasPreviousPage).toBe(true);
    expect(view.result.current.results.hasNextPage).toBe(false);

    act(() => {
      view.result.current.results.previousPage();
    });
    await waitFor(() => {
      expect(titles(view)).toEqual(["Title a", "Title b"]);
    });
    expect(view.result.current.results.hasPreviousPage).toBe(false);
    // Only cursors the computer issued are ever sent.
    expect(new Set(asks().map((ask) => ask.cursor))).toEqual(
      new Set([null, "page-2"]),
    );
  });

  it("starts again from the first page when the computer can no longer continue its cursor, showing no earlier hit until the replacement answers", async () => {
    const replacement: {
      release: ((ids: readonly string[]) => void) | null;
    } = { release: null };
    rig.questions.answer("searchTitles", (request) => {
      if (request.cursor === "page-2") {
        // The next ask is the restart from the first page: keep it unanswered.
        const held = rig.questions.holdNext("searchTitles");
        replacement.release = (ids) => held.release(page(ids, null, "spec"));
        return { kind: "cursorExpired" };
      }
      return page(["a", "b"], "page-2", "spec");
    });
    toggle("spec");

    const view = mount(EPIC_ID);
    await ready(view);
    expect(titles(view)).toEqual(["Title a", "Title b"]);
    act(() => {
      view.result.current.results.nextPage();
    });

    await waitFor(() => {
      expect(asks()).toHaveLength(3);
    });
    expect(asks().at(-1)).toMatchObject({ cursor: null, kinds: ["spec"] });
    await waitFor(() => {
      expect(view.result.current.results.state).toBe("loading");
    });
    expect(titles(view)).toEqual([]);
    expect(view.result.current.results.hasPreviousPage).toBe(false);
    expect(view.result.current.results.hasNextPage).toBe(false);

    expect(replacement.release).not.toBeNull();
    act(() => {
      replacement.release?.(["fresh"]);
    });

    await waitFor(() => {
      expect(titles(view)).toEqual(["Title fresh"]);
    });
    expect(view.result.current.results.state).toBe("ready");
    expect(view.result.current.results.hasPreviousPage).toBe(false);
    expect(asks()).toHaveLength(3);
  });

  describe("while the first page that replaces an expired cursor is still outstanding", () => {
    type Release = (ids: readonly string[], nextCursor: string | null) => void;

    /**
     * Page one is served normally and its continuation has expired. The next
     * `count` asks, the restarts from the first page, are held; each returned
     * function answers one of them.
     */
    function holdRestarts(count: number): Release[] {
      const releases: Release[] = [];
      rig.questions.answer("searchTitles", (request) => {
        if (request.cursor !== "page-2")
          return page(["a", "b"], "page-2", "spec");
        for (let held = 0; held < count; held += 1) {
          const restart = rig.questions.holdNext("searchTitles");
          releases.push((ids, nextCursor) =>
            restart.release(page(ids, nextCursor, "spec")),
          );
        }
        return { kind: "cursorExpired" };
      });
      return releases;
    }

    async function expiredAfterPageOne(view: Mounted): Promise<void> {
      await ready(view);
      act(() => {
        view.result.current.results.nextPage();
      });
      await waitFor(() => {
        expect(asks()).toHaveLength(3);
      });
    }

    async function showsNothingEarlier(view: Mounted): Promise<void> {
      await waitFor(() => {
        expect(view.result.current.results.state).toBe("loading");
      });
      expect(titles(view)).toEqual([]);
      expect(view.result.current.results.hasPreviousPage).toBe(false);
      expect(view.result.current.results.hasNextPage).toBe(false);
    }

    async function answeredWithAFirstPage(
      view: Mounted,
      releases: readonly Release[],
    ): Promise<void> {
      act(() => {
        for (const release of releases) release(["fresh"], "page-2b");
      });
      await waitFor(() => {
        expect(titles(view)).toEqual(["Title fresh"]);
      });
      expect(view.result.current.results.state).toBe("ready");
      expect(view.result.current.results.hasNextPage).toBe(true);
      act(() => {
        view.result.current.results.nextPage();
      });
      await waitFor(() => {
        expect(asks().at(-1)).toMatchObject({ cursor: "page-2b" });
      });
    }

    it("shows no earlier hit or Next page when the view is closed and opened again, and commits the replacement page", async () => {
      const releases = holdRestarts(2);
      toggle("spec");
      const closed = mount(EPIC_ID);
      await expiredAfterPageOne(closed);

      closed.unmount();
      const reopened = mount(EPIC_ID);

      await showsNothingEarlier(reopened);
      await answeredWithAFirstPage(reopened, releases);
    });

    it("shows no earlier hit or Next page when the kind is cleared and chosen again, and commits the replacement page", async () => {
      const releases = holdRestarts(2);
      toggle("spec");
      const view = mount(EPIC_ID);
      await expiredAfterPageOne(view);

      toggle("spec");
      await waitFor(() => {
        expect(view.result.current.results.state).toBe("idle");
      });
      toggle("spec");

      await showsNothingEarlier(view);
      await answeredWithAFirstPage(view, releases);
    });

    it("commits a page the person can continue from, when the host recovers while the replacement ask waits to retry", async () => {
      vi.useFakeTimers();
      try {
        const settleFor = (ms: number) =>
          act(async () => {
            await vi.advanceTimersByTimeAsync(ms);
          });
        let expired = false;
        let restarts = 0;
        rig.questions.answer("searchTitles", (request) => {
          if (request.cursor === "page-2") {
            expired = true;
            return { kind: "cursorExpired" };
          }
          if (!expired) return page(["a", "b"], "page-2", "spec");
          restarts += 1;
          // The first restart is lost; the app's retry waits before asking again.
          if (restarts === 1) throw new Error("the connection dropped");
          return page(["fresh"], "page-2b", "spec");
        });
        toggle("spec");
        const view = mount(EPIC_ID);
        await settleFor(0);
        await settleFor(0);
        expect(titles(view)).toEqual(["Title a", "Title b"]);

        act(() => {
          view.result.current.results.nextPage();
        });
        await settleFor(0);
        await settleFor(0);
        expect(restarts).toBe(1);
        expect(view.result.current.results.state).toBe("loading");
        expect(titles(view)).toEqual([]);
        expect(view.result.current.results.hasNextPage).toBe(false);

        act(() => {
          rig.questions.hostClient.notifyHostAvailabilityRecovered(
            mockLocalHostEntry.hostId,
            "reconnect",
          );
        });
        await settleFor(0);
        await settleFor(10_000);

        expect(titles(view)).toEqual(["Title fresh"]);
        expect(view.result.current.results.state).toBe("ready");
        expect(view.result.current.results.hasNextPage).toBe(true);
        act(() => {
          view.result.current.results.nextPage();
        });
        await settleFor(0);
        expect(asks().at(-1)).toMatchObject({ cursor: "page-2b" });
      } finally {
        vi.useRealTimers();
      }
    });
  });

  it("shows no hits while the computer is unavailable, though an earlier page was shown", async () => {
    rig.questions.answer("searchTitles", page(["a"], "page-2", "spec"));
    toggle("spec");

    const view = mount(EPIC_ID);
    await ready(view);
    rig.questions.answer("searchTitles", {
      kind: "unavailable",
      reason: "notOpen",
    });
    act(() => {
      view.result.current.results.nextPage();
    });

    await waitFor(() => {
      expect(view.result.current.results.state).toBe("unavailable");
    });
    expect(view.result.current.results.results).toEqual([]);
  });

  describe("when the chosen kinds change", () => {
    it("asks again from the first page with the new kinds, and a late answer for the old kinds never shows", async () => {
      rig.questions.answer("searchTitles", (request) =>
        request.kinds.includes("ticket")
          ? page(["spec-and-ticket"], null, "ticket")
          : page(["old-spec"], "page-2", "spec"),
      );
      const late = rig.questions.holdNext("searchTitles");
      toggle("spec");

      const view = mount(EPIC_ID);
      await waitFor(() => {
        expect(asks()).toHaveLength(1);
      });
      toggle("ticket");
      await waitFor(() => {
        expect(titles(view)).toEqual(["Title spec-and-ticket"]);
      });
      await act(async () => {
        late.release(page(["old-spec"], "page-2", "spec"));
        await waitFor(() => {
          expect(rig.queryClient.isFetching()).toBe(0);
        });
      });

      expect(titles(view)).toEqual(["Title spec-and-ticket"]);
      expect(asks().at(-1)).toMatchObject({
        kinds: ["spec", "ticket"],
        cursor: null,
      });
      expect(view.result.current.results.hasPreviousPage).toBe(false);
    });

    it("drops the page it was on, asking for the first page of the new kinds and never reusing the old cursor", async () => {
      rig.questions.answer("searchTitles", (request) =>
        request.kinds.length === 1
          ? page(["a"], "page-2", "spec")
          : page(["wider"], null, "spec"),
      );
      toggle("spec");

      const view = mount(EPIC_ID);
      await ready(view);
      act(() => {
        view.result.current.results.nextPage();
      });
      await waitFor(() => {
        expect(asks().some((ask) => ask.cursor === "page-2")).toBe(true);
      });
      toggle("story");
      await waitFor(() => {
        expect(titles(view)).toEqual(["Title wider"]);
      });

      expect(asks().at(-1)).toEqual({
        epicId: EPIC_ID,
        query: "",
        kinds: ["spec", "story"],
        limit: PAGE_SIZE,
        cursor: null,
      });
    });

    it("goes back to asking nothing, with no hits, once the last kind is cleared", async () => {
      rig.questions.answer("searchTitles", page(["a"], null, "spec"));
      toggle("spec");

      const view = mount(EPIC_ID);
      await ready(view);
      const before = asks().length;
      toggle("spec");

      await waitFor(() => {
        expect(view.result.current.results.state).toBe("idle");
      });
      expect(view.result.current.results.results).toEqual([]);
      expect(asks()).toHaveLength(before);
    });
  });

  describe("when the task changes", () => {
    it("shows none of the first task's hits for a task with no filter or no session", async () => {
      rig.questions.answer("searchTitles", page(["a"], "page-2", "spec"));
      toggle("spec");

      const view = mount(EPIC_ID);
      await ready(view);
      const before = asks().length;
      view.rerender(OTHER_EPIC_ID);

      await waitFor(() => {
        expect(view.result.current.kinds).toEqual([]);
      });
      expect(view.result.current.results.results).toEqual([]);
      expect(view.result.current.results.state).not.toBe("ready");
      expect(asks()).toHaveLength(before);
    });

    it("keeps each task's filter apart, so choosing a kind in one leaves the other unfiltered", () => {
      toggle("spec");

      const first = mount(EPIC_ID);
      const second = mount(OTHER_EPIC_ID);

      expect(first.result.current.kinds).toEqual(["spec"]);
      expect(second.result.current.kinds).toEqual([]);
    });
  });

  describe("an unavailable answer under one confirmation", () => {
    async function quiet(): Promise<void> {
      await act(async () => {
        await waitFor(() => {
          expect(rig.queryClient.isFetching()).toBe(0);
        });
      });
    }

    async function retryTwiceAndReopen(view: Mounted): Promise<void> {
      for (let click = 0; click < 2; click += 1) {
        act(() => {
          view.result.current.results.retry();
        });
        await quiet();
      }
      act(() => {
        clearArtifactTypeFilters([EPIC_ID]);
      });
      await waitFor(() => {
        expect(view.result.current.results.state).toBe("idle");
      });
      toggle("spec");
      await waitFor(() => {
        expect(view.result.current.results.state).toBe("unavailable");
      });
      await quiet();
    }

    it("sends no follow-up for a notOpen answer, on a retry or on reopening the view", async () => {
      rig.questions.answer("searchTitles", {
        kind: "unavailable",
        reason: "notOpen",
      });
      toggle("spec");
      const view = mount(EPIC_ID);
      await waitFor(() => {
        expect(view.result.current.results.state).toBe("unavailable");
      });
      await quiet();
      expect(asks()).toHaveLength(1);

      await retryTwiceAndReopen(view);

      expect(asks()).toHaveLength(1);
      expect(view.result.current.results.results).toEqual([]);
    });

    it("sends its one recovery ask for a loading answer and no more, on a retry or on reopening the view", async () => {
      rig.questions.answer("searchTitles", {
        kind: "unavailable",
        reason: "loading",
      });
      toggle("spec");
      const view = mount(EPIC_ID);
      await waitFor(() => {
        expect(asks()).toHaveLength(2);
      });
      await quiet();

      await retryTwiceAndReopen(view);

      expect(asks()).toHaveLength(2);
    });

    it("asks again, and shows the hits, under a new confirmation", async () => {
      rig.questions.answer("searchTitles", {
        kind: "unavailable",
        reason: "notOpen",
      });
      toggle("spec");
      const view = mount(EPIC_ID);
      await waitFor(() => {
        expect(view.result.current.results.state).toBe("unavailable");
      });
      await quiet();
      rig.questions.answer("searchTitles", page(["back"], null, "spec"));

      act(() => {
        rig.lane.setIndexConfirmed(false);
      });
      act(() => {
        rig.lane.setIndexConfirmed(true);
      });

      await waitFor(() => {
        expect(titles(view)).toEqual(["Title back"]);
      });
      expect(asks()).toHaveLength(2);
    });
  });

  describe("the Type results page", () => {
    function TypePage(): ReactNode {
      const { results } = useTypeResultsView(EPIC_ID);
      return (
        <ArtifactTypePage page={results}>
          {results.results.map((hit) => (
            <p key={hit.artifactId}>{hit.title}</p>
          ))}
        </ArtifactTypePage>
      );
    }

    it("returns to the first page when the last 32 cursors are exhausted", async () => {
      rig.questions.answer("searchTitles", (request) => {
        const index =
          request.cursor === null ? 0 : Number(request.cursor.slice(1));
        return page([`p${index}`], `c${index + 1}`, "spec");
      });
      toggle("spec");
      render(<TypePage />, { wrapper: Wrapper });
      await screen.findByText("Title p0");

      for (let index = 1; index <= 34; index += 1) {
        fireEvent.click(screen.getByRole("button", { name: "Next" }));
        await screen.findByText(`Title p${index}`);
      }
      for (let index = 33; index >= 2; index -= 1) {
        fireEvent.click(screen.getByRole("button", { name: "Previous" }));
        await screen.findByText(`Title p${index}`);
      }
      fireEvent.click(screen.getByRole("button", { name: "First page" }));
      await screen.findByText("Title p0");
      expect(
        screen
          .getByRole("button", { name: "Previous" })
          .hasAttribute("disabled"),
      ).toBe(true);
      expect(
        asks().every(
          (ask) => ask.kinds.length === 1 && ask.kinds[0] === "spec",
        ),
      ).toBe(true);
    }, 30_000);

    it("omits Retry while the index is unavailable", async () => {
      rig.questions.answer("searchTitles", {
        kind: "unavailable",
        reason: "notOpen",
      });
      toggle("spec");
      render(<TypePage />, { wrapper: Wrapper });
      await screen.findByText("Artifacts aren’t available yet.");
      expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    });

    it("does not offer another retry after the one recovery request fails", async () => {
      rig.questions.answer("searchTitles", () => {
        rig.questions.fail("searchTitles", "the connection dropped");
        return { kind: "unavailable", reason: "loading" };
      });
      toggle("spec");
      render(<TypePage />, { wrapper: Wrapper });
      await waitFor(() => {
        expect(asks()).toHaveLength(2);
        expect(rig.queryClient.isFetching()).toBe(0);
      });
      expect(screen.getByText("Artifacts aren’t available yet.")).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    });

    it("retries a transport failure with one more request and shows the hits", async () => {
      rig.questions.fail("searchTitles", "the connection dropped");
      toggle("spec");
      render(<TypePage />, { wrapper: Wrapper });
      const retry = await screen.findByRole(
        "button",
        { name: "Retry" },
        { timeout: 10000 },
      );
      const before = asks().length;
      rig.questions.answer("searchTitles", page(["back"], null, "spec"));

      fireEvent.click(retry);
      await screen.findByText("Title back");
      expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
      expect(asks()).toHaveLength(before + 1);
    }, 15000);
  });
});
