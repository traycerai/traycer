import {
  act,
  cleanup,
  fireEvent,
  render as rtlRender,
  screen,
  type RenderResult,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactElement, ReactNode } from "react";
import { SwitcherArtifactsList } from "@/components/epic-canvas/mobile/switcher-artifacts-list";
import { STATUS_DOT_CLASSES } from "@/components/epic-canvas/sidebar/epic-sidebar-tree-shared";
import type { ArtifactSearchResults } from "@/components/epic-canvas/sidebar/use-artifact-search-results";
import { EpicSessionContext } from "@/lib/registries/epic-session-registry";
import {
  answeringWorkspaceContext,
  createLaneSessionDriver,
  emptyWorkspaceContext,
  laneTask,
} from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import {
  openStoreForTest,
  type OpenedStoreForTest,
} from "@/stores/epics/open-epic/test-support/open-store-for-test";

/**
 * The artifacts list windows its rows by the scroller's measured height, which
 * jsdom reports as 0 - no rows at all. The height is reported from here
 * instead: tall enough for every row by default, and set short by the case
 * that asserts the windowing itself.
 */
const viewport = vi.hoisted(() => ({ height: 10_000 }));
const exportHook = vi.hoisted(() =>
  vi.fn(() => ({ mutate: vi.fn(), isPending: false })),
);
vi.mock("@tanstack/react-virtual", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@tanstack/react-virtual")>();
  return {
    ...actual,
    useVirtualizer: (options: Parameters<typeof actual.useVirtualizer>[0]) =>
      actual.useVirtualizer({
        ...options,
        observeElementRect: (_instance, onRect) => {
          onRect({ width: 400, height: viewport.height });
          return () => undefined;
        },
        // jsdom lays nothing out, so a drawn row would measure 0px tall and
        // every row would collapse onto the first; a row measures its estimate.
        measureElement: (element, _entry, instance) =>
          instance.options.estimateSize(
            Number(element.getAttribute("data-index")),
          ),
      }),
  };
});

interface FixtureRecord {
  readonly id: string;
  readonly parentId: string | null;
  readonly name: string;
  readonly type: string;
  readonly status: number | null;
  readonly hostId: string;
}
/**
 * The whole ref, not just its `type`. The ref's `hostId` is what the opened
 * tile BINDS TO for life, so it is the field most worth asserting - and a
 * fixture that dropped it is why a wrong-host ref went unnoticed here.
 */
interface ActivateRef {
  readonly id: string;
  readonly type: string;
  readonly hostId: string;
}
interface ActivateCall {
  readonly id: string;
  readonly ref: ActivateRef;
}
interface Holder {
  records: ReadonlyArray<FixtureRecord>;
  activeId: string | null;
  role: "owner" | "viewer";
  activateCalls: ActivateCall[];
  workingAgentIds: ReadonlySet<string>;
  activityTiers: ReadonlyMap<string, "turn" | "background">;
  /** What `useEpicNodeHostId` answers - the row's OWN owner host. */
  ownerHostIdByNodeId: Record<string, string>;
  search: ArtifactSearchResults;
}

