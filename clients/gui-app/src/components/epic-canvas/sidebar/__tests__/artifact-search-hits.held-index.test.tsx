/**
 * Artifact text-search hits while the task's index is held: the controller
 * withdraws the active session and keeps the display one. The hits drawn under
 * a Type filter stay, and a click on a hit neither opens it nor calls it gone.
 */
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  type RenderResult,
} from "@testing-library/react";
import {
  QueryClientProvider,
  useQuery,
  queryOptions,
} from "@tanstack/react-query";
import { useCallback, type ReactElement, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  SearchArtifactHit,
  SearchArtifactsResponse,
} from "@traycer/protocol/host/epic/unary-schemas";
import { entryOf } from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
import {
  createAttestedIndexLaneRig,
  createIndexLaneRig,
  disposeIndexLaneRig,
  type IndexLaneRig,
} from "@/lib/host/test-support/index-lane-session-rig";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import { WHOLE_LIST_MODE } from "@/stores/epics/open-epic/test-support/whole-list-mode";
import { TestEpicSessionTab } from "@/lib/registries/test-support/test-epic-session-tab";
import { useLeftPanelStore } from "@/stores/epics/left-panel-store";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import { usePanelHeaderSearchStore } from "@/stores/epics/panel-header-search-store";
import type { TileOpenIntent } from "@/lib/canvas/tile-open/intent";
import {
  clearArtifactTypeFilters,
  toggleArtifactKindInAct,
} from "../test-support/artifact-type-filter-fixture";
import { ArtifactSearchBox } from "../epic-sidebar-artifact-search";

const EPIC_ID = "epic-search-hits-held";
const TAB_ID = "tab-search-hits-held";
const OTHER_EPIC_ID = "epic-search-hits-held-other";
const HIT_IDS = [
  "epic-artifact-search-result-one",
  "epic-artifact-search-result-two",
];

const state = vi.hoisted(() => ({
  intents: [] as TileOpenIntent[],
  /** Whether the computer also answers a search asked after its first. */
  answersLaterSearches: true,
  searches: 0,
  asked: [] as string[],
  /** The computer serving the task, for the reads that ask it. */
  servingHostId: "host-test",
  sessionHostId: "host-1",
  sessionClient: null as
    | import("@traycer-clients/shared/host-client/host-client").HostClient<
        import("@/lib/host").HostRpcRegistry
      >
    | null,
  /** Each later search left unanswered, oldest first. */
  pending: [] as Array<{
    readonly answer: (ids: readonly string[]) => void;
    readonly fail: () => void;
  }>,
  hostClient: null as
    | import("@traycer-clients/shared/host-client/host-client").HostClient<
        import("@/lib/host").HostRpcRegistry
      >
    | null,
}));

function hitOf(artifactId: string): SearchArtifactHit {
  return {
    artifactId,
    kind: "spec",
    title: `Hit ${artifactId}`,
    status: null,
    relativePath: `${artifactId}.md`,
    breadcrumb: [],
    sources: ["title"],
    score: 1,
    snippets: [],
  };
}

// The computer's text search, behind a real query: a new cache identity is a
// new request with no data until the computer answers it.
vi.mock("@/hooks/epic/use-epic-search-artifacts-query", () => ({
  useEpicSearchArtifacts: (args: {
    readonly epicId: string;
    readonly query: string;
    readonly enabled: boolean;
    readonly kindFilter?: {
      readonly kinds: readonly string[];
      readonly cacheKeyIdentity: readonly unknown[];
    };
  }) => {
    const query = useQuery(
      queryOptions({
        queryKey: [
          "search-stand-in",
          args.epicId,
          args.query,
          args.kindFilter?.kinds ?? null,
          args.kindFilter?.cacheKeyIdentity ?? null,
        ],
        enabled: args.enabled,
        staleTime: Infinity,
        retry: false,
        queryFn: (): Promise<SearchArtifactsResponse> => {
          state.searches += 1;
          state.asked.push(`${args.epicId}:${args.query}`);
          const ready = (ids: readonly string[]): SearchArtifactsResponse => ({
            outcome: "ready",
            results: ids.map(hitOf),
            truncated: false,
          });
          if (state.searches > 1 && !state.answersLaterSearches) {
            return new Promise((resolve, reject) => {
              state.pending.push({
                answer: (ids) => resolve(ready(ids)),
                fail: () => reject(new Error("the computer failed")),
              });
            });
          }
          return Promise.resolve(ready(["one", "two"]));
        },
      }),
    );
    return Object.assign(query, { computerNeeded: false });
  },
}));
vi.mock("@/hooks/epic/use-epic-session-host-client", () => ({
  useEpicSessionHostClient: () => state.sessionClient,
}));
vi.mock("@/hooks/epic/use-epic-session-host-id", () => ({
  useEpicSessionHostId: () => state.sessionHostId,
}));
vi.mock("@/hooks/epic/use-epic-tile-navigation", () => ({
  useEpicTileNavigation: () => ({
    openTile: (intent: TileOpenIntent) => {
      state.intents.push(intent);
      return null;
    },
  }),
}));
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostBinding: () => null,
  useAuthService: () => ({
    revalidateCurrentContext: () => Promise.resolve({ kind: "valid" as const }),
  }),
}));
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => state.hostClient,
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
  useEffectiveHostId: () => state.servingHostId,
  useDerivedEffectiveHostId: () => state.servingHostId,
}));

