import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render } from "@testing-library/react";
import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { TooltipProvider } from "@/components/ui/tooltip";
import { SnapshotLoadingProvider } from "@/components/epic-canvas/snapshots/snapshot-loading-context";

const TAB_ID = "tab-1";

const refetch = vi.fn();
const listState = vi.hoisted<{ isFetching: boolean; isError: boolean }>(() => ({
  isFetching: false,
  isError: true,
}));
// The durable list's own read, which fails with no collection when it is set.
const durableRead = vi.hoisted<{ failed: boolean }>(() => ({ failed: false }));
const durableRefetch = vi.hoisted(() => vi.fn());

// The sidebar is outside every tile `TabHostProvider`, so its client and its
// ref host both come from the Epic SESSION - not from the app-wide effective
// host, which this panel deliberately no longer reads.
// A terminal's task directory is named by its host's directory row; this
// suite has no host directory and no task terminal in the task's own folder.
// With no binding there is no local machine, so Retry's pool rule
// (`usePoolComputerUnavailable`) reads no local host id.
vi.mock("@/lib/host", () => ({
  useHostDirectory: () => ({ findById: () => null }),
  useHostBinding: () => null,
}));
vi.mock("@/hooks/terminal/use-task-home-directory", () => ({
  useTaskHomeDirectory: () => null,
  useTaskHomeDirectoryFor: () => () => null,
}));
vi.mock("@/hooks/epic/use-epic-session-host-client", () => ({
  useEpicSessionHostClient: () => null,
}));

vi.mock("@/hooks/epic/use-epic-session-host-id", () => ({
  useEpicSessionHostId: () => "host-1",
}));

// The stranded state this guards: `terminal.list` errored (transport already
// retried), no automatic refetch route exists, and the panel must offer a
// manual way back.
vi.mock("@/hooks/terminal/use-terminal-list-query", () => ({
  useTerminalList: () => ({
    data: undefined,
    isPending: false,
    isError: listState.isError,
    isFetching: listState.isFetching,
    error: listState.isError
      ? new Error("WebSocket dial timed out after 10000ms")
      : null,
    refetch,
  }),
}));

vi.mock("@/hooks/terminal/use-terminal-kill-for-mutation", () => ({
  useTerminalKillFor: () => ({ mutate: vi.fn(), isPending: false }),
}));

vi.mock("@/hooks/terminal/use-terminal-rename-for-mutation", () => ({
  useTerminalRenameFor: () => ({ mutate: vi.fn(), isPending: false }),
}));

vi.mock("@/hooks/terminal/use-plain-terminal-authority", () => ({
  useHostPlainTerminalAuthority: () =>
    durableRead.failed
      ? {
          capability: {
            status: "capable",
            schemaVersion: { major: 2, minor: 1 },
          },
          canMutate: false,
          collection: undefined,
          terminals: [],
          query: {
            ...stubHostQueryResult(undefined),
            isError: true,
            error: new Error(
              "Remote session dropped before the response arrived",
            ),
            refetch: durableRefetch,
          },
        }
      : {
          capability: { status: "legacy" },
          canMutate: false,
          query: stubHostQueryResult(undefined),
        },
}));

vi.mock("@/hooks/terminal/use-plain-terminal-mutations", () => ({
  useHostPlainTerminalMutations: () => ({
    close: { mutateAsync: vi.fn(), isPending: false },
    rename: { mutate: vi.fn(), isPending: false },
  }),
}));

vi.mock("@/lib/terminals/resolve-plain-terminal-owner-client", () => ({
  useResolvePlainTerminalOwnerHostClient: () => () => null,
}));

import { TerminalsPanelBody } from "../epic-terminal-sidebar";
import { stubHostQueryResult } from "@/lib/host/test-support/stub-host-query-result";

function wrapper(node: ReactNode): ReactNode {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  return (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <SnapshotLoadingProvider
          value={{ snapshotLoaded: true, snapshotFetchError: null }}
        >
          {node}
        </SnapshotLoadingProvider>
      </TooltipProvider>
    </QueryClientProvider>
  );
}

describe("terminal sidebar error-state Retry", () => {
  beforeEach(() => {
    refetch.mockClear();
    durableRefetch.mockClear();
    listState.isFetching = false;
    listState.isError = true;
    durableRead.failed = false;
  });

  afterEach(() => {
    cleanup();
  });

  it("shows the error with a Retry button that refetches the list", () => {
    const { getByRole, getByText } = render(
      wrapper(<TerminalsPanelBody epicId="epic-1" tabId={TAB_ID} />),
    );

    getByText("WebSocket dial timed out after 10000ms");

    const retry = getByRole("button", { name: "Retry" });
    fireEvent.click(retry);
    expect(refetch).toHaveBeenCalledTimes(1);
  });

  it("disables Retry while the refetch is in flight, keeping the label", () => {
    listState.isFetching = true;
    const { getByRole } = render(
      wrapper(<TerminalsPanelBody epicId="epic-1" tabId={TAB_ID} />),
    );

    // The accessible name stays "Retry" mid-flight - the spinner is
    // `aria-hidden`, so the label never swaps to "Retrying...".
    const retry = getByRole("button", { name: "Retry" });
    expect(retry).toHaveProperty("disabled", true);
    fireEvent.click(retry);
    expect(refetch).not.toHaveBeenCalled();
  });

  it("shows the error with Retry, not the loading copy, when only the durable list read failed, and Retry asks that read again", () => {
    listState.isError = false;
    durableRead.failed = true;
    const { getByRole, getByText, queryByText } = render(
      wrapper(<TerminalsPanelBody epicId="epic-1" tabId={TAB_ID} />),
    );

    getByText("Remote session dropped before the response arrived");
    expect(queryByText("Loading terminals…")).toBeNull();

    fireEvent.click(getByRole("button", { name: "Retry" }));
    expect(durableRefetch).toHaveBeenCalledTimes(1);
  });
});
