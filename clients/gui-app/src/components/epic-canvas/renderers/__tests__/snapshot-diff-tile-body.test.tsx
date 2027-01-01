import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { create } from "zustand";
import type { StoreApi, UseBoundStore } from "zustand";
import type { ChatAccumulatedFileChange } from "@traycer/protocol/host/agent/gui/subscribe";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostRpcRegistry } from "@/lib/host";
import type { AccumulatedChangeRow } from "@/lib/chat/accumulated-change-rows";
import {
  makeSnapshotCumulativeDiffTile,
  makeSnapshotHashDiffTile,
  makeSnapshotTextDiffTile,
} from "@/lib/chat/snapshot-diff-tile";
import { TileFindScope } from "@/components/epic-canvas/tile-find/tile-find-scope";
import {
  DEFAULT_DIFF_VIEWER_PREFERENCES,
  type DiffViewerPreferences,
} from "@/lib/diff/diff-viewer-preferences";
import {
  useTileFindStore,
  type DiffTileFindRenderer,
  type DiffTileFindSource,
  type TileFindStateSnapshot,
} from "@/stores/tile-find";
import type { TileKindId } from "@/stores/epics/canvas/tile-kinds";
import type {
  SnapshotDiffTilePayload,
  SnapshotDiffTileRef,
} from "@/stores/epics/canvas/types";
import { useSettingsStore } from "@/stores/settings/settings-store";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { TabHostProvider } from "../../tab-host-provider";
import { documentFileDiffCopy } from "@/lib/chat/file-edit-reason-copy";

interface SnapshotTestStore {
  readonly snapshotLoaded: boolean;
  readonly messages: [];
  readonly liveAssistantMessage: null;
  readonly accumulatedFileChanges: ReadonlyArray<ChatAccumulatedFileChange>;
  // Empty, and `transcriptDerived: null` with it: this fixture is the
  // pre-windowed line, where the contents ride the snapshot above.
  readonly accumulatedFileChangeSummaries: [];
  readonly transcriptDerived: null;
}

interface DiffPrimitiveCall {
  readonly patch: string;
  readonly mode: DiffViewerPreferences["mode"];
  readonly wordWrap: boolean;
  readonly backgrounds: boolean;
  readonly lineNumbers: boolean;
  readonly indicatorStyle: DiffViewerPreferences["indicatorStyle"];
}

interface SnapshotDiffQueryCall {
  readonly beforeHash: string | null;
  readonly afterHash: string | null;
  readonly enabled: boolean;
}

// Lint requires a typed mock return. Model just the fields the tile reads.
interface SnapshotDiffQueryResult {
  readonly data:
    | {
        readonly reason: "snapshot" | "binary";
        readonly beforeContent: string | null;
        readonly afterContent: string | null;
      }
    | undefined;
  readonly isLoading: boolean;
}

interface SnapshotResolveCumulativeDiffsCall {
  readonly payload: SnapshotDiffTilePayload;
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly epicId: string;
  readonly chatId: string;
  readonly hostRows: ReadonlyArray<AccumulatedChangeRow>;
  readonly hostRowsComplete: boolean;
  readonly inlineChanges: ReadonlyArray<ChatAccumulatedFileChange>;
  readonly enabled: boolean;
}

interface RegisterDiffTileFindAdapterCall {
  readonly tileInstanceId: string;
  readonly tileKind: TileKindId;
  readonly source: DiffTileFindSource;
  readonly renderer: DiffTileFindRenderer | null;
}