let rig: IndexLaneRig;

function SearchSlot(): ReactElement {
  const register = usePanelHeaderSearchStore((s) => s.registerSearchSlot);
  const setRef = useCallback(
    (element: HTMLDivElement | null) => {
      if (element !== null) register(TAB_ID, "artifacts", element);
    },
    [register],
  );
  return <div ref={setRef} />;
}

/** As the app does: the panel mounts once the task's handle is open. */
function OnceOpen(props: { readonly children: ReactNode }): ReactNode {
  return useMaybeOpenEpicHandle() === null ? null : props.children;
}

function hits(): string[] {
  return screen
    .queryAllByRole("option")
    .map((option) => option.getAttribute("data-testid") ?? "");
}

function view(epicId: string, query: string) {
  return (
    <QueryClientProvider client={rig.queryClient}>
      <TestEpicSessionTab epicId={epicId} tabId={`${TAB_ID}-${epicId}`}>
        <OnceOpen>
          <SearchSlot />
          <ArtifactSearchBox
            epicId={epicId}
            tabId={TAB_ID}
            searchQuery={query}
            debouncedQuery={query}
          />
        </OnceOpen>
      </TestEpicSessionTab>
    </QueryClientProvider>
  );
}

async function drawHits(): Promise<RenderResult> {
  const drawn = render(view(EPIC_ID, "hit"));
  await waitFor(() => {
    expect(hits()).toEqual(HIT_IDS);
  });
  return drawn;
}

function testIdOf(artifactId: string): string {
  return `epic-artifact-search-result-${artifactId}`;
}

function standAgain(): void {
  act(() => {
    rig.lane.setIndexConfirmed(true);
  });
}

/** The computer revokes this person's access to the task. */
function loseAccess(): void {
  rig.task().statusCallbacks().onTransition(
    {
      kind: "permissionChanged",
      hasBinaryPayload: false,
      authorityEpoch: rig.lane.authorityEpoch,
      securityEpoch: 2,
      permissionRole: null,
    },
    true,
  );
}

function revealButton(title: string): HTMLButtonElement {
  return screen.getByRole<HTMLButtonElement>("button", {
    name: `Reveal ${title} in tree`,
  });
}

function typeKinds(): readonly string[] {
  return useLeftPanelStore.getState().artifactKindsByEpicId[EPIC_ID] ?? [];
}

function openedIds(): string[] {
  return state.intents.flatMap((intent) =>
    "node" in intent ? [intent.node.id] : [],
  );
}

async function hold(start: () => void): Promise<void> {
  act(() => {
    start();
  });
  await waitFor(() => {
    expect(
      getEpicSessionController().readArtifactIndexSession(EPIC_ID),
    ).toBeNull();
  });
  expect(
    getEpicSessionController().readArtifactIndexDisplaySession(EPIC_ID),
  ).not.toBeNull();
}

const HOLDS = [
  {
    hold: "loses its standing",
    start: () => rig.lane.setIndexConfirmed(false),
  },
  { hold: "loses its subscription", start: () => rig.lane.session.drop() },
];

