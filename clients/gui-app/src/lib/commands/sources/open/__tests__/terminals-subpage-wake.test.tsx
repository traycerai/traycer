import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import type { SandboxWakeOutcome } from "@traycer-clients/shared/host-client/sandbox-control";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import { OpenerRowsProvider } from "@/components/command-palette/opener-rows";
import { OpenerRootSearchView } from "@/components/command-palette/palette-cmdk";
import { usePaletteController } from "@/components/command-palette/palette-cmdk-controller";
import { stubRouter } from "@/components/epic-canvas/canvas/__tests__/pane-opener-test-fixture";
import {
  hostOptionsFixture,
  hostScopeOptionFixture,
} from "@/components/settings/host-scope/host-scope-fixture";
import type { HostScopeOption } from "@/components/settings/host-scope/host-scope-model";
import { Command, CommandInput, CommandList } from "@/components/ui/command";
import { useBrowserHostCommandGuard } from "@/components/command-palette/use-browser-host-command-guard";
import {
  sandboxHostEntryFixture,
  sandboxHostListItemFixture,
  sandboxSummaryFixture,
} from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import { openSource } from "@/lib/commands/sources/open.source";
import type { CommandContext } from "@/lib/commands/types";
import { wakeSandboxOnPickWithOutcome } from "@/lib/sandboxes/sandbox-wake";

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
  return sleepingAt(
    hostId,
    owner,
    { awakeMc, suspendedMc: 4, stoppedMc: 2 },
    burst,
  );
}

function sleepingAt(
  hostId: string,
  owner: string,
  priceMcPerHour: SandboxSummary["priceMcPerHour"],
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
      registryState: state,
      frozen: false,
      ownerKind: "team",
      teamOwned: true,
      summary: sandboxSummaryFixture({
        id: `box-${hostId}`,
        hostId,
        state,
        burst,
        priceMcPerHour,
      }),
    },
  });
}

