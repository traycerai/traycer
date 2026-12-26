// A snapshot diff tile of a chat whose computer is unreachable: the snapshot
// blobs live only on that computer, so the REAL tile sends no snapshot read and
// names it. Reachability is the computer's own (its host directory entry), never
// which peer serves the chat: the cloud also serves a chat its reachable
// computer evicted, and a computer still being checked or started is not yet
// known to be out of reach. In all of those the reads go to the tab's host.
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { create } from "zustand";
import type { StoreApi, UseBoundStore } from "zustand";
import {
  POOL_HOST_ID,
  type HostDirectoryEntry,
} from "@traycer-clients/shared/host-client/host-directory";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import {
  HostDirectoryReadingContext,
  type HostDirectoryReading,
} from "@/hooks/host/use-host-directory-reading";
import type { ChatAccumulatedFileChange } from "@traycer/protocol/host/agent/gui/subscribe";
import {
  makeSnapshotCumulativeDiffTile,
  makeSnapshotHashDiffTile,
} from "@/lib/chat/snapshot-diff-tile";
import { TileFindScope } from "@/components/epic-canvas/tile-find/tile-find-scope";
import type { SnapshotDiffTileRef } from "@/stores/epics/canvas/types";
import { useTileFindStore } from "@/stores/tile-find";
import { TabHostProvider } from "../../tab-host-provider";
import { SnapshotDiffTileBody } from "../snapshot-diff-tile-body";

const HOST_ID = "host-1";

const COMPUTER_ENTRY: HostDirectoryEntry = {
  ...mockLocalHostEntry,
  hostId: HOST_ID,
  label: "Studio Mac",
};
/** The host directory as `useHostReachability` reads the chat's computer from it. */
const COMPUTER: Record<
  "reachable" | "unreachable" | "checking" | "host-starting",
  HostDirectoryReading
> = {
  reachable: { entries: [COMPUTER_ENTRY], loading: false },
  unreachable: {
    entries: [{ ...COMPUTER_ENTRY, transportDialability: "not-dialable" }],
    loading: false,
  },
  checking: { entries: undefined, loading: true },
  "host-starting": { entries: [], loading: false },
};

interface SnapshotTestStore {
  readonly snapshotLoaded: boolean;
  readonly messages: [];
  readonly liveAssistantMessage: null;
  readonly accumulatedFileChanges: ReadonlyArray<ChatAccumulatedFileChange>;
  readonly accumulatedFileChangeSummaries: [];
  readonly transcriptDerived: null;
}

interface SnapshotReadCall {
  readonly client: unknown;
  readonly enabled: boolean;
}

const state = vi.hoisted(() => ({
  handle: null as {
    readonly store: UseBoundStore<StoreApi<SnapshotTestStore>>;
    readonly epicId: string;
    readonly chatId: string;
    readonly servingHostId: string;
  } | null,
  tabClient: { tab: true },
  segmentReads: [] as SnapshotReadCall[],
  cumulativeReads: [] as SnapshotReadCall[],
}));

vi.mock("@/lib/registries/chat-session-registry", () => ({
  useChatSessionHandle: () => state.handle,
}));
vi.mock("@/hooks/host/use-tab-host-client", () => ({
  useTabHostClient: () => state.tabClient,
}));
vi.mock("@/hooks/snapshots/use-snapshot-diff-query", () => ({
  useSnapshotDiffQuery: (args: SnapshotReadCall) => {
    state.segmentReads.push(args);
    return { data: undefined, isLoading: false };
  },
}));
vi.mock(
  "@/hooks/snapshots/use-snapshot-resolve-cumulative-diffs",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@/hooks/snapshots/use-snapshot-resolve-cumulative-diffs")
      >();
    return {
      ...actual,
      useSnapshotResolveCumulativeDiffs: (
        args: Parameters<typeof actual.useSnapshotResolveCumulativeDiffs>[0],
      ) => {
        state.cumulativeReads.push(args);
        return actual.useSnapshotResolveCumulativeDiffs(args);
      },
    };
  },
);
vi.mock("@/components/diff/diff-content-primitive", () => ({
  DiffContentFrame: (props: { readonly children: ReactNode }) => (
    <div data-testid="snapshot-diff-frame">{props.children}</div>
  ),
  DiffContentPrimitive: () => <div data-testid="snapshot-diff-primitive" />,
}));

function renderTile(
  node: SnapshotDiffTileRef,
  directory: HostDirectoryReading,
  tabHostId: string,
): void {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    <QueryClientProvider client={queryClient}>
      <HostDirectoryReadingContext
        value={{
          ...directory,
          listedHostIds: directory.loading
            ? null
            : new Set(directory.entries?.map((entry) => entry.hostId)),
        }}
      >
        <TabHostProvider hostId={tabHostId}>
          <TileFindScope
            node={node}
            viewTabId="view-1"
            tileId={node.id}
            epicId="epic-1"
            isActive
          >
            <SnapshotDiffTileBody node={node} viewTabId="view-1" />
          </TileFindScope>
        </TabHostProvider>
      </HostDirectoryReadingContext>
    </QueryClientProvider>,
  );
}

