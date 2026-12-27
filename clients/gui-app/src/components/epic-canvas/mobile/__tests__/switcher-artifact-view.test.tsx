import { WHOLE_LIST_MODE } from "@/stores/epics/open-epic/test-support/whole-list-mode";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SwitcherArtifactsList } from "@/components/epic-canvas/mobile/switcher-artifacts-list";
import { useLeftPanelStore } from "@/stores/epics/left-panel-store";
import { SORT_FIELD } from "@/lib/epic-sort";
import type { ArtifactSearchResults } from "@/components/epic-canvas/sidebar/use-artifact-search-results";

// The artifacts list windows its rows by the scroller's measured height, which
// jsdom reports as 0 - no rows at all. Report a tall viewport instead, so every
// fixture row is drawn; the windowing itself is covered in
// `switcher-lists.test.tsx`.
vi.mock("@tanstack/react-virtual", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@tanstack/react-virtual")>();
  return {
    ...actual,
    useVirtualizer: (options: Parameters<typeof actual.useVirtualizer>[0]) =>
      actual.useVirtualizer({
        ...options,
        observeElementRect: (_instance, onRect) => {
          onRect({ width: 400, height: 10_000 });
          return () => undefined;
        },
        measureElement: (element, _entry, instance) =>
          instance.options.estimateSize(
            Number(element.getAttribute("data-index")),
          ),
      }),
  };
});

/**
 * The phone list uses the same sort as the sidebar.
 *
 * The view menus are driven through the store rather than by opening their
 * Radix dropdowns. The menu bodies are the sidebar's own components, covered
 * where they live; what is new here is the wiring between the store and these
 * lists, and a dropdown in jsdom would only stand between the test and it.
 */

interface TestRecord {
  readonly id: string;
  readonly name: string;
  readonly type: string;
  readonly status: number | null;
  readonly hostId: string;
}

interface TestArtifact {
  readonly id: string;
  readonly kind: string;
  readonly status: number | null;
  readonly updatedAt: number;
}

interface TestHolder {
  records: ReadonlyArray<TestRecord>;
  artifacts: {
    readonly allIds: readonly string[];
    readonly byId: Readonly<Record<string, TestArtifact>>;
  };
  role: string;
  search: ArtifactSearchResults;
}

const INACTIVE_SEARCH: ArtifactSearchResults = {
  searchActive: false,
  scopeNotice: null,
  results: [],
  response: null,
  computerNeeded: false,
  isUnsupported: false,
  isError: false,
  isFetching: false,
  refetch: () => {},
};

const holder = vi.hoisted((): TestHolder => ({
  records: [],
  artifacts: { allIds: [], byId: {} },
  role: "owner",
  search: {
    searchActive: false,
    scopeNotice: null,
    results: [],
    response: null,
    computerNeeded: false,
    isUnsupported: false,
    isError: false,
    isFetching: false,
    refetch: () => {},
  },
}));

// `type` matters here and not in the sibling list suite: the fuzzy title
// search reads it to decide which nodes are searchable at all.
function treeIndex() {
  return {
    rootIds: [],
    childrenByParent: {},
    nodeById: Object.fromEntries(
      holder.records.map((record, index) => [
        record.id,
        {
          id: record.id,
          title: record.name,
          type: record.type,
          createdAt: index,
          updatedAt: holder.artifacts.byId[record.id].updatedAt,
        },
      ]),
    ),
  };
}

