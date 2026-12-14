import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { OpenerRowsProvider } from "@/components/command-palette/opener-rows";
import { OpenerRootSearchView } from "@/components/command-palette/palette-cmdk";
import { usePaletteController } from "@/components/command-palette/palette-cmdk-controller";
import { stubRouter } from "@/components/epic-canvas/canvas/__tests__/pane-opener-test-fixture";
import {
  hostOptionsFixture,
  hostScopeOptionFixture,
} from "@/components/settings/host-scope/host-scope-fixture";
import type { HostScopeOption } from "@/components/settings/host-scope/host-scope-model";
import { Command, CommandList } from "@/components/ui/command";
import {
  sandboxHostEntryFixture,
  sandboxHostListItemFixture,
  sandboxSummaryFixture,
} from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import { openSource } from "@/lib/commands/sources/open.source";
import type { CommandContext } from "@/lib/commands/types";
import { wakeSandboxOnPick } from "@/lib/sandboxes/sandbox-wake";

const ctx: CommandContext = {
  pathname: "/",
  router: stubRouter,
  activeTabId: "tab",
  activeEpicId: "task",
  targetGroupId: "group",
  focusedComposerKind: null,
};

function sleeping(
  hostId: string,
  owner: string,
  awakeMc: number,
  burst: boolean,
) {
  const state = "suspended";
  return hostScopeOptionFixture({
    hostId,
    kind: "sandbox",
    connectable: false,
    isActive: false,
    isLocalMachine: false,
    entry: sandboxHostEntryFixture(hostId, state, false),
    item: {
      ...sandboxHostListItemFixture(hostId, state, false),
      owner: { kind: "team", id: owner, name: "Acme" },
    },
    sandbox: {
      state,
      frozen: false,
      ownerKind: "team",
      teamOwned: true,
      summary: sandboxSummaryFixture({
        id: `box-${hostId}`,
        hostId,
        state,
        burst,
        priceMcPerHour: { awakeMc, suspendedMc: 4, stoppedMc: 2 },
      }),
    },
  });
}

const offered = [
  sleeping("Alpha", "team-a", 120, false),
  sleeping("Beta", "team-a", 120, false),
];
let live: readonly HostScopeOption[];
const close = vi.fn();
beforeEach(() => {
  vi.clearAllMocks();
  live = offered;
});
afterEach(cleanup);

vi.mock("@/lib/sandboxes/sandbox-wake", () => ({ wakeSandboxOnPick: vi.fn() }));
vi.mock("@/components/settings/host-scope/use-host-options", () => ({
  useHostOptions: () =>
    hostOptionsFixture({ hosts: offered, readHosts: () => live }),
}));
vi.mock("@/hooks/host/use-host-directory-list-query", () => ({
  useHostDirectoryList: () => ({ data: offered.map((host) => host.entry) }),
}));
vi.mock("@/hooks/host/use-surface-host-pin", () => ({
  useTabSurfaceKey: () => "new-terminal:tab",
}));
vi.mock("@/lib/commands/sources/open/use-active-epic-surface-host-pin", () => ({
  useActiveEpicSurfaceHostPin: () => ({ resolvedHostId: "home" }),
}));
vi.mock("@/lib/commands/sources/open/use-active-epic-projection", () => ({
  useActiveEpicHostId: () => "home",
}));
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostClient: () => ({}),
  useHostBinding: () => null,
}));
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: (hostId: string) => ({ hostId }),
}));
vi.mock("@/hooks/terminal/use-terminal-list-query", () => ({
  useTerminalList: () => ({ data: { sessions: [] } }),
}));
vi.mock("@/hooks/terminal/use-task-home-directory", () => ({
  useTaskHomeDirectory: () => null,
}));
vi.mock("@/hooks/worktree/use-worktree-list-bindings-for-epic-query", () => ({
  useTerminalWorkspaceBindingsForClient: ({
    client,
    enabled,
  }: {
    client: { hostId: string };
    enabled: boolean;
  }) => ({
    isPending: !enabled,
    isError: false,
    isFetching: false,
    data: { rows: [], folderlessCwd: `/work/${client.hostId}` },
  }),
}));

function Search({ query }: { query: string }) {
  const { runItem } = usePaletteController({
    ctx,
    close,
    resetQuery: vi.fn(),
    recordUse: vi.fn(),
  });
  const terminals = openSource
    .getItems(ctx)
    .filter((item) => item.id === "open:category:terminals");
  return (
    <Command shouldFilter={false}>
      <CommandList>
        <OpenerRowsProvider value={{ rankQuery: query, rowsChanged: vi.fn() }}>
          <OpenerRootSearchView
            items={terminals}
            ctx={ctx}
            onSelect={runItem}
          />
        </OpenerRowsProvider>
      </CommandList>
    </Command>
  );
}

it("indexes sleeping hosts without waking them and opens folders only for the chosen offer", () => {
  const view = render(<Search query="unrelated" />);
  expect(wakeSandboxOnPick).not.toHaveBeenCalled();
  view.rerender(<Search query="terminal" />);
  const beta = screen.getByRole("option", { name: /Wake Beta/ });
  expect(beta.textContent).toContain(
    "Wakes on selection · $0.12 an hour while awake · uses Acme's credits",
  );
  expect(screen.queryByRole("option", { name: /\/work\/Beta/ })).toBeNull();
  expect(wakeSandboxOnPick).not.toHaveBeenCalled();

  fireEvent.click(beta);

  expect(wakeSandboxOnPick).toHaveBeenCalledExactlyOnceWith(
    offered[1],
    "open-terminal",
  );
  expect(screen.getByRole("option", { name: /\/work\/Beta/ })).toBeTruthy();
  expect(screen.getByRole("option", { name: /Wake Alpha/ })).toBeTruthy();
  expect(close).not.toHaveBeenCalled();
});

it.each([
  ["payer with the same name", [sleeping("Alpha", "team-b", 120, false)]],
  [
    "rate with the same rounded price",
    [sleeping("Alpha", "team-a", 121, false)],
  ],
  ["burst ownership", [sleeping("Alpha", "team-a", 120, true)]],
  ["removal", []],
] as const)(
  "refuses a stale terminal wake after a change in %s",
  (_reason, current) => {
    render(<Search query="Alpha" />);
    const row = screen.getByRole("option", { name: /Wake Alpha/ });
    live = current;
    fireEvent.click(row);
    expect(wakeSandboxOnPick).not.toHaveBeenCalled();
    expect(screen.queryByRole("option", { name: /\/work\/Alpha/ })).toBeNull();
  },
);
