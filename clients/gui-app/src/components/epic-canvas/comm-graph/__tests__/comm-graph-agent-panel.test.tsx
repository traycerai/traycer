/**
 * One agent's detail panel: what it says about messages older than the ones
 * held, and how it names an agent known only by its card or one in another
 * task. The task and its stores are the real ones.
 */
vi.mock("@/lib/host", async (importOriginal) => {
  const { hostDirectory } = await import("./comm-graph-jump-world");
  return {
    ...(await importOriginal<typeof import("@/lib/host")>()),
    useHostDirectory: () => hostDirectory,
  };
});

vi.mock("@/hooks/epic/use-epic-tile-navigation", async () => {
  const { tileNavigation } = await import("./comm-graph-jump-world");
  return { useEpicTileNavigation: () => tileNavigation };
});

vi.mock(
  import("@traycer-clients/shared/host-client/host-rpc-routing"),
  async (importOriginal) => {
    const actual = await importOriginal();
    const { build } = await import("./comm-graph-jump-world");
    return {
      ...actual,
      readProcessHostRpcTierPlan: () =>
        build.pool
          ? actual.createHostRpcTierPlan(poolEntry)
          : actual.NO_POOL_HOST_RPC_TIER_PLAN,
    };
  },
);

import type { ReactNode } from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CommGraphAgentDetailPanel } from "@/components/epic-canvas/comm-graph/comm-graph-agent-detail-panel";
import { coolAllEpics } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import {
  MARK_HOST_ID,
  markCounts,
  NO_MARK,
  warmMarkTask,
  WORKER_MARK,
} from "@/components/task-bots/__tests__/chat-mark-fixture";
import { MarkTask } from "@/components/task-bots/__tests__/mark-task";
import { TooltipProvider } from "@/components/ui/tooltip";
import { WithTestQueryClient } from "@/__tests__/with-test-query-client";
import type { CommGraphEvent } from "@/lib/comm-graph/comm-graph-events";
import {
  commGraphForeignEndAmong,
  type CommGraphAgentNode,
  type CommGraphForeignEndOf,
} from "@/lib/comm-graph/comm-graph-model";
import type { CommGraphHeldFeed } from "@/lib/comm-graph/held-feed";
import {
  commGraphMessageOf,
  heldFeedOf,
} from "@/lib/comm-graph/__tests__/held-feed-fixture";
import { useCommGraphJump } from "@/components/epic-canvas/comm-graph/use-comm-graph-jump";
import { poolEntry } from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import {
  followDirectoryInRegistry,
  hostDirectory,
  localHost,
  resetJumpWorld,
  tileNavigation,
} from "./comm-graph-jump-world";
import { useCommGraphRowOpenStore } from "@/stores/epics/comm-graph-row-open-store";
import { useCommGraphTimelineStore } from "@/stores/epics/comm-graph-timeline-store";
import { commGraphCursorForEvent } from "@/lib/comm-graph/comm-graph-timeline";

const EPIC_ID = "epic-graph-agent-panel";
const NOTE = "Earlier messages are not loaded";

afterEach(() => {
  cleanup();
  coolAllEpics();
  useCommGraphRowOpenStore.setState({ openRowKeysByEpicId: {} });
  vi.restoreAllMocks();
  resetJumpWorld();
});

const AGENT: CommGraphAgentNode = {
  id: "a",
  kind: "chat",
  name: "Orchestrator",
  hostId: MARK_HOST_ID,
  parentId: null,
  harnessId: null,
  model: null,
  archived: false,
  archivedAt: null,
  createdAt: 1,
};

interface PanelInput {
  readonly agent: CommGraphAgentNode;
  readonly events: ReadonlyArray<CommGraphEvent>;
  readonly older: CommGraphHeldFeed["older"];
  /** The position the feed's rows stand at, and whether it says they are in. */
  readonly position: CommGraphHeldFeed["position"];
  readonly state: CommGraphHeldFeed["state"];
  readonly foreignEndOf: CommGraphForeignEndOf;
  /** The hook that gives the header's button what it does. */
  readonly useOpener: () => (agent: CommGraphAgentNode) => void;
}

function useNoOpener(): (agent: CommGraphAgentNode) => void {
  return () => undefined;
}

const EMPTY_PANEL: PanelInput = {
  agent: AGENT,
  events: [],
  older: "end",
  position: null,
  state: "ready",
  foreignEndOf: commGraphForeignEndAmong(new Set()),
  useOpener: useNoOpener,
};

