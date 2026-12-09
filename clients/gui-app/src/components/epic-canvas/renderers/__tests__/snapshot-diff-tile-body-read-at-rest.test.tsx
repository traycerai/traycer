// A snapshot diff tile of a chat Traycer cloud serves (`handle.servingHostId`
// is the pool: the chat is at rest, or its computer is offline): the snapshot
// blobs live only on the chat's computer, so the REAL tile sends no snapshot
// read and names that computer. While the computer serves the chat live, the
// segment read goes to the tab's host, as before.
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { create } from "zustand";
import type { StoreApi, UseBoundStore } from "zustand";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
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

function renderTile(node: SnapshotDiffTileRef): void {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    <QueryClientProvider client={queryClient}>
      <TabHostProvider hostId={HOST_ID}>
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

describe("<SnapshotDiffTileBody /> in a chat read from Traycer cloud", () => {
  it("sends no segment read and says the diff is on the computer", () => {
    serveChatFrom(POOL_HOST_ID);
    const node = segmentTile();

    renderTile(node);

    const banner = screen.getByTestId(`snapshot-diff-on-computer-${node.id}`);
    expect(banner.textContent).toContain(
      "which is currently unreachable. The diff will load once that host is back.",
    );
    expect(enabledValues(state.segmentReads)).toEqual([false]);
  });

  it("sends no cumulative read and says the diff is on the computer", () => {
    serveChatFrom(POOL_HOST_ID);
    const node = cumulativeTile();

    renderTile(node);

    expect(
      screen.getByTestId(`snapshot-diff-on-computer-${node.id}`),
    ).toBeTruthy();
    expect(enabledValues(state.cumulativeReads)).toEqual([false]);
    expect(enabledValues(state.segmentReads)).toEqual([false]);
  });

  it("reads the segment from the tab's host while the computer serves the chat live", () => {
    serveChatFrom(HOST_ID);
    const node = segmentTile();

    renderTile(node);

    expect(
      screen.queryByTestId(`snapshot-diff-on-computer-${node.id}`),
    ).toBeNull();
    expect(state.segmentReads.at(-1)).toMatchObject({
      client: state.tabClient,
      enabled: true,
    });
  });
});