describe("artifact search hits while the index is held", () => {
  beforeEach(() => {
    state.intents.length = 0;
    state.searches = 0;
    state.asked = [];
    state.pending = [];
    state.answersLaterSearches = true;
    clearArtifactTypeFilters([EPIC_ID]);
    usePanelHeaderSearchStore.setState({
      openBySurfaceKey: {},
      queryBySurfaceKey: {},
      slotBySurfaceKey: {},
    });
    rig = createAttestedIndexLaneRig({ epicId: EPIC_ID, tabId: TAB_ID });
    state.hostClient = rig.questions.hostClient;
    rig.lane.upsert(["one", "two", "three"].map((id) => entryOf(id, {})));
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    clearArtifactTypeFilters([EPIC_ID, OTHER_EPIC_ID]);
    state.hostClient = null;
    disposeIndexLaneRig();
  });

  it.each(HOLDS)(
    "keeps the hits drawn under a Type filter when the index $hold",
    async ({ start }) => {
      // Nothing asked after the first search is answered, so only kept hits
      // can be on screen.
      state.answersLaterSearches = false;
      toggleArtifactKindInAct(EPIC_ID, "spec");
      await drawHits();

      await hold(start);

      expect(hits()).toEqual(HIT_IDS);
    },
  );

  describe.each([
    { filter: "no Type filter", filtered: false },
    { filter: "a Type filter", filtered: true },
  ])("a click on a hit under $filter", ({ filtered }) => {
    it.each(HOLDS)(
      "opens nothing and does not call the artifact gone when the index $hold",
      async ({ start }) => {
        if (filtered) toggleArtifactKindInAct(EPIC_ID, "spec");
        await drawHits();
        await hold(start);
        await waitFor(() => {
          expect(hits()).toEqual(HIT_IDS);
        });

        vi.useFakeTimers();
        fireEvent.click(screen.getByTestId(HIT_IDS[0]));
        await act(async () => {
          await vi.advanceTimersByTimeAsync(10_000);
        });

        expect
          .soft(screen.queryByText("This artifact no longer exists."))
          .toBeNull();
        expect
          .soft(screen.queryByText("That artifact no longer exists."))
          .toBeNull();
        expect(state.intents).toEqual([]);
      },
    );
  });

  describe("under a Type filter", () => {
    beforeEach(() => {
      state.answersLaterSearches = false;
      toggleArtifactKindInAct(EPIC_ID, "spec");
    });

    it("sends no search during a hold, one once the index stands, and keeps the hits until it answers", async () => {
      await drawHits();
      await hold(() => rig.lane.setIndexConfirmed(false));
      expect(state.searches).toBe(1);

      standAgain();
      await waitFor(() => {
        expect(state.pending).toHaveLength(1);
      });

      expect(hits()).toEqual(HIT_IDS);
      await act(async () => {
        state.pending[0].answer(["three"]);
        await Promise.resolve();
      });
      await waitFor(() => {
        expect(hits()).toEqual([testIdOf("three")]);
      });
      expect(state.searches).toBe(2);
    });

    it("opens a kept hit through its pin once the index stands, before the new answer", async () => {
      await drawHits();
      await hold(() => rig.lane.setIndexConfirmed(false));
      standAgain();
      await waitFor(() => {
        expect(state.pending).toHaveLength(1);
      });

      fireEvent.click(screen.getByTestId(HIT_IDS[0]));

      await waitFor(() => {
        expect(openedIds()).toEqual(["one"]);
      });
    });

    it("sends no further search when the hold starts before the first answer", async () => {
      // The first search is never answered.
      state.searches = 1;
      render(view(EPIC_ID, "hit"));
      await waitFor(() => {
        expect(state.pending).toHaveLength(1);
      });

      await hold(() => rig.lane.setIndexConfirmed(false));

      expect(hits()).toEqual([]);
      expect(state.pending).toHaveLength(1);
    });

    it("shows none of the old kinds' hits for kinds chosen during a hold", async () => {
      await drawHits();
      await hold(() => rig.lane.setIndexConfirmed(false));

      toggleArtifactKindInAct(EPIC_ID, "ticket");

      expect(hits()).toEqual([]);
    });

    it("still asks for text typed during a hold, and keeps the earlier hits until the answer", async () => {
      const drawn = await drawHits();
      await hold(() => rig.lane.setIndexConfirmed(false));

      drawn.rerender(view(EPIC_ID, "hit more"));
      await waitFor(() => {
        expect(state.pending).toHaveLength(1);
      });

      expect(state.asked.at(-1)).toBe(`${EPIC_ID}:hit more`);
      expect(hits()).toEqual(HIT_IDS);
    });

    it("drops the hits at another authority epoch, and never brings them back", async () => {
      await drawHits();
      await hold(() => rig.lane.setIndexConfirmed(false));

      act(() => {
        rig.lane.changeAuthorityEpoch("epoch-2");
      });
      await waitFor(() => {
        expect(hits()).toEqual([]);
      });
      act(() => {
        rig.serveCurrentEpoch();
      });
      standAgain();
      await waitFor(() => {
        expect(state.pending.length).toBeGreaterThan(0);
      });
      expect(hits()).toEqual([]);

      await act(async () => {
        for (const search of state.pending) search.answer(["three"]);
        await Promise.resolve();
      });
      await waitFor(() => {
        expect(hits()).toEqual([testIdOf("three")]);
      });
    });

    it("drops the hits once access to the task is lost", async () => {
      await drawHits();
      await hold(() => rig.lane.setIndexConfirmed(false));

      act(() => {
        loseAccess();
      });

      await waitFor(() => {
        expect(hits()).toEqual([]);
      });
    });

    it("never shows one task's hits for another", async () => {
      toggleArtifactKindInAct(OTHER_EPIC_ID, "spec");
      const drawn = await drawHits();
      await hold(() => rig.lane.setIndexConfirmed(false));

      drawn.rerender(view(OTHER_EPIC_ID, "hit"));

      expect(hits()).toEqual([]);
    });

    it("drops the kept hits, and says the search failed, once the new search fails", async () => {
      await drawHits();
      await hold(() => rig.lane.setIndexConfirmed(false));
      standAgain();
      await waitFor(() => {
        expect(state.pending).toHaveLength(1);
      });

      await act(async () => {
        state.pending[0].fail();
        await Promise.resolve();
      });

      await waitFor(() => {
        expect(hits()).toEqual([]);
      });
      expect(screen.getByRole("status").textContent).toBe(
        "Artifact search failed.",
      );
    });
  });

  it("draws a text hit's Reveal disabled in a hold, and pressing it leaves the search and filter alone", async () => {
    toggleArtifactKindInAct(EPIC_ID, "spec");
    usePanelHeaderSearchStore
      .getState()
      .setSearchQuery(TAB_ID, "artifacts", "hit");
    const queries = () =>
      usePanelHeaderSearchStore.getState().queryBySurfaceKey;
    const typed = queries();
    await drawHits();
    expect(revealButton("Hit one").disabled).toBe(false);
    await hold(() => rig.lane.setIndexConfirmed(false));
    await waitFor(() => {
      expect(hits()).toEqual(HIT_IDS);
    });

    expect(revealButton("Hit one").disabled).toBe(true);
    fireEvent.click(revealButton("Hit one"));

    expect(typeKinds()).toEqual(["spec"]);
    expect(queries()).toEqual(typed);
  });

  describe("a type result", () => {
    afterEach(() => {
      state.servingHostId = "host-test";
      state.sessionHostId = "host-1";
      state.sessionClient = null;
    });

    beforeEach(() => {
      // The type results ask the computer serving the task.
      const serving = rig.questions.hostClient.getActiveHostId() ?? "";
      state.servingHostId = serving;
      state.sessionHostId = serving;
      state.sessionClient = rig.questions.hostClient;
      toggleArtifactKindInAct(EPIC_ID, "spec");
      rig.questions.answer("searchTitles", {
        kind: "answer",
        hits: [
          {
            artifact: entryOf("one", { title: "Typed one" }).artifact,
            ancestors: [],
          },
        ],
        nextCursor: null,
      });
    });

    async function drawTypeResult(): Promise<void> {
      render(view(EPIC_ID, ""));
      await screen.findByText("Typed one");
    }

    it("draws Reveal disabled in a hold, and pressing it keeps the filter", async () => {
      await drawTypeResult();
      expect(revealButton("Typed one").disabled).toBe(false);
      await hold(() => rig.lane.setIndexConfirmed(false));

      expect(revealButton("Typed one").disabled).toBe(true);
      fireEvent.click(revealButton("Typed one"));

      expect(typeKinds()).toEqual(["spec"]);
    });

    it("opens nothing on a click in a hold, and opens through its pin once the index stands", async () => {
      await drawTypeResult();
      await hold(() => rig.lane.setIndexConfirmed(false));

      fireEvent.click(screen.getByText("Typed one"));
      expect(openedIds()).toEqual([]);
      expect(screen.queryByText("This artifact no longer exists.")).toBeNull();

      rig.questions.holdNext("searchTitles");
      standAgain();
      await waitFor(() => {
        expect(rig.questions.requests("searchTitles")).toHaveLength(2);
      });
      fireEvent.click(screen.getByText("Typed one"));

      await waitFor(() => {
        expect(openedIds()).toEqual(["one"]);
      });
    });
  });
});