/** Renders the panel in a warm task; the returned function draws it anew. */
function renderPanel(input: PanelInput): {
  readonly root: HTMLElement;
  readonly redraw: (next: PanelInput) => void;
} {
  const handle = warmMarkTask(EPIC_ID, MARK_HOST_ID);
  const none = (): boolean => false;
  const all = (): boolean => true;
  const nothing = (): void => undefined;
  const names: ReadonlyMap<string, string> = new Map([
    ["a", "Orchestrator"],
    ["b", "Reviewer"],
  ]);
  function Wrapper(props: { readonly children: ReactNode }): ReactNode {
    return (
      <WithTestQueryClient>
        <TooltipProvider>
          <MarkTask handle={handle}>{props.children}</MarkTask>
        </TooltipProvider>
      </WithTestQueryClient>
    );
  }
  function Panel(props: { readonly current: PanelInput }): ReactNode {
    const { current } = props;
    const openAgent = current.useOpener();
    return (
      <CommGraphAgentDetailPanel
        agent={current.agent}
        epicId={EPIC_ID}
        agentNames={names}
        foreignEndOf={current.foreignEndOf}
        held={heldFeedOf({
          older: current.older,
          position: current.position,
          state: current.state,
        })}
        events={current.events}
        initialHistoryCaughtUp
        canOpenAgentForEvent={all}
        canJump={none}
        onJump={nothing}
        canJumpToSender={none}
        onJumpToSender={nothing}
        canJumpToCreated={none}
        onJumpToCreated={nothing}
        onOpenAgentId={nothing}
        onOpenAgent={openAgent}
        onClose={nothing}
      />
    );
  }
  const panel = (current: PanelInput) => <Panel current={current} />;
  const view = render(panel(input), { wrapper: Wrapper });
  return {
    root: view.container,
    redraw: (next) => view.rerender(panel(next)),
  };
}

/** The panel's rows numbered `from` to `to`, oldest first. */
function numbered(from: number, to: number): CommGraphEvent[] {
  return Array.from({ length: to - from + 1 }, (_unused, index) =>
    commGraphMessageOf({ id: from + index }),
  );
}

function list(): HTMLElement {
  return screen.getByTestId("comm-graph-agent-panel-events");
}

function row(id: number): HTMLElement {
  return screen.getByTestId(`comm-graph-detail-row-host-a-${id}`);
}

function note(): HTMLElement | null {
  return screen.queryByTestId("comm-graph-agent-panel-older-note");
}

function drawnRowCount(): number {
  return screen.getAllByTestId(/^comm-graph-detail-row-/u).length;
}

describe("the note on messages older than the ones held", () => {
  it("stands above the oldest row", () => {
    renderPanel({ ...EMPTY_PANEL, events: numbered(1, 3), older: "more" });

    expect(note()?.textContent).toBe(NOTE);
    expect(list().firstElementChild).toBe(note());
    expect(note()?.nextElementSibling).toBe(row(1));
  });

  it("waits for the oldest row to be drawn", () => {
    renderPanel({ ...EMPTY_PANEL, events: numbered(1, 250), older: "more" });
    expect(note()).toBeNull();

    fireEvent.scroll(list());
    expect(drawnRowCount()).toBe(200);
    expect(note()).toBeNull();

    fireEvent.scroll(list());
    expect(drawnRowCount()).toBe(250);
    expect(list().firstElementChild).toBe(note());
  });

  it("is not drawn over a history held from its start", () => {
    renderPanel({ ...EMPTY_PANEL, events: numbered(1, 3) });

    expect(note()).toBeNull();
    expect(screen.queryByText(NOTE)).toBeNull();
  });

  it.each<{
    readonly older: CommGraphHeldFeed["older"];
    readonly text: string;
  }>([
    { older: "more", text: NOTE },
    {
      older: "end",
      text: "No captured activity for this agent yet. The graph records messages between agents and broker notices.",
    },
  ])("says, with no rows and older $older, $text", ({ older, text }) => {
    renderPanel({ ...EMPTY_PANEL, older });

    expect(screen.getByTestId("comm-graph-agent-panel-empty").textContent).toBe(
      text,
    );
  });
});

describe("a position whose rows have not come yet", () => {
  afterEach(() => {
    useCommGraphTimelineStore.setState({ stateByEpicId: {} });
  });

  it("opens at the newest of them once they come, though the feed still said ready", () => {
    const old: PanelInput = { ...EMPTY_PANEL, events: numbered(1, 250) };
    const { redraw } = renderPanel(old);
    const asked = commGraphCursorForEvent(commGraphMessageOf({ id: 1300 }));

    act(() => {
      useCommGraphTimelineStore.getState().jumpToCursor(EPIC_ID, asked);
    });
    redraw({ ...old });
    redraw({ ...old, state: "loading" });

    expect(drawnRowCount()).toBe(100);
    expect(row(151)).toBeDefined();

    redraw({ ...old, events: numbered(1001, 1300), position: asked });

    expect(drawnRowCount()).toBe(100);
    expect(row(1201)).toBeDefined();
    expect(row(1300)).toBeDefined();
  });
});

const LIST_HEIGHT = 400;
const ROW_HEIGHT = 20;

/**
 * jsdom has no layout: the list's children, the note among them, stand
 * `ROW_HEIGHT` tall one below the other and move with its `scrollTop`.
 */
