import { useState } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DropdownMenu,
  DropdownMenuContent,
} from "@/components/ui/dropdown-menu";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  EpicSweepIconButton,
  EpicSweepMenuFlow,
  EpicSweepMenuItem,
} from "@/components/epic-canvas/panels/epic-sweep-action";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { mountWriteGateFleet } from "@/lib/host/test-support/write-gate-fleet";

/**
 * The Epic status row's sweep affordance sits INSIDE the Epic session, so the
 * rollup it shows and the flow it opens describe the SESSION's host - not the
 * app-wide one, which already answers host B while an A-backed Epic is still
 * rendered through a re-point (PR #1243: the row read
 * `useTaskWorktreeMetadata()` and mounted the dialog on the app-wide client).
 *
 * The affordance's GATE is the other half, and it is deliberately wider than
 * the rollup: session-host worktrees OR a record naming another machine. The
 * session host's binding registry is the only reliable per-host worktree
 * oracle, so a Task whose agents ran elsewhere has nothing for it to count -
 * and greying the only route to those worktrees out is exactly the bug
 * multi-host Sweep exists to fix.
 *
 * Identity sentinels, not real clients: the assertion is "which object was
 * handed to the query / the flow", which `toBe` answers exactly.
 */
const clients = vi.hoisted(() => ({
  session: { label: "session-client" },
}));
const state = vi.hoisted<{
  worktreeCount: number;
  nodeHostIds: ReadonlySet<string>;
  /** The session host's listing completed; `false` is a disabled read. */
  listingSucceeded: boolean;
}>(() => ({
  worktreeCount: 1,
  nodeHostIds: new Set(),
  listingSucceeded: true,
}));
const captured = vi.hoisted<{
  metadataClients: unknown[];
  flowProps: {
    surfaceHostClient: unknown;
    surfaceHostId: string | null;
    preferredHostId: string | null;
  }[];
}>(() => ({ metadataClients: [], flowProps: [] }));

const SESSION_HOST_ID = "host-a";

vi.mock("@/hooks/epic/use-epic-session-host-client", () => ({
  useEpicSessionHostClient: () => clients.session,
}));

vi.mock("@/hooks/epic/use-epic-session-host-id", () => ({
  useEpicSessionHostId: () => SESSION_HOST_ID,
}));

vi.mock("@/hooks/epic/use-epic-node-host-ids", () => ({
  useEpicNodeHostIds: () => state.nodeHostIds,
}));

vi.mock("@/hooks/worktree/use-task-worktree-metadata-query", () => ({
  useTaskWorktreeMetadataForClient: (client: unknown, epicIds: string[]) => {
    captured.metadataClients.push(client);
    return {
      worktreesByEpicId: new Map([
        [
          epicIds[0] ?? "",
          // Only what the row reads: `computeTaskMergeRollup` maps
          // `prState` / `mergedHeadShaMatches` / `submodules`, and the
          // affordance counts entries.
          Array.from({ length: state.worktreeCount }, (_unused, index) => ({
            worktreePath: `/tmp/wt-${index}`,
            prState: null,
            mergedHeadShaMatches: null,
            submodules: [],
          })),
        ],
      ]),
      isFetching: false,
      isSuccess: state.listingSucceeded,
      error: null,
    };
  },
}));

vi.mock("@/components/epics/sweep-worktrees-flow", () => ({
  SweepWorktreesFlow: (props: {
    readonly epicIds: ReadonlyArray<string> | null;
    readonly surfaceHostClient: unknown;
    readonly surfaceHostId: string | null;
    readonly preferredHostId: string | null;
  }) => {
    if (props.epicIds !== null) {
      captured.flowProps.push({
        surfaceHostClient: props.surfaceHostClient,
        surfaceHostId: props.surfaceHostId,
        preferredHostId: props.preferredHostId,
      });
    }
    return null;
  },
}));