vi.mock("@/lib/epic-selectors", () => ({
  useEpicArtifactRecords: () => holder.records,
  useEpicPermissionRole: () => holder.role,
  useEpicNodeHostId: () => null,
  useEpicActiveAgentIds: () => new Set<string>(),
  useEpicAgentActivityTiers: () => new Map<string, string>(),
  // Read by the archive rule the Show facet brings with it.
  useEpicArchivedNodeIds: (): ReadonlyArray<string> => [],
  useEpicTreeIndex: () => treeIndex(),
}));
// Search availability uses the task's artifact count.
// The artifact search RPC needs a QueryClient this suite has no reason to
// provide; the request logic is covered where it lives. Keep the real status
// message so any surface wording stays under test.
vi.mock(
  "@/components/epic-canvas/sidebar/use-artifact-search-results",
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    useArtifactSearchResults: () => holder.search,
  }),
);
vi.mock("@/hooks/use-epic-store", () => ({
  useEpicStore: (selector: (state: unknown) => unknown) =>
    selector({
      artifactRecordMode: WHOLE_LIST_MODE,
      artifacts: holder.artifacts,
      tree: treeIndex(),
    }),
  useMaybeEpicStore: (selector: (state: unknown) => unknown) =>
    selector({
      artifactRecordMode: WHOLE_LIST_MODE,
      artifacts: holder.artifacts,
      tree: treeIndex(),
    }),
}));
// The archive rule asks which tiles are open, so an archived-but-open row is
// never hidden. Partial mock: everything else in the canvas store stays real.
vi.mock("@/stores/epics/canvas/store", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useOpenTileContentIds: () => new Set<string>(),
}));
vi.mock("@/stores/epics/canvas/canvas-selectors", () => ({
  useIsActiveEpicArtifact: () => false,
  findOpenArtifactInTab: () => null,
}));
vi.mock("@/components/epic-canvas/mobile/use-switcher-activate", () => ({
  useSwitcherActivate: () => vi.fn(),
}));
vi.mock("@/components/epic-canvas/mobile/switcher-row-actions", () => ({
  SwitcherRowActions: () => null,
}));
vi.mock("@/components/epic-canvas/mobile/switcher-create-actions", () => ({
  SwitcherNewArtifactMenu: () => (
    <button type="button" data-testid="new-artifact-action" />
  ),
}));
vi.mock("@/hooks/epic/use-epic-session-host-id", () => ({
  useEpicSessionHostId: () => "host-A",
}));
vi.mock("@/hooks/notifications/use-notification-indicators-query", () => ({
  useNotificationIndicators: () => ({ epics: {}, chats: {} }),
}));

const EPIC_ID = "epic-1";
const PROPS = { epicId: EPIC_ID, tabId: "tab-1", onClose: () => {} };

function artifactRecord(
  id: string,
  name: string,
  kind: string,
  status: number | null,
): TestRecord {
  return { id, name, type: kind, status, hostId: "host-A" };
}

function seedArtifacts(entries: ReadonlyArray<TestArtifact>): void {
  holder.artifacts = {
    allIds: entries.map((entry) => entry.id),
    byId: Object.fromEntries(entries.map((entry) => [entry.id, entry])),
  };
}

function renderedArtifactNames(): readonly string[] {
  return screen
    .queryAllByTestId(/^switcher-artifact-row-/)
    .map((node) => node.textContent);
}

beforeEach(() => {
  holder.records = [];
  holder.artifacts = { allIds: [], byId: {} };
  holder.role = "owner";
  holder.search = INACTIVE_SEARCH;
  // Start each case from the default sort.
  useLeftPanelStore.setState({
    artifactSortByEpicId: {},
    artifactKindsByEpicId: {},
  });
});

afterEach(cleanup);