const state = vi.hoisted(() => ({
  reachability: "reachable",
  handle: null as {
    readonly store: UseBoundStore<StoreApi<SnapshotTestStore>>;
    // Digest lookups also need the epic, chat and file path.
    readonly epicId: string;
    readonly chatId: string;
  } | null,
  buildPatch: vi.fn(),
  diffPrimitiveCalls: [] as DiffPrimitiveCall[],
  // Verify PDF reads are disabled even if their results would be hidden.
  snapshotDiffQuery:
    vi.fn<(args: SnapshotDiffQueryCall) => SnapshotDiffQueryResult>(),
  cumulativeResolveCalls:
    vi.fn<(args: SnapshotResolveCumulativeDiffsCall) => void>(),
  registerDiffTileFindAdapterCalls:
    vi.fn<(args: RegisterDiffTileFindAdapterCall) => void>(),
}));

const SNAPSHOT_PATCH = [
  "diff --git a/src/a.ts b/src/a.ts",
  "--- a/src/a.ts",
  "+++ b/src/a.ts",
  "@@ -1 +1 @@",
  "-const label = 'OldName';",
  "+const label = 'NewName';",
  "",
].join("\n");

vi.mock("@/lib/registries/chat-session-registry", () => ({
  useChatSessionHandle: () => state.handle,
}));

// Keep the real tab host ID. The mocked query needs no live host client.
vi.mock("@/hooks/host/use-tab-host-client", () => ({
  useTabHostClient: () => null,
}));

vi.mock("@/hooks/snapshots/use-snapshot-diff-query", () => ({
  useSnapshotDiffQuery: (args: SnapshotDiffQueryCall) =>
    state.snapshotDiffQuery(args),
}));

// Wrap the resolver to observe enabled while preserving inline content.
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
        args: SnapshotResolveCumulativeDiffsCall,
      ) => {
        state.cumulativeResolveCalls(args);
        return actual.useSnapshotResolveCumulativeDiffs(args);
      },
    };
  },
);

// Record registration without bypassing the real Find store during replay.
vi.mock(
  "@/components/diff/use-register-diff-tile-find-adapter",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@/components/diff/use-register-diff-tile-find-adapter")
      >();
    return {
      ...actual,
      useRegisterDiffTileFindAdapter: (
        args: RegisterDiffTileFindAdapterCall,
      ) => {
        state.registerDiffTileFindAdapterCalls(args);
        return actual.useRegisterDiffTileFindAdapter(args);
      },
    };
  },
);

vi.mock("@/lib/diff/snapshot-diff-patch", () => ({
  buildSnapshotUnifiedPatchBundle: state.buildPatch,
}));

vi.mock("@/components/diff/diff-content-primitive", () => ({
  DiffContentFrame: (props: { readonly children: ReactNode }) => (
    <div data-testid="snapshot-diff-frame">{props.children}</div>
  ),
  DiffContentPrimitive: (props: DiffPrimitiveCall) => {
    state.diffPrimitiveCalls.push(props);
    return <div data-testid="snapshot-diff-primitive" />;
  },
}));

import { SnapshotDiffTile } from "../snapshot-diff-tile";

vi.mock("@/hooks/agent/use-host-reachability", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/agent/use-host-reachability")
  >()),
  useHostReachability: () => ({
    status: state.reachability,
    hostLabel: "Laptop",
  }),
}));

function cumulativeChange(
  filePath: string,
  beforeContent: string,
  afterContent: string,
): ChatAccumulatedFileChange {
  return {
    filePath,
    operation: "edit",
    diffSource: "snapshot",
    beforeContent,
    afterContent,
    reason: "snapshot",
    undoable: true,
  };
}

/** A binary PDF can belong to the change set without captured blobs. */
function binaryCumulativeChange(filePath: string): ChatAccumulatedFileChange {
  return {
    filePath,
    operation: "edit",
    diffSource: "none",
    beforeContent: null,
    afterContent: null,
    reason: "binary",
    undoable: true,
  };
}

function renderSnapshotTile(node: SnapshotDiffTileRef): void {
  // Both content hashes and accumulated digests use Query.
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    <QueryClientProvider client={queryClient}>
      <TabHostProvider hostId="host-1">
        <TileFindScope
          node={node}
          viewTabId="view-1"
          tileId={node.id}
          epicId="epic-1"
          isActive
        >
          <SnapshotDiffTile node={node} viewTabId="view-1" />
        </TileFindScope>
      </TabHostProvider>
    </QueryClientProvider>,
  );
}

