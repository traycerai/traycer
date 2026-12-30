import { QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  DeletedArtifactEntry,
  DeletedArtifactsListResponseV20,
  DeletedArtifactsReadResponse,
} from "@traycer/protocol/host/epic/artifact-versions";
import type { EpicReadArtifactObjectResponse } from "@traycer/protocol/host/epic/artifact-objects";
import type { PermissionRole } from "@traycer/protocol/host/epic/unary-schemas";
import { makeDeletedArtifactsTileRef } from "@/stores/epics/canvas/tile-schema/deleted-artifacts-tile";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { NO_OUTSIDE_REFERENCE } from "@/lib/sandbox/artifact-serving";
import { createAppQueryClient } from "@/lib/query-client";
import { TabBodySelectedContext } from "@/components/epic-canvas/canvas/tab-body-selected-context";
import { PaneVisibilityContext } from "@/components/epic-tabs/pane-visibility-context";
import { TileFindScope } from "@/components/epic-canvas/tile-find/tile-find-scope";
import { openActiveTileFind } from "@/lib/commands/tile-find";
import { useTileFindStore } from "@/stores/tile-find";
import { EpicSessionContext } from "@/lib/registries/epic-session-registry";
import { absentLaneUnaries } from "@/stores/epics/open-epic/test-support/absent-lane-unaries";
import {
  openLaneRig,
  type LaneRig,
} from "@/stores/epics/open-epic/test-support/lane-arm-rig";
import { WHOLE_LIST_MODE } from "@/stores/epics/open-epic/test-support/whole-list-mode";

const state = vi.hoisted(() => ({
  entries: [] as DeletedArtifactEntry[],
  blobs: new Map<string, string>(),
  error: false,
  previewLoading: false,
  previewError: false,
  available: true,
  permissionRole: "owner" as PermissionRole | null,
  reads: new Map<string, DeletedArtifactsReadResponse>(),
  reach: new Map<string, EpicReadArtifactObjectResponse>(),
  failingMethod: null as string | null,
  paneVisible: true,
  tabSelected: true,
  /** Sends `epic.deletedArtifacts.read` through the real hook and its cache. */
  cachedReads: false,
  /** Every read the real hook sent the host. */
  sentReads: [] as unknown[],
  queryCalls: [] as Array<{
    readonly method: string;
    readonly params: Record<string, unknown>;
    readonly cacheKeyIdentity: ReadonlyArray<string> | undefined;
    readonly enabled: boolean;
    readonly poll: boolean | undefined;
  }>,
  refetchCalls: [] as string[],
  /** How many times the list was asked of the host. */
  listReads: 0,
  listReply: null as Promise<DeletedArtifactsListResponseV20> | null,
  /** Every revive the host was sent, each answered only when a test says so. */
  revives: [] as Array<{
    readonly method: string;
    readonly params: unknown;
    readonly reject: (error: Error) => void;
  }>,
  /** Called as each revive reaches the host. */
  onRevive: () => {},
}));

const hostClient = vi.hoisted(() => {
  const read = (params: { readonly artifactId: string }) => {
    state.sentReads.push(params);
    return Promise.resolve(state.reads.get(params.artifactId));
  };
  const revive = (method: string, params: unknown) =>
    new Promise<never>((_resolve, reject) => {
      state.revives.push({ method, params, reject });
      state.onRevive();
    });
  return {
    getActiveHostId: () => "host-a",
    getRequestContextUserId: () => "user-a",
    requestWithSignal: (
      _method: string,
      params: { readonly artifactId: string },
    ) => read(params),
    request: revive,
    requestWithOptions: (
      method: string,
      params: { readonly artifactId: string },
    ): Promise<unknown> => {
      if (method === "epic.deletedArtifacts.read") return read(params);
      if (method !== "epic.deletedArtifacts.list")
        return revive(method, params);
      state.listReads += 1;
      if (state.listReply !== null) return state.listReply;
      return state.error
        ? Promise.reject(new Error("the host could not list"))
        : Promise.resolve({
            source: "legacy",
            entries: state.entries,
            nextCursor: null,
          });
    },
  };
});

const toast = vi.hoisted(() => Object.assign(vi.fn(), { error: vi.fn() }));
const viewers = vi.hoisted(() => ({
  html: vi.fn<(props: unknown) => void>(),
  file: vi.fn<(props: unknown) => void>(),
}));

vi.mock("sonner", () => ({ toast }));

vi.mock(
  "@traycer-clients/shared/host-client/minimum-host-version",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@traycer-clients/shared/host-client/minimum-host-version")
      >();
    return { ...actual, MINIMUM_HOST_VERSION: "2.0.0" };
  },
);

vi.mock("@/components/html-artifact/html-artifact-frame", () => ({
  HtmlArtifactFrame: (props: unknown) => {
    viewers.html(props);
    return <div data-testid="html-viewer" />;
  },
}));

vi.mock("@/components/epic-canvas/renderers/file-artifact-viewer", () => ({
  FileArtifactViewer: (props: unknown) => {
    viewers.file(props);
    return <div data-testid="file-viewer" />;
  },
}));

vi.mock("@/hooks/host/use-tab-host-client", () => ({
  useTabHostClient: () => hostClient,
}));

vi.mock("@/components/epic-canvas/hooks/use-tab-host-id", () => ({
  useTabHostId: () => "host-a",
}));

vi.mock("@/hooks/epic/use-deleted-artifacts-available", () => ({
  useDeletedArtifactsAvailable: () => state.available,
}));

vi.mock("@/lib/epic-selectors", () => ({
  useEpicPermissionRole: () => state.permissionRole,
}));