describe("switcher Artifacts browsing", () => {
  it("shows the empty state when there are no artifacts", () => {
    render(<SwitcherArtifactsList {...PROPS} />);
    expect(screen.getByText("No artifacts yet.")).toBeDefined();
  });

  it("orders by the epic's artifact sort", () => {
    holder.records = [
      artifactRecord("a-1", "Alpha", "spec", null),
      artifactRecord("a-2", "Bravo", "spec", null),
    ];
    seedArtifacts([
      { id: "a-1", kind: "spec", status: null, updatedAt: 1 },
      { id: "a-2", kind: "spec", status: null, updatedAt: 2 },
    ]);
    const view = render(<SwitcherArtifactsList {...PROPS} />);
    expect(renderedArtifactNames()).toEqual(["Bravo", "Alpha"]);
    expect(
      screen.getByRole("button", { name: "Filter artifacts" }),
    ).toBeDefined();

    useLeftPanelStore.getState().setArtifactSortField(EPIC_ID, SORT_FIELD.Name);
    useLeftPanelStore.getState().toggleArtifactSortDirection(EPIC_ID);
    view.rerender(<SwitcherArtifactsList {...PROPS} />);
    expect(renderedArtifactNames()).toEqual(["Alpha", "Bravo"]);
    expect(
      screen.getByRole("button", {
        name: "Filter artifacts, ordered by Name ascending",
      }),
    ).toBeDefined();
  });

  it("keeps the epic's sort on a type-only list of projected artifacts", () => {
    holder.records = [
      artifactRecord("t-1", "Zulu ticket", "ticket", 0),
      artifactRecord("t-2", "Alpha ticket", "ticket", 0),
      artifactRecord("s-1", "Mid spec", "spec", null),
    ];
    seedArtifacts([
      { id: "t-1", kind: "ticket", status: 0, updatedAt: 2 },
      { id: "t-2", kind: "ticket", status: 0, updatedAt: 1 },
      { id: "s-1", kind: "spec", status: null, updatedAt: 3 },
    ]);
    useLeftPanelStore.getState().toggleArtifactKind(EPIC_ID, "ticket");
    const view = render(<SwitcherArtifactsList {...PROPS} />);
    expect(renderedArtifactNames()).toEqual(["Zulu ticket", "Alpha ticket"]);

    useLeftPanelStore.getState().setArtifactSortField(EPIC_ID, SORT_FIELD.Name);
    useLeftPanelStore.getState().toggleArtifactSortDirection(EPIC_ID);
    view.rerender(<SwitcherArtifactsList {...PROPS} />);

    expect(renderedArtifactNames()).toEqual(["Alpha ticket", "Zulu ticket"]);
    // Ordering is not announced while the types fix what the menu names.
    expect(
      screen.getByRole("button", {
        name: "Filter artifacts, 1 filter active",
      }),
    ).toBeDefined();
  });

  it("lists only the epic's selected types, and names the filter on the menu", () => {
    holder.records = [
      artifactRecord("a-1", "Alpha spec", "spec", null),
      artifactRecord("a-2", "Bravo ticket", "ticket", 0),
    ];
    seedArtifacts([
      { id: "a-1", kind: "spec", status: null, updatedAt: 1 },
      { id: "a-2", kind: "ticket", status: 0, updatedAt: 2 },
    ]);
    const view = render(<SwitcherArtifactsList {...PROPS} />);
    expect(renderedArtifactNames()).toEqual(["Bravo ticket", "Alpha spec"]);

    useLeftPanelStore.getState().toggleArtifactKind(EPIC_ID, "ticket");
    view.rerender(<SwitcherArtifactsList {...PROPS} />);

    expect(renderedArtifactNames()).toEqual(["Bravo ticket"]);
    expect(
      screen.getByRole("button", {
        name: "Filter artifacts, 1 filter active",
      }),
    ).toBeDefined();
  });
});

