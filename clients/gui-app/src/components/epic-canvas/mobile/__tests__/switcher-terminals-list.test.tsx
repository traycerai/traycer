import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { CanonicalTerminalSessionInfo } from "@traycer/protocol/host/terminal/unary-schemas";
import type { PlainTerminalProjection } from "@traycer/protocol/host/terminal/plain-schemas";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  replacePlainTerminalState,
  settlePlainTerminalSnapshot,
  type PlainTerminalCollection,
} from "@/lib/terminals/plain-terminal-authority";
import {
  acceptEpicTerminalDurableCreate,
  requestEpicTerminalDurableCreate,
  resetEpicTerminalDurableCreatesForTests,
} from "@/lib/terminals/epic-terminal-durable-create-coordinator";
import { epicTerminalUiIdentityKey } from "@/lib/terminals/pending-create-identity";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { UNKNOWN_HOST_PLACEHOLDER } from "@/lib/host/constants";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { useAddHostDialogStore } from "@/stores/settings/add-host-dialog-store";

/**
 * The phone Terminals category over the SHARED panel layer, against the real
 * canvas store: what a phone lists, and what a tap binds a tile to, are the two
 * things that drifted while this surface read `terminal.list` on its own, so
 * both are exercised end to end here. Only host transport, the plain-terminal
 * authority and the sibling create row are faked.
 */

const EPIC_ID = "epic-1";
const HOST_A = "host-a";
const HOST_B = "host-b";
const SHARED_ID = "shared-term";

const writeText = vi.hoisted(() =>
  vi.fn((_value: string) => Promise.resolve()),
);
Object.defineProperty(globalThis.navigator, "clipboard", {
  value: { writeText },
  configurable: true,
});

interface DurableCollectionHolder {
  /**
   * `undefined`, not null, for an absent catalog: that is what the real
   * authority hands back (it is `query.data`), and `useEpicTerminalsPanel`
   * tests it with `=== undefined`. A null here quietly skips the
   * capable-but-unhydrated loading branch.
   */
  value: PlainTerminalCollection | undefined;
}
interface ListedSessionsHolder {
  value: CanonicalTerminalSessionInfo[];
}
interface ListQueryHolder {
  isPending: boolean;
  isError: boolean;
  errorMessage: string | null;
  refetchCalls: number;
}
interface AuthorityHolder {
  capability: "unknown" | "legacy" | "capable";
  canMutate: boolean;
  /**
   * Panel-wide, exactly like the real thing: one mutation observer serves every
   * row, so a rename in flight on ANY row reads as pending on all of them.
   * Modelled as real state rather than a hardcoded `false`, which would make a
   * "refused while pending" assertion vacuous.
   */
  renamePending: boolean;
}
interface RoleHolder {
  value: "owner" | "viewer";
}
/** Stands in for the Epic session's host client; null models "not established yet". */
interface HostClientStub {
  readonly request: () => void;
}
interface HostClientHolder {
  value: HostClientStub | null;
}

const durableCollection = vi.hoisted((): DurableCollectionHolder => ({
  value: undefined,
}));
const listedSessions = vi.hoisted((): ListedSessionsHolder => ({ value: [] }));
const listQuery = vi.hoisted((): ListQueryHolder => ({
  isPending: false,
  isError: false,
  errorMessage: null,
  refetchCalls: 0,
}));
const authority = vi.hoisted((): AuthorityHolder => ({
  capability: "capable",
  canMutate: true,
  renamePending: false,
}));
const durableRenameMutate = vi.hoisted(() =>
  vi.fn<
    (request: {
      readonly hostId: string;
      readonly terminalId: string;
      readonly manualTitle: string;
    }) => void
  >(),
);
const role = vi.hoisted((): RoleHolder => ({ value: "owner" }));
const KNOWN_HOST_IDS = ["known-host-1", "known-host-2"];
const session = vi.hoisted(() => ({ hostId: "host-a" }));
const pickerDisabled = vi.hoisted(() => ({ value: false }));
/** What the panel handed its list read and its durable authority. */
const reads = vi.hoisted(
  (): { listClient: unknown; authorityHostId: string | null } => ({
    listClient: undefined,
    authorityHostId: null,
  }),
);
const openSettings = vi.hoisted(() => vi.fn());
const hostClient = vi.hoisted((): HostClientHolder => ({
  value: { request: () => undefined },
}));

