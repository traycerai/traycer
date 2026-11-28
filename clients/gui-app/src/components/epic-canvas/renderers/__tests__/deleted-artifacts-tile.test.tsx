import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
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

const state = vi.hoisted(() => ({
  entries: [] as DeletedArtifactEntry[],
  blobs: new Map<string, string>(),
  loading: false,
  error: false,
  previewLoading: false,
  previewError: false,
  available: true,
  permissionRole: "owner" as PermissionRole | null,
  reads: new Map<string, DeletedArtifactsReadResponse>(),
  reach: new Map<string, EpicReadArtifactObjectResponse>(),
  failingMethod: null as string | null,
  queryCalls: [] as Array<{
    readonly method: string;
    readonly params: Record<string, unknown>;
    readonly cacheKeyIdentity: ReadonlyArray<string> | undefined;
    readonly enabled: boolean;
  }>,
  refetchCalls: [] as string[],
  /** Every revive the host was sent, each answered only when a test says so. */
  revives: [] as Array<{
    readonly method: string;
    readonly params: unknown;
    readonly reject: (error: Error) => void;
  }>,
}));

const hostClient = vi.hoisted(() => ({
  getActiveHostId: () => "host-a",
  request: (method: string, params: unknown) =>
    new Promise<never>((_resolve, reject) => {
      state.revives.push({ method, params, reject });
    }),
}));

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