describe("<SnapshotDiffTileBody />", () => {
  beforeEach(() => {
    state.reachability = "reachable";
    state.diffPrimitiveCalls = [];
    state.buildPatch.mockReset();
    state.buildPatch.mockImplementation(
      (args: { readonly ignoreWhitespace: boolean }) =>
        args.ignoreWhitespace ? "patch:ignore" : "patch:include",
    );
    state.snapshotDiffQuery.mockReset();
    state.snapshotDiffQuery.mockReturnValue({
      data: undefined,
      isLoading: false,
    });
    state.cumulativeResolveCalls.mockReset();
    state.registerDiffTileFindAdapterCalls.mockReset();
    state.handle = {
      epicId: "epic-1",
      chatId: "chat-1",
      store: create<SnapshotTestStore>(() => ({
        snapshotLoaded: true,
        messages: [],
        liveAssistantMessage: null,
        accumulatedFileChanges: [
          cumulativeChange("src/a.ts", "const a = 1;\n", "const a = 2;\n"),
        ],
        accumulatedFileChangeSummaries: [],
        transcriptDerived: null,
      })),
    };
    useSettingsStore.setState({
      diffViewerPreferences: DEFAULT_DIFF_VIEWER_PREFERENCES,
    });
  });

  afterEach(() => {
    cleanup();
    useTileFindStore.getState().resetForTests();
    vi.restoreAllMocks();
  });

  it("rerenders mounted snapshot diffs from global preferences", async () => {
    const node = makeSnapshotCumulativeDiffTile({
      hostId: "host-1",
      chatId: "chat-1",
      filePath: "src/a.ts",
    });
    renderSnapshotTile(node);

    expect(state.diffPrimitiveCalls.at(-1)).toMatchObject({
      patch: "patch:include",
      mode: "split",
      wordWrap: false,
      backgrounds: true,
      lineNumbers: true,
      indicatorStyle: "bars",
    });
    expect(state.buildPatch).toHaveBeenLastCalledWith({
      entries: [
        {
          filePath: "src/a.ts",
          beforeContent: "const a = 1;\n",
          afterContent: "const a = 2;\n",
        },
      ],
      ignoreWhitespace: false,
    });

    act(() => {
      useSettingsStore.getState().setDiffViewerPreferences({
        mode: "unified",
        wordWrap: true,
        ignoreWhitespace: true,
        backgrounds: false,
        lineNumbers: false,
        indicatorStyle: "none",
      });
    });

    await waitFor(() => {
      expect(state.diffPrimitiveCalls.at(-1)).toMatchObject({
        patch: "patch:ignore",
        mode: "unified",
        wordWrap: true,
        backgrounds: false,
        lineNumbers: false,
        indicatorStyle: "none",
      });
    });
    expect(state.buildPatch).toHaveBeenLastCalledWith({
      entries: [
        {
          filePath: "src/a.ts",
          beforeContent: "const a = 1;\n",
          afterContent: "const a = 2;\n",
        },
      ],
      ignoreWhitespace: true,
    });
  });

  it("keeps a host-backed diff behind the offline banner", () => {
    state.reachability = "unreachable";
    const node = makeSnapshotHashDiffTile({
      hostId: "host-1",
      chatId: "chat-1",
      filePath: "setup.sh",
      beforeHash: "before-hash",
      afterHash: "after-hash",
      title: null,
    });
    renderSnapshotTile(node);
    expect(
      screen
        .getByTestId(`snapshot-diff-tile-${node.id}`)
        .getAttribute("data-reason"),
    ).toBe("offline");
  });

  it("draws both saved texts even when the host is offline and no chat session exists", () => {
    state.reachability = "unreachable";
    state.handle = null;
    renderSnapshotTile(
      makeSnapshotTextDiffTile({
        hostId: "host-1",
        chatId: "chat-1",
        textId: "setup-script:version-1",
        filePath: "setup.sh",
        beforeContent: "echo base\n",
        afterContent: "echo proposed\n",
        title: "Setup script",
      }),
    );

    expect(screen.getByText("Setup script")).toBeTruthy();
    expect(screen.getByTestId("snapshot-diff-primitive")).toBeTruthy();
    expect(state.buildPatch).toHaveBeenLastCalledWith({
      entries: [
        {
          filePath: "setup.sh",
          beforeContent: "echo base\n",
          afterContent: "echo proposed\n",
        },
      ],
      ignoreWhitespace: false,
    });
  });

  it("replays the active search when a loading single-file snapshot diff becomes loaded", async () => {
    const node = makeSnapshotCumulativeDiffTile({
      hostId: "host-1",
      chatId: "chat-1",
      filePath: "src/a.ts",
    });
    const handleStore = create<SnapshotTestStore>(() => ({
      snapshotLoaded: false,
      messages: [],
      liveAssistantMessage: null,
      accumulatedFileChanges: [],
      accumulatedFileChangeSummaries: [],
      transcriptDerived: null,
    }));
    state.handle = { epicId: "epic-1", chatId: "chat-1", store: handleStore };
    state.buildPatch.mockReturnValue(SNAPSHOT_PATCH);

    renderSnapshotTile(node);

    await waitFor(() => {
      expect(tileSnapshot(node).coverageMessage).toBe(
        "Snapshot diff content is still loading.",
      );
    });
    act(() => {
      const store = useTileFindStore.getState();
      store.openForTile(node.instanceId);
      store.setMatchCase(node.instanceId, true);
      store.setQuery(node.instanceId, "NewName");
      store.search(node.instanceId);
    });
    expect(tileSnapshot(node)).toMatchObject({
      requestId: 1,
      status: "unavailable",
      query: "NewName",
      matchCase: true,
      total: 0,
      coverageMessage: "Snapshot diff content is still loading.",
    });

    act(() => {
      handleStore.setState({
        snapshotLoaded: true,
        accumulatedFileChanges: [
          cumulativeChange(
            "src/a.ts",
            "const label = 'OldName';\n",
            "const label = 'NewName';\n",
          ),
        ],
      });
    });

    await waitFor(() => {
      expect(tileSnapshot(node)).toMatchObject({
        requestId: 1,
        status: "ready",
        query: "NewName",
        matchCase: true,
        current: 1,
        total: 1,
        coverageMessage: null,
      });
    });
  });

  // The extension saves a round trip for blobs the snapshot never captured.
  it("renders the PDF copy and never issues the snapshot content query for a PDF filePath", () => {
    const node = makeSnapshotHashDiffTile({
      hostId: "host-1",
      chatId: "chat-1",
      filePath: "docs/report.pdf",
      beforeHash: "before-hash",
      afterHash: "after-hash",
      title: null,
    });

    renderSnapshotTile(node);

    expect(screen.getByText(documentFileDiffCopy("pdf"))).toBeTruthy();
    expect(
      screen.queryByTestId(`snapshot-diff-unavailable-${node.id}`),
    ).toBeNull();
    expect(state.snapshotDiffQuery).toHaveBeenCalledWith(
      expect.objectContaining({ enabled: false }),
    );
  });

  it("renders the Word document copy and never issues the snapshot content query for a .docx filePath", () => {
    const node = makeSnapshotHashDiffTile({
      hostId: "host-1",
      chatId: "chat-1",
      filePath: "docs/report.docx",
      beforeHash: "before-hash",
      afterHash: "after-hash",
      title: null,
    });

    renderSnapshotTile(node);

    expect(screen.getByText(documentFileDiffCopy("docx"))).toBeTruthy();
    expect(
      screen.queryByTestId(`snapshot-diff-unavailable-${node.id}`),
    ).toBeNull();
    expect(state.snapshotDiffQuery).toHaveBeenCalledWith(
      expect.objectContaining({ enabled: false }),
    );
  });

  // Even a binary response must yield to the path-specific PDF message.
  it("renders the PDF copy over the resolved-content branch even when the query would answer binary", () => {
    state.snapshotDiffQuery.mockReturnValue({
      data: { reason: "binary", beforeContent: null, afterContent: null },
      isLoading: false,
    });
    const node = makeSnapshotHashDiffTile({
      hostId: "host-1",
      chatId: "chat-1",
      filePath: "docs/report.pdf",
      beforeHash: "before-hash",
      afterHash: "after-hash",
      title: null,
    });

    renderSnapshotTile(node);

    expect(screen.getByText(documentFileDiffCopy("pdf"))).toBeTruthy();
    expect(
      screen.queryByTestId(`snapshot-diff-unavailable-${node.id}`),
    ).toBeNull();
  });

  // Without hash endpoints, use the cumulative path to skip the same fetch.
  it("renders the PDF copy and short-circuits the cumulative resolver for a PDF filePath", () => {
    state.handle?.store.setState({
      accumulatedFileChanges: [binaryCumulativeChange("docs/report.pdf")],
    });
    const node = makeSnapshotCumulativeDiffTile({
      hostId: "host-1",
      chatId: "chat-1",
      filePath: "docs/report.pdf",
    });

    renderSnapshotTile(node);

    expect(screen.getByText(documentFileDiffCopy("pdf"))).toBeTruthy();
    expect(
      screen.queryByTestId(`snapshot-diff-unavailable-${node.id}`),
    ).toBeNull();
    expect(state.cumulativeResolveCalls).toHaveBeenCalledWith(
      expect.objectContaining({ enabled: false }),
    );
  });

  // A complete set determines membership. The extension controls rendering
  // only after that check, or a reverted PDF could linger in Find.
  it("falls through to source-unavailable for a cumulative PDF reverted out of a complete set", () => {
    const node = makeSnapshotCumulativeDiffTile({
      hostId: "host-1",
      chatId: "chat-1",
      filePath: "docs/report.pdf",
    });

    renderSnapshotTile(node);

    expect(
      screen.getByTestId(`snapshot-diff-unavailable-${node.id}`),
    ).toBeTruthy();
    expect(screen.queryByText(documentFileDiffCopy("pdf"))).toBeNull();
  });

  // Find still needs the file identity and a reason it cannot search the PDF.
  it("registers a metadata-only find source with the PDF coverage message for the PDF branch", () => {
    const node = makeSnapshotHashDiffTile({
      hostId: "host-1",
      chatId: "chat-1",
      filePath: "docs/report.pdf",
      beforeHash: "before-hash",
      afterHash: "after-hash",
      title: null,
    });

    renderSnapshotTile(node);

    const registration = state.registerDiffTileFindAdapterCalls.mock.calls
      .map(([call]) => call)
      .find((call) => call.source.kind === "metadata-partial");
    if (registration === undefined) {
      throw new Error("expected a metadata-partial find registration");
    }
    expect(registration.source.coverageMessage).toBe(
      "Document content is not searchable; only file metadata was searched.",
    );
    if (registration.source.index === null) {
      throw new Error("expected a find index on the PDF source");
    }
    expect(registration.source.index.units).toHaveLength(1);
    expect(registration.source.index.units[0]?.filePath).toBe(
      "docs/report.pdf",
    );
  });
});

function tileSnapshot(node: SnapshotDiffTileRef): TileFindStateSnapshot {
  const snapshot =
    useTileFindStore.getState().uiByTileInstanceId[node.instanceId]
      ?.lastSnapshot;
  if (snapshot === undefined) {
    throw new Error(`Missing tile find snapshot for ${node.instanceId}`);
  }
  return snapshot;
}