vi.mock("@/hooks/host/use-host-query", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/hooks/host/use-host-query")>();
  const cachedHostQuery = actual.useHostQuery;
  const fakeHostQuery = (args: {
    readonly method: string;
    readonly params: Record<string, unknown>;
    readonly cacheKeyIdentity: ReadonlyArray<string> | undefined;
    readonly options: {
      readonly enabled?: boolean;
      readonly poll?: boolean;
    } | null;
  }) => {
    const enabled = args.options?.enabled ?? true;
    state.queryCalls.push({
      method: args.method,
      params: args.params,
      cacheKeyIdentity: args.cacheKeyIdentity,
      enabled,
      poll: args.options?.poll,
    });
    if (
      args.method === "epic.deletedArtifacts.read" ||
      args.method === "epic.readArtifactObject"
    ) {
      const failed = state.failingMethod === args.method;
      const answer =
        args.method === "epic.deletedArtifacts.read"
          ? state.reads.get(String(args.params.artifactId))
          : state.reach.get(String(args.params.sha256));
      return {
        data: enabled && !failed ? answer : undefined,
        isLoading: false,
        isError: enabled && failed,
        refetch: () => state.refetchCalls.push(args.method),
      };
    }
    const observationId = String(args.params.observationId);
    const markdown = state.blobs.get(observationId);
    return {
      data:
        enabled && markdown !== undefined
          ? { contentHash: "a".repeat(64), markdown }
          : undefined,
      isLoading: enabled && state.previewLoading,
      isError: enabled && state.previewError,
      refetch: () => state.refetchCalls.push(args.method),
    };
  };
  return {
    ...actual,
    useHostQuery: (
      args: Parameters<typeof actual.useHostQuery>[0] &
        Parameters<typeof fakeHostQuery>[0],
    ) => {
      // A call site names one method and a test never flips `cachedReads`
      // once rendered, so each site runs the same hooks on every render.
      const fake = fakeHostQuery(args);
      return state.cachedReads && args.method === "epic.deletedArtifacts.read"
        ? cachedHostQuery(args)
        : fake;
    },
  };
});

import { DeletedArtifactsTile } from "../deleted-artifacts-tile";
import { installHostUpdateGestureDirectory } from "@/hooks/host/__tests__/host-update-gesture-directory";
import { HOST_UPDATE_SKEW_COPY } from "@/lib/host/version-skew-copy";

const EPIC_ID = "epic-a";
const ANY_FUNCTION: unknown = expect.any(Function);
const RESTORE_FAILED_COPY = "Couldn't restore this artifact";
const NO_SAVED_COPY = "No saved copy is available to preview.";
const PAGE_SHA = "c".repeat(64);
const FILE_SHA = "d".repeat(64);

const HTML_MANIFEST = {
  files: {
    "assets/site.css": {
      sha256: "e".repeat(64),
      byteLength: 12,
      mediaType: "text/css",
    },
    "pages/report.html": {
      sha256: PAGE_SHA,
      byteLength: 64,
      mediaType: "text/html",
    },
    "pages/summary.html": {
      sha256: "f".repeat(64),
      byteLength: 32,
      mediaType: "text/html",
    },
  },
  capturedAt: 1_700_000_000_000,
};
const HTML_READ: DeletedArtifactsReadResponse = {
  kind: "html",
  version: { manifest: HTML_MANIFEST, entryPath: "pages/report.html" },
};
const FILE_OBJECT = {
  sha256: FILE_SHA,
  byteLength: 2048,
  mediaType: "application/pdf",
};
const FILE_READ: DeletedArtifactsReadResponse = {
  kind: "file",
  name: "Quarterly numbers",
  object: FILE_OBJECT,
};

/** An entry as a host lists one from its tombstone: no versions behind it. */
function objectEntry(
  artifactId: string,
  title: string,
  kind: DeletedArtifactEntry["kind"],
): DeletedArtifactEntry {
  return {
    artifactId,
    title,
    deletedAt: 1_700_000_000_000,
    versionCount: 0,
    lastContentHash: null,
    lastObservationId: null,
    unrestorable: null,
    kind,
  };
}

function reviveFailure(message: string): HostRpcError {
  return new HostRpcError({
    code: "RPC_ERROR",
    message,
    requestId: "request-1",
    method: "epic.deletedArtifacts.revive",
    fatalDetails: null,
  });
}

/** The HTML frame's props when it opens `entryPath`. */
function framePage(entryPath: string): unknown {
  const source: unknown = expect.objectContaining({ entryPath });
  return expect.objectContaining({ source });
}

function negotiateKindAwareHost(): void {
  recordNegotiatedHostManifest("host-a", {
    "epic.deletedArtifacts.list": { major: 1, minor: 1 },
    "epic.deletedArtifacts.read": { major: 1, minor: 0 },
    "epic.artifactVersions.getBlob": { major: 1, minor: 0 },
  });
}

function callsTo(method: string) {
  return state.queryCalls.filter(
    (call) => call.method === method && call.enabled,
  );
}

function artifactIdsRead(): ReadonlyArray<unknown> {
  return [
    ...new Set(
      callsTo("epic.deletedArtifacts.read").map(
        (call) => call.params.artifactId,
      ),
    ),
  ];
}

function entryRow(title: string): HTMLElement {
  const row = screen.getByRole("button", {
    name: `Preview deleted artifact ${title}`,
  }).parentElement;
  if (row === null) throw new Error(`no row for ${title}`);
  return row;
}

function restoreButton(title: string): HTMLElement {
  return within(entryRow(title)).getByRole("button", {
    name: "Restore artifact",
  });
}

let queryClient = createAppQueryClient();
let task: LaneRig;

/** The list's reads have answered and the tile has drawn them. */
async function listSettled(): Promise<void> {
  await waitFor(() => {
    expect(queryClient.isFetching()).toBe(0);
    expect(screen.queryByText("Loading deleted artifacts…")).toBeNull();
  });
}

async function renderTile(epicId: string): Promise<{
  readonly unmount: () => void;
  /** Renders again, picking up the visibility `state` now holds. */
  readonly refresh: () => void;
  /** Lists again, picking up the entries `state` now holds. */
  readonly relist: () => Promise<void>;
}> {
  const node = makeDeletedArtifactsTileRef(epicId, "host-a");
  const tree = () => (
    <QueryClientProvider client={queryClient}>
      <PaneVisibilityContext value={state.paneVisible}>
        <TabBodySelectedContext value={state.tabSelected}>
          <TileFindScope
            node={node}
            viewTabId="view-1"
            tileId="pane-1"
            epicId={epicId}
            isActive
          >
            <EpicSessionContext value={task.handle}>
              <DeletedArtifactsTile node={node} />
            </EpicSessionContext>
          </TileFindScope>
        </TabBodySelectedContext>
      </PaneVisibilityContext>
    </QueryClientProvider>
  );
  const view = render(tree());
  await listSettled();
  return {
    unmount: view.unmount,
    refresh: () => view.rerender(tree()),
    relist: async () => {
      await act(() =>
        queryClient.invalidateQueries({
          predicate: (query) =>
            JSON.stringify(query.queryKey).includes(
              "epic.deletedArtifacts.list",
            ),
        }),
      );
      await listSettled();
    },
  };
}

