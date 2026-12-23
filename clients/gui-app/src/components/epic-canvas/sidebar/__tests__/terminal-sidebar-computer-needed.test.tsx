import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { TooltipProvider } from "@/components/ui/tooltip";
import { SnapshotLoadingProvider } from "@/components/epic-canvas/snapshots/snapshot-loading-context";
import { UNKNOWN_HOST_PLACEHOLDER } from "@/lib/host/constants";
import { useAddHostDialogStore } from "@/stores/settings/add-host-dialog-store";

/**
 * A task served from Traycer cloud, which holds no terminals: the sidebar list
 * is one "Connect a computer" button and reads nothing, instead of the pool's
 * refusal, a greyed Retry or a spinner that never ends.
 */

const KNOWN_HOST_IDS = ["known-host-1", "known-host-2"];
const openSettings = vi.hoisted(() => vi.fn());
const reads = vi.hoisted(
  (): { listClient: unknown; authorityHostId: string | null } => ({
    listClient: undefined,
    authorityHostId: null,
  }),
);
const sessionClientRequest = vi.hoisted(() => vi.fn());

vi.mock("@/lib/host", () => ({
  useHostDirectory: () => ({ findById: () => null }),
  useHostBinding: () => ({ directory: { knownHostIds: () => KNOWN_HOST_IDS } }),
}));
vi.mock("@/stores/tabs/use-system-tab-modal", () => ({
  useSystemTabModalActions: () => ({ openSettings }),
}));
vi.mock("@/hooks/terminal/use-task-home-directory", () => ({
  useTaskHomeDirectory: () => null,
  useTaskHomeDirectoryFor: () => () => null,
}));
vi.mock("@/hooks/epic/use-epic-session-host-client", () => ({
  useEpicSessionHostClient: () => ({ request: sessionClientRequest }),
}));
vi.mock("@/hooks/epic/use-epic-session-host-id", () => ({
  useEpicSessionHostId: () => POOL_HOST_ID,
}));
// What a pool-bound list read would report if it were opened: a failure
// carrying the pool's refusal, and a pending state.
vi.mock("@/hooks/terminal/use-terminal-list-query", () => ({
  useTerminalList: (_scope: unknown, client: unknown) => {
    reads.listClient = client;
    return {
      data: undefined,
      isPending: client !== null,
      isError: client !== null,
      isFetching: false,
      error:
        client === null
          ? null
          : new Error("The server pool does not serve this method"),
      refetch: vi.fn(),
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
      scope: { kind: "epic", epicId: "epic-1" },
      capability: { status: "unknown" },
      canMutate: false,
      query: stubHostQueryResult(undefined),
      collection: undefined,
      coverage: null,
    };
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

function renderBody(): void {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  const tree: ReactNode = (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <SnapshotLoadingProvider
          value={{ snapshotLoaded: true, snapshotFetchError: null }}
        >
          <TerminalsPanelBody epicId="epic-1" tabId="tab-1" />
        </SnapshotLoadingProvider>
      </TooltipProvider>
    </QueryClientProvider>
  );
  render(tree);
}

describe("terminal sidebar list on Traycer cloud", () => {
  beforeEach(() => {
    reads.listClient = undefined;
    reads.authorityHostId = null;
    openSettings.mockClear();
    sessionClientRequest.mockClear();
    useAddHostDialogStore.getState().closeDialog();
  });
  afterEach(() => {
    cleanup();
  });

  it("shows only Connect a computer and reads nothing", () => {
    renderBody();

    expect(
      screen.getAllByRole("button", { name: "Connect a computer" }),
    ).toHaveLength(1);
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    expect(screen.queryByText("Loading terminals…")).toBeNull();
    expect(
      screen.queryByText("The server pool does not serve this method"),
    ).toBeNull();
    expect(reads.listClient).toBeNull();
    expect(reads.authorityHostId).toBe(UNKNOWN_HOST_PLACEHOLDER);
    expect(sessionClientRequest).not.toHaveBeenCalled();
  });

  it("opens Add a computer over Settings from the button", () => {
    renderBody();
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