function serveChatFrom(servingHostId: string): void {
  state.handle = {
    epicId: "epic-1",
    chatId: "chat-1",
    servingHostId,
    store: create<SnapshotTestStore>(() => ({
      snapshotLoaded: true,
      messages: [],
      liveAssistantMessage: null,
      accumulatedFileChanges: [],
      accumulatedFileChangeSummaries: [],
      transcriptDerived: null,
    })),
  };
}

function segmentTile(): SnapshotDiffTileRef {
  return makeSnapshotHashDiffTile({
    hostId: HOST_ID,
    chatId: "chat-1",
    filePath: "src/a.ts",
    beforeHash: "before-hash",
    afterHash: "after-hash",
    title: null,
  });
}

function cumulativeTile(): SnapshotDiffTileRef {
  return makeSnapshotCumulativeDiffTile({
    hostId: HOST_ID,
    chatId: "chat-1",
    filePath: "src/a.ts",
  });
}

/** Every `enabled` value the tile passed a read hook, each once. */
function enabledValues(calls: readonly SnapshotReadCall[]): boolean[] {
  return [...new Set(calls.map((call) => call.enabled))];
}

beforeEach(() => {
  state.segmentReads = [];
  state.cumulativeReads = [];
});

afterEach(() => {
  cleanup();
  useTileFindStore.getState().resetForTests();
});

describe("<SnapshotDiffTileBody /> in a chat whose computer is unreachable", () => {
  it("sends no segment read and says the diff is on the computer", () => {
    serveChatFrom(POOL_HOST_ID);
    const node = segmentTile();

    renderTile(node, COMPUTER.unreachable, HOST_ID);

    const banner = screen.getByTestId(`snapshot-diff-on-computer-${node.id}`);
    expect(banner.textContent).toContain(
      "which is currently unreachable. The diff will load once that host is back.",
    );
    expect(enabledValues(state.segmentReads)).toEqual([false]);
  });

  it("sends no cumulative read and says the diff is on the computer", () => {
    serveChatFrom(POOL_HOST_ID);
    const node = cumulativeTile();

    renderTile(node, COMPUTER.unreachable, HOST_ID);

    expect(
      screen.getByTestId(`snapshot-diff-on-computer-${node.id}`),
    ).toBeTruthy();
    expect(enabledValues(state.cumulativeReads)).toEqual([false]);
    expect(enabledValues(state.segmentReads)).toEqual([false]);
  });
});

describe("<SnapshotDiffTileBody /> in a chat whose computer is not known to be unreachable", () => {
  it.each([
    ["reachable and the cloud serves a chat it evicted", "reachable"],
    ["still being checked", "checking"],
    ["starting", "host-starting"],
  ] as const)(
    "reads the segment from the tab's host and draws no line while the computer is %s",
    (_name, reachability) => {
      serveChatFrom(POOL_HOST_ID);
      const node = segmentTile();

      renderTile(node, COMPUTER[reachability], HOST_ID);

      expect(
        screen.queryByTestId(`snapshot-diff-on-computer-${node.id}`),
      ).toBeNull();
      expect(state.segmentReads.at(-1)).toMatchObject({
        client: state.tabClient,
        enabled: true,
      });
    },
  );

  it("reads the segment from the tab's host while the computer serves the chat live", () => {
    serveChatFrom(HOST_ID);
    const node = segmentTile();

    renderTile(node, COMPUTER.reachable, HOST_ID);

    expect(
      screen.queryByTestId(`snapshot-diff-on-computer-${node.id}`),
    ).toBeNull();
    expect(state.segmentReads.at(-1)).toMatchObject({
      client: state.tabClient,
      enabled: true,
    });
  });
});

describe("<SnapshotDiffTileBody /> bound to Traycer cloud", () => {
  it.each([
    ["segment", segmentTile],
    ["cumulative", cumulativeTile],
  ] as const)(
    "sends no %s read and names the host, whatever the directory says of a computer",
    (_name, makeTile) => {
      serveChatFrom(POOL_HOST_ID);
      const node = makeTile();

      renderTile(node, COMPUTER.reachable, POOL_HOST_ID);

      const banner = screen.getByTestId(`snapshot-diff-on-computer-${node.id}`);
      expect(banner.textContent).toBe("This change is on the host.");
      expect(enabledValues(state.segmentReads)).toEqual([false]);
      expect(enabledValues(state.cumulativeReads)).toEqual([false]);
    },
  );
});