function layOutList(): void {
  const scrollTops = new WeakMap<Element, number>();
  const isList = (element: Element): boolean =>
    element.getAttribute("data-testid") === "comm-graph-agent-panel-events";
  vi.spyOn(Element.prototype, "scrollTop", "get").mockImplementation(
    function (this: Element) {
      return scrollTops.get(this) ?? 0;
    },
  );
  vi.spyOn(Element.prototype, "scrollTop", "set").mockImplementation(function (
    this: Element,
    value: number,
  ) {
    scrollTops.set(this, value);
  });
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(
    function (this: Element) {
      const parent = this.parentElement;
      if (parent === null || !isList(parent)) {
        return DOMRect.fromRect({ height: isList(this) ? LIST_HEIGHT : 0 });
      }
      return DOMRect.fromRect({
        y:
          Array.from(parent.children).indexOf(this) * ROW_HEIGHT -
          (scrollTops.get(parent) ?? 0),
        height: ROW_HEIGHT,
      });
    },
  );
}

function placeOf(id: number): number {
  return (
    row(id).getBoundingClientRect().top - list().getBoundingClientRect().top
  );
}

describe("the reader at the very top, on the note", () => {
  beforeEach(layOutList);

  it("keeps their row when older rows come in below the note", () => {
    const shown: PanelInput = {
      ...EMPTY_PANEL,
      events: numbered(51, 100),
      older: "more",
    };
    const { redraw } = renderPanel(shown);
    list().scrollTop = 0;
    const place = placeOf(51);

    redraw({ ...shown, events: numbered(1, 100) });

    expect(drawnRowCount()).toBe(100);
    expect(list().firstElementChild).toBe(note());
    expect(placeOf(51)).toBe(place);
  });
});

describe("an agent known only by its card", () => {
  const CARD_AGENT: CommGraphAgentNode = {
    ...AGENT,
    id: "card-chat",
    name: "Fix the build",
  };

  const CARD_HOST_ID = "host-card";
  const WORKER: CommGraphAgentNode = {
    ...CARD_AGENT,
    hostId: CARD_HOST_ID,
    card: { kind: "agent", ownerUserId: "user-2" },
  };

  function useGraphOpener(): (agent: CommGraphAgentNode) => void {
    return useCommGraphJump(EPIC_ID, [WORKER]).openAgent;
  }

  /** The node "Open worker" opens a tab for. */
  function openWorker() {
    followDirectoryInRegistry();
    renderPanel({ ...EMPTY_PANEL, agent: WORKER, useOpener: useGraphOpener });
    fireEvent.click(screen.getByRole("button", { name: "Open worker" }));

    expect(tileNavigation.openTileReportingPlacement).toHaveBeenCalledTimes(1);
    return tileNavigation.openTileReportingPlacement.mock.calls[0][0].node;
  }

  it("opens its chat on its computer from the header while that computer is reachable", () => {
    hostDirectory.entries.set(CARD_HOST_ID, {
      ...localHost("dialable"),
      hostId: CARD_HOST_ID,
    });

    expect(openWorker()).toMatchObject({
      type: "chat",
      id: WORKER.id,
      hostId: CARD_HOST_ID,
    });
  });

  it("opens its cloud copy from the header while its computer is away", () => {
    expect(openWorker()).toMatchObject({
      type: "published-chat",
      chatId: WORKER.id,
      ownerHostId: CARD_HOST_ID,
      ownerUserId: "user-2",
    });
  });

  it("is marked as a worker when its card says it is one", () => {
    const { root } = renderPanel({
      ...EMPTY_PANEL,
      agent: { ...CARD_AGENT, card: { kind: "agent", ownerUserId: "user-1" } },
    });

    expect(screen.getByRole("button", { name: "Open worker" })).toBeDefined();
    expect(markCounts(root)).toEqual(WORKER_MARK);
  });

  it("is an agent with no worker mark when its card does not say", () => {
    const { root } = renderPanel({
      ...EMPTY_PANEL,
      agent: { ...CARD_AGENT, card: { kind: null, ownerUserId: "user-1" } },
    });

    expect(screen.getByRole("button", { name: "Open agent" })).toBeDefined();
    expect(markCounts(root)).toEqual(NO_MARK);
  });
});

describe("a row to another task", () => {
  const ROW = "comm-graph-detail-host-a-1";

  it("names the told end by its task although the local agent is not known", () => {
    renderPanel({
      ...EMPTY_PANEL,
      events: [
        commGraphMessageOf({
          id: 1,
          senderAgentId: "not-known",
          receiverAgentId: "far-away",
          peerEpicId: "epic-peer-123456789",
        }),
      ],
      foreignEndOf: () => "receiver",
    });

    const text = row(1).textContent;
    expect(text).toContain("Task epic-pee");
    expect(text).toContain("not-known");
    expect(text).not.toContain("far-away");
  });

  it("offers no link to a told end whose id exists here too", () => {
    renderPanel({
      ...EMPTY_PANEL,
      events: [
        commGraphMessageOf({ id: 1, peerEpicId: "epic-peer-123456789" }),
      ],
      foreignEndOf: () => "receiver",
    });

    expect(screen.getByTestId(`${ROW}-sender`)).toBeDefined();
    expect(screen.queryByTestId(`${ROW}-receiver`)).toBeNull();
    expect(row(1).textContent).toContain("Task epic-pee");
  });
});