describe("switcher Artifacts search", () => {
  const SEEDED = [
    { id: "a-1", kind: "spec", status: null, updatedAt: 1 },
    { id: "a-2", kind: "ticket", status: 0, updatedAt: 2 },
  ];

  function seedTwoArtifacts(): void {
    holder.records = [
      artifactRecord("a-1", "Alpha spec", "spec", null),
      artifactRecord("a-2", "Bravo ticket", "ticket", 0),
    ];
    seedArtifacts(SEEDED);
  }

  // Built from a FIXED base, never from `holder.search`: these cases set one
  // state after another, and inheriting the previous one would leave an earlier
  // flag set - an "error" case still rendering the unsupported branch.
  /**
   * A hit as the host actually returns one. The fields beyond `artifactId` are
   * what the ranking and snippet rendering read; a stub with only the id would
   * typecheck nowhere and would quietly stop representing the producer.
   */
  function hit(artifactId: string, title: string, kind: "spec" | "ticket") {
    return {
      artifactId,
      kind,
      title,
      status: null,
      relativePath: `${artifactId}.md`,
      breadcrumb: [],
      sources: ["title" as const],
      score: 1,
      snippets: [],
    };
  }

  function searchState(
    overrides: Partial<ArtifactSearchResults>,
  ): ArtifactSearchResults {
    return { ...INACTIVE_SEARCH, searchActive: true, ...overrides };
  }

  it("offers the field only on an epic that has artifacts to match", () => {
    render(<SwitcherArtifactsList {...PROPS} />);
    // Emptiness, not size: an epic with nothing to match gets no dead control.
    expect(
      screen.queryByRole("textbox", { name: "Search artifacts" }),
    ).toBeNull();

    cleanup();
    seedTwoArtifacts();
    render(<SwitcherArtifactsList {...PROPS} />);
    expect(
      screen.getByRole("textbox", { name: "Search artifacts" }),
    ).toBeDefined();
  });

  it("renders the host's hits as rows, in the order it ranked them", () => {
    seedTwoArtifacts();
    // Reverse of the list's own sort, so the assertion can only pass if the
    // HOST's ranking is what renders.
    holder.search = searchState({
      results: [
        hit("a-1", "Alpha spec", "spec"),
        hit("a-2", "Bravo ticket", "ticket"),
      ],
      response: { results: [], outcome: "ready", truncated: false },
    });
    render(<SwitcherArtifactsList {...PROPS} />);
    expect(renderedArtifactNames()).toEqual(["Alpha spec", "Bravo ticket"]);
  });

  it("drops a hit the projection cannot resolve, so every row opens", () => {
    seedTwoArtifacts();
    holder.search = searchState({
      results: [hit("a-1", "Alpha spec", "spec"), hit("gone", "Gone", "spec")],
      response: { results: [], outcome: "ready", truncated: false },
    });
    render(<SwitcherArtifactsList {...PROPS} />);
    expect(renderedArtifactNames()).toEqual(["Alpha spec"]);
  });

  it("shows the supported types alongside an empty partial search", () => {
    seedTwoArtifacts();
    holder.search = searchState({
      scopeNotice: "Searching only Ticket on this computer.",
      response: { results: [], outcome: "ready", truncated: false },
    });
    render(<SwitcherArtifactsList {...PROPS} />);
    const notice = screen.getByText("Searching only Ticket on this computer.");
    expect(notice.closest(".sr-only")).toBeNull();
    expect(notice.textContent).toContain("No artifacts match your search.");
  });

  it("tells an unsupported host apart from a failure and from no matches", () => {
    seedTwoArtifacts();

    holder.search = searchState({ isUnsupported: true });
    const view = render(<SwitcherArtifactsList {...PROPS} />);
    expect(
      screen.getByText("Search isn't available on this host."),
    ).toBeDefined();

    holder.search = searchState({ isError: true });
    view.rerender(<SwitcherArtifactsList {...PROPS} />);
    // Twice on purpose: once in the live region for a screen reader, once
    // visibly. A failure a sighted user can see and a blind one cannot is
    // the reason the status line exists.
    expect(screen.getAllByText("Artifact search failed.")).toHaveLength(2);
    expect(screen.getByRole("button", { name: "Retry" })).toBeDefined();

    holder.search = searchState({
      response: {
        results: [],
        outcome: "mirror-unavailable",
        truncated: false,
      },
    });
    view.rerender(<SwitcherArtifactsList {...PROPS} />);
    expect(
      screen.getAllByText("Artifact search isn't ready yet."),
    ).toHaveLength(2);

    holder.search = searchState({
      response: { results: [], outcome: "ready", truncated: false },
    });
    view.rerender(<SwitcherArtifactsList {...PROPS} />);
    expect(screen.getAllByText("No artifacts match your search.")).toHaveLength(
      2,
    );
  });
});