vi.mock("@/lib/host", () => ({
  useHostDirectory: () => ({ findById: () => null }),
  useHostBinding: () => ({
    directory: {
      knownHostIds: () => KNOWN_HOST_IDS,
      onChange: () => ({ dispose() {} }),
      getLocalHostId: () => null,
    },
  }),
}));
vi.mock("@/stores/tabs/use-system-tab-modal", () => ({
  useSystemTabModalActions: () => ({ openSettings }),
}));
// The picker's own availability is a sibling surface's rule; this file sets it.
vi.mock(
  "@/components/epic-canvas/sidebar/use-new-terminal-picker-disabled",
  () => ({
    useNewTerminalPickerDisabled: () => ({
      disabled: pickerDisabled.value,
      readDisabled: () => pickerDisabled.value,
    }),
  }),
);
// A terminal's task directory is named by its host's directory row; this
// suite has no host directory and no task terminal in the task's own folder.
vi.mock("@/hooks/terminal/use-task-home-directory", () => ({
  useTaskHomeDirectory: () => null,
  useTaskHomeDirectoryFor: () => () => null,
}));
vi.mock("@/hooks/epic/use-epic-session-host-id", () => ({
  useEpicSessionHostId: () => session.hostId,
}));
vi.mock("@/hooks/epic/use-epic-session-host-client", () => ({
  useEpicSessionHostClient: () => hostClient.value,
}));
vi.mock("@/lib/terminals/resolve-plain-terminal-owner-client", () => ({
  useResolvePlainTerminalOwnerHostClient: () => () => ({ request: vi.fn() }),
}));
vi.mock("@/hooks/terminal/use-terminal-list-query", () => ({
  // Models the real contract rather than a convenient shape. `use-host-query`
  // disables the query while the client is null, and a DISABLED TanStack v5
  // query reports `isPending: true` with `isFetching: false` and no data - the
  // exact combination that decides whether this surface shows a spinner or
  // claims the epic has no terminals.
  useTerminalList: (_scope: unknown, client: unknown) => {
    reads.listClient = client;
    return hostClient.value === null || client === null
      ? {
          data: undefined,
          isPending: true,
          isError: false,
          error: null,
          isFetching: false,
          refetch: () => {
            listQuery.refetchCalls += 1;
          },
        }
      : {
          data: { sessions: listedSessions.value },
          isPending: listQuery.isPending,
          isError: listQuery.isError,
          error:
            listQuery.errorMessage === null
              ? null
              : { message: listQuery.errorMessage },
          isFetching: false,
          refetch: () => {
            listQuery.refetchCalls += 1;
          },
        };
  },
}));
vi.mock("@/hooks/terminal/use-terminal-kill-for-mutation", () => ({
  useTerminalKillFor: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock("@/hooks/terminal/use-terminal-rename-for-mutation", () => ({
  useTerminalRenameFor: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock("@/hooks/terminal/use-plain-terminal-authority", () => ({
  useHostPlainTerminalAuthority: (args: { readonly hostId: string }) => {
    reads.authorityHostId = args.hostId;
    return {
      hostId: args.hostId,
      scope: { kind: "epic", epicId: EPIC_ID },
      capability:
        authority.capability === "capable"
          ? { status: "capable", schemaVersion: { major: 2, minor: 1 } }
          : { status: authority.capability },
      canMutate: authority.canMutate,
      query: stubHostQueryResult(undefined),
      collection: durableCollection.value,
      coverage: durableCollection.value?.coverage ?? null,
    };
  },
}));
vi.mock("@/hooks/terminal/use-plain-terminal-mutations", () => ({
  useHostPlainTerminalMutations: () => ({
    close: { mutateAsync: vi.fn(), isPending: false },
    // Never settles and never calls back: the dialog closes on `submitRename`'s
    // synchronous return, so a rename left on the wire is the state under test.
    rename: { mutate: durableRenameMutate, isPending: authority.renamePending },
  }),
}));
vi.mock("@/hooks/epic/use-epic-nested-focus-navigation", () => ({
  useEpicNestedFocusNavigation:
    () => (_epicId: string, _tabId: string, prepare: () => unknown) =>
      prepare(),
}));
vi.mock("@/lib/epic-selectors", () => ({
  useEpicPermissionRole: () => role.value,
}));
// The create row opens the host + folder picker, a sibling surface with its own
// coverage; this file is about the list below it.
vi.mock("@/components/epic-canvas/mobile/switcher-create-actions", () => ({
  SwitcherNewTerminalRow: () => (
    <button type="button" data-testid="switcher-new-terminal" />
  ),
}));
// The chips follow the Resource monitor's own Shown switch now (L-60), so the
// row asks this hook rather than reading a settings field. Non-empty here,
// which is what a shown monitor answers.
vi.mock("@/hooks/resources/use-navigator-resource-metrics", () => ({
  useNavigatorResourceMetrics: () => ["cpu", "memory", "processes"],
}));
vi.mock("@/components/resources/resource-usage-chip", () => ({
  OwnerResourceChip: (props: {
    readonly ownerId: string;
    readonly hostId: string | null;
  }) => (
    <span
      data-testid={`owner-resource-chip-${props.hostId}-${props.ownerId}`}
    />
  ),
}));
vi.mock("@/components/ui/dropdown-menu", () => ({
  DropdownMenu: (props: { readonly children: ReactNode }) => props.children,
  DropdownMenuTrigger: (props: { readonly children: ReactNode }) =>
    props.children,
  DropdownMenuContent: (props: { readonly children: ReactNode }) => (
    <div>{props.children}</div>
  ),
  DropdownMenuItem: (props: {
    readonly children: ReactNode;
    readonly onSelect: () => void;
    readonly "data-testid": string;
    readonly disabled: boolean | undefined;
  }) => (
    <button
      type="button"
      data-testid={props["data-testid"]}
      disabled={props.disabled}
      onClick={props.onSelect}
    >
      {props.children}
    </button>
  ),
  DropdownMenuSeparator: () => null,
}));

import { SwitcherTerminalsList } from "@/components/epic-canvas/mobile/switcher-terminals-list";
import { stubHostQueryResult } from "@/lib/host/test-support/stub-host-query-result";

function durableTerminal(args: {
  readonly hostId: string;
  readonly terminalId: string;
  readonly title: string;
  readonly runtime: PlainTerminalProjection["runtime"];
}): PlainTerminalProjection {
  return {
    record: {
      terminalId: args.terminalId,
      hostId: args.hostId,
      scope: { kind: "epic", epicId: EPIC_ID },
      launch: { cwd: "/tmp/work", shellCommand: "/bin/zsh", shellArgs: [] },
      manualTitle: args.title,
      revision: 1,
      createdAt: "2026-08-17T10:00:00.000Z",
      updatedAt: "2026-08-17T10:00:00.000Z",
    },
    runtime: args.runtime,
  };
}

function runningRuntime(
  terminalId: string,
): PlainTerminalProjection["runtime"] {
  return {
    status: "running",
    sessionId: terminalId,
    currentCwd: "/tmp/work",
    activeProcessName: null,
    cols: 80,
    rows: 24,
  };
}

function completeFleet(
  terminals: readonly PlainTerminalProjection[],
): PlainTerminalCollection {
  return settlePlainTerminalSnapshot(
    replacePlainTerminalState(undefined, {
      coverage: "complete-fleet",
      scope: { kind: "epic", epicId: EPIC_ID },
      terminals: [...terminals],
    }),
  );
}

function wrapper(node: ReactNode): ReactNode {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  return (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>{node}</TooltipProvider>
    </QueryClientProvider>
  );
}

const onClose = vi.fn();

function openEpicTab(): string {
  return useEpicCanvasStore.getState().openEpicTab(EPIC_ID, "Epic");
}

function renderListFor(epicId: string, tabId: string) {
  return render(
    wrapper(
      <SwitcherTerminalsList epicId={epicId} tabId={tabId} onClose={onClose} />,
    ),
  );
}

function renderList(tabId: string) {
  return renderListFor(EPIC_ID, tabId);
}

beforeEach(() => {
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  resetEpicTerminalDurableCreatesForTests();
  durableCollection.value = undefined;
  listedSessions.value = [];
  listQuery.isPending = false;
  listQuery.isError = false;
  listQuery.errorMessage = null;
  listQuery.refetchCalls = 0;
  authority.capability = "capable";
  authority.canMutate = true;
  authority.renamePending = false;
  durableRenameMutate.mockClear();
  role.value = "owner";
  session.hostId = HOST_A;
  pickerDisabled.value = false;
  reads.listClient = undefined;
  reads.authorityHostId = null;
  openSettings.mockClear();
  useAddHostDialogStore.getState().closeDialog();
  hostClient.value = { request: () => undefined };
  onClose.mockClear();
  writeText.mockClear();
});
afterEach(() => {
  cleanup();
  resetEpicTerminalDurableCreatesForTests();
});

describe("<SwitcherTerminalsList /> rows", () => {
  it("subscribes to the coarse-pointer rule once per list, regardless of row count", () => {
    const countFor = (rowCount: number): number => {
      const originalMatchMedia = window.matchMedia.bind(window);
      let subscriptions = 0;
      Object.defineProperty(window, "matchMedia", {
        configurable: true,
        value: (query: string): MediaQueryList => {
          const media = originalMatchMedia(query);
          if (query !== "(pointer: coarse)") return media;
          const addEventListener = media.addEventListener.bind(media);
          Object.defineProperty(media, "addEventListener", {
            configurable: true,
            value: (
              type: string,
              listener: EventListenerOrEventListenerObject,
              options: boolean | AddEventListenerOptions | undefined,
            ): void => {
              if (type === "change") subscriptions += 1;
              addEventListener(type, listener, options);
            },
          });
          return media;
        },
      });
      durableCollection.value = completeFleet(
        Array.from({ length: rowCount }, (_, index) => {
          const terminalId = `subscription-terminal-${String(index)}`;
          return durableTerminal({
            hostId: HOST_A,
            terminalId,
            title: `Subscription terminal ${String(index)}`,
            runtime: runningRuntime(terminalId),
          });
        }),
      );
      renderList(openEpicTab());
      expect(
        screen.getAllByTestId(/^switcher-terminal-row-subscription-terminal-/u),
      ).toHaveLength(rowCount);
      cleanup();
      Object.defineProperty(window, "matchMedia", {
        configurable: true,
        value: originalMatchMedia,
      });
      return subscriptions;
    };

    expect(countFor(2)).toBe(1);
    expect(countFor(12)).toBe(1);
  });

  it("lists durable projections a raw terminal.list read cannot see", () => {
    // Capable host, no live PTY in `terminal.list`: before the shared panel
    // layer this list was empty on a phone and populated on desktop.
    durableCollection.value = completeFleet([
      durableTerminal({
        hostId: HOST_A,
        terminalId: "durable-term",
        title: "Durable shell",
        runtime: { status: "unknown" },
      }),
    ]);
    renderList(openEpicTab());
    // Anchored: the row and its "…" trigger are both buttons, and the trigger
    // is named "Actions for Durable shell".
    const row = screen.getByRole("button", { name: /^Durable shell/ });
    expect(row.textContent).toContain("Durable shell");
    // Desktop's per-row status line, which the phone used to drop.
    expect(row.textContent).toContain("Runtime status unavailable");
  });

  it("marks only the row whose owner host holds the open tile", () => {
    durableCollection.value = completeFleet([
      durableTerminal({
        hostId: HOST_A,
        terminalId: SHARED_ID,
        title: "Host A shell",
        runtime: runningRuntime(SHARED_ID),
      }),
      durableTerminal({
        hostId: HOST_B,
        terminalId: SHARED_ID,
        title: "Host B shell",
        runtime: runningRuntime(SHARED_ID),
      }),
    ]);
    const tabId = openEpicTab();
    useEpicCanvasStore.getState().openTileInTab(tabId, {
      id: SHARED_ID,
      instanceId: "inst-host-a",
      type: "terminal",
      name: "Host A shell",
      hostId: HOST_A,
      authority: "host",
      legacyFallback: {
        name: "Host A shell",
        titleSource: "manual",
        cwd: "/tmp/work",
      },
    });
    renderList(tabId);

    // Two rows share a terminalId across hosts: matching on the id alone lights
    // both up, which is exactly what the id-only mobile selector did.
    const hostA = screen.getByRole("button", { name: /^Host A shell/ });
    const hostB = screen.getByRole("button", { name: /^Host B shell/ });
    expect(hostA.getAttribute("aria-current")).toBe("true");
    expect(hostB.getAttribute("aria-current")).toBeNull();
  });

  it("opens a durable row as a host-authority tile and closes the sheet", () => {
    durableCollection.value = completeFleet([
      durableTerminal({
        hostId: HOST_B,
        terminalId: "durable-term",
        title: "Durable shell",
        runtime: runningRuntime("durable-term"),
      }),
    ]);
    const tabId = openEpicTab();
    renderList(tabId);
    fireEvent.click(screen.getByRole("button", { name: /^Durable shell/ }));

    const tiles = Object.values(
      useEpicCanvasStore.getState().canvasByTabId[tabId]?.tilesByInstanceId ??
        {},
    );
    expect(tiles).toHaveLength(1);
    const tile = tiles[0];
    if (tile === undefined || tile.type !== "terminal") {
      throw new Error("expected a terminal tile");
    }
    // The row's OWNER host, and the host lifetime authority - the two fields
    // the hand-built mobile ref got wrong.
    expect(tile.hostId).toBe(HOST_B);
    expect("authority" in tile && tile.authority === "host").toBe(true);
    expect(onClose).toHaveBeenCalledTimes(1);
    // As the pane's PREVIEW: a tap on this surface recycles the one tile it
    // can show rather than leaving a second one behind it.
    const root = useEpicCanvasStore.getState().canvasByTabId[tabId]?.root;
    if (root?.kind !== "pane") throw new Error("expected a single-pane root");
    expect(root.previewTabId).toBe(tile.instanceId);
  });

  it("recycles the preview when a second row is tapped", () => {
    durableCollection.value = completeFleet([
      durableTerminal({
        hostId: HOST_B,
        terminalId: "first-term",
        title: "First shell",
        runtime: runningRuntime("first-term"),
      }),
      durableTerminal({
        hostId: HOST_B,
        terminalId: "second-term",
        title: "Second shell",
        runtime: runningRuntime("second-term"),
      }),
    ]);
    const tabId = openEpicTab();
    renderList(tabId);
    fireEvent.click(screen.getByRole("button", { name: /^First shell/ }));
    fireEvent.click(screen.getByRole("button", { name: /^Second shell/ }));

    const tiles = Object.values(
      useEpicCanvasStore.getState().canvasByTabId[tabId]?.tilesByInstanceId ??
        {},
    );
    // One tile, not two - the count is the whole assertion.
    expect(tiles).toHaveLength(1);
    expect(tiles[0]?.id).toBe("second-term");
  });

  it("carries the resource chip for the row's owner host", () => {
    durableCollection.value = completeFleet([
      durableTerminal({
        hostId: HOST_B,
        terminalId: "durable-term",
        title: "Durable shell",
        runtime: runningRuntime("durable-term"),
      }),
    ]);
    renderList(openEpicTab());
    expect(
      screen.getByTestId(`owner-resource-chip-${HOST_B}-durable-term`),
    ).toBeTruthy();
  });

  it("gives an editor working Rename and Close, and a viewer Copy ID with mutations disabled", () => {
    durableCollection.value = completeFleet([
      durableTerminal({
        hostId: HOST_A,
        terminalId: "durable-term",
        title: "Durable shell",
        runtime: runningRuntime("durable-term"),
      }),
    ]);
    const editor = renderList(openEpicTab());
    expect(screen.queryByRole("menu")).toBeNull();
    expect(
      screen.queryByTestId("switcher-terminal-rename-durable-term"),
    ).toBeNull();
    fireEvent.click(
      screen.getByRole("button", { name: "Actions for Durable shell" }),
    );
    const editorRename = screen.getByRole<HTMLButtonElement>("button", {
      name: "Rename",
    });
    const editorClose = screen.getByRole<HTMLButtonElement>("button", {
      name: "Close terminal",
    });
    expect(editorRename.disabled).toBe(false);
    expect(editorClose.disabled).toBe(false);
    editor.unmount();

    // A viewer can still open the menu and copy the session id - only the
    // mutating entries (Rename, Close) stay gated behind editor access.
    role.value = "viewer";
    renderList(openEpicTab());
    fireEvent.click(
      screen.getByRole("button", { name: "Actions for Durable shell" }),
    );
    const viewerRename = screen.getByRole<HTMLButtonElement>("button", {
      name: "Rename",
    });
    const viewerClose = screen.getByRole<HTMLButtonElement>("button", {
      name: "Close terminal",
    });
    expect(viewerRename.disabled).toBe(true);
    expect(viewerClose.disabled).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: "Copy ID" }));
    expect(writeText).toHaveBeenCalledWith("durable-term");
    expect(durableRenameMutate).not.toHaveBeenCalled();
  });

  it("disables both mutations for a durable row the client may not mutate", () => {
    authority.canMutate = false;
    durableCollection.value = completeFleet([
      durableTerminal({
        hostId: HOST_A,
        terminalId: "durable-term",
        title: "Durable shell",
        runtime: runningRuntime("durable-term"),
      }),
    ]);
    renderList(openEpicTab());
    fireEvent.click(
      screen.getByRole("button", { name: "Actions for Durable shell" }),
    );
    const close = screen.getByRole<HTMLButtonElement>("button", {
      name: "Close terminal",
    });
    expect(close.disabled).toBe(true);
    // Rename goes through the same authority gate, so a regression that leaves
    // it enabled for a non-mutating client would otherwise pass here.
    const rename = screen.getByRole<HTMLButtonElement>("button", {
      name: "Rename",
    });
    expect(rename.disabled).toBe(true);
  });

  it("keeps the terminal rename dialog open when the submission is refused", () => {
    durableCollection.value = completeFleet([
      durableTerminal({
        hostId: HOST_A,
        terminalId: "durable-term",
        title: "Durable shell",
        runtime: runningRuntime("durable-term"),
      }),
    ]);
    const tabId = openEpicTab();
    const view = renderList(tabId);

    fireEvent.click(
      screen.getByRole("button", { name: "Actions for Durable shell" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Rename" }));
    fireEvent.change(screen.getByTestId("switcher-rename-input-durable-term"), {
      target: { value: "Typed title" },
    });

    // Rename availability drops while the dialog is already up. The pending
    // flag is PANEL-wide - one mutation observer serves every row - so this is
    // another row's rename going in flight, which this dialog cannot see.
    authority.renamePending = true;
    view.rerender(
      wrapper(
        <SwitcherTerminalsList
          epicId={EPIC_ID}
          tabId={tabId}
          onClose={onClose}
        />,
      ),
    );

    fireEvent.click(screen.getByTestId("switcher-rename-save-durable-term"));

    expect(durableRenameMutate).not.toHaveBeenCalled();
    // Nothing was sent and nothing was patched optimistically, so closing on
    // this refusal would have discarded the typed title outright.
    expect(screen.getByTestId("switcher-rename-dialog")).toBeTruthy();
    expect(
      screen.getByTestId<HTMLInputElement>("switcher-rename-input-durable-term")
        .value,
    ).toBe("Typed title");
  });
});

describe("<SwitcherTerminalsList /> states", () => {
  it("holds the loading state instead of claiming there are no terminals", () => {
    authority.capability = "unknown";
    renderList(openEpicTab());
    expect(screen.getByTestId("switcher-terminal-loading")).toBeTruthy();
    expect(screen.queryByTestId("switcher-terminal-empty")).toBeNull();
  });

  it("waits while a capable host's durable catalog has not hydrated yet", () => {
    // The list query has answered; the projection stream has not. The panel
    // keys this branch on `collection === undefined`, so an absent catalog has
    // to be modelled as undefined - a null would read as "hydrated and empty"
    // and show the empty state before the catalog ever arrived.
    durableCollection.value = undefined;
    renderList(openEpicTab());
    expect(screen.getByTestId("switcher-terminal-loading")).toBeTruthy();
    expect(screen.queryByTestId("switcher-terminal-empty")).toBeNull();
    expect(screen.queryByTestId("switcher-terminal-empty")).toBeNull();
  });

  it("surfaces a load failure with the host's message and a retry", () => {
    // Hydrated catalog: the panel checks loading before error, and a capable
    // host with no catalog yet is still loading, so an unhydrated fixture here
    // would assert the spinner rather than the failure.
    durableCollection.value = completeFleet([]);
    listQuery.isError = true;
    listQuery.errorMessage = "host unreachable";
    renderList(openEpicTab());
    expect(screen.getByTestId("switcher-terminal-error").textContent).toContain(
      "host unreachable",
    );
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(listQuery.refetchCalls).toBe(1);
  });

  it("shows the empty state only when the list is genuinely empty", () => {
    durableCollection.value = completeFleet([]);
    renderList(openEpicTab());
    expect(screen.getByTestId("switcher-terminal-empty")).toBeTruthy();
    expect(screen.getByText("No terminals yet")).toBeTruthy();
    // The create row stays above it either way.
    expect(screen.getByTestId("switcher-new-terminal")).toBeTruthy();
  });

  it("waits, rather than reporting no terminals, while the Epic session's host client is still null", () => {
    // The defect this pins: on a phone a live terminal read as "No terminals
    // yet." because the list rendered rows or nothing, consulting no query
    // state. `useEpicSessionHostClient` is null until the Y.Doc session handle
    // is established, which disables the query - so this window is the app's
    // normal startup, not an edge case.
    hostClient.value = null;
    // A settled catalog, so the ONLY thing that can decide loading here is the
    // list query's pending state. A disabled query is `isPending` but NOT
    // `isLoading` (that needs `isFetching` too), so swapping the panel to
    // `list.isLoading` would fall straight through to the empty state - which
    // is exactly the regression this asserts against.
    durableCollection.value = completeFleet([]);
    renderList(openEpicTab());

    expect(screen.getByTestId("switcher-terminal-loading")).toBeTruthy();
    expect(screen.queryByTestId("switcher-terminal-empty")).toBeNull();
    expect(screen.queryByTestId("switcher-terminal-empty")).toBeNull();
  });

  it("gives a viewer no New terminal row, empty list or not", () => {
    // A viewer's create is server-rejected, so the row would only lead to a
    // dead end. The gate lives on the list, not inside the create row.
    role.value = "viewer";
    durableCollection.value = completeFleet([]);
    const empty = renderList(openEpicTab());
    expect(screen.getByTestId("switcher-terminal-empty")).toBeTruthy();
    expect(screen.queryByTestId("switcher-new-terminal")).toBeNull();
    empty.unmount();

    durableCollection.value = completeFleet([
      durableTerminal({
        hostId: HOST_A,
        terminalId: "term-1",
        title: "Build",
        runtime: runningRuntime("term-1"),
      }),
    ]);
    renderList(openEpicTab());
    expect(screen.queryByTestId("switcher-new-terminal")).toBeNull();
  });

  it("offers retry and discard for a durable create that failed", async () => {
    authority.capability = "unknown";
    acceptEpicTerminalDurableCreate({
      hostId: HOST_A,
      terminalId: "failed-term",
      epicId: EPIC_ID,
      cwd: "/tmp/work",
      cols: 80,
      rows: 24,
    });
    await expect(
      requestEpicTerminalDurableCreate({
        hostId: HOST_A,
        terminalId: "failed-term",
        ready: true,
        create: () => Promise.reject(new Error("host offline")),
        onSuccess: () => undefined,
        commit: undefined,
        onCommit: undefined,
        onFailure: undefined,
      }),
    ).rejects.toThrow("host offline");

    renderList(openEpicTab());
    const key = epicTerminalUiIdentityKey("failed", HOST_A, "failed-term");
    expect(
      screen.getByTestId(`switcher-terminal-failed-create-${key}`).textContent,
    ).toContain("host offline");
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Discard" })).toBeTruthy();
    // A failed create is not an empty list.
    expect(screen.queryByTestId("switcher-terminal-empty")).toBeNull();
  });
});

describe("<SwitcherTerminalsList /> on Traycer cloud", () => {
  beforeEach(() => {
    session.hostId = POOL_HOST_ID;
  });

  it("is one line, the Connect a computer button, and reads nothing", () => {
    pickerDisabled.value = true;
    // A list that would otherwise show a terminal, a loading state and an error.
    listQuery.isPending = true;
    listQuery.isError = true;
    listQuery.errorMessage = "The server pool does not serve this method";
    renderList(openEpicTab());

    expect(screen.getAllByRole("button")).toEqual([
      screen.getByRole("button", { name: "Connect a computer" }),
    ]);
    expect(screen.queryByTestId("switcher-new-terminal")).toBeNull();
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    expect(screen.queryByTestId("switcher-terminal-loading")).toBeNull();
    expect(
      screen.queryByText("The server pool does not serve this method"),
    ).toBeNull();
    expect(reads.listClient).toBeNull();
    expect(reads.authorityHostId).toBe(UNKNOWN_HOST_PLACEHOLDER);
  });

  it("keeps the New terminal row when the picker can still launch", () => {
    pickerDisabled.value = false;
    renderList(openEpicTab());

    expect(screen.getByTestId("switcher-new-terminal")).toBeTruthy();
    expect(
      screen.getByTestId("switcher-terminal-computer-needed"),
    ).toBeTruthy();
  });

  it("opens Add a computer over Settings from the button", () => {
    pickerDisabled.value = true;
    renderList(openEpicTab());
    fireEvent.click(screen.getByRole("button", { name: "Connect a computer" }));

    expect(useAddHostDialogStore.getState()).toMatchObject({
      open: true,
      knownHostIds: KNOWN_HOST_IDS,
    });
    expect(openSettings).toHaveBeenCalledExactlyOnceWith({
      section: null,
      resetToGeneral: false,
      tab: null,
      draft: null,
      hostId: null,
    });
  });
});