/** Gives the task the hit's own record, as its whole list would. */
function holdOwnArtifact(): void {
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (handle === null) throw new Error("the task has not opened");
  const row = {
    id: "one",
    title: "Own one",
    parentId: null,
    status: null,
    createdAt: 0,
    updatedAt: 0,
  };
  handle.store.setState({
    snapshotLoaded: true,
    artifactRecordMode: WHOLE_LIST_MODE,
    artifacts: {
      allIds: ["one"],
      byId: {
        one: {
          ...row,
          kind: "spec",
          folderName: "one",
          artifactRoomId: null,
          createdManually: false,
        },
      },
    },
    tree: {
      rootIds: ["one"],
      childrenByParent: {},
      nodeById: { one: { ...row, type: "spec" } },
    },
  });
}

async function clickFirstHit(): Promise<void> {
  vi.useFakeTimers();
  fireEvent.click(screen.getByTestId(HIT_IDS[0]));
  await act(async () => {
    await vi.advanceTimersByTimeAsync(10_000);
  });
  vi.useRealTimers();
}

describe("artifact search hits under an index never confirmed", () => {
  beforeEach(() => {
    state.intents.length = 0;
    state.searches = 0;
    state.asked = [];
    state.pending = [];
    state.answersLaterSearches = true;
    usePanelHeaderSearchStore.setState({
      openBySurfaceKey: {},
      queryBySurfaceKey: {},
      slotBySurfaceKey: {},
    });
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    state.hostClient = null;
    disposeIndexLaneRig();
  });

  it("opens nothing and calls nothing gone until the first confirmation, then opens through the pin", async () => {
    rig = createAttestedIndexLaneRig({ epicId: EPIC_ID, tabId: TAB_ID });
    state.hostClient = rig.questions.hostClient;
    rig.lane.upsert(["one", "two"].map((id) => entryOf(id, {})));
    rig.lane.setIndexConfirmed(false);
    await drawHits();
    await waitFor(() => {
      expect(
        __getOpenEpicRegistryForTests().peek(EPIC_ID)?.store.getState()
          .artifactRecordMode?.pair,
      ).toBe("state2Index1");
    });
    expect(
      getEpicSessionController().readArtifactIndexSession(EPIC_ID),
    ).toBeNull();
    expect(
      getEpicSessionController().readArtifactIndexDisplaySession(EPIC_ID),
    ).toBeNull();

    await clickFirstHit();

    expect
      .soft(screen.queryByText("This artifact no longer exists."))
      .toBeNull();
    expect
      .soft(screen.queryByText("That artifact no longer exists."))
      .toBeNull();
    expect.soft(revealButton("Hit one").disabled).toBe(true);
    expect(openedIds()).toEqual([]);

    standAgain();
    await waitFor(() => {
      expect(
        getEpicSessionController().readArtifactIndexSession(EPIC_ID),
      ).not.toBeNull();
    });
    await waitFor(() => {
      expect(revealButton("Hit one").disabled).toBe(false);
    });
    await clickFirstHit();
    await waitFor(() => {
      expect(openedIds()).toEqual(["one"]);
    });
  });

  it("opens a whole-list task's local record at once, never confirmed", async () => {
    rig = createIndexLaneRig({ epicId: EPIC_ID, tabId: TAB_ID, lane: false });
    state.hostClient = rig.questions.hostClient;
    rig.lane.setIndexConfirmed(false);
    await drawHits();
    act(() => {
      holdOwnArtifact();
    });

    expect(revealButton("Hit one").disabled).toBe(false);
    fireEvent.click(screen.getByTestId(HIT_IDS[0]));

    expect(screen.queryByText("This artifact no longer exists.")).toBeNull();
    expect(openedIds()).toEqual(["one"]);
  });
});