/** Presses an entry's Restore and waits for the revive to reach the host. */
async function pressRestore(title: string): Promise<number> {
  const sent = state.revives.length;
  const arrived = Promise.withResolvers<void>();
  state.onRevive = () => arrived.resolve();
  fireEvent.click(restoreButton(title));
  await act(() => arrived.promise);
  return sent;
}

/** Refuses a sent revive and waits for the mutation to settle, toast included. */
async function failRevive(index: number, message: string): Promise<void> {
  const cache = queryClient.getMutationCache();
  const mutation = cache.getAll()[index];
  const settled = Promise.withResolvers<void>();
  const unsubscribe = cache.subscribe((event) => {
    if (
      event.type === "updated" &&
      event.mutation === mutation &&
      event.action.type === "error"
    )
      settled.resolve();
  });
  await act(async () => {
    state.revives[index].reject(reviveFailure(message));
    await settled.promise;
  });
  unsubscribe();
}

function isDisabled(title: string): boolean {
  return restoreButton(title).hasAttribute("disabled");
}

function rowStatus(title: string): string | null {
  return within(entryRow(title)).queryByRole("status")?.textContent ?? null;
}

describe("<DeletedArtifactsTile />", () => {
  beforeEach(() => {
    task = openLaneRig({ unaries: absentLaneUnaries() });
    task.handle.store.setState({
      artifactRecordMode: WHOLE_LIST_MODE,
      artifactRecordDisplayMode: WHOLE_LIST_MODE,
    });
    toast.mockReset();
    toast.error.mockReset();
    viewers.html.mockReset();
    viewers.file.mockReset();
    resetNegotiatedManifests();
    // A host that serves the saved-body preview, until a case negotiates otherwise.
    recordNegotiatedHostManifest("host-a", {
      "epic.artifactVersions.getBlob": { major: 1, minor: 0 },
    });
    state.reads = new Map();
    state.reach = new Map();
    state.listReply = null;
    state.failingMethod = null;
    state.revives = [];
    state.onRevive = () => {};
    queryClient = createAppQueryClient();
    // The app's one retry of a failed read, without its wait.
    queryClient.setDefaultOptions({
      ...queryClient.getDefaultOptions(),
      queries: {
        ...queryClient.getDefaultOptions().queries,
        retryDelay: 0,
      },
    });
    state.cachedReads = false;
    state.paneVisible = true;
    state.tabSelected = true;
    state.sentReads = [];
    state.entries = [];
    state.blobs = new Map();
    state.error = false;
    state.previewLoading = false;
    state.previewError = false;
    state.available = true;
    state.permissionRole = "owner";
    state.queryCalls = [];
    state.refetchCalls = [];
    state.listReads = 0;
  });

  afterEach(() => {
    cleanup();
    task.handle.dispose();
    queryClient.clear();
    useTileFindStore.getState().resetForTests();
    resetNegotiatedManifests();
  });

  it("preflights deleted-artifact Retry against the live host row and admits the floor", async () => {
    state.error = true;
    const liveDirectory = await installHostUpdateGestureDirectory(
      "host-a",
      "2.0.0",
      "1.0.0",
    );

    try {
      await renderTile(EPIC_ID);
      const retry = screen.getByRole("button", { name: "Retry" });
      state.error = false;
      state.listReads = 0;

      await liveDirectory.refreshVersions("1.5.4", "9.9.9");
      fireEvent.click(retry);

      expect(state.listReads).toBe(0);
      expect(toast).toHaveBeenCalledTimes(1);
      expect(toast.mock.calls[0]?.[0]).toBe(HOST_UPDATE_SKEW_COPY.title);

      await liveDirectory.refreshVersions("2.0.0", "1.0.0");
      fireEvent.click(retry);

      expect(toast).toHaveBeenCalledTimes(1);
      await waitFor(() => expect(state.listReads).toBe(1));
      await listSettled();
    } finally {
      liveDirectory.dispose();
    }
  });

  it("renders an epic-scoped empty state", async () => {
    await renderTile(EPIC_ID);

    expect(screen.getByText("No deleted artifacts")).toBeTruthy();
    expect(screen.getByText("Restore deleted artifacts.")).toBeTruthy();
  });

  it("keeps legacy rows visible and disables their actions until a refresh succeeds", async () => {
    state.entries = [objectEntry("artifact-a", "Report", "file")];
    negotiateKindAwareHost();
    await renderTile(EPIC_ID);
    const preview = () =>
      screen.getByRole("button", { name: "Preview deleted artifact Report" });
    expect(preview().hasAttribute("disabled")).toBe(false);
    expect(restoreButton("Report").hasAttribute("disabled")).toBe(false);

    const reply = Promise.withResolvers<DeletedArtifactsListResponseV20>();
    state.listReply = reply.promise;
    const reads = state.listReads;
    let settled = Promise.resolve();
    act(() => {
      settled = queryClient.invalidateQueries({
        predicate: (query) =>
          query.queryKey.includes("epic.deletedArtifacts.list"),
      });
    });
    await waitFor(() => {
      expect(state.listReads).toBeGreaterThan(reads);
      expect(preview().hasAttribute("disabled")).toBe(true);
      expect(restoreButton("Report").hasAttribute("disabled")).toBe(true);
    });

    state.listReply = null;
    state.error = true;
    await act(async () => {
      reply.reject(new Error("the host could not refresh the list"));
      await settled;
    });
    const retry = await screen.findByRole("button", { name: "Retry" });
    expect(preview().hasAttribute("disabled")).toBe(true);
    expect(restoreButton("Report").hasAttribute("disabled")).toBe(true);

    state.error = false;
    fireEvent.click(retry);
    await listSettled();
    expect(preview().hasAttribute("disabled")).toBe(false);
    expect(restoreButton("Report").hasAttribute("disabled")).toBe(false);
  });

  it("does not call unsupported recovery methods for a persisted tile", async () => {
    state.available = false;

    await renderTile(EPIC_ID);

    expect(
      screen.getByText("Deleted artifacts aren't available on this host."),
    ).toBeTruthy();
    expect(state.queryCalls).toEqual([]);
    expect(state.listReads).toBe(0);
  });

  it("restores a retained artifact", async () => {
    state.entries = [
      {
        artifactId: "artifact-a",
        title: "Recovered plan",
        deletedAt: 1_700_000_000_000,
        versionCount: 3,
        lastContentHash: "a".repeat(64),
        lastObservationId: "observation-a",
        unrestorable: null,
      },
    ];
    await renderTile(EPIC_ID);

    await pressRestore("Recovered plan");

    expect(state.revives[0]).toMatchObject({
      method: "epic.deletedArtifacts.revive",
      params: { epicId: EPIC_ID, artifactId: "artifact-a" },
    });
  });

  it("keeps deleted artifacts browsable but disables restore without a role", async () => {
    // A stored viewer seat is retired and decodes to no role at all.
    state.permissionRole = null;
    state.entries = [
      {
        artifactId: "artifact-a",
        title: "Recovered plan",
        deletedAt: 1_700_000_000_000,
        versionCount: 3,
        lastContentHash: "a".repeat(64),
        lastObservationId: "observation-a",
        unrestorable: null,
      },
    ];

    await renderTile(EPIC_ID);

    const restore = screen.getByRole("button", { name: "Restore artifact" });
    expect(restore.hasAttribute("disabled")).toBe(true);
    fireEvent.click(restore);
    expect(queryClient.getMutationCache().getAll()).toEqual([]);
  });

  it("explains and disables unrecoverable entries", async () => {
    state.entries = [
      {
        artifactId: "artifact-scalars",
        title: "Lost metadata",
        deletedAt: 1_700_000_000_000,
        versionCount: 2,
        lastContentHash: "a".repeat(64),
        lastObservationId: "observation-scalars",
        unrestorable: "missing_scalars",
      },
      {
        artifactId: "artifact-blob",
        title: "Lost body",
        deletedAt: 1_700_000_100_000,
        versionCount: 1,
        lastContentHash: "b".repeat(64),
        lastObservationId: "observation-blob",
        unrestorable: "missing_blob",
      },
    ];
    await renderTile(EPIC_ID);

    expect(
      screen.getByText(
        "Cannot restore: the artifact's title, kind, or tree position is missing.",
      ),
    ).toBeTruthy();
    expect(
      screen.getByText("Cannot restore: the saved artifact body is missing."),
    ).toBeTruthy();
    for (const button of screen.getAllByRole("button", {
      name: "Restore artifact",
    })) {
      expect(button.hasAttribute("disabled")).toBe(true);
    }
  });

  it("previews the latest saved body and follows artifact selection", async () => {
    state.entries = [
      {
        artifactId: "artifact-a",
        title: "First plan",
        deletedAt: 1_700_000_000_000,
        versionCount: 3,
        lastContentHash: "a".repeat(64),
        lastObservationId: "observation-a",
        unrestorable: null,
      },
      {
        artifactId: "artifact-b",
        title: "Second plan",
        deletedAt: 1_700_000_100_000,
        versionCount: 2,
        lastContentHash: "b".repeat(64),
        lastObservationId: "observation-b",
        unrestorable: null,
      },
    ];
    state.blobs = new Map([
      ["observation-a", "# First saved body"],
      ["observation-b", "# Second saved body"],
    ]);

    await renderTile(EPIC_ID);

    expect(
      screen.getByRole("heading", { name: "First saved body" }),
    ).toBeTruthy();
    expect(
      state.queryCalls.some(
        (call) =>
          call.method === "epic.artifactVersions.getBlob" &&
          call.enabled &&
          call.params.observationId === "observation-a",
      ),
    ).toBe(true);

    fireEvent.click(
      screen.getByRole("button", {
        name: "Preview deleted artifact Second plan",
      }),
    );

    expect(
      screen.getByRole("heading", { name: "Second saved body" }),
    ).toBeTruthy();
  });

  it("lists HTML, file and canvas entries without versions and offers no canvas restore", async () => {
    negotiateKindAwareHost();
    state.entries = [
      objectEntry("artifact-html", "Page", "html"),
      objectEntry("artifact-file", "Upload", "file"),
      objectEntry("artifact-canvas", "Board", "canvas"),
    ];

    await renderTile(EPIC_ID);

    for (const title of ["Page", "Upload", "Board"]) {
      expect(
        within(entryRow(title)).getByText(/^Deleted /).textContent,
      ).not.toMatch(/version/);
    }
    expect(restoreButton("Page").hasAttribute("disabled")).toBe(false);
    expect(restoreButton("Upload").hasAttribute("disabled")).toBe(false);
    expect(
      within(entryRow("Board")).getByText("Canvases can't be restored."),
    ).toBeTruthy();
    expect(
      within(entryRow("Board")).queryByRole("button", {
        name: "Restore artifact",
      }),
    ).toBeNull();
  });

  it("previews only the selected HTML entry, from the entry page the host names", async () => {
    negotiateKindAwareHost();
    state.entries = [
      objectEntry("artifact-html", "Page", "html"),
      objectEntry("artifact-other", "Other page", "html"),
    ];
    state.reads = new Map([["artifact-html", HTML_READ]]);
    // Any answer but `unavailable` opens the viewer, a pending download included.
    state.reach = new Map([
      [PAGE_SHA, { kind: "downloading", receivedBytes: 0, totalBytes: 64 }],
    ]);

    await renderTile(EPIC_ID);

    expect(artifactIdsRead()).toEqual(["artifact-html"]);
    expect(callsTo("epic.deletedArtifacts.read")[0]?.params).toEqual({
      epicId: EPIC_ID,
      artifactId: "artifact-html",
      deleteId: null,
    });
    expect(callsTo("epic.readArtifactObject")[0]).toEqual({
      method: "epic.readArtifactObject",
      params: {
        epicId: EPIC_ID,
        sha256: PAGE_SHA,
        want: { kind: "range", offset: 0, length: 1 },
      },
      cacheKeyIdentity: ["deleted-artifact-preview"],
      enabled: true,
      poll: false,
    });
    expect(screen.getByTestId("html-viewer")).toBeTruthy();
    expect(viewers.html).toHaveBeenLastCalledWith({
      title: "Page",
      source: {
        kind: "artifact",
        artifactId: "artifact-html",
        treePath: "",
        entryPath: "pages/report.html",
        manifest: HTML_MANIFEST,
        readSpan: ANY_FUNCTION,
        resolveOutsideReference: NO_OUTSIDE_REFERENCE,
      },
    });

    fireEvent.click(
      screen.getByRole("button", {
        name: "Preview deleted artifact Other page",
      }),
    );

    expect(artifactIdsRead()).toEqual(["artifact-html", "artifact-other"]);
  });

  it("previews a deleted file as a published object once a URL for it can be had", async () => {
    negotiateKindAwareHost();
    state.entries = [objectEntry("artifact-file", "Upload", "file")];
    state.reads = new Map([["artifact-file", FILE_READ]]);
    state.reach = new Map([
      [
        FILE_SHA,
        {
          kind: "url",
          url: "https://objects.example.test/a",
          expiresAt: 1_700_000_600_000,
        },
      ],
    ]);

    await renderTile(EPIC_ID);

    expect(callsTo("epic.readArtifactObject")[0]).toEqual({
      method: "epic.readArtifactObject",
      params: { epicId: EPIC_ID, sha256: FILE_SHA, want: { kind: "url" } },
      cacheKeyIdentity: ["deleted-artifact-preview"],
      enabled: true,
      poll: false,
    });
    expect(screen.getByTestId("file-viewer")).toBeTruthy();
    expect(viewers.file).toHaveBeenLastCalledWith({
      epicId: EPIC_ID,
      hostId: "host-a",
      name: "Quarterly numbers",
      object: { ...FILE_OBJECT, status: "published" },
      readSpan: ANY_FUNCTION,
      guard: null,
      toolbarControls: null,
    });
  });

  it("closes the find bar on a deleted file when a markdown entry is picked, and keeps its words", async () => {
    negotiateKindAwareHost();
    state.entries = [
      objectEntry("artifact-file", "Upload", "file"),
      objectEntry("artifact-plan", "Plan", "spec"),
    ];
    state.reads = new Map([["artifact-file", FILE_READ]]);
    await renderTile(EPIC_ID);
    const pick = (title: string): void => {
      fireEvent.click(
        screen.getByRole("button", {
          name: `Preview deleted artifact ${title}`,
        }),
      );
    };
    const findBox = (): HTMLInputElement | null =>
      screen.queryByRole<HTMLInputElement>("textbox", { name: "Find in tile" });

    pick("Upload");
    act(() => {
      openActiveTileFind();
    });
    fireEvent.change(screen.getByRole("textbox", { name: "Find in tile" }), {
      target: { value: "total" },
    });

    pick("Plan");
    expect(findBox()).toBeNull();

    pick("Upload");
    act(() => {
      openActiveTileFind();
    });
    expect(findBox()?.value).toBe("total");
  });

  it.each([
    {
      name: "an HTML entry page whose bytes cannot be reached",
      kind: "html" as const,
      read: HTML_READ,
      unreachableSha: PAGE_SHA,
      reason: "missing" as const,
    },
    {
      name: "a file whose bytes cannot be reached",
      kind: "file" as const,
      read: FILE_READ,
      unreachableSha: FILE_SHA,
      reason: "missing" as const,
    },
    {
      name: "a file whose bytes are not downloaded",
      kind: "file" as const,
      read: FILE_READ,
      unreachableSha: FILE_SHA,
      reason: "not-downloaded" as const,
    },
    {
      name: "a read the host answers as unavailable",
      kind: "file" as const,
      read: { kind: "unavailable" as const, reason: "missing_blob" as const },
      unreachableSha: null,
      reason: "missing" as const,
    },
    {
      name: "an entry page missing from the manifest",
      kind: "html" as const,
      read: {
        kind: "html" as const,
        version: { manifest: HTML_MANIFEST, entryPath: "pages/gone.html" },
      },
      unreachableSha: null,
      reason: "missing" as const,
    },
  ])("says there is no saved copy for $name", async (scenario) => {
    negotiateKindAwareHost();
    state.entries = [objectEntry("artifact-a", "Lost", scenario.kind)];
    state.reads = new Map([["artifact-a", scenario.read]]);
    if (scenario.unreachableSha !== null) {
      state.reach = new Map([
        [
          scenario.unreachableSha,
          { kind: "unavailable", reason: scenario.reason },
        ],
      ]);
    }

    await renderTile(EPIC_ID);

    expect(screen.getByText(NO_SAVED_COPY)).toBeTruthy();
    expect(viewers.html).not.toHaveBeenCalled();
    expect(viewers.file).not.toHaveBeenCalled();
  });

  it("does not ask a host without the read method for a preview", async () => {
    recordNegotiatedHostManifest("host-a", {
      "epic.deletedArtifacts.list": { major: 1, minor: 1 },
    });
    state.entries = [objectEntry("artifact-file", "Upload", "file")];

    await renderTile(EPIC_ID);

    expect(screen.getByText(NO_SAVED_COPY)).toBeTruthy();
    expect(callsTo("epic.deletedArtifacts.read")).toEqual([]);
  });

  it.each([
    {
      name: "the read call fails",
      failingMethod: "epic.deletedArtifacts.read",
      answer: null,
      retried: "epic.deletedArtifacts.read",
    },
    {
      name: "the reachability check fails",
      failingMethod: "epic.readArtifactObject",
      answer: null,
      retried: "epic.readArtifactObject",
    },
    {
      name: "the check answers that the download failed",
      failingMethod: null,
      answer: { kind: "unavailable" as const, reason: "failed" as const },
      retried: "epic.readArtifactObject",
    },
  ])("offers to retry a preview when $name", async (scenario) => {
    negotiateKindAwareHost();
    state.entries = [objectEntry("artifact-file", "Upload", "file")];
    state.reads = new Map([["artifact-file", FILE_READ]]);
    state.failingMethod = scenario.failingMethod;
    if (scenario.answer !== null) {
      state.reach = new Map([[FILE_SHA, scenario.answer]]);
    }

    await renderTile(EPIC_ID);

    expect(screen.getByText("Couldn't load this preview.")).toBeTruthy();
    expect(screen.queryByText(NO_SAVED_COPY)).toBeNull();
    expect(viewers.file).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(state.refetchCalls).toEqual([scenario.retried]);
  });

  it("says a canvas can't be previewed and reads nothing for it", async () => {
    negotiateKindAwareHost();
    state.entries = [objectEntry("artifact-canvas", "Board", "canvas")];

    await renderTile(EPIC_ID);

    expect(screen.getByText("Canvases can't be previewed.")).toBeTruthy();
    expect(screen.queryByText("Latest saved version")).toBeNull();
    expect(callsTo("epic.deletedArtifacts.read")).toEqual([]);
    expect(callsTo("epic.artifactVersions.getBlob")).toEqual([]);
  });

  it.each([
    {
      message: "Artifact restore precondition failed: missing-scalars",
      copy: "Cannot restore: the artifact's title, kind, or tree position is missing.",
      final: true,
    },
    {
      message: "Artifact restore precondition failed: kind-mismatch",
      copy: "Cannot restore this artifact.",
      final: true,
    },
    {
      message: "Artifact restore precondition failed: artifact-already-live",
      copy: "This artifact has already been restored.",
      final: true,
    },
    {
      message: "Artifact restore precondition failed: artifact-not-deleted",
      copy: "This artifact has already been restored.",
      final: true,
    },
    {
      message: "Artifact restore precondition failed: missing-blob",
      copy: "Cannot restore: the saved artifact body is missing.",
      final: false,
    },
    {
      message: "Artifact restore precondition failed: something-newer",
      copy: RESTORE_FAILED_COPY,
      final: false,
    },
    {
      message: "Artifact restore precondition failed: target-not-found",
      copy: RESTORE_FAILED_COPY,
      final: false,
    },
    {
      message: "Artifact restore precondition failed: artifact-not-live",
      copy: RESTORE_FAILED_COPY,
      final: false,
    },
    {
      message: "Artifact restore precondition failed: body-unavailable",
      copy: RESTORE_FAILED_COPY,
      final: false,
    },
    {
      message: "Artifact restore precondition failed: missing-images",
      copy: RESTORE_FAILED_COPY,
      final: false,
    },
    {
      message: "Artifact revive could not complete now: no-credential",
      copy: "Couldn't restore this artifact right now. Try again.",
      final: false,
    },
  ])("words the refusal '$message' beside its entry", async (refusal) => {
    negotiateKindAwareHost();
    state.entries = [
      objectEntry("artifact-html", "Page", "html"),
      objectEntry("artifact-file", "Upload", "file"),
    ];
    await renderTile(EPIC_ID);

    await failRevive(await pressRestore("Page"), refusal.message);

    await waitFor(() => expect(rowStatus("Page")).toBe(refusal.copy));
    expect(rowStatus("Upload")).toBeNull();
    expect(isDisabled("Page")).toBe(refusal.final);
    expect(isDisabled("Upload")).toBe(false);
    expect(screen.queryByText(refusal.message)).toBeNull();
    expect(toast).not.toHaveBeenCalled();
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("keeps each entry's refusal while another is restored, until it is retried", async () => {
    negotiateKindAwareHost();
    state.entries = [
      objectEntry("artifact-html", "Page", "html"),
      objectEntry("artifact-file", "Upload", "file"),
    ];
    await renderTile(EPIC_ID);
    await failRevive(
      await pressRestore("Page"),
      "Artifact restore precondition failed: missing-scalars",
    );
    await waitFor(() => expect(rowStatus("Page")).not.toBeNull());

    await failRevive(
      await pressRestore("Upload"),
      "Artifact revive could not complete now: busy",
    );

    await waitFor(() =>
      expect(rowStatus("Upload")).toBe(
        "Couldn't restore this artifact right now. Try again.",
      ),
    );
    expect(isDisabled("Upload")).toBe(false);
    expect(rowStatus("Page")).toBe(
      "Cannot restore: the artifact's title, kind, or tree position is missing.",
    );
    expect(isDisabled("Page")).toBe(true);

    await pressRestore("Upload");

    await waitFor(() => expect(rowStatus("Upload")).toBeNull());
    expect(isDisabled("Upload")).toBe(true);
  });

  it("drops a refusal once the artifact is listed under a later deletion", async () => {
    negotiateKindAwareHost();
    const refused = objectEntry("artifact-file", "Upload", "file");
    state.entries = [refused];
    const tile = await renderTile(EPIC_ID);
    await failRevive(
      await pressRestore("Upload"),
      "Artifact restore precondition failed: artifact-already-live",
    );
    await waitFor(() => expect(rowStatus("Upload")).not.toBeNull());

    state.entries = [{ ...refused }];
    await tile.relist();

    expect(rowStatus("Upload")).toBe(
      "This artifact has already been restored.",
    );
    expect(isDisabled("Upload")).toBe(true);

    // Restored elsewhere and deleted again: the same id, a new deletion.
    state.entries = [{ ...refused, deletedAt: refused.deletedAt + 1 }];
    await tile.relist();

    expect(rowStatus("Upload")).toBeNull();
    expect(isDisabled("Upload")).toBe(false);
  });

  it("frees a later deletion of an artifact whose restore is still pending, and toasts the old restore's refusal", async () => {
    negotiateKindAwareHost();
    const first = objectEntry("artifact-file", "Upload", "file");
    state.entries = [first];
    const tile = await renderTile(EPIC_ID);
    const sent = await pressRestore("Upload");
    await waitFor(() => expect(isDisabled("Upload")).toBe(true));

    // Restored elsewhere and deleted again: the same id, a new deletion.
    state.entries = [{ ...first, deletedAt: first.deletedAt + 1 }];
    await tile.relist();

    expect(isDisabled("Upload")).toBe(false);

    await failRevive(
      sent,
      "Artifact restore precondition failed: artifact-already-live",
    );

    // No row is left to show it beside, though the tile is on screen.
    expect(toast.error.mock.calls.map((call): unknown => call[0])).toEqual([
      "This artifact has already been restored.",
    ]);
    expect(rowStatus("Upload")).toBeNull();
    expect(isDisabled("Upload")).toBe(false);
  });

  it("keeps the restore spinner visible while the legacy list refreshes", async () => {
    negotiateKindAwareHost();
    state.entries = [objectEntry("artifact-a", "Report", "file")];
    const tile = await renderTile(EPIC_ID);
    const sent = await pressRestore("Report");
    const spinner = () =>
      restoreButton("Report").querySelector('[aria-hidden="true"]');
    await waitFor(() => expect(spinner()).not.toBeNull());

    const reply = Promise.withResolvers<DeletedArtifactsListResponseV20>();
    state.listReply = reply.promise;
    const refresh = tile.relist();
    await waitFor(() => {
      const preview = screen.getByRole("button", {
        name: "Preview deleted artifact Report",
      });
      expect(preview.hasAttribute("disabled")).toBe(true);
    });
    expect(spinner(), "pending restore during the refresh").not.toBeNull();

    state.listReply = null;
    reply.resolve({
      source: "legacy",
      entries: state.entries,
      nextCursor: null,
    });
    await refresh;
    await failRevive(sent, "Artifact revive could not complete now: busy");
    await waitFor(() => expect(spinner()).toBeNull());
  });

  it("keeps a pending restore's button disabled while another entry is restored", async () => {
    negotiateKindAwareHost();
    state.entries = [
      objectEntry("artifact-html", "Page", "html"),
      objectEntry("artifact-file", "Upload", "file"),
    ];
    await renderTile(EPIC_ID);
    await pressRestore("Page");
    await waitFor(() => expect(isDisabled("Page")).toBe(true));

    const second = await pressRestore("Upload");
    await waitFor(() => expect(isDisabled("Upload")).toBe(true));
    expect(isDisabled("Page")).toBe(true);

    await failRevive(second, "Artifact revive could not complete now: busy");

    await waitFor(() => expect(isDisabled("Upload")).toBe(false));
    expect(isDisabled("Page")).toBe(true);
  });

  it.each([
    {
      name: "words a refusal as its row would once the tile closed",
      stillOpen: null,
      message: "Artifact restore precondition failed: missing-blob",
      inline: null,
      toasts: ["Cannot restore: the saved artifact body is missing."],
    },
    {
      name: "words a refusal while only another task's tile is open",
      stillOpen: "epic-b",
      message: "Artifact restore precondition failed: missing-blob",
      inline: null,
      toasts: ["Cannot restore: the saved artifact body is missing."],
    },
    {
      name: "leaves a refusal to a second tile of the task still open",
      stillOpen: EPIC_ID,
      message: "Artifact restore precondition failed: missing-blob",
      inline: "Cannot restore: the saved artifact body is missing.",
      toasts: [],
    },
    {
      name: "reports any other failure once the tile closed",
      stillOpen: null,
      message: "the disk is full",
      inline: null,
      toasts: [RESTORE_FAILED_COPY],
    },
    {
      name: "reports any other failure with a tile open",
      stillOpen: EPIC_ID,
      message: "the disk is full",
      inline: null,
      toasts: [RESTORE_FAILED_COPY],
    },
  ])("$name", async (scenario) => {
    negotiateKindAwareHost();
    state.entries = [objectEntry("artifact-file", "Upload", "file")];
    const pressed = await renderTile(EPIC_ID);
    const sent = await pressRestore("Upload");
    if (scenario.stillOpen !== null) await renderTile(scenario.stillOpen);
    pressed.unmount();

    await failRevive(sent, scenario.message);

    expect(toast.error.mock.calls.map((call): unknown => call[0])).toEqual(
      scenario.toasts,
    );
    await waitFor(() =>
      expect(screen.queryByRole("status")?.textContent ?? null).toBe(
        scenario.inline,
      ),
    );
  });

  it.each([
    {
      name: "toasts a refusal for a tile whose tab is no longer selected",
      hidden: "tabSelected" as const,
      shownAgain: false,
      toasts: ["Cannot restore: the saved artifact body is missing."],
    },
    {
      name: "toasts a refusal for a tile whose pane is no longer shown",
      hidden: "paneVisible" as const,
      shownAgain: false,
      toasts: ["Cannot restore: the saved artifact body is missing."],
    },
    {
      name: "leaves a refusal to a tile shown again before the answer",
      hidden: "tabSelected" as const,
      shownAgain: true,
      toasts: [],
    },
  ])("$name", async (scenario) => {
    negotiateKindAwareHost();
    state.entries = [objectEntry("artifact-file", "Upload", "file")];
    const tile = await renderTile(EPIC_ID);
    const sent = await pressRestore("Upload");
    state[scenario.hidden] = false;
    tile.refresh();
    if (scenario.shownAgain) {
      state[scenario.hidden] = true;
      tile.refresh();
    }

    await failRevive(
      sent,
      "Artifact restore precondition failed: missing-blob",
    );

    expect(toast.error.mock.calls.map((call): unknown => call[0])).toEqual(
      scenario.toasts,
    );
    // Still mounted, so the row holds the refusal for when it is next seen.
    await waitFor(() =>
      expect(rowStatus("Upload")).toBe(
        "Cannot restore: the saved artifact body is missing.",
      ),
    );
  });

  it("previews a later deletion of the same artifact from a new read", async () => {
    negotiateKindAwareHost();
    state.cachedReads = true;
    const first = objectEntry("artifact-html", "Page", "html");
    state.entries = [first];
    state.reads = new Map([["artifact-html", HTML_READ]]);
    const bytes: EpicReadArtifactObjectResponse = {
      kind: "downloading",
      receivedBytes: 0,
      totalBytes: 64,
    };
    state.reach = new Map([
      [PAGE_SHA, bytes],
      [HTML_MANIFEST.files["pages/summary.html"].sha256, bytes],
    ]);
    const tile = await renderTile(EPIC_ID);
    await waitFor(() =>
      expect(viewers.html).toHaveBeenLastCalledWith(
        framePage("pages/report.html"),
      ),
    );

    // Restored, changed and deleted again, inside the read's stale time.
    state.reads = new Map([
      [
        "artifact-html",
        {
          kind: "html",
          version: {
            manifest: HTML_MANIFEST,
            entryPath: "pages/summary.html",
          },
        },
      ],
    ]);
    state.entries = [{ ...first, deletedAt: first.deletedAt + 1 }];
    await tile.relist();

    await waitFor(() =>
      expect(viewers.html).toHaveBeenLastCalledWith(
        framePage("pages/summary.html"),
      ),
    );
    expect(state.sentReads).toHaveLength(2);
    expect(
      callsTo("epic.deletedArtifacts.read").at(-1)?.cacheKeyIdentity,
    ).toEqual([first.deletedAt + 1]);
  });

  it("keeps a 1.0 host's object-backed rows on the version-backed behaviour", async () => {
    recordNegotiatedHostManifest("host-a", {
      "epic.deletedArtifacts.list": { major: 1, minor: 0 },
    });
    state.entries = [objectEntry("artifact-old", "Old row", undefined)];
    await renderTile(EPIC_ID);

    expect(within(entryRow("Old row")).getByText(/0 versions/)).toBeTruthy();
    expect(
      screen.getByText("No saved body is available to preview."),
    ).toBeTruthy();
    expect(callsTo("epic.deletedArtifacts.read")).toEqual([]);

    // The version-backed restore toasts even a message a refusal would use.
    await failRevive(
      await pressRestore("Old row"),
      "Artifact restore precondition failed: missing-blob",
    );

    expect(toast.error).toHaveBeenCalledTimes(1);
    expect(rowStatus("Old row")).toBeNull();
  });

  it("stops trusting cached kinds once the host re-handshakes below 1.1", async () => {
    negotiateKindAwareHost();
    state.entries = [
      objectEntry("artifact-html", "Page", "html"),
      objectEntry("artifact-canvas", "Board", "canvas"),
    ];
    state.reads = new Map([["artifact-html", HTML_READ]]);
    await renderTile(EPIC_ID);
    expect(artifactIdsRead()).toEqual(["artifact-html"]);

    state.queryCalls = [];
    act(() => {
      recordNegotiatedHostManifest("host-a", {
        "epic.deletedArtifacts.list": { major: 1, minor: 0 },
      });
    });
    await listSettled();

    expect(within(entryRow("Page")).getByText(/0 versions/)).toBeTruthy();
    expect(within(entryRow("Board")).getByText(/0 versions/)).toBeTruthy();
    expect(isDisabled("Board")).toBe(false);
    expect(screen.queryByText("Canvases can't be restored.")).toBeNull();
    expect(
      screen.getByText("No saved body is available to preview."),
    ).toBeTruthy();
    expect(callsTo("epic.deletedArtifacts.read")).toEqual([]);
  });

  it.each([undefined, "spec" as const])(
    "keeps a 1.1 markdown entry with kind %s on its saved versions",
    async (kind) => {
      negotiateKindAwareHost();
      state.entries = [
        {
          ...objectEntry("artifact-md", "Plan", kind),
          versionCount: 3,
          lastContentHash: "a".repeat(64),
          lastObservationId: "observation-a",
        },
      ];
      state.blobs = new Map([["observation-a", "# Saved plan"]]);
      await renderTile(EPIC_ID);

      expect(within(entryRow("Plan")).getByText(/3 versions/)).toBeTruthy();
      expect(screen.getByRole("heading", { name: "Saved plan" })).toBeTruthy();
      expect(callsTo("epic.deletedArtifacts.read")).toEqual([]);

      const sent = await pressRestore("Plan");
      await waitFor(() => expect(isDisabled("Plan")).toBe(true));
      // A refusal on this path is toasted, not worded beside the row.
      await failRevive(
        sent,
        "Artifact restore precondition failed: missing-blob",
      );

      expect(toast.error).toHaveBeenCalledTimes(1);
      expect(toast.error.mock.calls[0]?.[0]).toBe(RESTORE_FAILED_COPY);
      await waitFor(() => expect(isDisabled("Plan")).toBe(false));
      expect(rowStatus("Plan")).toBeNull();
    },
  );

  describe("a 2.0 host's legacy markdown entry", () => {
    const V2 = { major: 2, minor: 0 };
    const markdownEntry = (): DeletedArtifactEntry => ({
      ...objectEntry("artifact-md", "Plan", "spec"),
      versionCount: 3,
      lastContentHash: "a".repeat(64),
      lastObservationId: "observation-a",
    });

    it("asks for no saved body, and says none is available, when the host has no getBlob", async () => {
      recordNegotiatedHostManifest("host-a", {
        "epic.deletedArtifacts.list": V2,
        "epic.deletedArtifacts.read": V2,
        "epic.deletedArtifacts.revive": V2,
      });
      state.entries = [markdownEntry()];
      state.blobs = new Map([["observation-a", "# Saved plan"]]);

      await renderTile(EPIC_ID);

      expect(
        callsTo("epic.artifactVersions.getBlob").filter(
          ({ enabled }) => enabled,
        ),
      ).toEqual([]);
      expect(
        screen.getByText("No saved body is available to preview."),
      ).toBeTruthy();
      expect(screen.queryByRole("heading", { name: "Saved plan" })).toBeNull();
    });

    it("previews the saved body when the host has getBlob", async () => {
      recordNegotiatedHostManifest("host-a", {
        "epic.deletedArtifacts.list": V2,
        "epic.deletedArtifacts.read": V2,
        "epic.deletedArtifacts.revive": V2,
        "epic.artifactVersions.getBlob": { major: 1, minor: 0 },
      });
      state.entries = [markdownEntry()];
      state.blobs = new Map([["observation-a", "# Saved plan"]]);

      await renderTile(EPIC_ID);

      expect(screen.getByRole("heading", { name: "Saved plan" })).toBeTruthy();
      expect(callsTo("epic.artifactVersions.getBlob")).toHaveLength(1);
    });
  });
});