const holder = vi.hoisted((): Holder => ({
  records: [],
  activeId: null,
  role: "owner",
  activateCalls: [],
  workingAgentIds: new Set<string>(),
  activityTiers: new Map<string, "turn" | "background">(),
  ownerHostIdByNodeId: {},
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

vi.mock("@/lib/epic-selectors", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/epic-selectors")>();
  return {
    ...actual,
    // The row menu reads the artifact's kind to decide whether it offers export.
    // Answer from the real projection this suite already renders inside.
    useArtifactById: actual.useArtifactById,
    useEpicArtifactRecords: () => holder.records,
    useEpicActiveAgentIds: () => holder.workingAgentIds,
    useEpicAgentActivityTiers: () => holder.activityTiers,
    // Read by the archive rule the Show facet brings with it.
    useEpicArchivedNodeIds: (): ReadonlyArray<string> => [],
    useEpicPermissionRole: () => holder.role,
    // The chat projection's OWN host. Deliberately distinct from the `hostId` on
    // the records above, which is the serving computer for chat rows.
    useEpicNodeHostId: (nodeId: string) =>
      holder.ownerHostIdByNodeId[nodeId] ?? null,
    // The lists sort by tree-node recency; expose nodes for the fixtures so the
    // real epic-sort comparator resolves every id.
    useEpicTreeIndex: () => {
      const childrenByParent = new Map<string, string[]>();
      const roots: string[] = [];
      holder.records.forEach((record) => {
        if (record.parentId === null) {
          roots.push(record.id);
        } else {
          const siblings = childrenByParent.get(record.parentId) ?? [];
          siblings.push(record.id);
          childrenByParent.set(record.parentId, siblings);
        }
      });
      return {
        rootIds: roots,
        childrenByParent: Object.fromEntries(childrenByParent),
        nodeById: Object.fromEntries(
          holder.records.map((record, index) => [
            record.id,
            {
              id: record.id,
              parentId: record.parentId,
              title: record.name,
              type: record.type,
              status: record.status,
              createdAt: index,
              updatedAt: index,
            },
          ]),
        ),
      };
    },
  };
});
// The archive rule asks which tiles are open, so an archived-but-open row is
// never hidden. Partial mock: everything else in the canvas store stays real.
vi.mock("@/stores/epics/canvas/store", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useOpenTileContentIds: () => new Set<string>(),
}));
vi.mock("@/stores/epics/canvas/canvas-selectors", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/stores/epics/canvas/canvas-selectors")
  >()),
  useIsActiveEpicArtifact: (_tabId: string, id: string) =>
    holder.activeId === id,
  findOpenArtifactInTab: () => null,
}));
// The artifact search RPC needs a QueryClient this suite has no reason to
// provide; the request logic is covered where it lives. Keep the real status
// message so any surface wording stays under test.
//
// `useEpicStore` is deliberately NOT mocked: this suite now renders inside a
// real `EpicSessionContext`, so the artifact map used by search availability is
// the genuine projection. Stubbing it here would answer a question the harness
// already answers, and answer it differently.
vi.mock(
  "@/components/epic-canvas/sidebar/use-artifact-search-results",
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    useArtifactSearchResults: () => holder.search,
  }),
);
vi.mock("@/components/epic-canvas/mobile/use-switcher-activate", () => ({
  // The row hands over the REF alone; the content id it names is the ref's own
  // `id`, which is also what the canvas dedups against.
  useSwitcherActivate: () => (buildRef: () => ActivateRef) => {
    const ref = buildRef();
    holder.activateCalls.push({ id: ref.id, ref });
  },
}));
vi.mock("@/lib/host", () => ({
  useHostClient: () => null,
  // `useSwitcherRename` now resolves its terminal-rename client through
  // `useEpicRecordMutationClient`, which reads this - a whole-module mock
  // with only `useHostClient` left it `undefined` here, crashing every row
  // menu that mounts `useSwitcherRename`.
  useHostBinding: () => null,
}));
vi.mock("@/hooks/host/use-addressable-host-id", () => ({
  useAddressableHostId: () => "host-A",
}));
// Keep the row menu's mutation + focus hooks inert so it mounts without a
// QueryClient / host client (the menu's editor gating is what we assert).
vi.mock("@/hooks/epic/use-epic-chat-mutations", () => ({
  useEpicArchiveChat: () => ({ mutate: vi.fn(), isPending: false }),
  useEpicRenameChat: () => ({ mutate: vi.fn(), isPending: false }),
  useEpicDeleteChat: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock("@/hooks/epic/use-epic-node-mutations", () => ({
  useEpicDeleteArtifact: () => ({ mutate: vi.fn(), isPending: false }),
  useEpicRenameArtifact: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock("@/hooks/pr/use-owner-pr-references", () => ({
  useOwnerListPrReferences: () => ({
    references: [],
    isPending: false,
    error: false,
    sendRefresh: () => {},
  }),
}));
vi.mock("@/hooks/epic/use-epic-export-artifacts-mutation", () => ({
  useEpicExportArtifacts: exportHook,
}));
vi.mock("@/hooks/terminal/use-terminal-rename-for-mutation", () => ({
  useTerminalRenameFor: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock("@/hooks/terminal/use-terminal-kill-for-mutation", () => ({
  useTerminalKillFor: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock("@/hooks/epic/use-epic-session-host-client", () => ({
  useEpicSessionHostClient: () => null,
}));
vi.mock("@/hooks/epic/use-epic-nested-focus-navigation", () => ({
  useEpicNestedFocusNavigation: () => vi.fn(),
}));
vi.mock("@/hooks/epic/use-epic-session-host-id", () => ({
  useEpicSessionHostId: () => "host-A",
}));
// Each category list renders its own create row/menu (Terminals: New terminal, Artifacts: a "+" kind menu); stub both to
// markers so their own wiring (composer mode, the terminal picker dialog, the
// artifact-kind dropdown) doesn't need to mount here - this file exercises
// each list's editor gating and row positioning in isolation.
vi.mock(
  "@/components/epic-canvas/mobile/switcher-create-actions",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/components/epic-canvas/mobile/switcher-create-actions")
    >()),
    SwitcherNewTerminalRow: () => (
      <button type="button" data-testid="switcher-new-terminal" />
    ),
    SwitcherNewArtifactMenu: () => (
      <button type="button" data-testid="new-artifact-action" />
    ),
  }),
);

const PROPS = { epicId: "epic-1", tabId: "tab-1", onClose: () => {} };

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

function artifactFixture(
  id: string,
  parentId: string | null,
  name: string,
  type: string,
): FixtureRecord {
  return { id, parentId, name, type, status: null, hostId: "host-A" };
}

/**
 * Each rendered artifact row as `[id, depth]`, in DOM order - the two halves of
 * "this list draws a tree". Depth is read off the row's own marker rather than
 * measured: a pixel assertion would pass for any indent scale, including one
 * that had drifted away from the sidebar's.
 */
function renderedArtifactNesting(): ReadonlyArray<readonly [string, string]> {
  return screen
    .queryAllByTestId(/^switcher-artifact-node-/)
    .map((node) => [
      (node.getAttribute("data-testid") ?? "").replace(
        "switcher-artifact-node-",
        "",
      ),
      node.getAttribute("data-depth") ?? "",
    ]);
}

/**
 * `SwitcherRowActions` (each row's "…" menu) calls `useSwitcherRename`, which
 * now reads a real session handle for the optimistic overlay
 * (`beginRenameMutation` / `retirePendingMutation`) rather than firing bare
 * RPCs - so every render in this suite needs `<EpicSessionContext.Provider>`
 * around it, not just the tests that exercise a rename. No test here commits
 * an edit through the menu, so an empty task is enough for the session to
 * mount without throwing.
 */
function newSessionHandle(): OpenedStoreForTest {
  const driver = createLaneSessionDriver({
    onLanesOpened: null,
    unaries: answeringWorkspaceContext(
      emptyWorkspaceContext({
        epicId: "epic-1",
        title: "Epic test",
        permissionRole: "editor",
      }),
    ),
  });
  const handle = openStoreForTest({
    epicId: "epic-1",
    userId: null,
    factories: driver.factories,
    // Explicit: `null` means this suite never writes, so a write in
    // one that said so fails rather than resolving quietly.
    writeCommand: null,
  });
  driver.serve(laneTask({ title: "Epic test", permissionRole: "editor" }));
  return handle;
}

let sessionHandle: OpenedStoreForTest;
let queryClient: QueryClient;

function SessionWrapper(props: { readonly children: ReactNode }): ReactElement {
  return (
    <QueryClientProvider client={queryClient}>
      <EpicSessionContext.Provider value={sessionHandle}>
        {props.children}
      </EpicSessionContext.Provider>
    </QueryClientProvider>
  );
}

/**
 * The one shared fix: every render in this file goes through the provider.
 * Uses RTL's `wrapper` option (not a hand-nested element) specifically so it
 * survives `view.rerender(...)` below - a bare nested element would have the
 * wrapper swapped OUT the moment a test re-renders with an unwrapped element,
 * since `rerender` diffs against whatever the root element WAS.
 */
function render(ui: ReactElement): RenderResult {
  return rtlRender(ui, { wrapper: SessionWrapper });
}

const defaultMatchMedia = window.matchMedia;

function stubCoarsePointer(coarse: boolean): void {
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    writable: true,
    value: (query: string) => ({
      matches: coarse && query === "(pointer: coarse)",
      media: query,
      onchange: null,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      addListener: () => undefined,
      removeListener: () => undefined,
      dispatchEvent: () => false,
    }),
  });
}

function menuLabels(): ReadonlyArray<string> {
  return screen.getAllByRole("menuitem").map((item) => item.textContent);
}

function fireContextMenu(
  target: Element,
  pointerType: "touch" | "mouse" | undefined,
): boolean {
  const event = new MouseEvent("contextmenu", {
    bubbles: true,
    cancelable: true,
  });
  if (pointerType !== undefined) {
    Object.defineProperty(event, "pointerType", { value: pointerType });
  }
  return fireEvent(target, event);
}

async function holdRow(id: string): Promise<void> {
  fireEvent.pointerDown(screen.getByTestId(`switcher-artifact-row-${id}`), {
    pointerType: "touch",
    isPrimary: true,
    button: 0,
  });
  await act(() => vi.advanceTimersByTime(700));
}

beforeEach(() => {
  holder.records = [];
  holder.activeId = null;
  holder.role = "owner";
  holder.activateCalls = [];
  holder.workingAgentIds = new Set<string>();
  holder.activityTiers = new Map<string, "turn" | "background">();
  holder.ownerHostIdByNodeId = {};
  // Reset with the rest: a case that activates search would otherwise leave
  // every later case rendering the results surface instead of the browse list.
  holder.search = INACTIVE_SEARCH;
  viewport.height = 10_000;
  sessionHandle = newSessionHandle();
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  window.matchMedia = defaultMatchMedia;
  queryClient.clear();
  sessionHandle.dispose();
  document.documentElement.style.fontSize = "";
});

describe("<SwitcherArtifactsList />", () => {
  it("renders artifact rows with a status dot for a ticket", () => {
    holder.records = [
      {
        id: "chat-1",
        parentId: null,
        name: "Alpha",
        type: "chat",
        status: null,
        hostId: "host-A",
      },
      {
        id: "tk-1",
        parentId: null,
        name: "Ticket One",
        type: "ticket",
        status: 1,
        hostId: "host-A",
      },
    ];
    render(<SwitcherArtifactsList {...PROPS} />);
    // Chats are excluded from the artifacts list.
    expect(screen.queryByTestId("switcher-artifact-row-chat-1")).toBeNull();
    const row = screen.getByTestId("switcher-artifact-row-tk-1");
    expect(row.textContent).toContain("Ticket One");
    // The status dot is a decorative (`aria-hidden`) touch-surface affordance
    // with no title/aria-label - status color is the only signal, mirroring
    // the desktop `STATUS_DOT_CLASSES` palette.
    const statusDot = row.querySelector(".rounded-full");
    expect(statusDot).not.toBeNull();
    expect(statusDot?.className).toContain(STATUS_DOT_CLASSES[1]);
  });

  it("nests a child artifact under its parent", () => {
    // Seeded youngest-first, so the epic's default recency sort would list
    // these in exactly the reverse order. Nesting has to regroup them for the
    // assertion to hold - which is the claim.
    holder.records = [
      artifactFixture("st-1", null, "Story", "story"),
      artifactFixture("tk-2", "st-1", "Ticket", "ticket"),
      artifactFixture("sp-3", "tk-2", "Spec", "spec"),
    ];
    render(<SwitcherArtifactsList {...PROPS} />);
    expect(renderedArtifactNesting()).toEqual([
      ["st-1", "0"],
      ["tk-2", "1"],
      ["sp-3", "2"],
    ]);
  });

  it("exposes the nesting to assistive technology, not just to the eye", () => {
    // Indentation is a sighted cue only. Without the tree roles a screen
    // reader is handed a flat run of buttons and told nothing about what
    // contains what - so the structure is asserted through the roles the
    // desktop artifact tree also carries, with level coming from the nesting.
    holder.records = [
      artifactFixture("st-1", null, "Story", "story"),
      artifactFixture("tk-2", "st-1", "Ticket", "ticket"),
      artifactFixture("sp-3", "tk-2", "Spec", "spec"),
    ];
    holder.activeId = "tk-2";
    render(<SwitcherArtifactsList {...PROPS} />);

    const tree = screen.getByRole("tree", { name: "Task artifacts tree" });
    const items = screen.getAllByRole("treeitem");
    expect(items).toHaveLength(3);
    // The rows are windowed, so they are siblings under the tree and each
    // says its own place: level, and position within its parent's children.
    expect(items.every((item) => tree.contains(item))).toBe(true);
    expect(
      items.map((i) => [
        i.getAttribute("aria-level"),
        i.getAttribute("aria-posinset"),
        i.getAttribute("aria-setsize"),
      ]),
    ).toEqual([
      ["1", "1", "1"],
      ["2", "1", "1"],
      ["3", "1", "1"],
    ]);
    // The open tile is the selected item, and only it.
    expect(items.map((i) => i.getAttribute("aria-selected"))).toEqual([
      "false",
      "true",
      "false",
    ]);
    // Branches carry their expansion state; the leaf carries none, because an
    // absent `aria-expanded` is what tells a screen reader it IS a leaf. A
    // `false` here would announce the leaf as a collapsed branch hiding rows.
    expect(items.map((i) => i.getAttribute("aria-expanded"))).toEqual([
      "true",
      "true",
      null,
    ]);
  });

  it("mounts only the rows in and around the viewport, and the rows under it as it scrolls", () => {
    // A big task has hundreds of artifacts; drawing every row is what made the
    // category take seconds to open on an iPad. Two rows' worth of viewport.
    // Seeded youngest-first, so the epic's default recency sort lists tk-299
    // at the top and tk-0 at the bottom.
    viewport.height = 100;
    holder.records = Array.from({ length: 300 }, (_, index) =>
      artifactFixture(`tk-${index}`, null, `Ticket ${index}`, "ticket"),
    );
    render(<SwitcherArtifactsList {...PROPS} />);
    const drawn = screen.queryAllByTestId(/^switcher-artifact-row-/);
    expect(drawn.length).toBeGreaterThan(2);
    expect(drawn.length).toBeLessThan(40);
    expect(screen.getByTestId("switcher-artifact-row-tk-299")).toBeDefined();
    expect(screen.queryByTestId("switcher-artifact-row-tk-0")).toBeNull();

    const tree = screen.getByRole("tree", { name: "Task artifacts tree" });
    tree.scrollTop = 300 * 46;
    fireEvent.scroll(tree);
    expect(screen.getByTestId("switcher-artifact-row-tk-0")).toBeDefined();
    expect(screen.queryByTestId("switcher-artifact-row-tk-299")).toBeNull();
  });

  it("places rows by the person's UI font size, not a fixed pixel height", () => {
    // The UI font size setting is applied as the root font size, and a row's
    // `min-h-11` grows with it; a window placing rows 46px apart at 20px
    // would overlap every row with the next.
    document.documentElement.style.fontSize = "20px";
    holder.records = [
      artifactFixture("tk-1", null, "Ticket 1", "ticket"),
      artifactFixture("tk-2", null, "Ticket 2", "ticket"),
    ];
    render(<SwitcherArtifactsList {...PROPS} />);
    const items = screen.getAllByRole("treeitem");
    // 2.75rem row + 0.125rem gap at 20px.
    expect(items.map((item) => item.style.transform)).toEqual([
      "translateY(0px)",
      "translateY(57.5px)",
    ]);
  });

  it("gives ranked search hits no tree roles", () => {
    holder.records = [
      artifactFixture("st-1", null, "Story", "story"),
      artifactFixture("tk-2", "st-1", "Ticket", "ticket"),
    ];
    holder.search = {
      ...INACTIVE_SEARCH,
      searchActive: true,
      results: [
        {
          artifactId: "tk-2",
          kind: "ticket",
          title: "Ticket",
          status: null,
          relativePath: "tk-2.md",
          breadcrumb: [],
          sources: ["title"],
          score: 1,
          snippets: [],
        },
      ],
      response: { results: [], outcome: "ready", truncated: false },
    };
    render(<SwitcherArtifactsList {...PROPS} />);
    expect(screen.queryByRole("tree")).toBeNull();
    expect(screen.queryAllByRole("treeitem")).toHaveLength(0);
    expect(screen.getByTestId("switcher-artifact-row-tk-2")).toBeDefined();
  });

  it("offers a computer, not a line about the host, when the search needs one", () => {
    holder.records = [artifactFixture("tk-1", null, "Ticket", "ticket")];
    holder.search = {
      ...INACTIVE_SEARCH,
      searchActive: true,
      computerNeeded: true,
    };
    render(<SwitcherArtifactsList {...PROPS} />);

    const state = screen.getByTestId(
      "switcher-artifacts-search-computer-needed",
    );
    expect(state.textContent).toBe("Connect a computer");
    expect(screen.queryByText(/isn.t available on this host/i)).toBeNull();
  });

  it("lists an artifact whose parent this category excludes as a root", () => {
    // An artifact parented to a chat. The chat is not an artifact row, so
    // there is nothing on screen to indent under - and hiding the ticket to
    // preserve the tree would lose a row the user owns.
    holder.records = [
      artifactFixture("chat-1", null, "Agent", "chat"),
      artifactFixture("tk-1", "chat-1", "Ticket under agent", "ticket"),
      artifactFixture("tk-2", "tk-1", "Nested under that", "ticket"),
    ];
    render(<SwitcherArtifactsList {...PROPS} />);
    expect(screen.queryByTestId("switcher-artifact-node-chat-1")).toBeNull();
    expect(renderedArtifactNesting()).toEqual([
      ["tk-1", "0"],
      ["tk-2", "1"],
    ]);
  });

  it("keeps ranked search hits flat", () => {
    holder.records = [
      artifactFixture("st-1", null, "Story", "story"),
      artifactFixture("tk-2", "st-1", "Ticket", "ticket"),
    ];
    holder.search = {
      ...INACTIVE_SEARCH,
      searchActive: true,
      results: [
        {
          artifactId: "tk-2",
          kind: "ticket",
          title: "Ticket",
          status: null,
          relativePath: "tk-2.md",
          breadcrumb: [],
          sources: ["title"],
          score: 1,
          snippets: [],
        },
        {
          artifactId: "st-1",
          kind: "story",
          title: "Story",
          status: null,
          relativePath: "st-1.md",
          breadcrumb: [],
          sources: ["title"],
          score: 0.5,
          snippets: [],
        },
      ],
      response: { results: [], outcome: "ready", truncated: false },
    };
    render(<SwitcherArtifactsList {...PROPS} />);
    // The host's ranking, un-indented: `tk-2` is `st-1`'s child in the tree and
    // is still drawn above it at depth 0, because a ranking is not a tree.
    expect(renderedArtifactNesting()).toEqual([
      ["tk-2", "0"],
      ["st-1", "0"],
    ]);
  });

  it("opens the same ordered menu from a touch hold on ordinary, nested, and searched rows", async () => {
    vi.useFakeTimers();
    holder.records = [
      artifactFixture("st-1", null, "Story", "story"),
      artifactFixture("tk-2", "st-1", "Ticket", "ticket"),
    ];
    stubCoarsePointer(false);
    render(<SwitcherArtifactsList {...PROPS} />);
    fireEvent.pointerDown(screen.getByTestId("switcher-more-st-1"), {
      button: 0,
    });
    const mouseEntries = menuLabels();
    expect(mouseEntries).toEqual(["Rename", "Delete"]);
    cleanup();

    stubCoarsePointer(true);
    render(<SwitcherArtifactsList {...PROPS} />);
    await holdRow("st-1");
    expect(menuLabels()).toEqual(mouseEntries);
    cleanup();

    render(<SwitcherArtifactsList {...PROPS} />);
    await holdRow("tk-2");
    expect(menuLabels()).toEqual(mouseEntries);
    cleanup();

    holder.search = {
      ...INACTIVE_SEARCH,
      searchActive: true,
      results: [
        {
          artifactId: "tk-2",
          kind: "ticket",
          title: "Ticket",
          status: null,
          relativePath: "tk-2.md",
          breadcrumb: [],
          sources: ["title"],
          score: 1,
          snippets: [],
        },
      ],
      response: { results: [], outcome: "ready", truncated: false },
    };
    render(<SwitcherArtifactsList {...PROPS} />);
    await holdRow("tk-2");
    expect(menuLabels()).toEqual(mouseEntries);
  });

  it("consumes the click after a touch hold, while allowing the next tap and keyboard click", async () => {
    vi.useFakeTimers();
    stubCoarsePointer(true);
    holder.records = [artifactFixture("tk-1", null, "Ticket", "ticket")];
    render(<SwitcherArtifactsList {...PROPS} />);

    await holdRow("tk-1");
    const row = screen.getByTestId("switcher-artifact-row-tk-1");
    fireEvent.click(row, { detail: 1 });
    expect(holder.activateCalls).toHaveLength(0);
    fireEvent.click(row, { detail: 1 });
    expect(holder.activateCalls.map((call) => call.id)).toEqual(["tk-1"]);
    cleanup();

    holder.activateCalls = [];
    render(<SwitcherArtifactsList {...PROPS} />);
    await holdRow("tk-1");
    fireEvent.click(screen.getByTestId("switcher-artifact-row-tk-1"), {
      detail: 0,
    });
    expect(holder.activateCalls.map((call) => call.id)).toEqual(["tk-1"]);
  });

  it("abandons short, moved, and cancelled holds and ignores mouse presses", async () => {
    vi.useFakeTimers();
    stubCoarsePointer(true);
    holder.records = [artifactFixture("tk-1", null, "Ticket", "ticket")];
    render(<SwitcherArtifactsList {...PROPS} />);
    const row = screen.getByTestId("switcher-artifact-row-tk-1");

    fireEvent.pointerDown(row, {
      pointerType: "touch",
      isPrimary: true,
      button: 0,
    });
    await act(() => vi.advanceTimersByTime(699));
    fireEvent.pointerUp(row, { pointerType: "touch" });
    await act(() => vi.advanceTimersByTime(1));
    expect(screen.queryByRole("menu")).toBeNull();

    fireEvent.pointerDown(row, {
      pointerType: "touch",
      isPrimary: true,
      button: 0,
    });
    act(() => {
      fireEvent.pointerMove(row, { pointerType: "touch", clientX: 8 });
    });
    await act(() => vi.advanceTimersByTime(700));
    expect(screen.queryByRole("menu")).toBeNull();

    fireEvent.pointerDown(row, {
      pointerType: "touch",
      isPrimary: true,
      button: 0,
    });
    fireEvent.pointerCancel(row, { pointerType: "touch" });
    await act(() => vi.advanceTimersByTime(700));
    expect(screen.queryByRole("menu")).toBeNull();

    fireEvent.pointerDown(row, { pointerType: "mouse", button: 0 });
    await act(() => vi.advanceTimersByTime(700));
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("prevents a touch context menu without opening the artifact menu", () => {
    stubCoarsePointer(true);
    holder.records = [artifactFixture("tk-1", null, "Ticket", "ticket")];
    render(<SwitcherArtifactsList {...PROPS} />);
    const prevented = fireContextMenu(
      screen.getByTestId("switcher-artifact-row-tk-1"),
      "touch",
    );
    expect(prevented).toBe(false);
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("opens the menu for a keyboard context menu", () => {
    stubCoarsePointer(true);
    holder.records = [artifactFixture("tk-1", null, "Ticket", "ticket")];
    render(<SwitcherArtifactsList {...PROPS} />);
    const prevented = fireContextMenu(
      screen.getByTestId("switcher-artifact-row-tk-1"),
      undefined,
    );
    expect(prevented).toBe(false);
    expect(menuLabels()).toEqual(["Rename", "Delete"]);
  });

  it("opens the menu for a mouse context menu", () => {
    stubCoarsePointer(true);
    holder.records = [artifactFixture("tk-1", null, "Ticket", "ticket")];
    render(<SwitcherArtifactsList {...PROPS} />);
    const prevented = fireContextMenu(
      screen.getByTestId("switcher-artifact-row-tk-1"),
      "mouse",
    );
    expect(prevented).toBe(false);
    expect(menuLabels()).toEqual(["Rename", "Delete"]);
  });

  it("ignores a touch context menu after a moved hold", async () => {
    vi.useFakeTimers();
    stubCoarsePointer(true);
    holder.records = [artifactFixture("tk-1", null, "Ticket", "ticket")];
    render(<SwitcherArtifactsList {...PROPS} />);
    const row = screen.getByTestId("switcher-artifact-row-tk-1");
    fireEvent.pointerDown(row, {
      pointerType: "touch",
      isPrimary: true,
      button: 0,
    });
    await act(() => vi.advanceTimersByTime(200));
    act(() => {
      fireEvent.pointerMove(row, { pointerType: "touch", clientX: 10 });
    });
    await act(() => vi.advanceTimersByTime(300));
    const prevented = fireContextMenu(row, "touch");
    await act(() => vi.advanceTimersByTime(500));
    expect(prevented).toBe(false);
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("cancels a hold when a second finger lands on another row or outside the list", async () => {
    vi.useFakeTimers();
    stubCoarsePointer(true);
    holder.records = [
      artifactFixture("tk-1", null, "Ticket One", "ticket"),
      artifactFixture("tk-2", null, "Ticket Two", "ticket"),
    ];
    render(<SwitcherArtifactsList {...PROPS} />);

    fireEvent.pointerDown(screen.getByTestId("switcher-artifact-row-tk-1"), {
      pointerType: "touch",
      pointerId: 1,
      isPrimary: true,
      button: 0,
    });
    fireEvent.pointerDown(screen.getByTestId("switcher-artifact-row-tk-2"), {
      pointerType: "touch",
      pointerId: 2,
      isPrimary: false,
      button: 0,
    });
    await act(() => vi.advanceTimersByTime(1_000));
    expect(screen.queryByRole("menu")).toBeNull();
    cleanup();

    render(<SwitcherArtifactsList {...PROPS} />);
    fireEvent.pointerDown(screen.getByTestId("switcher-artifact-row-tk-1"), {
      pointerType: "touch",
      pointerId: 3,
      isPrimary: true,
      button: 0,
    });
    fireEvent.pointerDown(document.body, {
      pointerType: "touch",
      pointerId: 4,
      isPrimary: false,
      button: 0,
    });
    await act(() => vi.advanceTimersByTime(1_000));
    expect(screen.queryByRole("menu")).toBeNull();
    cleanup();

    render(<SwitcherArtifactsList {...PROPS} />);
    await holdRow("tk-1");
    expect(screen.getAllByRole("menu")).toHaveLength(1);
  });

  it("opens from an assistive click before first mount and after Escape closes the menu", () => {
    stubCoarsePointer(true);
    holder.records = [artifactFixture("tk-1", null, "Ticket", "ticket")];
    render(<SwitcherArtifactsList {...PROPS} />);
    fireEvent.click(screen.getByTestId("switcher-more-tk-1"), { detail: 0 });
    expect(menuLabels()).toEqual(["Rename", "Delete"]);

    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("menu")).toBeNull();
    fireEvent.click(screen.getByTestId("switcher-more-tk-1"), { detail: 0 });
    expect(menuLabels()).toEqual(["Rename", "Delete"]);
  });

  it("does not mount artifact menu hooks until a touch hold opens the menu", async () => {
    vi.useFakeTimers();
    stubCoarsePointer(true);
    holder.records = [artifactFixture("tk-1", null, "Ticket", "ticket")];
    exportHook.mockClear();
    render(<SwitcherArtifactsList {...PROPS} />);
    expect(exportHook).not.toHaveBeenCalled();
    expect(screen.queryByRole("menu")).toBeNull();

    await holdRow("tk-1");

    expect(exportHook).toHaveBeenCalled();
    expect(screen.getByRole("menu")).toBeDefined();
  });

  it("keeps a keyboard button without an icon on touch and preserves the mouse-only affordance", async () => {
    vi.useFakeTimers();
    stubCoarsePointer(true);
    holder.records = [artifactFixture("tk-1", null, "Ticket", "ticket")];
    render(<SwitcherArtifactsList {...PROPS} />);
    const touchTrigger = screen.getByRole("button", {
      name: "Actions for Ticket",
    });
    expect(touchTrigger.querySelector("svg")).toBeNull();
    expect(touchTrigger.className).toContain("w-px");
    fireEvent.keyDown(touchTrigger, { key: "Enter" });
    expect(menuLabels()[0]).toBe("Rename");
    expect(document.activeElement).toBe(screen.getAllByRole("menuitem")[0]);
    cleanup();

    stubCoarsePointer(false);
    render(<SwitcherArtifactsList {...PROPS} />);
    const mouseTrigger = screen.getByRole("button", {
      name: "Actions for Ticket",
    });
    expect(mouseTrigger.querySelector("svg")).not.toBeNull();
    const mouseRow = screen.getByTestId("switcher-artifact-row-tk-1");
    fireEvent.pointerDown(mouseRow, {
      pointerType: "touch",
      isPrimary: true,
      button: 0,
    });
    await act(() => vi.advanceTimersByTime(700));
    expect(screen.queryByRole("menu")).toBeNull();
    const contextMenuPrevented = fireEvent.contextMenu(mouseRow, {
      cancelable: true,
    });
    expect(contextMenuPrevented).toBe(true);
    expect(screen.queryByRole("menu")).toBeNull();
  });
});