const TAB_ID = "tab-1";
const EPIC_ID = "epic-1";

function SweepMenuHarness() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <DropdownMenu open>
        <DropdownMenuContent>
          <EpicSweepMenuItem
            epicId={EPIC_ID}
            tabId={TAB_ID}
            onSelect={() => setOpen(true)}
          />
        </DropdownMenuContent>
      </DropdownMenu>
      <EpicSweepMenuFlow
        epicId={EPIC_ID}
        tabId={TAB_ID}
        open={open}
        onClose={() => setOpen(false)}
      />
    </>
  );
}

function renderAction(): void {
  useEpicCanvasStore.setState({
    tabsById: { [TAB_ID]: { tabId: TAB_ID, epicId: EPIC_ID, name: "Epic" } },
  });
  render(<SweepMenuHarness />);
}

describe("EpicSweepMenuItem and EpicSweepMenuFlow resolve through the Epic session host", () => {
  beforeEach(() => {
    state.worktreeCount = 1;
    state.nodeHostIds = new Set();
    state.listingSucceeded = true;
  });
  afterEach(() => {
    cleanup();
    captured.metadataClients = [];
    captured.flowProps = [];
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  });

  it("reads the worktree rollup and opens the sweep flow on the session's client", () => {
    state.nodeHostIds = new Set([SESSION_HOST_ID]);
    renderAction();

    // The rollup asked at all, and only ever on the session's client.
    expect(captured.metadataClients.length).toBeGreaterThan(0);
    for (const client of captured.metadataClients) {
      expect(client).toBe(clients.session);
    }

    // Opening hands the flow the same client the proof must run on, plus the
    // session's own host id as the picker's marked default.
    fireEvent.click(screen.getByTestId("epic-sweep-menu-item"));
    expect(captured.flowProps.length).toBeGreaterThan(0);
    for (const props of captured.flowProps) {
      expect(props.surfaceHostClient).toBe(clients.session);
      expect(props.surfaceHostId).toBe(SESSION_HOST_ID);
    }
  });

  it("stays live when the session host owns nothing but records name another host", () => {
    state.worktreeCount = 0;
    state.nodeHostIds = new Set([SESSION_HOST_ID, "host-b"]);
    renderAction();

    const item = screen.getByTestId("epic-sweep-menu-item");
    expect(item.getAttribute("aria-disabled")).toBeNull();
    expect(item.textContent).toContain("Clean up worktrees");
    fireEvent.click(item);
    // The node provenance only GATES the affordance now; the popover asks
    // each host for its own count instead of carrying a badge hint.
    expect(captured.flowProps.length).toBeGreaterThan(0);
  });

  it("stays faded when nothing anywhere names a host other than the session's", () => {
    state.worktreeCount = 0;
    state.nodeHostIds = new Set([SESSION_HOST_ID]);
    renderAction();

    const item = screen.getByTestId("epic-sweep-menu-item");
    expect(item.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(item);
    expect(captured.flowProps).toEqual([]);
  });

  it("opens on the other agent host once the session host's listing has proved it empty", () => {
    state.worktreeCount = 0;
    state.nodeHostIds = new Set(["host-b"]);
    renderAction();
    fireEvent.click(screen.getByTestId("epic-sweep-menu-item"));

    expect(captured.flowProps.at(-1)?.preferredHostId).toBe("host-b");
  });

  it("prefers no other host while the session host's listing never completed", () => {
    // A disabled read looks settled (not fetching, no error) with `[]` rows.
    state.worktreeCount = 0;
    state.listingSucceeded = false;
    state.nodeHostIds = new Set(["host-b"]);
    renderAction();
    fireEvent.click(screen.getByTestId("epic-sweep-menu-item"));

    expect(captured.flowProps.at(-1)?.preferredHostId).toBeNull();
  });
});

describe("EpicSweepMenuItem on a task served by Traycer cloud", () => {
  beforeEach(() => {
    state.worktreeCount = 0;
    state.nodeHostIds = new Set(["host-b"]);
    state.listingSucceeded = true;
  });
  afterEach(() => {
    cleanup();
    captured.metadataClients = [];
    captured.flowProps = [];
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  });

  it("shows the icon disabled, and a press opens nothing", () => {
    mountWriteGateFleet({
      servedBy: "cloud",
      computers: { "host-b": "offline" },
    });
    renderAction();

    const item = screen.getByTestId("epic-sweep-menu-item");
    expect(item.getAttribute("aria-disabled")).toBe("true");
    expect(item.textContent).toContain("Clean up worktrees");
    fireEvent.click(item);
    // The flow is what lists each host's worktrees, so a flow that never
    // opens sends no `worktree.listAllForHost`.
    expect(captured.flowProps).toEqual([]);
  });

  it("enables the icon for a task served by a computer, with agents on two computers", () => {
    state.nodeHostIds = new Set([SESSION_HOST_ID, "host-b"]);
    mountWriteGateFleet({
      servedBy: { computer: SESSION_HOST_ID },
      computers: { [SESSION_HOST_ID]: "ready", "host-b": "ready" },
    });
    renderAction();

    const item = screen.getByTestId("epic-sweep-menu-item");
    expect(item.getAttribute("aria-disabled")).toBeNull();
    fireEvent.click(item);
    expect(captured.flowProps.length).toBeGreaterThan(0);
  });
});

function SweepIconHarness() {
  const [open, setOpen] = useState(false);
  return (
    <TooltipProvider>
      <EpicSweepIconButton
        epicId={EPIC_ID}
        tabId={TAB_ID}
        onSelect={() => setOpen(true)}
      />
      <EpicSweepMenuFlow
        epicId={EPIC_ID}
        tabId={TAB_ID}
        open={open}
        onClose={() => setOpen(false)}
      />
    </TooltipProvider>
  );
}

describe("EpicSweepIconButton", () => {
  beforeEach(() => {
    state.worktreeCount = 1;
    state.nodeHostIds = new Set([SESSION_HOST_ID]);
    state.listingSucceeded = true;
    useEpicCanvasStore.setState({
      tabsById: { [TAB_ID]: { tabId: TAB_ID, epicId: EPIC_ID, name: "Epic" } },
    });
  });
  afterEach(() => {
    cleanup();
    captured.metadataClients = [];
    captured.flowProps = [];
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  });

  it("shows the count badge when worktrees exist and opens the sweep flow on press", () => {
    state.worktreeCount = 3;
    render(<SweepIconHarness />);

    const button = screen.getByTestId("epic-sweep-icon-button");
    expect(button.hasAttribute("disabled")).toBe(false);
    expect(screen.getByTestId("epic-sweep-icon-count").textContent).toBe("3");

    fireEvent.click(button);
    expect(captured.flowProps.length).toBeGreaterThan(0);
  });

  it("omits the count badge at zero while enabled for another agent host", () => {
    state.worktreeCount = 0;
    state.nodeHostIds = new Set([SESSION_HOST_ID, "host-b"]);
    render(<SweepIconHarness />);

    const button = screen.getByTestId("epic-sweep-icon-button");
    expect(button.hasAttribute("disabled")).toBe(false);
    expect(screen.queryByTestId("epic-sweep-icon-count")).toBeNull();
  });

  it("is disabled with no count badge when nothing can be swept", () => {
    state.worktreeCount = 0;
    state.nodeHostIds = new Set([SESSION_HOST_ID]);
    render(<SweepIconHarness />);

    const button = screen.getByTestId("epic-sweep-icon-button");
    expect(button.hasAttribute("disabled")).toBe(true);
    expect(screen.queryByTestId("epic-sweep-icon-count")).toBeNull();

    fireEvent.click(button);
    expect(captured.flowProps).toEqual([]);
  });
});