const offered = [
  sleeping("Alpha", "team-a", 120, false),
  sleeping("Beta", "team-a", 120, false),
];
let listed: readonly HostScopeOption[];
let live: readonly HostScopeOption[];
const close = vi.fn();
const workspaceReads = new Set<string>();
beforeEach(() => {
  vi.mocked(wakeSandboxOnPickWithOutcome).mockReset();
  close.mockClear();
  workspaceReads.clear();
  listed = offered;
  live = offered;
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

vi.mock("@/lib/sandboxes/sandbox-wake", () => ({
  wakeSandboxOnPickWithOutcome: vi.fn(),
}));
vi.mock("@/components/settings/host-scope/use-host-options", () => ({
  useHostOptions: () =>
    hostOptionsFixture({ hosts: listed, readHosts: () => live }),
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
  }) => {
    if (enabled) workspaceReads.add(client.hostId);
    // A disabled observer may still have a cached directory.
    return {
      isPending: false,
      isError: false,
      isFetching: false,
      data: { rows: [], folderlessCwd: `/work/${client.hostId}` },
    };
  },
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
  const guard = useBrowserHostCommandGuard("palette");
  return (
    <Command shouldFilter={false} {...guard.handlers}>
      <CommandInput />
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

it("indexes sleeping hosts without waking them and waits for the chosen host to be awake before reading folders", async () => {
  const pending = Promise.withResolvers<SandboxWakeOutcome | null>();
  vi.mocked(wakeSandboxOnPickWithOutcome).mockReturnValueOnce(pending.promise);
  const view = render(<Search query="unrelated" />);
  expect(wakeSandboxOnPickWithOutcome).not.toHaveBeenCalled();
  view.rerender(<Search query="terminal" />);
  const beta = screen.getByRole("option", { name: /Wake Beta/ });
  expect(beta.textContent).toContain(
    "Wakes on selection · $0.12 an hour while awake · uses Acme's credits",
  );
  expect(screen.queryByRole("option", { name: /\/work\/Beta/ })).toBeNull();
  expect(wakeSandboxOnPickWithOutcome).not.toHaveBeenCalled();

  fireEvent.click(beta);

  const waking = screen.getByRole("option", { name: /Wake Beta/ });
  expect(waking.getAttribute("aria-disabled")).toBe("true");
  fireEvent.click(waking);
  expect(wakeSandboxOnPickWithOutcome).toHaveBeenCalledExactlyOnceWith(
    offered[1],
    "open-terminal",
  );
  expect([...workspaceReads]).toEqual(["home"]);
  expect(screen.queryByRole("option", { name: /\/work\/Beta/ })).toBeNull();

  await act(async () => {
    pending.resolve({ kind: "awake" });
    await pending.promise;
  });

  expect([...workspaceReads]).toEqual(["home", "Beta"]);
  expect(screen.getByRole("option", { name: /\/work\/Beta/ })).toBeTruthy();
  expect(screen.getByRole("option", { name: /Wake Alpha/ })).toBeTruthy();
  expect(close).not.toHaveBeenCalled();
});

it("keeps a refused wake retryable on the same page without exposing cached folders", async () => {
  render(<Search query="Alpha" />);
  async function pick(outcome: SandboxWakeOutcome) {
    const wake = Promise.resolve(outcome);
    vi.mocked(wakeSandboxOnPickWithOutcome).mockReturnValueOnce(wake);
    await act(async () => {
      fireEvent.click(screen.getByRole("option", { name: /Wake Alpha/ }));
      await wake;
    });
  }

  await pick({ kind: "credit-gate", shortfallMc: 120, burnMcPerHour: 120 });

  expect(workspaceReads.has("Alpha")).toBe(false);
  expect(screen.queryByRole("option", { name: /\/work\/Alpha/ })).toBeNull();
  expect(close).not.toHaveBeenCalled();
  await pick({ kind: "awake" });

  expect(wakeSandboxOnPickWithOutcome).toHaveBeenCalledTimes(2);
  expect(screen.getByRole("option", { name: /\/work\/Alpha/ })).toBeTruthy();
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
    expect(wakeSandboxOnPickWithOutcome).not.toHaveBeenCalled();
    expect(screen.queryByRole("option", { name: /\/work\/Alpha/ })).toBeNull();
  },
);

it("asks before waking at a price it doesn't know, and wakes on a later run", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const unpriced = sleepingAt("Alpha", "team-a", null, false);
  listed = [unpriced];
  live = listed;
  const wake = Promise.resolve<SandboxWakeOutcome>({ kind: "awake" });
  vi.mocked(wakeSandboxOnPickWithOutcome).mockReturnValue(wake);
  render(<Search query="Alpha" />);

  fireEvent.click(screen.getByRole("option", { name: /Wake Alpha/ }));

  expect(wakeSandboxOnPickWithOutcome).not.toHaveBeenCalled();
  const asked = screen.getByRole("option", { name: /Wake Alpha/ });
  expect(asked.textContent).toContain("Its price isn't known here.");
  expect(asked.textContent).toContain(
    "Nothing has started. Press again to start it anyway.",
  );

  vi.setSystemTime(Date.now() + 501);
  await act(async () => {
    fireEvent.click(asked);
    await wake;
  });

  expect(wakeSandboxOnPickWithOutcome).toHaveBeenCalledExactlyOnceWith(
    unpriced,
    "open-terminal",
  );
});

function selectByArrow(): HTMLElement {
  const input = screen.getByRole("combobox");
  // Away and back: an arrow is what arms a row for Enter.
  for (const key of ["ArrowDown", "ArrowUp"]) {
    fireEvent.keyDown(input, { key });
    fireEvent.keyUp(input, { key });
  }
  expect(screen.getByRole("option", { selected: true })).toBe(
    screen.getByRole("option", { name: /Wake Alpha/ }),
  );
  return input;
}

it("wakes at an unknown price on a second Enter with no arrow between, and not on a repeated one", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  listed = [sleepingAt("Alpha", "team-a", null, false)];
  live = listed;
  const wake = Promise.resolve<SandboxWakeOutcome>({ kind: "awake" });
  vi.mocked(wakeSandboxOnPickWithOutcome).mockReturnValue(wake);
  render(<Search query="Alpha" />);
  const input = selectByArrow();

  fireEvent.keyDown(input, { key: "Enter" });
  expect(wakeSandboxOnPickWithOutcome).not.toHaveBeenCalled();
  expect(
    screen.getByRole("option", { name: /Wake Alpha/ }).textContent,
  ).toContain("Press again to start it anyway.");

  vi.setSystemTime(Date.now() + 501);
  fireEvent.keyDown(input, { key: "Enter", repeat: true });
  expect(wakeSandboxOnPickWithOutcome).not.toHaveBeenCalled();

  await act(async () => {
    fireEvent.keyDown(input, { key: "Enter" });
    await wake;
  });
  expect(wakeSandboxOnPickWithOutcome).toHaveBeenCalledTimes(1);
});

it("runs a priced row once, and not again on an Enter with no arrow between", async () => {
  const wake = Promise.resolve<SandboxWakeOutcome>({
    kind: "credit-gate",
    shortfallMc: 120,
    burnMcPerHour: 120,
  });
  vi.mocked(wakeSandboxOnPickWithOutcome).mockReturnValue(wake);
  render(<Search query="Alpha" />);
  const input = selectByArrow();

  await act(async () => {
    fireEvent.keyDown(input, { key: "Enter" });
    await wake;
  });
  // The refused wake leaves the row, enabled and still selected.
  expect(
    screen
      .getByRole("option", { name: /Wake Alpha/ })
      .getAttribute("aria-disabled"),
  ).not.toBe("true");
  fireEvent.keyDown(input, { key: "Enter" });

  expect(wakeSandboxOnPickWithOutcome).toHaveBeenCalledTimes(1);
});