vi.mock("@/hooks/host/use-host-query", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/host/use-host-query")>()),
  useHostQuery: (args: {
    readonly method: string;
    readonly params: Record<string, unknown>;
    readonly cacheKeyIdentity: ReadonlyArray<string> | undefined;
    readonly options: { readonly enabled?: boolean } | null;
  }) => {
    const enabled = args.options?.enabled ?? true;
    state.queryCalls.push({
      method: args.method,
      params: args.params,
      cacheKeyIdentity: args.cacheKeyIdentity,
      enabled,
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
    if (args.method === "epic.deletedArtifacts.list") {
      return {
        data: { entries: state.entries },
        isLoading: state.loading,
        isError: state.error,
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
  },
}));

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

function negotiateKindAwareHost(): void {
  recordNegotiatedHostManifest("host-a", {
    "epic.deletedArtifacts.list": { major: 1, minor: 1 },
    "epic.deletedArtifacts.read": { major: 1, minor: 0 },
  });
}

function callsTo(method: string) {
  return state.queryCalls.filter((call) => call.method === method);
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

let queryClient = new QueryClient();

function renderTile(): {
  readonly unmount: () => void;
  /** Renders again, picking up the list the host now answers with. */
  readonly refresh: () => void;
} {
  const node = makeDeletedArtifactsTileRef(EPIC_ID, "host-a");
  const tree = () => (
    <QueryClientProvider client={queryClient}>
      <DeletedArtifactsTile node={node} />
    </QueryClientProvider>
  );
  const view = render(tree());
  return {
    unmount: view.unmount,
    refresh: () => view.rerender(tree()),
  };
}

/** Presses an entry's Restore and waits for the revive to reach the host. */
async function pressRestore(title: string): Promise<number> {
  const sent = state.revives.length;
  fireEvent.click(restoreButton(title));
  await waitFor(() => expect(state.revives).toHaveLength(sent + 1));
  return sent;
}

/** Refuses a sent revive and waits for the mutation to settle, toast included. */
async function failRevive(index: number, message: string): Promise<void> {
  await act(async () => {
    state.revives[index]?.reject(reviveFailure(message));
    await waitFor(() =>
      expect(queryClient.getMutationCache().getAll()[index]?.state.status).toBe(
        "error",
      ),
    );
  });
}

function isDisabled(title: string): boolean {
  return restoreButton(title).hasAttribute("disabled");
}

function rowStatus(title: string): string | null {
  return within(entryRow(title)).queryByRole("status")?.textContent ?? null;
}

describe("<DeletedArtifactsTile />", () => {
  beforeEach(() => {
    toast.mockReset();
    toast.error.mockReset();
    viewers.html.mockReset();
    viewers.file.mockReset();
    resetNegotiatedManifests();
    state.reads = new Map();
    state.reach = new Map();
    state.failingMethod = null;
    state.revives = [];
    queryClient = new QueryClient();
    state.entries = [];
    state.blobs = new Map();
    state.loading = false;
    state.error = false;
    state.previewLoading = false;
    state.previewError = false;
    state.available = true;
    state.permissionRole = "owner";
    state.queryCalls = [];
    state.refetchCalls = [];
  });

  afterEach(() => {
    cleanup();
    queryClient.clear();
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
      renderTile();
      const retry = screen.getByRole("button", { name: "Retry" });

      await liveDirectory.refreshVersions("1.5.4", "9.9.9");
      fireEvent.click(retry);

      expect(state.refetchCalls).toEqual([]);
      expect(toast).toHaveBeenCalledTimes(1);
      expect(toast.mock.calls[0]?.[0]).toBe(HOST_UPDATE_SKEW_COPY.title);

      await liveDirectory.refreshVersions("2.0.0", "1.0.0");
      fireEvent.click(retry);

      expect(toast).toHaveBeenCalledTimes(1);
      expect(state.refetchCalls).toEqual(["epic.deletedArtifacts.list"]);
    } finally {
      liveDirectory.dispose();
    }
  });

  it("renders an epic-scoped empty state", () => {
    renderTile();

    expect(screen.getByText("No deleted artifacts")).toBeTruthy();
    expect(
      screen.getByText(
        "Restore artifacts retained in this epic's version history.",
      ),
    ).toBeTruthy();
  });

  it("does not call unsupported recovery methods for a persisted tile", () => {
    state.available = false;

    renderTile();

    expect(
      screen.getByText("Deleted artifacts aren't available on this host."),
    ).toBeTruthy();
    expect(state.queryCalls).toEqual([]);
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
    renderTile();

    await pressRestore("Recovered plan");

    expect(state.revives[0]).toMatchObject({
      method: "epic.deletedArtifacts.revive",
      params: { epicId: EPIC_ID, artifactId: "artifact-a" },
    });
  });

  it("keeps deleted artifacts browsable but disables restore without a role", () => {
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

    renderTile();

    const restore = screen.getByRole("button", { name: "Restore artifact" });
    expect(restore.hasAttribute("disabled")).toBe(true);
    fireEvent.click(restore);
    expect(queryClient.getMutationCache().getAll()).toEqual([]);
  });

  it("explains and disables unrecoverable entries", () => {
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
    renderTile();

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

  it("previews the latest saved body and follows artifact selection", () => {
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

    renderTile();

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

  it("lists HTML, file and canvas entries without versions and offers no canvas restore", () => {
    negotiateKindAwareHost();
    state.entries = [
      objectEntry("artifact-html", "Page", "html"),
      objectEntry("artifact-file", "Upload", "file"),
      objectEntry("artifact-canvas", "Board", "canvas"),
    ];

    renderTile();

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

  it("previews only the selected HTML entry, from the entry page the host names", () => {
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

    renderTile();

    expect(artifactIdsRead()).toEqual(["artifact-html"]);
    expect(callsTo("epic.deletedArtifacts.read")[0]?.params).toEqual({
      epicId: EPIC_ID,
      artifactId: "artifact-html",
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

  it("previews a deleted file as a published object once a URL for it can be had", () => {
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

    renderTile();

    expect(callsTo("epic.readArtifactObject")[0]).toEqual({
      method: "epic.readArtifactObject",
      params: { epicId: EPIC_ID, sha256: FILE_SHA, want: { kind: "url" } },
      cacheKeyIdentity: ["deleted-artifact-preview"],
      enabled: true,
    });
    expect(screen.getByTestId("file-viewer")).toBeTruthy();
    expect(viewers.file).toHaveBeenLastCalledWith({
      epicId: EPIC_ID,
      hostId: "host-a",
      name: "Quarterly numbers",
      object: { ...FILE_OBJECT, status: "published" },
      readSpan: ANY_FUNCTION,
    });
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
  ])("says there is no saved copy for $name", (scenario) => {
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

    renderTile();

    expect(screen.getByText(NO_SAVED_COPY)).toBeTruthy();
    expect(viewers.html).not.toHaveBeenCalled();
    expect(viewers.file).not.toHaveBeenCalled();
  });

  it("does not ask a host without the read method for a preview", () => {
    recordNegotiatedHostManifest("host-a", {
      "epic.deletedArtifacts.list": { major: 1, minor: 1 },
    });
    state.entries = [objectEntry("artifact-file", "Upload", "file")];

    renderTile();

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
  ])("offers to retry a preview when $name", (scenario) => {
    negotiateKindAwareHost();
    state.entries = [objectEntry("artifact-file", "Upload", "file")];
    state.reads = new Map([["artifact-file", FILE_READ]]);
    state.failingMethod = scenario.failingMethod;
    if (scenario.answer !== null) {
      state.reach = new Map([[FILE_SHA, scenario.answer]]);
    }

    renderTile();

    expect(screen.getByText("Couldn't load this preview.")).toBeTruthy();
    expect(screen.queryByText(NO_SAVED_COPY)).toBeNull();
    expect(viewers.file).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(state.refetchCalls).toEqual([scenario.retried]);
  });

  it("says a canvas can't be previewed and reads nothing for it", () => {
    negotiateKindAwareHost();
    state.entries = [objectEntry("artifact-canvas", "Board", "canvas")];

    renderTile();

    expect(screen.getByText("Canvases can't be previewed.")).toBeTruthy();
    expect(screen.queryByText("Latest saved version")).toBeNull();
    expect(callsTo("epic.deletedArtifacts.read")).toEqual([]);
    expect(callsTo("epic.artifactVersions.getBlob")).toEqual([]);
  });

  it.each([
    {
      message: "Artifact restore precondition failed: missing-blob",
      copy: "Cannot restore: the saved artifact body is missing.",
      retryable: false,
    },
    {
      message: "Artifact restore precondition failed: missing-scalars",
      copy: "Cannot restore: the artifact's title, kind, or tree position is missing.",
      retryable: false,
    },
    {
      message: "Artifact restore precondition failed: artifact-already-live",
      copy: "This artifact has already been restored.",
      retryable: false,
    },
    {
      message: "Artifact restore precondition failed: artifact-not-deleted",
      copy: "This artifact has already been restored.",
      retryable: false,
    },
    {
      message: "Artifact restore precondition failed: something-newer",
      copy: "Cannot restore this artifact.",
      retryable: false,
    },
    {
      message: "Artifact revive could not complete now: missing-blob",
      copy: "Couldn't restore this artifact right now. Try again.",
      retryable: true,
    },
  ])("words the refusal '$message' beside its entry", async (refusal) => {
    negotiateKindAwareHost();
    state.entries = [
      objectEntry("artifact-html", "Page", "html"),
      objectEntry("artifact-file", "Upload", "file"),
    ];
    renderTile();

    await failRevive(await pressRestore("Page"), refusal.message);

    await waitFor(() => expect(rowStatus("Page")).toBe(refusal.copy));
    expect(rowStatus("Upload")).toBeNull();
    expect(isDisabled("Page")).toBe(!refusal.retryable);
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
    renderTile();
    await failRevive(
      await pressRestore("Page"),
      "Artifact restore precondition failed: missing-blob",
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
      "Cannot restore: the saved artifact body is missing.",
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
    const tile = renderTile();
    await failRevive(
      await pressRestore("Upload"),
      "Artifact restore precondition failed: artifact-already-live",
    );
    await waitFor(() => expect(rowStatus("Upload")).not.toBeNull());

    state.entries = [{ ...refused }];
    tile.refresh();

    expect(rowStatus("Upload")).toBe(
      "This artifact has already been restored.",
    );
    expect(isDisabled("Upload")).toBe(true);

    // Restored elsewhere and deleted again: the same id, a new deletion.
    state.entries = [{ ...refused, deletedAt: refused.deletedAt + 1 }];
    tile.refresh();

    expect(rowStatus("Upload")).toBeNull();
    expect(isDisabled("Upload")).toBe(false);
  });

  it("keeps a pending restore's button disabled while another entry is restored", async () => {
    negotiateKindAwareHost();
    state.entries = [
      objectEntry("artifact-html", "Page", "html"),
      objectEntry("artifact-file", "Upload", "file"),
    ];
    renderTile();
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
    { message: "the disk is full", toasts: [RESTORE_FAILED_COPY] },
    {
      message: "Artifact restore precondition failed: missing-blob",
      toasts: [],
    },
  ])(
    "toasts only a non-refusal when '$message' arrives after the tile closed",
    async (failure) => {
      negotiateKindAwareHost();
      state.entries = [objectEntry("artifact-file", "Upload", "file")];
      const tile = renderTile();
      const sent = await pressRestore("Upload");
      tile.unmount();

      await failRevive(sent, failure.message);

      expect(toast.error.mock.calls.map((call): unknown => call[0])).toEqual(
        failure.toasts,
      );
    },
  );

  it("keeps a 1.0 host's object-backed rows on the version-backed behaviour", async () => {
    recordNegotiatedHostManifest("host-a", {
      "epic.deletedArtifacts.list": { major: 1, minor: 0 },
    });
    state.entries = [objectEntry("artifact-old", "Old row", undefined)];
    renderTile();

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

  it("stops trusting cached kinds once the host re-handshakes below 1.1", () => {
    negotiateKindAwareHost();
    state.entries = [
      objectEntry("artifact-html", "Page", "html"),
      objectEntry("artifact-canvas", "Board", "canvas"),
    ];
    state.reads = new Map([["artifact-html", HTML_READ]]);
    renderTile();
    expect(artifactIdsRead()).toEqual(["artifact-html"]);

    state.queryCalls = [];
    act(() => {
      recordNegotiatedHostManifest("host-a", {
        "epic.deletedArtifacts.list": { major: 1, minor: 0 },
      });
    });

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
      renderTile();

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
});
